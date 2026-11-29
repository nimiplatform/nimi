// @nimi-authority: rule.nimi.runtime.local-compute.r085
// @nimi-authority: rule.nimi.runtime.local-compute.r109
// @nimi-authority: rule.nimi.runtime.local-compute.r110

package engine

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

const (
	mlxMaxWireResponseBytes  = 256 << 10
	mlxMaxStderrBytes        = 32 << 10
	mlxGracefulShutdownWait  = 3 * time.Second
	mlxProcessForceWait      = 3 * time.Second
	mlxProcessTerminationMax = 15 * time.Second
)

// MLXSpeechHostConfig configures a supervised MLXSpeechExecutionHost using
// explicit constructor injection and zero ambient discovery.
type MLXSpeechHostConfig struct {
	TrustConfig MLXBundleTrustConfig
	WorkRoot    string
	Timeout     time.Duration
	Logger      *slog.Logger
}

// MLXPreflightResult captures typed diagnostics from driver.preflight.
type MLXPreflightResult struct {
	Protocol                      string
	DriverFamily                  string
	DriverBackend                 string
	MLXAudioSwiftVersion          string
	MLXSwiftVersion               string
	SupportedModules              []string
	Supports                      []string
	MetalArchitecture             string
	MemorySizeBytes               int64
	MaxRecommendedWorkingSetBytes uint64
	MetallibPath                  string
}

// MLXSpeechSynthesizeRequest is the exact captured input passed to the MLX
// VoxCPM2 runner. Unsupported references and options are rejected fail-closed
// before spawning or dispatching inference.
type MLXSpeechSynthesizeRequest struct {
	Text                   string
	Voice                  string
	AudioFormat            string
	Language               string
	Emotion                string
	SampleRateHz           *int
	Speed                  *float64
	Pitch                  *float64
	Volume                 *float64
	TimingMode             string
	VoiceRenderHints       map[string]any
	IdentityAudioBase64    *string
	PerformanceAudioBase64 *string
	PerformanceText        *string
	Extensions             map[string]any
	MaxTokens              *int

	BundleDir         string
	VerifiedContentID string
	DeclaredFiles     []string
	ModelBindings     []capabilitydriver.InvocationExactBinding
}

type mlxCommandBuilder func(bundle MLXResolvedBundle, workRoot string) *exec.Cmd

type mlxRunnerProcess struct {
	cmd             *exec.Cmd
	stdin           io.WriteCloser
	stdout          *bufio.Reader
	stderr          *boundedAudioCppOutput
	lifecycle       *supervisorProcessLifecycle
	ownerRelease    *supervisorOwnerRelease
	exited          chan struct{}
	runnerSHA256    string
	metallibSHA256  string
	loadingIdentity string
}

// MLXSpeechExecutionHost supervises one resident macOS arm64 MLX runner child
// process over a bounded stdio JSON-line protocol with FIFO single-owner lease
// serialization and confirmed process-tree cleanup on cancellation.
type MLXSpeechExecutionHost struct {
	trustConfig    MLXBundleTrustConfig
	workRoot       string
	timeout        time.Duration
	logger         *slog.Logger
	commandBuilder mlxCommandBuilder

	lease    speechExecutionLease
	seq      atomic.Uint64
	procMu   sync.Mutex
	proc     *mlxRunnerProcess
	poisoned error
}

// NewMLXSpeechExecutionHost creates a supervised MLX speech execution host.
func NewMLXSpeechExecutionHost(cfg MLXSpeechHostConfig) (*MLXSpeechExecutionHost, error) {
	return newMLXSpeechExecutionHost(cfg, defaultMLXCommandBuilder)
}

