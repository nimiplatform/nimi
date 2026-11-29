package engine

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/sherpaworker"
	"google.golang.org/protobuf/proto"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.faster-whisper-sherpa-diarization

// SetSherpaDiarization configures the native Sherpa-ONNX worker, Runtime-managed
// media-codec processor, and work directory for two-stage diarized Faster Whisper.
func (host *SpeechExecutionHost) SetSherpaDiarization(audioPrep *audiomedia.Processor, workRoot string, worker *sherpaworker.Client) {
	if host == nil {
		return
	}
	host.audioPrep = audioPrep
	host.workRoot = strings.TrimSpace(workRoot)
	if worker != nil {
		host.sherpaWorker = worker
	} else if host.sherpaWorker == nil {
		host.sherpaWorker = sherpaworker.NewClient(sherpaworker.ClientConfig{})
	}
}

func (host *SpeechExecutionHost) stopResidentProcesses() error {
	var firstErr error
	if host.sherpaWorker != nil {
		if err := host.sherpaWorker.Close(); err != nil {
			firstErr = fmt.Errorf("stop native sherpa diarization worker: %w", err)
		}
	}
	if host.materializer != nil {
		if err := host.materializer.StopSpeechExecutionHost(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (host *SpeechExecutionHost) executeNativeDiarizedFasterWhisper(
	ctx context.Context,
	plan capabilitydriver.SpeechTranscribePlan,
	onStart localexecution.SpeechExecutionStartFunc,
) (localexecution.SpeechTranscriptionResult, error) {
	if host == nil || host.materializer == nil || host.audioPrep == nil || host.sherpaWorker == nil || plan == nil || strings.TrimSpace(plan.ModelAssetID()) == "" || len(plan.ModelFiles()) != 4 || len(plan.AudioBytes()) == 0 {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureLoad, fmt.Errorf("native diarized speech transcription host or captured plan is unavailable"))
	}
	release, err := host.lease.acquire(ctx)
	if err != nil {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureCanceled, err)
	}
	defer func() { release(); host.residentModelAssets.notifyIdle() }()
	if host.poisoned != nil {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureProcessCrash, host.poisoned)
	}
	if err := beginSpeechExecution(ctx, onStart); err != nil {
		return localexecution.SpeechTranscriptionResult{}, err
	}

	whisperSource, sherpaSource, err := extractDiarizedWhisperSources(plan)
	if err != nil {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureLoad, err)
	}

	modelFiles := plan.ModelFiles()
	seals, err := sealInvocationModelContentContext(ctx, modelFiles)
	if err != nil {
		return localexecution.SpeechTranscriptionResult{}, speechContentSealError(ctx, err)
	}
	host.residentModelAssets.capture(modelFiles)

	if err := verifyCapturedSherpaPackage(
		sherpaSource.CanonicalRoot,
		sherpaSource.Version,
		sherpaSource.Hashes["archive_sha256"],
		sherpaSource.Hashes["package_digest"],
	); err != nil {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureLoad, err)
	}

	workRoot := strings.TrimSpace(host.workRoot)
	if workRoot == "" || !filepath.IsAbs(workRoot) {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureLoad, fmt.Errorf("Runtime diarized speech work root is unavailable"))
	}
	if err := os.MkdirAll(workRoot, 0o700); err != nil {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureLoad, fmt.Errorf("create diarized speech work root: %w", err))
	}
	work, err := os.MkdirTemp(workRoot, "diarized-speech-")
	if err != nil {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureLoad, fmt.Errorf("create diarized speech work directory: %w", err))
	}
	defer func() { _ = os.RemoveAll(work) }()

	// Decode captured audio ONCE into canonical 16 kHz mono float32 WAV so both
	// Stage 1 (Sherpa diarization) and Stage 2 (Faster Whisper CPU) share the exact
	// same decoded PCM buffer, sample count, and t=0 time origin.
	inputPath := filepath.Join(work, "audio.input")
	if err := os.WriteFile(inputPath, plan.AudioBytes(), 0o600); err != nil {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureLoad, fmt.Errorf("stage diarized speech audio input: %w", err))
	}
	prepared, err := host.audioPrep.PrepareSpeechMonoPCM(ctx, audiomedia.SpeechPCMInput{
		Path:         inputPath,
		MIMEType:     plan.MIMEType(),
		SampleRateHz: audiomedia.SpeechMonoSampleRateHz,
		MaxSeconds:   sherpaworker.MaxDiarizationSeconds,
	}, work)
	if err != nil {
		return localexecution.SpeechTranscriptionResult{}, mapSpeechAudioPrepError(ctx, err)
	}
	preparedWAVBytes, err := os.ReadFile(prepared.Path)
	if err != nil || len(preparedWAVBytes) == 0 {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureLoad, fmt.Errorf("read prepared 16 kHz speech WAV: %w", err))
	}

	// Stage 1: Native Sherpa-ONNX offline diarization (runs first so short-window
	// explicit speaker_count rejection fails closed before spending Whisper CPU time).
	var protoDiarization *runtimev1.SpeechDiarization
	var diarizationOut sherpaworker.DiarizationOutput
	if plan.Request().GetDiarization() {
		diarizationOut, err = host.sherpaWorker.Diarize(ctx, sherpaSource.CanonicalRoot, sherpaworker.DiarizeRequest{
			SegmenterModelPath: modelFiles[2].AbsolutePath,
			EncoderModelPath:   modelFiles[3].AbsolutePath,
			PCMPath:            prepared.Path,
			RawPCM:             false,
			SampleRate:         sherpaworker.SampleRateHz,
			SampleCount:        int(prepared.Facts.FrameCount),
			SpeakerCount:       int(plan.Request().GetSpeakerCount()),
			NumThreads:         1,
		})
		if err != nil {
			if poisonErr := host.sherpaWorker.Poisoned(); poisonErr != nil {
				host.poisoned = fmt.Errorf("native sherpa diarization worker failed to exit cleanly: %w", poisonErr)
				return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureProcessCrash, host.poisoned)
			}
			if ctx != nil && ctx.Err() != nil {
				return localexecution.SpeechTranscriptionResult{}, host.stopCanceledExecution(ctx.Err(), err)
			}
			return localexecution.SpeechTranscriptionResult{}, mapSherpaWorkerError(ctx, err)
		}
		protoDiarization = speechDiarizationFromWorkerOutput(diarizationOut)
	}

	// Stage 2: Reuse plain Faster Whisper CPU recognition (stt.model + stt.vad only)
	// on the exact same prepared 16 kHz mono WAV bytes.
	whisperCtx := localexecution.WithCapturedSpeechSource(ctx, whisperSource)
	backend, err := host.materializeBackend(
		whisperCtx,
		capabilitydriver.AudioTranscribeContract,
		capabilitydriver.FasterWhisperDriverID,
		plan.ModelAssetID(),
		modelFiles[:2],
		seals[:2],
		"",
		"",
	)
	if err != nil {
		if ctx != nil && ctx.Err() != nil {
			return localexecution.SpeechTranscriptionResult{}, host.stopCanceledExecution(ctx.Err(), err)
		}
		return localexecution.SpeechTranscriptionResult{}, err
	}
	// Restore capture of all 4 bound models (materializeBackend overwrites residentModelAssets with modelFiles[:2]).
	host.residentModelAssets.capture(modelFiles)

	plainReq := proto.Clone(plan.Request()).(*runtimev1.SpeechTranscribeScenarioSpec)
	plainReq.Diarization = nil
	plainReq.SpeakerCount = nil

	aitelemetry.Begin(whisperCtx)
	transcript, usage, err := backend.Transcribe(whisperCtx, plan.ModelAssetID(), plainReq, preparedWAVBytes, "audio/wav", nil)
	if err != nil {
		return localexecution.SpeechTranscriptionResult{}, host.speechHostBackendError(ctx, err)
	}
	if ctx != nil && ctx.Err() != nil {
		return localexecution.SpeechTranscriptionResult{}, host.stopCanceledExecution(ctx.Err(), ctx.Err())
	}

	// Atomic cross-check and join (exact contract parity with faster_whisper_driver.py).
	if plan.Request().GetDiarization() {
		if transcript.GetStatus() == runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_NO_SPEECH && len(diarizationOut.Intervals) > 0 {
			return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureInference, errors.New("no-speech recognition contradicts actual speaker intervals"))
		}
		transcript.Diarization = protoDiarization
	}

	if err := localexecution.ValidateSpeechTranscript(transcript, plan.Request().GetTimestamps()); err != nil {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureInference, err)
	}
	if plan.Request().GetDiarization() != (transcript.GetDiarization() != nil) {
		return localexecution.SpeechTranscriptionResult{}, speechHostError(localexecution.FailureInference, fmt.Errorf("requested diarization result is incomplete or unsolicited"))
	}
	return localexecution.SpeechTranscriptionResult{Transcript: transcript, Usage: usage}, nil
}

