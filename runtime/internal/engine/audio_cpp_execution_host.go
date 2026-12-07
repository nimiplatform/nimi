package engine

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

type audioCppCLIProcessResult struct {
	result localexecution.MusicResult
	err    error
}

type audioCppCLIRunner func(context.Context, *capabilitydriver.MusicInvocationPlan) (localexecution.MusicResult, error)

type audioCppMusicRequest struct {
	ctx     context.Context
	plan    *capabilitydriver.MusicInvocationPlan
	onStart localexecution.MusicExecutionStartFunc
	done    chan audioCppCLIProcessResult
}

// @nimi-authority: definition.nimi.platform.core-protocol.execution-host
// MusicExecutionHost owns one FIFO and executes captured audio.cpp or native
// supervised ONNX Runtime music Jobs sequentially with private worker residency.
type MusicExecutionHost struct {
	residentModelAssets

	logger *slog.Logger
	proofs          *verifiedFileProofCache
	mediaCodecCache *mediaCodecHotCache
	runCLI          audioCppCLIRunner

	// Optional test overrides for spawning/stopping the ort-worker binary.
	// Production leaves these zero so the current nimi executable and bounded
	// process-tree exit confirmation are used directly.
	ortExecutablePath string
	ortExtraArgs      []string
	ortExtraEnv       []string
	ortWaitTree       func(context.Context, *supervisorProcessLifecycle) error

	ortLeaseMu     sync.Mutex
	ortClient      *ortworker.Client
	ortLibraryPath string
	ortArchiveSHA  string
	ortPoisoned    error
	stopErr        error

	mu           sync.Mutex
	queue        []*audioCppMusicRequest
	active       *audioCppMusicRequest
	cancelActive context.CancelFunc
	stopping     bool
	wake         chan struct{}
	stop         chan struct{}
	stopped      chan struct{}
	stopOnce     sync.Once
}

var _ localexecution.MusicExecutionHost = (*MusicExecutionHost)(nil)
var _ localexecution.ModelAssetHostRetirer = (*MusicExecutionHost)(nil)
var _ managedResidentHost = (*MusicExecutionHost)(nil)

func NewMusicExecutionHost(logger *slog.Logger) *MusicExecutionHost {
	if logger == nil {
		logger = slog.Default()
	}
	host := &MusicExecutionHost{
		logger:  logger,
		wake:    make(chan struct{}, 1),
		stop:    make(chan struct{}),
		stopped: make(chan struct{}),
	}
	host.runCLI = host.runLocalMusicPlan
	go host.run()
	return host
}

func newMusicExecutionHostWithRunner(logger *slog.Logger, runner audioCppCLIRunner) *MusicExecutionHost {
	if logger == nil {
		logger = slog.Default()
	}
	host := &MusicExecutionHost{logger: logger, runCLI: runner, wake: make(chan struct{}, 1), stop: make(chan struct{}), stopped: make(chan struct{})}
	go host.run()
	return host
}

// SetModelProofManager binds this Host to the Manager's shared verified-file proof cache.
func (h *MusicExecutionHost) SetModelProofManager(manager *Manager) {
	if h != nil {
		h.proofs = manager.fileProofCache()
		h.mediaCodecCache = manager.mediaCodecHotCache()
	}
}

func (h *MusicExecutionHost) runLocalMusicPlan(ctx context.Context, plan *capabilitydriver.MusicInvocationPlan) (localexecution.MusicResult, error) {
	if plan.ONNXRuntimeTranscription() != nil {
		return h.runNativeBasicPitchProcess(ctx, plan)
	}
	return runAudioCppCLIProcessWithProofs(ctx, plan, h.proofs)
}

func (h *MusicExecutionHost) closeORTWorkerWithError() error {
	if h.ortClient == nil {
		return h.ortPoisoned
	}
	err := h.ortClient.Close()
	if err != nil {
		if h.ortPoisoned == nil {
			h.ortPoisoned = err
		}
		return h.ortPoisoned
	}
	h.ortClient = nil
	h.ortPoisoned = nil
	h.ortLibraryPath = ""
	h.ortArchiveSHA = ""
	return nil
}

func (h *MusicExecutionHost) clearResidentModelAssets() {
	h.residentModelAssets.mu.Lock()
	h.residentModelAssets.ids = nil
	if h.residentModelAssets.idleTimer != nil {
		h.residentModelAssets.idleTimer.Stop()
		h.residentModelAssets.idleTimer = nil
	}
	h.residentModelAssets.mu.Unlock()
}