func newMLXSpeechExecutionHost(cfg MLXSpeechHostConfig, builder mlxCommandBuilder) (*MLXSpeechExecutionHost, error) {
	workRoot := strings.TrimSpace(cfg.WorkRoot)
	if workRoot == "" || !filepath.IsAbs(workRoot) || filepath.Clean(workRoot) != workRoot {
		return nil, fmt.Errorf("create MLX speech host: canonical absolute work root is required")
	}
	if err := os.MkdirAll(workRoot, 0o700); err != nil {
		return nil, fmt.Errorf("create MLX speech host work root: %w", err)
	}
	info, err := os.Lstat(workRoot)
	if err != nil {
		return nil, fmt.Errorf("inspect MLX speech host work root: %w", err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("create MLX speech host: work root must be a non-symlink directory")
	}
	timeout := cfg.Timeout
	if timeout <= 0 || timeout > maxSpeechExecutionHostTimeout {
		timeout = maxSpeechExecutionHostTimeout
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	if builder == nil {
		builder = defaultMLXCommandBuilder
	}
	return &MLXSpeechExecutionHost{
		trustConfig:    cfg.TrustConfig,
		workRoot:       workRoot,
		timeout:        timeout,
		logger:         logger,
		commandBuilder: builder,
	}, nil
}

func defaultMLXCommandBuilder(bundle MLXResolvedBundle, workRoot string) *exec.Cmd {
	return exec.Command(
		bundle.RunnerPath,
		"--metallib", bundle.MetallibPath,
		"--work-root", workRoot,
	)
}

// Preflight verifies the runner bundle and exchanges a bounded driver.preflight
// check with the supervised MLX runner process.
func (h *MLXSpeechExecutionHost) Preflight(ctx context.Context) (MLXPreflightResult, error) {
	if h == nil {
		return MLXPreflightResult{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("MLX speech host is unavailable"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	release, err := h.lease.acquire(ctx)
	if err != nil {
		return MLXPreflightResult{}, mlxContextFailure(err)
	}
	defer release()

	if poisoned := h.poisonError(); poisoned != nil {
		return MLXPreflightResult{}, executionFailure(localexecution.FailureProcessCrash, poisoned)
	}

	bundle, err := ResolveMLXRunnerBundle(h.trustConfig)
	if err != nil {
		return MLXPreflightResult{}, executionFailure(localexecution.FailureLoad, err)
	}
	proc, err := h.ensureProcess(ctx, bundle, "")
	if err != nil {
		return MLXPreflightResult{}, err
	}

	reqID := fmt.Sprintf("preflight-%d", h.seq.Add(1))
	payload := map[string]any{
		"protocol":   MLXRunnerProtocolVersion,
		"request_id": reqID,
		"operation":  "driver.preflight",
	}
	raw, err := h.roundTrip(ctx, proc, reqID, payload)
	if err != nil {
		return MLXPreflightResult{}, err
	}

	var resp struct {
		OK                            bool     `json:"ok"`
		RequestID                     string   `json:"request_id"`
		Protocol                      string   `json:"protocol"`
		DriverFamily                  string   `json:"driver_family"`
		DriverBackend                 string   `json:"driver_backend"`
		MLXAudioSwiftVersion          string   `json:"mlx_audio_swift_version"`
		MLXSwiftVersion               string   `json:"mlx_swift_version"`
		SupportedModules              []string `json:"supported_modules"`
		Supports                      []string `json:"supports"`
		MetalArchitecture             string   `json:"metal_architecture"`
		MemorySizeBytes               int64    `json:"memory_size_bytes"`
		MaxRecommendedWorkingSetBytes uint64   `json:"max_recommended_working_set_bytes"`
		MetallibPath                  string   `json:"metallib_path"`
		ReasonCode                    string   `json:"reason_code"`
		Detail                        string   `json:"detail"`
	}
	if err := decodeStrictJSONLine(raw, &resp); err != nil {
		_ = h.killProcess(proc)
		return MLXPreflightResult{}, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("decode MLX preflight response: %w", err))
	}
	if !resp.OK {
		return MLXPreflightResult{}, classifyMLXRunnerFailure(resp.ReasonCode, resp.Detail)
	}
	if resp.Protocol != MLXRunnerProtocolVersion ||
		resp.RequestID != reqID ||
		resp.DriverFamily != capabilitydriver.VoxCPMFamily ||
		resp.DriverBackend != "mlx-swift" ||
		!slices.Contains(resp.Supports, capabilitydriver.AudioSynthesizeContract) ||
		!slices.Contains(resp.SupportedModules, MLXModelModuleVoxCPM2) ||
		strings.TrimSpace(resp.MetalArchitecture) == "" {
		_ = h.killProcess(proc)
		return MLXPreflightResult{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("MLX runner preflight contract mismatch"))
	}

	return MLXPreflightResult{
		Protocol:                      resp.Protocol,
		DriverFamily:                  resp.DriverFamily,
		DriverBackend:                 resp.DriverBackend,
		MLXAudioSwiftVersion:          resp.MLXAudioSwiftVersion,
		MLXSwiftVersion:               resp.MLXSwiftVersion,
		SupportedModules:              append([]string(nil), resp.SupportedModules...),
		Supports:                      append([]string(nil), resp.Supports...),
		MetalArchitecture:             resp.MetalArchitecture,
		MemorySizeBytes:               resp.MemorySizeBytes,
		MaxRecommendedWorkingSetBytes: resp.MaxRecommendedWorkingSetBytes,
		MetallibPath:                  resp.MetallibPath,
	}, nil
}

// Synthesize executes one VoxCPM2 speech synthesis request against the
// supervised MLX runner, writing the PCM_16 WAV output to a Runtime-owned
// staging file under WorkRoot.
func (h *MLXSpeechExecutionHost) Synthesize(
	ctx context.Context,
	req MLXSpeechSynthesizeRequest,
	onStart localexecution.SpeechExecutionStartFunc,
) (localexecution.SpeechSynthesisResult, error) {
	if h == nil {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("MLX speech host is unavailable"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := validateMLXSpeechSynthesizeRequest(req); err != nil {
		return localexecution.SpeechSynthesisResult{}, err
	}

	release, err := h.lease.acquire(ctx)
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, mlxContextFailure(err)
	}
	defer release()

	if poisoned := h.poisonError(); poisoned != nil {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureProcessCrash, poisoned)
	}
	if err := beginSpeechExecution(ctx, onStart); err != nil {
		return localexecution.SpeechSynthesisResult{}, err
	}
	if len(req.ModelBindings) > 0 {
		if _, err := sealInvocationModelContentContext(ctx, req.ModelBindings); err != nil {
			return localexecution.SpeechSynthesisResult{}, speechContentSealError(ctx, err)
		}
	}

	bundle, err := ResolveMLXRunnerBundle(h.trustConfig)
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureLoad, err)
	}

	canonicalBundleDir := filepath.Clean(strings.TrimSpace(req.BundleDir))
	loadingIdentity := bundle.RunnerSHA256 + "\n" + bundle.MetallibSHA256 + "\n" + canonicalBundleDir + "\n" + strings.TrimSpace(req.VerifiedContentID)

	proc, err := h.ensureProcess(ctx, bundle, loadingIdentity)
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, err
	}

	stagingPath, err := h.allocateStagingWAVPath()
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureLoad, err)
	}
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(stagingPath)
		}
	}()

	reqID := fmt.Sprintf("synth-%d", h.seq.Add(1))
	payload := map[string]any{
		"protocol":            MLXRunnerProtocolVersion,
		"request_id":          reqID,
		"operation":           "audio.synthesize",
		"driver":              capabilitydriver.VoxCPMFamily,
		"model_module":        MLXModelModuleVoxCPM2,
		"bundle_dir":          canonicalBundleDir,
		"verified_content_id": strings.TrimSpace(req.VerifiedContentID),
		"declared_files":      append([]string(nil), req.DeclaredFiles...),
		"output_path":         stagingPath,
		"input":               strings.TrimSpace(req.Text),
		"voice":               "default",
		"audio_format":        "wav",
	}
	if req.MaxTokens != nil {
		payload["max_tokens"] = *req.MaxTokens
	}

	runCtx := ctx
	var cancelTimeout context.CancelFunc
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		runCtx, cancelTimeout = context.WithTimeout(ctx, h.timeout)
		defer cancelTimeout()
	}

	aitelemetry.Begin(runCtx)
	started := time.Now()
	raw, err := h.roundTrip(runCtx, proc, reqID, payload)
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, err
	}
	elapsedMS := time.Since(started).Milliseconds()

	var resp struct {
		OK                bool   `json:"ok"`
		RequestID         string `json:"request_id"`
		Protocol          string `json:"protocol"`
		AudioPath         string `json:"audio_path"`
		ContentType       string `json:"content_type"`
		SampleRateHz      int    `json:"sample_rate_hz"`
		SampleCount       int    `json:"sample_count"`
		ByteCount         int64  `json:"byte_count"`
		DurationMs        int64  `json:"duration_ms"`
		ComputeMs         int64  `json:"compute_ms"`
		ModelLoadMs       int64  `json:"model_load_ms"`
		ModelReused       bool   `json:"model_reused"`
		PeakMemoryBytes   int64  `json:"peak_memory_bytes"`
		ActiveMemoryBytes int64  `json:"active_memory_bytes"`
		ReasonCode        string `json:"reason_code"`
		Detail            string `json:"detail"`
	}
	if err := decodeStrictJSONLine(raw, &resp); err != nil {
		_ = h.killProcess(proc)
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("decode MLX synthesize response: %w", err))
	}
	if !resp.OK {
		return localexecution.SpeechSynthesisResult{}, classifyMLXRunnerFailure(resp.ReasonCode, resp.Detail)
	}
	if resp.Protocol != MLXRunnerProtocolVersion || resp.RequestID != reqID {
		_ = h.killProcess(proc)
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("MLX runner response identity mismatch"))
	}
	if filepath.Clean(resp.AudioPath) != stagingPath || resp.ContentType != "audio/wav" {
		_ = h.killProcess(proc)
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("MLX runner returned unexpected staging output identity"))
	}

	wavSize, err := verifyCanonicalPCM16WAVFile(stagingPath)
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureInference, err)
	}
	if ctx.Err() != nil {
		return localexecution.SpeechSynthesisResult{}, mlxContextFailure(ctx.Err())
	}

	h.procMu.Lock()
	if h.proc == proc {
		proc.loadingIdentity = loadingIdentity
	}
	h.procMu.Unlock()

	computeMS := resp.ComputeMs
	if computeMS <= 0 {
		computeMS = elapsedMS
	}
	committed = true
	return localexecution.SpeechSynthesisResult{
		StagingWAVPath: stagingPath,
		SizeBytes:      wavSize,
		MIMEType:       "audio/wav",
		ComputeMS:      computeMS,
	}, nil
}

