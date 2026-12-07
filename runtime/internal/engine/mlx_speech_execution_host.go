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
	mlxProcessTreeExitMax    = 3 * time.Second
)

// MLXSpeechHostConfig configures a supervised MLXSpeechExecutionHost using
// explicit constructor injection and zero ambient discovery.
type MLXSpeechHostConfig struct {
	TrustConfig MLXBundleTrustConfig
	WorkRoot    string
	Timeout     time.Duration
	Logger      *slog.Logger
	Manager     *Manager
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
	Package           *capabilitydriver.VoxCPMMLXPackage
}

type mlxCommandBuilder func(bundle MLXResolvedBundle, workRoot string) *exec.Cmd
type mlxProcessKiller func(proc *mlxRunnerProcess)

type mlxRunnerProcess struct {
	cmd             *exec.Cmd
	stdin           io.WriteCloser
	stdout          *bufio.Reader
	stdoutCloser    io.Closer
	stderr          *boundedAudioCppOutput
	lifecycle       *supervisorProcessLifecycle
	ownerRelease    *supervisorOwnerRelease
	exited          chan struct{}
	packageRoot     string
	runnerSHA256    string
	metallibSHA256  string
	loadingIdentity string
	verifiedModel   bool
	invalidated     bool

	stdinMu     sync.Mutex
	stdinClosed bool
	busy        bool

	termOnce    sync.Once
	termErr     error
	retireOnce  sync.Once
	cleanupOnce sync.Once
}

func (p *mlxRunnerProcess) beginWrite(wire []byte) error {
	p.stdinMu.Lock()
	defer p.stdinMu.Unlock()
	if p.stdinClosed {
		return fmt.Errorf("MLX runner stdin is closed")
	}
	p.busy = true
	if _, err := p.stdin.Write(wire); err != nil {
		p.busy = false
		return err
	}
	return nil
}

func (p *mlxRunnerProcess) endRoundTrip() {
	p.stdinMu.Lock()
	p.busy = false
	p.stdinMu.Unlock()
}

// closeStdin atomically closes stdin and only emits worker.shutdown when the
// worker is idle so Stop() never races with an active roundTrip write.
func (p *mlxRunnerProcess) closeStdin(sendShutdownIfIdle bool) bool {
	p.stdinMu.Lock()
	defer p.stdinMu.Unlock()
	if p.stdinClosed {
		return false
	}
	if p.stdin == nil {
		p.stdinClosed = true
		return false
	}
	sentShutdown := false
	if sendShutdownIfIdle && !p.busy {
		shutdownLine := fmt.Sprintf(
			`{"protocol":%q,"request_id":"shutdown","operation":"worker.shutdown"}`+"\n",
			MLXRunnerProtocolVersion,
		)
		if _, err := io.WriteString(p.stdin, shutdownLine); err == nil {
			sentShutdown = true
		}
	}
	_ = p.stdin.Close()
	p.stdinClosed = true
	return sentShutdown
}

// MLXSpeechExecutionHost supervises one resident macOS arm64 MLX runner child
// process over a bounded stdio JSON-line protocol with FIFO single-owner lease
// serialization and bounded process-tree cleanup on cancellation.
type MLXSpeechExecutionHost struct {
	residentModelAssets
	trustConfig      MLXBundleTrustConfig
	workRoot         string
	timeout          time.Duration
	terminateTimeout time.Duration
	forceWaitTimeout time.Duration
	treeExitTimeout  time.Duration
	logger           *slog.Logger
	proofs           *verifiedFileProofCache
	commandBuilder   mlxCommandBuilder
	processKiller    mlxProcessKiller
	treeExitedCheck  func(*supervisorProcessLifecycle) (bool, error)
	treeSignal       func(*supervisorProcessLifecycle, syscall.Signal) error
	treeRelease      func(*supervisorProcessLifecycle) error
	onOwnerRelease   func(*mlxRunnerProcess)

	lease    speechExecutionLease
	seq      atomic.Uint64
	stopping atomic.Bool
	procMu   sync.Mutex
	proc     *mlxRunnerProcess
	retiring *mlxRunnerProcess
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
	// Resolve ancestor symlinks (e.g. macOS /var -> /private/var) so Go staging
	// paths match the Swift runner's canonical realpath() responses.
	resolvedWorkRoot, err := filepath.EvalSymlinks(workRoot)
	if err != nil {
		return nil, fmt.Errorf("resolve MLX speech host work root realpath: %w", err)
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
		trustConfig:      cfg.TrustConfig,
		workRoot:         filepath.Clean(resolvedWorkRoot),
		timeout:          timeout,
		terminateTimeout: mlxProcessTerminationMax,
		forceWaitTimeout: mlxProcessForceWait,
		treeExitTimeout:  mlxProcessTreeExitMax,
		logger:           logger,
		proofs:           cfg.Manager.fileProofCache(),
		commandBuilder:   builder,
		processKiller:    defaultMLXProcessKiller,
		treeExitedCheck:  supervisorProcessLifecycleExited,
		treeSignal:       signalSupervisorProcessLifecycle,
		treeRelease:      releaseSupervisorProcessLifecycle,
	}, nil
}