func extractDiarizedWhisperSources(plan capabilitydriver.SpeechTranscribePlan) (capabilitydriver.InvocationExactDependencySource, capabilitydriver.InvocationExactDependencySource, error) {
	captured, ok := plan.(interface {
		DependencySources() []capabilitydriver.InvocationExactDependencySource
	})
	if !ok {
		return capabilitydriver.InvocationExactDependencySource{}, capabilitydriver.InvocationExactDependencySource{}, fmt.Errorf("captured diarized speech dependency sources are missing")
	}
	var whisperSource, sherpaSource *capabilitydriver.InvocationExactDependencySource
	var hasMediaCodec bool
	sources := captured.DependencySources()
	for i := range sources {
		source := &sources[i]
		switch {
		case source.DependencyFamily == "python.package-set" && source.ConsumerScope == capabilitydriver.FasterWhisperCPUConsumerID:
			if whisperSource != nil {
				return capabilitydriver.InvocationExactDependencySource{}, capabilitydriver.InvocationExactDependencySource{}, fmt.Errorf("captured Faster Whisper CPU profile is ambiguous")
			}
			whisperSource = source
		case source.DependencyFamily == capabilitydriver.SherpaPackageDependencyFamily && source.DependencyID == capabilitydriver.SherpaPackageDependencyID && source.ConsumerScope == capabilitydriver.SherpaWhisperDiarizationConsumerID:
			if sherpaSource != nil {
				return capabilitydriver.InvocationExactDependencySource{}, capabilitydriver.InvocationExactDependencySource{}, fmt.Errorf("captured Sherpa-ONNX package is ambiguous")
			}
			sherpaSource = source
		case source.DependencyFamily == "native-tool.media-codec" && source.ConsumerScope == "media-codec":
			hasMediaCodec = true
		}
	}
	if whisperSource == nil || sherpaSource == nil || !hasMediaCodec {
		return capabilitydriver.InvocationExactDependencySource{}, capabilitydriver.InvocationExactDependencySource{}, fmt.Errorf("diarized Whisper requires captured Faster Whisper CPU, Sherpa-ONNX native package, and media-codec sources")
	}
	return *whisperSource, *sherpaSource, nil
}

func speechDiarizationFromWorkerOutput(out sherpaworker.DiarizationOutput) *runtimev1.SpeechDiarization {
	status := runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_NO_SPEAKERS
	if out.Status == "diarized" && len(out.Intervals) > 0 {
		status = runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_DIARIZED
	}
	intervals := make([]*runtimev1.SpeechSpeakerInterval, 0, len(out.Intervals))
	for _, iv := range out.Intervals {
		intervals = append(intervals, &runtimev1.SpeechSpeakerInterval{
			SpeakerId:    iv.SpeakerID,
			StartSeconds: iv.StartSeconds,
			EndSeconds:   iv.EndSeconds,
		})
	}
	return &runtimev1.SpeechDiarization{
		Status:          status,
		DurationSeconds: out.DurationSeconds,
		Intervals:       intervals,
	}
}