// Stop terminates any running supervised MLX runner process and confirms
// process-tree exit before returning.
func (h *MLXSpeechExecutionHost) Stop() error {
	if h == nil {
		return nil
	}
	h.procMu.Lock()
	proc := h.proc
	h.proc = nil
	h.procMu.Unlock()
	if proc == nil {
		return nil
	}
	return h.terminateProcess(proc, true)
}

func (h *MLXSpeechExecutionHost) poisonError() error {
	h.procMu.Lock()
	defer h.procMu.Unlock()
	return h.poisoned
}

func (h *MLXSpeechExecutionHost) setPoisoned(err error) {
	h.procMu.Lock()
	defer h.procMu.Unlock()
	if h.poisoned == nil {
		h.poisoned = err
	}
}

func (h *MLXSpeechExecutionHost) ensureProcess(
	ctx context.Context,
	bundle MLXResolvedBundle,
	loadingIdentity string,
) (*mlxRunnerProcess, error) {
	h.procMu.Lock()
	current := h.proc
	h.procMu.Unlock()

	if current != nil {
		alive := !processExited(current.exited)
		sameBundle := current.runnerSHA256 == bundle.RunnerSHA256 && current.metallibSHA256 == bundle.MetallibSHA256
		compatibleModel := loadingIdentity == "" || current.loadingIdentity == "" || current.loadingIdentity == loadingIdentity
		if alive && sameBundle && compatibleModel {
			return current, nil
		}
		if err := h.killProcess(current); err != nil {
			return nil, err
		}
	}

	if err := ctx.Err(); err != nil {
		return nil, mlxContextFailure(err)
	}

	cmd := h.commandBuilder(bundle, h.workRoot)
	cmd.Dir = h.workRoot
	setSupervisorProcessGroup(cmd)
	cmd.Env = mlxOfflineProcessEnv(os.Environ(), h.workRoot, bundle.MetallibPath)

	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("create MLX runner stdin pipe: %w", err))
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdinPipe.Close()
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("create MLX runner stdout pipe: %w", err))
	}
	stderrBuf := &boundedAudioCppOutput{limit: mlxMaxStderrBytes}
	cmd.Stderr = stderrBuf

	ownerReader, ownerRelease, guardErr := guardSupervisorProcessOwner(cmd, mlxProcessForceWait)
	if guardErr != nil {
		_ = stdinPipe.Close()
		_ = stdoutPipe.Close()
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("bind MLX runner owner guard: %w", guardErr))
	}
	if ownerReader != nil {
		defer func() { _ = ownerReader.Close() }()
	}

	if err := cmd.Start(); err != nil {
		ownerRelease.release()
		_ = stdinPipe.Close()
		_ = stdoutPipe.Close()
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("start MLX runner: %w", err))
	}
	if ownerReader != nil {
		_ = ownerReader.Close()
	}

	lifecycle, err := bindSupervisorProcessLifecycle(cmd)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		ownerRelease.release()
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("bind MLX runner process lifecycle: %w", err))
	}

	exited := make(chan struct{})
	go func() {
		defer close(exited)
		_ = cmd.Wait()
	}()

	proc := &mlxRunnerProcess{
		cmd:            cmd,
		stdin:          stdinPipe,
		stdout:         bufio.NewReaderSize(stdoutPipe, 16<<10),
		stderr:         stderrBuf,
		lifecycle:      lifecycle,
		ownerRelease:   ownerRelease,
		exited:         exited,
		runnerSHA256:   bundle.RunnerSHA256,
		metallibSHA256: bundle.MetallibSHA256,
	}

	h.procMu.Lock()
	h.proc = proc
	h.procMu.Unlock()
	return proc, nil
}

