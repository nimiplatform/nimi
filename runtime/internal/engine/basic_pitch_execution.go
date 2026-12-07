package engine

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

func validateLocalMusicPlan(plan *capabilitydriver.MusicInvocationPlan) error {
	if plan == nil {
		return fmt.Errorf("music invocation is missing")
	}
	if o := plan.ONNXRuntimeTranscription(); o != nil {
		if !plan.IsTranscription() || plan.RecipeID() != capabilitydriver.BasicPitchRecipeID ||
			o.PackageVersion != ONNXRuntimePackageVersion || o.APIVersion != ONNXRuntimeAPIVersion ||
			o.ConsumerID != ONNXRuntimeCPUConsumerID || o.SelectedSourceRecordID == "" ||
			!filepath.IsAbs(o.PackageRoot) || !filepath.IsAbs(o.LibraryPath) || !filepath.IsAbs(o.ModelPath) ||
			len(o.ArchiveSHA256) != 64 || len(o.LibrarySHA256) != 64 ||
			capabilitydriver.ValidateMediaCodecInvocationPlan(o.MediaCodec) != nil ||
			plan.ProcessKey() == "" || !filepath.IsAbs(plan.TranscriptionSourcePath()) {
			return fmt.Errorf("native ONNX Runtime music capture is incomplete")
		}
		return nil
	}
	return validateAudioCppMusicPlan(plan)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.basic-pitch-onnx-note-events
func (h *MusicExecutionHost) runNativeBasicPitchProcess(ctx context.Context, plan *capabilitydriver.MusicInvocationPlan) (localexecution.MusicResult, error) {
	if h.ortPoisoned != nil {
		if err := h.closeORTWorkerWithError(); err != nil {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("previous ORT worker termination unconfirmed: %w", err))
		}
	}
	if err := validateLocalMusicPlan(plan); err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, err)
	}
	o := plan.ONNXRuntimeTranscription()
	platform := currentGOOS() + "/" + currentGOARCH()
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureLoad, err)
	}
	verifiedLibPath := filepath.Join(o.PackageRoot, identity.LibraryName)
	if installed := ortworker.BundledORTLibraryPath(); installed != "" && installed != verifiedLibPath {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured ORT root differs from installed supply"))
	}
	libraryInfo, err := os.Lstat(verifiedLibPath)
	if err != nil || !libraryInfo.Mode().IsRegular() {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("verify captured ONNX Runtime package: missing regular library"))
	}
	if !sameManagedPath(verifiedLibPath, o.LibraryPath) ||
		!strings.EqualFold(identity.ArchiveSHA256, o.ArchiveSHA256) ||
		!strings.EqualFold(identity.ExpectedFileSHA256[identity.LibraryName], o.LibrarySHA256) {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured ONNX Runtime package identity changed"))
	}
	if err := validateInvocationModelContentWithProofs(ctx, h.proofs, []capabilitydriver.InvocationExactBinding{plan.ModelBinding()}); err != nil {
		if ctx.Err() != nil {
			return localexecution.MusicResult{}, musicContextFailure(ctx.Err())
		}
		return localexecution.MusicResult{}, err
	}
	facts, err := audiomedia.InspectCanonical(ctx, plan.TranscriptionSourcePath())
	info, r := plan.TranscriptionSourceInfo(), capabilitydriver.MusicTranscribeSourceInput(plan.TranscriptionRequest()).GetAttributes().GetAudioRange()
	if err != nil || facts.SampleRateHz != info.GetSampleRateHz() || uint32(facts.Channels) != info.GetChannels() || facts.FrameCount != r.GetEndFrame()-r.GetStartFrame() {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("Basic Pitch canonical source differs from the captured range"))
	}

	var codecProcessor *audiomedia.Processor
	if facts.SampleRateHz != basicPitchSampleRate {
		codecProcessor, err = verifyCapturedMediaCodecProcessor(ctx, o.MediaCodec, h.mediaCodecCache)
		if err != nil {
			if ctx.Err() != nil {
				return localexecution.MusicResult{}, musicContextFailure(ctx.Err())
			}
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("verify captured media codec: %w", err))
		}
	}
	samples, err := basicPitchSamplesFromCanonical(ctx, plan.TranscriptionSourcePath(), facts, codecProcessor)
	if err != nil {
		if ctx.Err() != nil {
			return localexecution.MusicResult{}, musicContextFailure(ctx.Err())
		}
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureInference, err)
	}

	h.residentModelAssets.capture([]capabilitydriver.InvocationExactBinding{plan.ModelBinding()})
	client, err := h.ensureORTWorker(ctx, o)
	if err != nil {
		var we *ortworker.WorkerError
		isWE := errors.As(err, &we) && we != nil
		if isWE && we.Code == ortworker.ErrCodeTerminationUnconfirmed {
			if h.ortPoisoned == nil {
				h.ortPoisoned = err
			}
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureProcessCrash, err)
		}
		if h.ortPoisoned != nil {
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureProcessCrash, err)
		}
		if h.ortClient == nil {
			h.clearResidentModelAssets()
		}
		if ctx.Err() != nil && isWE && we.Code == ortworker.ErrCodeCanceled {
			return localexecution.MusicResult{}, ortContextFailure(ctx.Err())
		}
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureLoad, err)
	}

	started := time.Now()
	aitelemetry.Begin(ctx)
	native, err := inferBasicPitchWithClient(ctx, client, o.ModelPath, samples)
	computeMS := time.Since(started).Milliseconds()
	if err != nil {
		var we *ortworker.WorkerError
		isWE := errors.As(err, &we) && we != nil
		if isWE && we.Code == ortworker.ErrCodeTerminationUnconfirmed {
			if h.ortPoisoned == nil {
				h.ortPoisoned = err
			}
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureProcessCrash, err)
		}
		if client.Poisoned() {
			if closeErr := h.closeORTWorkerWithError(); closeErr != nil {
				return localexecution.MusicResult{}, executionFailure(localexecution.FailureProcessCrash, closeErr)
			}
			h.clearResidentModelAssets()
		}
		if ctx.Err() != nil {
			if isWE && we.Code == ortworker.ErrCodeCanceled {
				return localexecution.MusicResult{}, ortContextFailure(ctx.Err())
			}
			return localexecution.MusicResult{}, executionFailure(localexecution.FailureProcessCrash, err)
		}
		return localexecution.MusicResult{}, classifyORTExecutionError(err)
	}
	if err := ctx.Err(); err != nil {
		return localexecution.MusicResult{}, musicContextFailure(err)
	}

	output, err := plan.NormalizeTranscription(nil, native)
	if err != nil {
		return localexecution.MusicResult{}, executionFailure(localexecution.FailureInference, err)
	}
	return localexecution.MusicResult{Transcription: output, ComputeMS: computeMS}, nil
}

