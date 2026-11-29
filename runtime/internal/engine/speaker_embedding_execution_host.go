package engine

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/sherpaworker"
)

// @nimi-authority: rule.nimi.runtime.speaker-representation.sherpa-speaker-encoder
type SpeakerEmbeddingExecutionHost struct {
	residentModelAssets
	manager  *Manager
	worker   *sherpaworker.Client
	lease    speechExecutionLease
	poisoned error
}

// NewSpeakerEmbeddingExecutionHost creates the Runtime-native Sherpa-ONNX
// speaker embedding execution host backed by the supervised stdio worker and
// Job-captured media-codec audio preparation.
func NewSpeakerEmbeddingExecutionHost(manager *Manager) *SpeakerEmbeddingExecutionHost {
	if manager == nil {
		return nil
	}
	return &SpeakerEmbeddingExecutionHost{
		manager: manager,
		worker:  sherpaworker.NewClient(sherpaworker.ClientConfig{}),
	}
}

// SetWorkerClient overrides the supervised Sherpa worker client (primarily for testing).
func (host *SpeakerEmbeddingExecutionHost) SetWorkerClient(client *sherpaworker.Client) {
	if host != nil && client != nil {
		host.worker = client
	}
}

func (host *SpeakerEmbeddingExecutionHost) ExecuteSpeakerEmbedding(ctx context.Context, plan *capabilitydriver.SpeakerEmbeddingInvocationPlan, onStart func() error) (*runtimev1.AudioSpeakerEmbedResult, error) {
	if host == nil || host.worker == nil || plan == nil || plan.Request == nil || len(plan.AudioBytes) == 0 {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("speaker encoder Host or captured plan is unavailable"))
	}
	release, err := host.lease.acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { release(); host.residentModelAssets.notifyIdle() }()
	if host.poisoned != nil {
		return nil, executionFailure(localexecution.FailureProcessCrash, host.poisoned)
	}
	if err := ctx.Err(); err != nil {
		return nil, executionFailure(localexecution.FailureCanceled, err)
	}
	if plan.Dimension < 1 || plan.Dimension > sherpaworker.MaxEmbeddingDimension {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("speaker embedding dimension was not captured"))
	}
	if onStart != nil {
		if err := onStart(); err != nil {
			return nil, err
		}
	}
	if _, err := sealInvocationModelContentContext(ctx, []capabilitydriver.InvocationExactBinding{plan.Binding}); err != nil {
		return nil, err
	}
	if err := verifyCapturedSherpaPackage(plan.PackageRoot, plan.PackageVersion, plan.ArchiveSHA256, plan.PackageDigest); err != nil {
		return nil, executionFailure(localexecution.FailureLoad, err)
	}
	codecProcessor, err := verifyCapturedMediaCodecProcessor(ctx, plan.MediaCodec)
	if err != nil {
		if ctx.Err() != nil {
			return nil, executionFailure(localexecution.FailureCanceled, ctx.Err())
		}
		return nil, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("verify captured media codec: %w", err))
	}
	host.residentModelAssets.capture([]capabilitydriver.InvocationExactBinding{plan.Binding})

	host.manager.mu.RLock()
	root := host.manager.runtimeWorkRoot
	host.manager.mu.RUnlock()
	if root == "" || !filepath.IsAbs(root) {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("Runtime speaker work root is unavailable"))
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("create speaker work root: %w", err))
	}
	work, err := os.MkdirTemp(root, "speaker-work-")
	if err != nil {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("create speaker work directory: %w", err))
	}
	defer func() { _ = os.RemoveAll(work) }()

	inputPath := filepath.Join(work, "audio.input")
	if err := os.WriteFile(inputPath, plan.AudioBytes, 0o600); err != nil {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("stage speaker audio input: %w", err))
	}
	prepared, err := codecProcessor.PrepareSpeechMonoPCM(ctx, audiomedia.SpeechPCMInput{
		Path:         inputPath,
		MIMEType:     plan.MIMEType,
		SampleRateHz: audiomedia.SpeechMonoSampleRateHz,
		MaxSeconds:   sherpaworker.MaxSpeakerEmbedSeconds,
	}, work)
	if err != nil {
		return nil, mapSpeechAudioPrepError(ctx, err)
	}

	aitelemetry.Begin(ctx)
	vector, err := host.worker.Embed(ctx, plan.PackageRoot, sherpaworker.EmbedRequest{
		ModelPath:   plan.Binding.AbsolutePath,
		ExpectedDim: plan.Dimension,
		PCMPath:     prepared.Path,
		RawPCM:      false,
		SampleRate:  sherpaworker.SampleRateHz,
		SampleCount: int(prepared.Facts.FrameCount),
		NumThreads:  1,
	})
	if err != nil {
		if poisonErr := host.worker.Poisoned(); poisonErr != nil {
			host.poisoned = fmt.Errorf("native sherpa speaker worker failed to exit cleanly: %w", poisonErr)
		}
		return nil, mapSherpaWorkerError(ctx, err)
	}
	if len(vector) != plan.Dimension {
		return nil, executionFailure(localexecution.FailureInference, fmt.Errorf("speaker worker returned dimension %d, expected %d", len(vector), plan.Dimension))
	}
	nonzero := false
	for _, value := range vector {
		if math.IsNaN(value) || math.IsInf(value, 0) {
			return nil, executionFailure(localexecution.FailureInference, fmt.Errorf("speaker worker returned a nonfinite representation"))
		}
		if value != 0 {
			nonzero = true
		}
	}
	if !nonzero {
		return nil, executionFailure(localexecution.FailureInference, fmt.Errorf("speaker worker returned a zero representation"))
	}
	return &runtimev1.AudioSpeakerEmbedResult{Vector: &runtimev1.EmbeddingVector{Values: vector}}, nil
}