func (h *MLXSpeechExecutionHost) roundTrip(
	ctx context.Context,
	proc *mlxRunnerProcess,
	reqID string,
	payload map[string]any,
) ([]byte, error) {
	wire, err := json.Marshal(payload)
	if err != nil {
		return nil, executionFailure(localexecution.FailureInputInvalid, fmt.Errorf("encode MLX request %s: %w", reqID, err))
	}
	wire = append(wire, '\n')
	if _, err := proc.stdin.Write(wire); err != nil {
		_ = h.killProcess(proc)
		return nil, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("write MLX request %s: %w", reqID, err))
	}

	type readResult struct {
		line []byte
		err  error
	}
	resultCh := make(chan readResult, 1)
	go func() {
		line, readErr := readBoundedJSONLine(proc.stdout, mlxMaxWireResponseBytes)
		resultCh <- readResult{line: line, err: readErr}
	}()

	select {
	case res := <-resultCh:
		if res.err != nil {
			_ = h.killProcess(proc)
			if ctx.Err() != nil {
				return nil, &localexecution.ExecutionError{
					Kind:                 mlxContextFailureKind(ctx.Err()),
					Err:                  ctx.Err(),
					ProcessExitConfirmed: true,
				}
			}
			diag := strings.TrimSpace(proc.stderr.String())
			if diag != "" {
				return nil, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("MLX runner protocol read failed: %w (stderr: %s)", res.err, diag))
			}
			return nil, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("MLX runner protocol read failed: %w", res.err))
		}
		return res.line, nil
	case <-ctx.Done():
		stopErr := h.killProcess(proc)
		// Drain reader goroutine now that child stdout is closed by kill.
		<-resultCh
		if stopErr != nil {
			return nil, stopErr
		}
		return nil, &localexecution.ExecutionError{
			Kind:                 mlxContextFailureKind(ctx.Err()),
			Err:                  ctx.Err(),
			ProcessExitConfirmed: true,
		}
	}
}