func (h *MusicExecutionHost) ensureORTWorker(ctx context.Context, o *capabilitydriver.ONNXRuntimeInvocationPlan) (*ortworker.Client, error) {
	if h.ortPoisoned != nil {
		if err := h.closeORTWorkerWithError(); err != nil {
			return nil, fmt.Errorf("previous ORT worker termination unconfirmed: %w", err)
		}
	}
	if h.ortClient != nil && !h.ortClient.Poisoned() &&
		sameManagedPath(h.ortLibraryPath, o.LibraryPath) &&
		strings.EqualFold(h.ortArchiveSHA, o.ArchiveSHA256) {
		return h.ortClient, nil
	}
	if err := h.closeORTWorkerWithError(); err != nil {
		return nil, fmt.Errorf("close previous ort-worker: %w", err)
	}

	execPath := strings.TrimSpace(h.ortExecutablePath)
	if execPath == "" {
		var err error
		execPath, err = os.Executable()
		if err != nil {
			return nil, fmt.Errorf("resolve nimi executable for ort-worker: %w", err)
		}
	}

	env := append(os.Environ(), h.ortExtraEnv...)
	client, err := startManagedORTWorker(ctx, execPath, h.ortExtraArgs, env, o, h.ortWaitTree)
	if err != nil {
		if client != nil {
			h.ortClient, h.ortPoisoned = client, err
		}
		return nil, fmt.Errorf("start supervised ort-worker: %w", err)
	}
	h.ortClient = client
	h.ortLibraryPath = o.LibraryPath
	h.ortArchiveSHA = o.ArchiveSHA256
	return client, nil
}