func defaultMLXCommandBuilder(bundle MLXResolvedBundle, workRoot string) *exec.Cmd {
	return exec.Command(
		bundle.RunnerPath,
		"--metallib", bundle.MetallibPath,
		"--work-root", workRoot,
	)
}

func defaultMLXProcessKiller(proc *mlxRunnerProcess) {
	if err := signalSupervisorProcessLifecycle(proc.lifecycle, syscall.SIGKILL); err != nil && proc.cmd != nil && proc.cmd.Process != nil {
		_ = proc.cmd.Process.Kill()
	}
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
	if h.stopping.Load() {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureCanceled, fmt.Errorf("MLX speech host is stopped"))
	}

	release, err := h.lease.acquire(ctx)
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, mlxContextFailure(err)
	}
	defer func() { release(); h.residentModelAssets.notifyIdle() }()

	if h.stopping.Load() {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureCanceled, fmt.Errorf("MLX speech host is stopped"))
	}
	if err := beginSpeechExecution(ctx, onStart); err != nil {
		return localexecution.SpeechSynthesisResult{}, err
	}
	canonicalBundleDir, err := canonicalNonSymlinkDirectory(req.BundleDir, "VoxCPM MLX bundle_dir")
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureLoad, err)
	}
	loadingIdentity := canonicalBundleDir + "\n" + req.VerifiedContentID
	proc, err := h.synthesisProcess(ctx, req, loadingIdentity)
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, err
	}
	h.residentModelAssets.replace(req.ModelBindings)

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
		if stopErr := h.killProcess(proc); stopErr != nil {
			return localexecution.SpeechSynthesisResult{}, stopErr
		}
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("decode MLX synthesize response: %w", err))
	}
	if !resp.OK {
		return localexecution.SpeechSynthesisResult{}, classifyMLXRunnerFailure(resp.ReasonCode, resp.Detail)
	}
	if resp.Protocol != MLXRunnerProtocolVersion || resp.RequestID != reqID {
		if stopErr := h.killProcess(proc); stopErr != nil {
			return localexecution.SpeechSynthesisResult{}, stopErr
		}
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("MLX runner response identity mismatch"))
	}
	if filepath.Clean(resp.AudioPath) != stagingPath || resp.ContentType != "audio/wav" {
		if stopErr := h.killProcess(proc); stopErr != nil {
			return localexecution.SpeechSynthesisResult{}, stopErr
		}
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
		proc.verifiedModel = len(req.ModelBindings) > 0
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

// The runner owns its private staging name. Hand the Job service a readable
// file descriptor. On macOS unlinking the completed WAV keeps its bytes alive
// until the artifact consumer closes the descriptor, including on cancellation.
func (h *MLXSpeechExecutionHost) synthesizeAudioBody(ctx context.Context, req MLXSpeechSynthesizeRequest, onStart localexecution.SpeechExecutionStartFunc) (localexecution.SpeechSynthesisResult, error) {
	result, err := h.Synthesize(ctx, req, onStart)
	if err != nil {
		return localexecution.SpeechSynthesisResult{}, err
	}
	file, openErr := os.Open(result.StagingWAVPath)
	unlinkErr := os.Remove(result.StagingWAVPath)
	if openErr != nil {
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureInference, fmt.Errorf("open MLX audio output: %w", openErr))
	}
	if unlinkErr != nil {
		_ = file.Close()
		return localexecution.SpeechSynthesisResult{}, executionFailure(localexecution.FailureInference, fmt.Errorf("release MLX audio staging file: %w", unlinkErr))
	}
	result.AudioBody = file
	result.StagingWAVPath = ""
	return result, nil
}

// Stop prevents new work, safely shuts down an idle worker or immediately
// terminates an active worker without racing on stdin, and confirms bounded
// process-tree exit before returning.
func (h *MLXSpeechExecutionHost) Stop() error {
	if h == nil {
		return nil
	}
	h.stopping.Store(true)
	return h.stopResidentWorker()
}