func (h *MLXSpeechExecutionHost) killProcess(proc *mlxRunnerProcess) error {
	h.procMu.Lock()
	if h.proc == proc {
		h.proc = nil
	}
	h.procMu.Unlock()
	return h.terminateProcess(proc, false)
}

func (h *MLXSpeechExecutionHost) terminateProcess(proc *mlxRunnerProcess, tryGraceful bool) error {
	if proc == nil {
		return nil
	}
	if tryGraceful && !processExited(proc.exited) {
		shutdownLine := fmt.Sprintf(
			`{"protocol":%q,"request_id":"shutdown","operation":"worker.shutdown"}`+"\n",
			MLXRunnerProtocolVersion,
		)
		_, _ = io.WriteString(proc.stdin, shutdownLine)
		_ = proc.stdin.Close()
		_ = waitMLXProcessExit(proc.exited, mlxGracefulShutdownWait)
	} else {
		_ = proc.stdin.Close()
	}

	if !processExited(proc.exited) {
		if err := signalSupervisorProcessLifecycle(proc.lifecycle, syscall.SIGKILL); err != nil {
			_ = proc.cmd.Process.Kill()
		}
		if !waitMLXProcessExit(proc.exited, mlxProcessTerminationMax) {
			for {
				_ = signalSupervisorProcessLifecycle(proc.lifecycle, syscall.SIGKILL)
				_ = proc.cmd.Process.Kill()
				if waitMLXProcessExit(proc.exited, mlxProcessForceWait) {
					break
				}
			}
		}
	}

	treeErr := waitAudioCppProcessTreeExit(context.Background(), proc.lifecycle)
	proc.ownerRelease.release()
	if treeErr != nil {
		poisoned := fmt.Errorf("confirm MLX runner process-tree exit: %w", treeErr)
		h.setPoisoned(poisoned)
		return executionFailure(localexecution.FailureProcessCrash, poisoned)
	}
	return nil
}