func (h *MusicExecutionHost) RetireModelAsset(id string) (bool, error) {
	return h.releaseResident(id, time.Time{})
}

func (h *MusicExecutionHost) releaseResident(id string, idleBefore time.Time) (bool, error) {
	if idleBefore.IsZero() && h != nil {
		h.proofs.invalidateAsset(id)
	}
	if h == nil || (idleBefore.IsZero() && !h.residentModelAssets.uses(id)) {
		return true, nil
	}
	h.mu.Lock()
	busy := h.active != nil || (!idleBefore.IsZero() && len(h.queue) > 0)
	h.mu.Unlock()
	if busy {
		return false, nil
	}
	if !h.ortLeaseMu.TryLock() {
		return false, nil
	}
	defer h.ortLeaseMu.Unlock()
	h.mu.Lock()
	busy = h.active != nil || (!idleBefore.IsZero() && len(h.queue) > 0)
	h.mu.Unlock()
	if busy {
		return false, nil
	}
	return h.residentModelAssets.retire(id, idleBefore, h.closeORTWorkerWithError)
}

func (h *MusicExecutionHost) ExecuteMusic(ctx context.Context, plan *capabilitydriver.MusicInvocationPlan, onStart localexecution.MusicExecutionStartFunc) (localexecution.MusicResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if h == nil || h.runCLI == nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("audio.cpp execution host is unavailable"))
	}
	if err := validateLocalMusicPlan(plan); err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, err)
	}
	request := &audioCppMusicRequest{ctx: ctx, plan: plan, onStart: onStart, done: make(chan audioCppCLIProcessResult, 1)}
	if !h.enqueue(request) {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureCanceled, fmt.Errorf("audio.cpp execution host is stopping"))
	}
	select {
	case outcome := <-request.done:
		return outcome.result, outcome.err
	case <-ctx.Done():
		if h.removeQueued(request) {
			return localexecution.MusicResult{}, musicContextFailure(ctx.Err())
		}
		outcome := <-request.done
		return outcome.result, outcome.err
	case <-h.stop:
		outcome := <-request.done
		return outcome.result, outcome.err
	}
}

func (h *MusicExecutionHost) Stop() error {
	if h == nil {
		return nil
	}
	h.stopOnce.Do(func() {
		h.mu.Lock()
		h.stopping = true
		queued := append([]*audioCppMusicRequest(nil), h.queue...)
		h.queue = nil
		close(h.stop)
		cancelActive := h.cancelActive
		h.mu.Unlock()
		for _, request := range queued {
			h.deliver(request, audioCppCLIProcessResult{err: executionFailure(localexecution.FailureCanceled, fmt.Errorf("audio.cpp execution host stopped"))})
		}
		if cancelActive != nil {
			cancelActive()
		}
		select {
		case h.wake <- struct{}{}:
		default:
		}
	})
	<-h.stopped
	return h.stopErr
}

func (h *MusicExecutionHost) enqueue(request *audioCppMusicRequest) bool {
	h.mu.Lock()
	if h.stopping {
		h.mu.Unlock()
		return false
	}
	h.queue = append(h.queue, request)
	h.mu.Unlock()
	select {
	case h.wake <- struct{}{}:
	default:
	}
	return true
}
func (h *MusicExecutionHost) removeQueued(request *audioCppMusicRequest) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for index, queued := range h.queue {
		if queued == request {
			copy(h.queue[index:], h.queue[index+1:])
			h.queue[len(h.queue)-1] = nil
			h.queue = h.queue[:len(h.queue)-1]
			return true
		}
	}
	return false
}
func (h *MusicExecutionHost) dequeue() *audioCppMusicRequest {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.queue) == 0 {
		return nil
	}
	request := h.queue[0]
	copy(h.queue, h.queue[1:])
	h.queue[len(h.queue)-1] = nil
	h.queue = h.queue[:len(h.queue)-1]
	h.active = request
	return request
}
func (h *MusicExecutionHost) clearActive(request *audioCppMusicRequest) {
	h.mu.Lock()
	if h.active == request {
		h.active = nil
		h.cancelActive = nil
	}
	h.mu.Unlock()
}
func (h *MusicExecutionHost) deliver(request *audioCppMusicRequest, outcome audioCppCLIProcessResult) {
	select {
	case request.done <- outcome:
	default:
	}
}