func (h *MLXSpeechExecutionHost) stopResidentWorker() error {
	h.procMu.Lock()
	proc := h.proc
	h.proc = nil
	h.procMu.Unlock()
	if proc != nil {
		return h.terminateProcess(proc, true)
	}
	return h.checkRetiringClear()
}

func (h *MLXSpeechExecutionHost) checkLifecycleExited(lifecycle *supervisorProcessLifecycle) (bool, error) {
	if h != nil && h.treeExitedCheck != nil {
		return h.treeExitedCheck(lifecycle)
	}
	return supervisorProcessLifecycleExited(lifecycle)
}

func (h *MLXSpeechExecutionHost) signalLifecycle(lifecycle *supervisorProcessLifecycle, sig syscall.Signal) error {
	if h != nil && h.treeSignal != nil {
		return h.treeSignal(lifecycle, sig)
	}
	return signalSupervisorProcessLifecycle(lifecycle, sig)
}

func (h *MLXSpeechExecutionHost) releaseLifecycle(lifecycle *supervisorProcessLifecycle) error {
	if h != nil && h.treeRelease != nil {
		return h.treeRelease(lifecycle)
	}
	return releaseSupervisorProcessLifecycle(lifecycle)
}

func (h *MLXSpeechExecutionHost) releaseProcessResources(proc *mlxRunnerProcess) {
	if proc == nil {
		return
	}
	proc.cleanupOnce.Do(func() {
		_ = h.releaseLifecycle(proc.lifecycle)
		proc.ownerRelease.release()
		if h != nil && h.onOwnerRelease != nil {
			h.onOwnerRelease(proc)
		}
	})
}

func (h *MLXSpeechExecutionHost) processTreeExited(proc *mlxRunnerProcess) bool {
	if proc == nil || !processExited(proc.exited) {
		return false
	}
	exited, err := h.checkLifecycleExited(proc.lifecycle)
	return err == nil && exited
}

func (h *MLXSpeechExecutionHost) retainRetiringProcess(proc *mlxRunnerProcess) bool {
	if proc == nil || h.processTreeExited(proc) {
		return false
	}
	if processExited(proc.exited) {
		if exited, err := h.checkLifecycleExited(proc.lifecycle); err == nil && exited {
			return false
		}
	}
	h.procMu.Lock()
	h.retiring = proc
	h.procMu.Unlock()
	proc.retireOnce.Do(func() {
		go func() {
			if proc.exited != nil {
				<-proc.exited
			}
			ticker := time.NewTicker(25 * time.Millisecond)
			defer ticker.Stop()
			for {
				exited, err := h.checkLifecycleExited(proc.lifecycle)
				if err == nil && exited {
					break
				}
				_ = h.signalLifecycle(proc.lifecycle, syscall.SIGKILL)
				<-ticker.C
			}
			h.releaseProcessResources(proc)
			h.procMu.Lock()
			if h.retiring == proc {
				h.retiring = nil
			}
			h.procMu.Unlock()
		}()
	})
	return true
}

func (h *MLXSpeechExecutionHost) checkRetiringClear() error {
	h.procMu.Lock()
	proc := h.retiring
	clearNow := proc != nil && h.processTreeExited(proc)
	if clearNow {
		h.retiring = nil
	}
	h.procMu.Unlock()
	if clearNow {
		h.releaseProcessResources(proc)
		return nil
	}
	if proc == nil {
		return nil
	}
	h.processKiller(proc)
	return executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("previous MLX runner process is still terminating after forced stop; retry shortly"))
}

func (h *MLXSpeechExecutionHost) RetireModelAsset(id string) (bool, error) {
	return h.releaseResident(id, time.Time{})
}

func (h *MLXSpeechExecutionHost) releaseResident(id string, idleBefore time.Time) (bool, error) {
	if idleBefore.IsZero() && h != nil {
		h.proofs.invalidateAsset(id)
	}
	if idleBefore.IsZero() && !h.residentModelAssets.uses(id) {
		return true, nil
	}
	release, ok := h.lease.tryAcquireIdle()
	if !ok {
		return false, nil
	}
	defer release()
	return h.residentModelAssets.retire(id, idleBefore, h.stopResidentWorker)
}

// @nimi-authority: rule.nimi.runtime.local-compute.r100
func (h *MLXSpeechExecutionHost) HasVerifiedResidentMLXModel(directory, contentID string) bool {
	h.procMu.Lock()
	defer h.procMu.Unlock()
	p := h.proc
	return !h.stopping.Load() && p != nil && !p.invalidated && p.verifiedModel && !processExited(p.exited) && p.loadingIdentity == directory+"\n"+contentID
}