func (h *MLXSpeechExecutionHost) allocateStagingWAVPath() (string, error) {
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return "", fmt.Errorf("allocate MLX staging token: %w", err)
	}
	return filepath.Join(h.workRoot, "mlx-voxcpm-"+hex.EncodeToString(token[:])+".wav"), nil
}

func validateMLXSpeechSynthesizeRequest(req MLXSpeechSynthesizeRequest) error {
	if strings.TrimSpace(req.Text) == "" {
		return executionFailure(localexecution.FailureInputInvalid, fmt.Errorf("voxcpm text is required"))
	}
	if req.IdentityAudioBase64 != nil || req.PerformanceAudioBase64 != nil || req.PerformanceText != nil {
		return executionFailure(localexecution.FailureMediaOptionUnsupported, fmt.Errorf("independent speech references are not admitted on this MLX backend"))
	}
	if voice := strings.TrimSpace(req.Voice); voice != "" && voice != "default" {
		return executionFailure(localexecution.FailureMediaOptionUnsupported, fmt.Errorf("voxcpm first release supports only the default synthesis voice"))
	}
	if format := strings.ToLower(strings.TrimSpace(req.AudioFormat)); format != "" && format != "wav" && format != "wave" {
		return executionFailure(localexecution.FailureMediaOptionUnsupported, fmt.Errorf("voxcpm supports only WAV output"))
	}
	if strings.TrimSpace(req.Language) != "" || strings.TrimSpace(req.Emotion) != "" {
		return executionFailure(localexecution.FailureMediaOptionUnsupported, fmt.Errorf("voxcpm synthesis option is unsupported"))
	}
	if req.SampleRateHz != nil || req.Speed != nil || req.Pitch != nil || req.Volume != nil || req.VoiceRenderHints != nil {
		return executionFailure(localexecution.FailureMediaOptionUnsupported, fmt.Errorf("voxcpm synthesis option is unsupported"))
	}
	if mode := strings.ToLower(strings.TrimSpace(req.TimingMode)); mode != "" && mode != "none" && mode != "unspecified" {
		return executionFailure(localexecution.FailureMediaOptionUnsupported, fmt.Errorf("voxcpm synthesis timing mode is unsupported"))
	}
	if len(req.Extensions) > 0 {
		return executionFailure(localexecution.FailureMediaOptionUnsupported, fmt.Errorf("voxcpm synthesis extensions are unsupported"))
	}
	if req.MaxTokens != nil && *req.MaxTokens <= 0 {
		return executionFailure(localexecution.FailureInputInvalid, fmt.Errorf("voxcpm max_tokens must be positive"))
	}
	bundleDir := strings.TrimSpace(req.BundleDir)
	if bundleDir == "" || !filepath.IsAbs(bundleDir) || len(req.DeclaredFiles) == 0 {
		return executionFailure(localexecution.FailureLoad, fmt.Errorf("voxcpm MLX managed bundle capture is incomplete"))
	}
	return nil
}

func mlxOfflineProcessEnv(base []string, workRoot, metallibPath string) []string {
	stripped := make([]string, 0, len(base))
	blocked := map[string]struct{}{
		"HF_TOKEN":               {},
		"HUGGING_FACE_HUB_TOKEN": {},
		"HTTP_PROXY":             {},
		"HTTPS_PROXY":            {},
		"ALL_PROXY":              {},
		"http_proxy":             {},
		"https_proxy":            {},
		"all_proxy":              {},
	}
	for _, entry := range base {
		name, _, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if _, drop := blocked[name]; drop {
			continue
		}
		stripped = append(stripped, entry)
	}
	return managedCommandProcessEnvironment(stripped, map[string]string{
		"HF_HUB_OFFLINE":                       "1",
		"TRANSFORMERS_OFFLINE":                 "1",
		"NIMI_RUNTIME_SPEECH_DRIVER_WORK_ROOT": workRoot,
		"NIMI_RUNTIME_MLX_METALLIB_PATH":       metallibPath,
	})
}