func startManagedORTWorker(ctx context.Context, execPath string, args, env []string, o *capabilitydriver.ONNXRuntimeInvocationPlan, waitTreeImpl func(context.Context, *supervisorProcessLifecycle) error) (*ortworker.Client, error) {
	var ownerReader *os.File
	var ownerRelease *supervisorOwnerRelease

	if waitTreeImpl == nil {
		waitTreeImpl = waitORTProcessTreeExitBounded
	}

	return ortworker.StartClient(ctx, ortworker.ClientConfig{
		ExecutablePath:        execPath,
		ExtraArgsPrefix:       args,
		LibraryPath:           o.LibraryPath,
		ExpectedLibrarySHA256: o.LibrarySHA256,
		ExpectedArchiveSHA256: o.ArchiveSHA256,
		WorkingDir:            o.PackageRoot,
		Env:                   env,
		ConfigureCommand: func(cmd *exec.Cmd) error {
			setSupervisorProcessGroup(cmd)
			var guardErr error
			ownerReader, ownerRelease, guardErr = guardStdioWorkerOwner(cmd, audioCppProcessForceWait)
			return guardErr
		},
		AfterStart: func() {
			if ownerReader != nil {
				_ = ownerReader.Close()
				ownerReader = nil
			}
		},
		BindLifecycle: func(cmd *exec.Cmd) (func() error, func(context.Context) error, error) {
			lifecycle, bindErr := bindSupervisorProcessLifecycle(cmd)
			if bindErr != nil {
				return nil, nil, bindErr
			}
			terminate := func() error {
				return signalSupervisorProcessLifecycle(lifecycle, syscall.SIGKILL)
			}
			waitTree := func(waitCtx context.Context) error {
				return waitTreeImpl(waitCtx, lifecycle)
			}
			return terminate, waitTree, nil
		},
		ReleaseOwnerGuard: func() {
			if ownerReader != nil {
				_ = ownerReader.Close()
				ownerReader = nil
			}
			ownerRelease.release()
		},
	})
}

// waitORTProcessTreeExitBounded waits for the captured ORT worker process tree
// to exit within ctx's deadline, sending SIGKILL and returning an error if the
// deadline expires before exit is confirmed.
func waitORTProcessTreeExitBounded(ctx context.Context, lifecycle *supervisorProcessLifecycle) error {
	if ctx == nil {
		ctx = context.Background()
	}
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	killSent := false
	for {
		exited, err := supervisorProcessLifecycleExited(lifecycle)
		if err == nil && exited {
			return releaseSupervisorProcessLifecycle(lifecycle)
		}
		if !killSent {
			killSent = signalSupervisorProcessLifecycle(lifecycle, syscall.SIGKILL) == nil
		}
		select {
		case <-ctx.Done():
			exited, checkErr := supervisorProcessLifecycleExited(lifecycle)
			if checkErr == nil && exited {
				return releaseSupervisorProcessLifecycle(lifecycle)
			}
			_ = signalSupervisorProcessLifecycle(lifecycle, syscall.SIGKILL)
			return fmt.Errorf("ort worker process tree exit timed out: %w", ctx.Err())
		case <-ticker.C:
		}
	}
}

func ortContextFailure(err error) error {
	kind := localexecution.FailureCanceled
	if errors.Is(err, context.DeadlineExceeded) {
		kind = localexecution.FailureTimeout
	}
	return &localexecution.ExecutionError{
		Kind:                 kind,
		Err:                  err,
		ProcessExitConfirmed: true,
	}
}

func classifyORTExecutionError(err error) error {
	var we *ortworker.WorkerError
	if errors.As(err, &we) && we != nil {
		switch we.Code {
		case ortworker.ErrCodeTerminationUnconfirmed:
			return executionFailure(localexecution.FailureProcessCrash, err)
		case ortworker.ErrCodeCanceled:
			return executionFailure(localexecution.FailureCanceled, err)
		case ortworker.ErrCodeLibraryLoad, ortworker.ErrCodeModelLoad:
			return executionFailure(localexecution.FailureLoad, err)
		default:
			return executionFailure(localexecution.FailureInference, err)
		}
	}
	return executionFailure(localexecution.FailureInference, err)
}