func (h *MLXSpeechExecutionHost) InvalidateModelAssetVerification() {
	if h == nil {
		return
	}
	h.proofs.invalidateAsset("")
	h.procMu.Lock()
	defer h.procMu.Unlock()
	if h.proc != nil {
		h.proc.invalidated = true
	}
}

// The synthesis lease serializes model dispatch. Only a live child which
// acknowledged the same loaded model can use its previous verification.
func (h *MLXSpeechExecutionHost) synthesisProcess(ctx context.Context, req MLXSpeechSynthesizeRequest, loadingIdentity string) (*mlxRunnerProcess, error) {
	if err := h.checkRetiringClear(); err != nil {
		return nil, err
	}
	h.procMu.Lock()
	current := h.proc
	reuse := current != nil && !current.invalidated && !processExited(current.exited) && current.loadingIdentity == loadingIdentity &&
		(len(req.ModelBindings) == 0 || current.verifiedModel) &&
		(req.Package == nil || (current.packageRoot == req.Package.Root && current.runnerSHA256 == req.Package.RunnerSHA256 && current.metallibSHA256 == req.Package.MetallibSHA256))
	h.procMu.Unlock()
	if reuse {
		return current, nil
	}
	if current != nil {
		if err := h.killProcess(current); err != nil {
			return nil, err
		}
	}
	if len(req.ModelBindings) > 0 {
		if _, err := sealInvocationModelContentWithProofs(ctx, h.proofs, req.ModelBindings); err != nil {
			return nil, speechContentSealError(ctx, err)
		}
	}
	bundle, err := ResolveMLXRunnerBundle(h.trustConfig)
	if err != nil {
		return nil, executionFailure(localexecution.FailureLoad, err)
	}
	root := filepath.Dir(bundle.RunnerPath)
	if bundle.Mode == MLXBundleModeSignedProduct {
		root = filepath.Dir(root)
	}
	if p := req.Package; p != nil {
		if p.Root != root || p.RunnerSHA256 != bundle.RunnerSHA256 || p.MetallibSHA256 != bundle.MetallibSHA256 {
			return nil, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured MLX package differs from Runtime supply"))
		}
	}
	if h.stopping.Load() {
		return nil, executionFailure(localexecution.FailureCanceled, fmt.Errorf("MLX speech host is stopped"))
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
	stdoutRead, stdoutWrite, err := os.Pipe()
	if err != nil {
		_ = stdinPipe.Close()
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("create MLX runner stdout pipe: %w", err))
	}
	cmd.Stdout = stdoutWrite
	stderrBuf := &boundedAudioCppOutput{limit: mlxMaxStderrBytes}
	cmd.Stderr = stderrBuf

	ownerReader, ownerRelease, guardErr := guardStdioWorkerOwner(cmd, h.forceWaitTimeout)
	if guardErr != nil {
		_ = stdinPipe.Close()
		_ = stdoutRead.Close()
		_ = stdoutWrite.Close()
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("bind MLX runner owner guard: %w", guardErr))
	}
	if ownerReader != nil {
		defer func() { _ = ownerReader.Close() }()
	}

	if err := cmd.Start(); err != nil {
		ownerRelease.release()
		_ = stdinPipe.Close()
		_ = stdoutRead.Close()
		_ = stdoutWrite.Close()
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("start MLX runner: %w", err))
	}
	_ = stdoutWrite.Close()
	if ownerReader != nil {
		_ = ownerReader.Close()
	}

	lifecycle, err := bindSupervisorProcessLifecycle(cmd)
	if err != nil {
		_ = stdoutRead.Close()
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
		stdout:         bufio.NewReaderSize(stdoutRead, 16<<10),
		stdoutCloser:   stdoutRead,
		stderr:         stderrBuf,
		lifecycle:      lifecycle,
		ownerRelease:   ownerRelease,
		exited:         exited,
		packageRoot:    root,
		runnerSHA256:   bundle.RunnerSHA256,
		metallibSHA256: bundle.MetallibSHA256,
	}

	h.procMu.Lock()
	if h.stopping.Load() {
		h.procMu.Unlock()
		_ = h.terminateProcess(proc, false)
		return nil, executionFailure(localexecution.FailureCanceled, fmt.Errorf("MLX speech host is stopped"))
	}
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
	if err := proc.beginWrite(wire); err != nil {
		if stopErr := h.killProcess(proc); stopErr != nil {
			return nil, stopErr
		}
		if h.stopping.Load() {
			return nil, executionFailure(localexecution.FailureCanceled, fmt.Errorf("MLX speech host is stopped"))
		}
		return nil, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("write MLX request %s: %w", reqID, err))
	}
	defer proc.endRoundTrip()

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
			stopErr := h.killProcess(proc)
			if stopErr != nil {
				return nil, stopErr
			}
			if ctx.Err() != nil {
				return nil, &localexecution.ExecutionError{
					Kind:                 mlxContextFailureKind(ctx.Err()),
					Err:                  ctx.Err(),
					ProcessExitConfirmed: true,
				}
			}
			if h.stopping.Load() {
				return nil, &localexecution.ExecutionError{
					Kind:                 localexecution.FailureCanceled,
					Err:                  fmt.Errorf("MLX speech host stopped during request"),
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
		// terminateProcess always closes proc.stdoutCloser so the reader
		// goroutine unblocks immediately even when a stuck child is detached.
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
	proc.termOnce.Do(func() {
		defer func() {
			if proc.stdoutCloser != nil {
				_ = proc.stdoutCloser.Close()
			}
		}()
		sentShutdown := proc.closeStdin(tryGraceful)
		if sentShutdown && !processExited(proc.exited) {
			_ = waitMLXProcessExit(proc.exited, mlxGracefulShutdownWait)
		}
		if !processExited(proc.exited) {
			h.processKiller(proc)
			if !waitMLXProcessExit(proc.exited, h.terminateTimeout) {
				h.processKiller(proc)
				if !waitMLXProcessExit(proc.exited, h.forceWaitTimeout) && h.retainRetiringProcess(proc) {
					stopErr := fmt.Errorf("MLX runner process is still terminating after forced stop; retry shortly")
					if h.logger != nil {
						h.logger.Warn("MLX runner failed to exit within stop budget; retaining exit handle until exit", "error", stopErr)
					}
					proc.termErr = executionFailure(localexecution.FailureProcessCrash, stopErr)
					return
				}
			}
		}

		treeErr := h.waitProcessTreeExitBounded(proc.lifecycle, h.treeExitTimeout)
		if treeErr != nil {
			// Do NOT release proc.ownerRelease or proc.lifecycle prematurely:
			// retain the retiring process until OS confirms zero active descendants.
			// If the process tree exited right after timeout, retainRetiringProcess
			// returns false and execution falls through to releaseProcessResources.
			if h.retainRetiringProcess(proc) {
				stopErr := fmt.Errorf("confirm MLX runner process-tree exit: %w", treeErr)
				if h.logger != nil {
					h.logger.Warn("MLX runner process-tree exit not confirmed; retaining retiring process until descendants exit", "error", stopErr)
				}
				proc.termErr = executionFailure(localexecution.FailureProcessCrash, stopErr)
				return
			}
		}
		h.releaseProcessResources(proc)
	})
	return proc.termErr
}

func (h *MLXSpeechExecutionHost) waitProcessTreeExitBounded(lifecycle *supervisorProcessLifecycle, budget time.Duration) error {
	if budget <= 0 {
		budget = mlxProcessTreeExitMax
	}
	deadline := time.Now().Add(budget)
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()

	killSent := false
	for {
		exited, err := h.checkLifecycleExited(lifecycle)
		if err == nil && exited {
			return nil
		}
		if !killSent {
			killSent = h.signalLifecycle(lifecycle, syscall.SIGKILL) == nil
		}
		if time.Now().After(deadline) {
			_ = h.signalLifecycle(lifecycle, syscall.SIGKILL)
			return fmt.Errorf("timed out waiting for MLX runner process tree to exit")
		}
		<-ticker.C
	}
}

func (h *MLXSpeechExecutionHost) allocateStagingWAVPath() (string, error) {
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return "", fmt.Errorf("allocate MLX staging token: %w", err)
	}
	return filepath.Join(h.workRoot, "mlx-voxcpm-"+hex.EncodeToString(token[:])+".wav"), nil
}

func canonicalNonSymlinkDirectory(rawPath, label string) (string, error) {
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" || !filepath.IsAbs(trimmed) || strings.ContainsRune(trimmed, 0) {
		return "", fmt.Errorf("%s must be a canonical absolute directory", label)
	}
	cleaned := filepath.Clean(trimmed)
	info, err := os.Lstat(cleaned)
	if err != nil {
		return "", fmt.Errorf("inspect %s: %w", label, err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("%s must be a non-symlink directory", label)
	}
	resolved, err := filepath.EvalSymlinks(cleaned)
	if err != nil {
		return "", fmt.Errorf("resolve %s realpath: %w", label, err)
	}
	return filepath.Clean(resolved), nil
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
	if len(req.ModelBindings) > 0 {
		main := req.ModelBindings[0]
		if main.BundleDir != req.BundleDir || main.VerifiedContentID != req.VerifiedContentID {
			return executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("MLX load does not name the captured model"))
		}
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