func readBoundedJSONLine(reader *bufio.Reader, limit int) ([]byte, error) {
	var line []byte
	for {
		fragment, isPrefix, err := reader.ReadLine()
		if err != nil {
			return nil, err
		}
		if len(line)+len(fragment) > limit {
			return nil, fmt.Errorf("MLX runner response exceeds %d-byte stdio bound", limit)
		}
		line = append(line, fragment...)
		if !isPrefix {
			return line, nil
		}
	}
}

func decodeStrictJSONLine(line []byte, dest any) error {
	trimmed := bytes.TrimSpace(line)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return fmt.Errorf("stdout protocol pollution: non-JSON line")
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dest); err != nil {
		return err
	}
	var trailing any
	if !errors.Is(decoder.Decode(&trailing), io.EOF) {
		return fmt.Errorf("trailing tokens in JSON response line")
	}
	return nil
}

func verifyCanonicalPCM16WAVFile(path string) (int64, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return 0, fmt.Errorf("inspect MLX staging WAV: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return 0, fmt.Errorf("MLX staging WAV must be a regular non-symlink file")
	}
	if info.Size() < 44 {
		return 0, fmt.Errorf("MLX staging WAV is incomplete")
	}
	file, err := os.Open(path)
	if err != nil {
		return 0, fmt.Errorf("open MLX staging WAV: %w", err)
	}
	defer func() { _ = file.Close() }()

	var header [44]byte
	if _, err := io.ReadFull(file, header[:]); err != nil {
		return 0, fmt.Errorf("read MLX staging WAV header: %w", err)
	}
	if string(header[0:4]) != "RIFF" || string(header[8:12]) != "WAVE" {
		return 0, fmt.Errorf("MLX staging WAV has invalid RIFF/WAVE signature")
	}
	riffSize := int64(binary.LittleEndian.Uint32(header[4:8]))
	if riffSize+8 != info.Size() {
		return 0, fmt.Errorf("MLX staging WAV RIFF bounds mismatch")
	}
	if string(header[12:16]) != "fmt " || binary.LittleEndian.Uint32(header[16:20]) != 16 {
		return 0, fmt.Errorf("MLX staging WAV fmt chunk is invalid")
	}
	audioFormat := binary.LittleEndian.Uint16(header[20:22])
	channels := binary.LittleEndian.Uint16(header[22:24])
	sampleRate := binary.LittleEndian.Uint32(header[24:28])
	bitsPerSample := binary.LittleEndian.Uint16(header[34:36])
	if audioFormat != 1 || channels != 1 || sampleRate == 0 || bitsPerSample != 16 {
		return 0, fmt.Errorf("MLX staging WAV must be mono 16-bit PCM")
	}
	if string(header[36:40]) != "data" {
		return 0, fmt.Errorf("MLX staging WAV data chunk is missing")
	}
	dataBytes := int64(binary.LittleEndian.Uint32(header[40:44]))
	if dataBytes <= 0 || 44+dataBytes != info.Size() {
		return 0, fmt.Errorf("MLX staging WAV data chunk bounds are invalid")
	}
	return info.Size(), nil
}

func classifyMLXRunnerFailure(reasonCode, detail string) error {
	message := strings.TrimSpace(detail)
	if message == "" {
		message = "MLX runner failed"
	}
	switch strings.TrimSpace(reasonCode) {
	case "AI_INPUT_INVALID":
		return executionFailure(localexecution.FailureInputInvalid, fmt.Errorf("%s", message))
	case "AI_MEDIA_OPTION_UNSUPPORTED":
		return executionFailure(localexecution.FailureMediaOptionUnsupported, fmt.Errorf("%s", message))
	case "AI_LOCAL_EXECUTION_LOAD_FAILED":
		return executionFailure(localexecution.FailureLoad, fmt.Errorf("%s", message))
	default:
		return executionFailure(localexecution.FailureInference, fmt.Errorf("%s", message))
	}
}

func mlxContextFailureKind(err error) localexecution.FailureKind {
	if errors.Is(err, context.DeadlineExceeded) {
		return localexecution.FailureTimeout
	}
	return localexecution.FailureCanceled
}

func mlxContextFailure(err error) error {
	return executionFailure(mlxContextFailureKind(err), err)
}

func processExited(exited <-chan struct{}) bool {
	select {
	case <-exited:
		return true
	default:
		return false
	}
}

func waitMLXProcessExit(exited <-chan struct{}, timeout time.Duration) bool {
	if timeout <= 0 {
		return processExited(exited)
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-exited:
		return true
	case <-timer.C:
		return false
	}
}