func (h *MusicExecutionHost) run() {
	defer func() {
		h.ortLeaseMu.Lock()
		h.stopErr = h.closeORTWorkerWithError()
		h.ortLeaseMu.Unlock()
		close(h.stopped)
	}()
	for {
		request := h.dequeue()
		if request == nil {
			select {
			case <-h.stop:
				return
			case <-h.wake:
				continue
			}
		}
		if request.ctx.Err() != nil {
			h.clearActive(request)
			h.deliver(request, audioCppCLIProcessResult{err: musicContextFailure(request.ctx.Err())})
			continue
		}
		executionCtx, cancelExecution := context.WithCancel(request.ctx)
		h.mu.Lock()
		h.cancelActive = cancelExecution
		h.mu.Unlock()
		if request.onStart != nil {
			if err := request.onStart(); err != nil {
				cancelExecution()
				h.clearActive(request)
				h.deliver(request, audioCppCLIProcessResult{err: err})
				continue
			}
		}
		h.ortLeaseMu.Lock()
		result, err := h.runCLI(executionCtx, request.plan)
		cancelExecution()
		h.clearActive(request)
		h.ortLeaseMu.Unlock()
		h.residentModelAssets.notifyIdle()
		h.deliver(request, audioCppCLIProcessResult{result: result, err: err})
	}
}

func runAudioCppCLIProcess(ctx context.Context, plan *capabilitydriver.MusicInvocationPlan) (localexecution.MusicResult, error) {
	return runAudioCppCLIProcessWithProofs(ctx, plan, nil)
}

func runAudioCppCLIProcessWithProofs(ctx context.Context, plan *capabilitydriver.MusicInvocationPlan, proofs *verifiedFileProofCache) (localexecution.MusicResult, error) {
	if err := validateAudioCppMusicPlan(plan); err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, err)
	}
	// Reject the complete output set before cleanup can acquire any of its paths.
	// A repeated dispatch must never remove an earlier score or audio result.
	for _, path := range plan.StagingOutputPaths() {
		if path == "" {
			continue
		}
		if _, err := os.Stat(path); err == nil {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("audio.cpp music output already exists"))
		} else if !os.IsNotExist(err) {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("stat audio.cpp music output: %w", err))
		}
	}
	args, err := audioCppCLIArgs(plan)
	if err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, err)
	}
	createdInputs := []string{}
	defer func() {
		for _, path := range createdInputs {
			_ = os.Remove(path)
		}
	}()
	requestPath, requestData := plan.RequestJSON()
	scorePath, scoreData := plan.ScoreInput()
	for _, input := range []struct {
		path string
		data []byte
	}{{requestPath, requestData}, {scorePath, scoreData}} {
		if input.path == "" && len(input.data) == 0 {
			continue
		}
		if filepath.Dir(input.path) != plan.StagingDirectory() || len(input.data) == 0 || len(input.data) > 1<<20 {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("music input materialization is invalid"))
		}
		if err := ctx.Err(); err != nil {
			return localexecution.MusicResult{}, musicContextFailure(err)
		}
		file, err := os.OpenFile(input.path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("create private music input: %w", err))
		}
		createdInputs = append(createdInputs, input.path)
		written, writeErr := file.Write(input.data)
		closeErr := file.Close()
		if writeErr == nil && written != len(input.data) {
			writeErr = io.ErrShortWrite
		}
		if writeErr == nil {
			writeErr = closeErr
		}
		if writeErr != nil {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("write private music input: %w", writeErr))
		}
	}
	if plan.IsTranscription() {
		facts, err := audiomedia.InspectCanonical(ctx, plan.TranscriptionSourcePath())
		info, request := plan.TranscriptionSourceInfo(), plan.TranscriptionRequest()
		rangeValue := capabilitydriver.MusicTranscribeSourceInput(request).GetAttributes().GetAudioRange()
		if err != nil || facts.SampleRateHz != info.GetSampleRateHz() || uint32(facts.Channels) != info.GetChannels() || facts.FrameCount != rangeValue.GetEndFrame()-rangeValue.GetStartFrame() {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("music transcription canonical source does not match the captured range"))
		}
	}
	observer := plan.NewOutputObserver()
	usesCUDA := strings.Contains(strings.ToLower(strings.TrimSpace(plan.AudioCppPackageID())), "cuda")
	nativeCPU := plan.AudioCppPackageID() == capabilitydriver.AudioCppMacOSPackageID && plan.IsVoiceConvert() && plan.DriverIdentity().DriverID == capabilitydriver.VeVo2DriverID
	outcome, err := runAudioCppProcess(ctx, audioCppProcessSpec{executablePath: plan.AudioCppExecutablePath(), workingDir: plan.AudioCppRoot(), cuda13Root: plan.CUDA13Root(), nativeCPU: nativeCPU, noCUDA: !usesCUDA, args: args, stagingOutputPath: plan.PrimaryStagingOutputPath(), modelBindings: []capabilitydriver.InvocationExactBinding{plan.ModelBinding()}, fileProofs: proofs, outputObserver: observer})
	if err != nil {
		cleanupAudioCppStaging(plan.StagingOutputPaths()...)
		return localexecution.MusicResult{}, err
	}
	if plan.IsTranscription() {
		paths := plan.StagingOutputPaths()
		score, err := readAudioCppBoundedFile(paths[0], 1<<20)
		if err != nil {
			cleanupAudioCppStaging(paths...)
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureInference, err)
		}
		events, err := readAudioCppBoundedFile(paths[1], 33<<20)
		if err != nil {
			cleanupAudioCppStaging(paths...)
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureInference, err)
		}
		normalized, err := plan.NormalizeTranscription(score, events)
		if err != nil {
			cleanupAudioCppStaging(paths...)
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureInference, err)
		}
		return localexecution.MusicResult{Transcription: normalized, ComputeMS: outcome.computeMS}, nil
	}
	facts := capabilitydriver.MusicInferenceFacts{Termination: capabilitydriver.MusicTerminationUnknown}
	if observer != nil {
		facts, err = observer.Facts()
		if err != nil {
			cleanupAudioCppStaging(plan.StagingWAVPath(), plan.StagingScorePath())
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureInference, err)
		}
	}
	return localexecution.MusicResult{StagingWAVPath: plan.StagingWAVPath(), StagingScorePath: plan.StagingScorePath(), InferenceFacts: facts, SizeBytes: outcome.sizeBytes, ComputeMS: outcome.computeMS}, nil
}