func (host *SpeakerEmbeddingExecutionHost) stop() error {
	if host == nil || host.worker == nil {
		return nil
	}
	if err := host.worker.Close(); err != nil {
		host.poisoned = fmt.Errorf("stop native sherpa speaker worker before releasing its lease: %w", err)
		return executionFailure(localexecution.FailureProcessCrash, host.poisoned)
	}
	return nil
}

func verifyCapturedSherpaPackage(packageRoot, packageVersion, archiveSHA256, packageDigest string) error {
	identity, err := SherpaPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil {
		return fmt.Errorf("sherpa-onnx native package unsupported on host: %w", err)
	}
	if strings.TrimSpace(packageVersion) != SherpaPackageSelectedSourceVersion {
		return fmt.Errorf("captured sherpa-onnx package version %q does not match admitted %q", packageVersion, SherpaPackageSelectedSourceVersion)
	}
	if !strings.EqualFold(strings.TrimSpace(archiveSHA256), identity.ArchiveSHA256) {
		return fmt.Errorf("captured sherpa-onnx package archive SHA-256 mismatch")
	}
	if !strings.EqualFold(strings.TrimSpace(packageDigest), SherpaPackageCompositeDigest(identity)) {
		return fmt.Errorf("captured sherpa-onnx package composite digest mismatch")
	}
	if err := VerifySherpaONNXPackageRoot(packageRoot); err != nil {
		return fmt.Errorf("verify captured sherpa-onnx package: %w", err)
	}
	return nil
}

func mapSpeechAudioPrepError(ctx context.Context, err error) error {
	if ctx != nil && ctx.Err() != nil {
		return executionFailure(localexecution.FailureCanceled, ctx.Err())
	}
	if errors.Is(err, audiomedia.ErrInvalidAudio) {
		return executionFailure(localexecution.FailureInputInvalid, err)
	}
	if errors.Is(err, audiomedia.ErrCodecUnavailable) {
		return executionFailure(localexecution.FailureLoad, err)
	}
	return executionFailure(localexecution.FailureInference, err)
}

func mapSherpaWorkerError(ctx context.Context, err error) error {
	if sherpaworker.KindOf(err) == sherpaworker.ErrorKindProcessCrash {
		return executionFailure(localexecution.FailureProcessCrash, err)
	}
	if ctx != nil && ctx.Err() != nil {
		return executionFailure(localexecution.FailureCanceled, ctx.Err())
	}
	switch sherpaworker.KindOf(err) {
	case sherpaworker.ErrorKindInputInvalid:
		return executionFailure(localexecution.FailureInputInvalid, err)
	case sherpaworker.ErrorKindUnsupported:
		return executionFailure(localexecution.FailureMediaOptionUnsupported, err)
	case sherpaworker.ErrorKindLoad:
		return executionFailure(localexecution.FailureLoad, err)
	default:
		return executionFailure(localexecution.FailureInference, err)
	}
}