func audioCppCLIArgs(plan *capabilitydriver.MusicInvocationPlan) ([]string, error) {
	if plan == nil || len(plan.CLIArgs()) == 0 {
		return nil, fmt.Errorf("audio.cpp Music Driver did not supply an invocation")
	}
	return plan.CLIArgs(), nil
}

// @nimi-authority: rule.nimi.runtime.local-compute.vevo2-macos-cpu
func validateAudioCppMusicPlan(plan *capabilitydriver.MusicInvocationPlan) error {
	if plan == nil || plan.ProcessKey() == "" || len(plan.CLIArgs()) == 0 || plan.AudioCppSelectedSourceRecordID() == "" || !filepath.IsAbs(plan.AudioCppRoot()) || !filepath.IsAbs(plan.AudioCppExecutablePath()) || !filepath.IsAbs(plan.ModelRoot()) || !filepath.IsAbs(plan.PrimaryStagingOutputPath()) {
		return fmt.Errorf("audio.cpp Music invocation plan is incomplete")
	}
	if plan.AudioCppPackageID() == capabilitydriver.AudioCppMacOSPackageID && plan.IsVoiceConvert() && plan.DriverIdentity().DriverID == capabilitydriver.VeVo2DriverID {
		if currentGOOS() != "darwin" || currentGOARCH() != "arm64" || plan.RecipeID() != capabilitydriver.VeVo2RecipeID || plan.CUDA13DependencyID() != "" || plan.CUDA13SelectedSourceRecordID() != "" || plan.CUDA13Root() != "" || filepath.Base(plan.AudioCppExecutablePath()) != "audiocpp_cli" || !audioCppArgsContainPair(plan.CLIArgs(), "--backend", "cpu") {
			return fmt.Errorf("Mac VeVo2 CPU invocation capture is invalid")
		}
		return nil
	}
	if _, _, err := validateAudioCppSpeechPackage(
		plan.AudioCppPackageID(),
		plan.AudioCppSelectedSourceRecordID(),
		plan.AudioCppRoot(),
		plan.AudioCppExecutablePath(),
		plan.CUDA13DependencyID(),
		plan.CUDA13SelectedSourceRecordID(),
		plan.CUDA13Root(),
	); err != nil {
		return err
	}
	return nil
}

func readAudioCppBoundedFile(path string, limit int64) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() < 1 || info.Size() > limit {
		return nil, fmt.Errorf("audio.cpp music output is missing, irregular or outside its byte bound")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("open audio.cpp music output: %w", err)
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, fmt.Errorf("read audio.cpp music output: %w", err)
	}
	if len(data) == 0 || int64(len(data)) != info.Size() || int64(len(data)) > limit {
		return nil, fmt.Errorf("audio.cpp music output changed while reading")
	}
	return data, nil
}

func musicContextFailure(err error) error { return audioCppContextFailure(err) }
