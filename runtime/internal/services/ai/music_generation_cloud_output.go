package ai

import (
	"context"
	"errors"
	"fmt"
	"math"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
)

// Only a definitive verdict on the complete owned mix is terminal. Codec or
// storage availability and final journal failures keep their original candidate.
type musicOutputValidationError struct{ cause error }

func (e *musicOutputValidationError) Error() string { return e.cause.Error() }
func (e *musicOutputValidationError) Unwrap() error { return e.cause }
func invalidCloudMusicOutput(err error) error {
	if _, ok := aidiagnostic.FromError(err); ok {
		return &musicOutputValidationError{cause: err}
	}
	return &musicOutputValidationError{cause: aidiagnostic.Wrap(
		codes.Internal,
		runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.WireDecode, Field: "audio"},
		"provider music output is invalid",
		err,
	)}
}
func isInvalidCloudMusicOutput(err error) bool {
	var invalid *musicOutputValidationError
	return errors.As(err, &invalid)
}

func (s *Service) commitCloudMusicGeneration(ctx context.Context, jobID string, effective *cloudMediaEffectiveInputs, result finiteMediaResult) error {
	defer capabilitydriver.CloseArtifactBodies(result.ArtifactBodies)
	if len(result.Artifacts) != 1 {
		return invalidCloudMusicOutput(fmt.Errorf("music generation requires one provider mix"))
	}
	artifact := result.Artifacts[0]
	if artifact == nil {
		return invalidCloudMusicOutput(fmt.Errorf("provider music mix is missing"))
	}
	if artifact.GetMimeType() != "audio/wav" && artifact.GetMimeType() != "audio/mpeg" && artifact.GetMimeType() != "audio/flac" {
		return invalidCloudMusicOutput(fmt.Errorf("provider music container is unsupported"))
	}
	store, ok := s.runtimeArtifacts.(runtimeartifact.JobBodyStore)
	if !ok {
		return fmt.Errorf("music codec has no admitted file custody")
	}
	// The transport has already filled its original private raw slot. Release
	// stream read locks before borrowing exact files for the codec process.
	capabilitydriver.CloseArtifactBodies(result.ArtifactBodies)
	inputPath, releaseInput, err := store.BorrowJobBodyFile(ctx, jobID, artifact.GetArtifactId())
	if err != nil {
		return err
	}
	defer releaseInput()
	mixID := jobID + "-music-mix"
	if _, complete := store.JobBodyStat(jobID, mixID); !complete {
		err = store.WriteCanonicalJobBody(ctx, mixID, runtimeartifact.ArtifactRecord{ProducerJobID: jobID, Owner: s.runtimeArtifactOwnerForJob(jobID, effective.request.GetHead()), MimeType: "audio/wav"}, func(writer runtimeartifact.CanonicalJobBodyWriter) (*runtimeartifact.CanonicalAudioInfo, error) {
			facts, err := s.canonicalAudio.PrepareInto(ctx, audiomedia.Input{Path: inputPath, MIMEType: artifact.GetMimeType()}, writer)
			if err != nil {
				return nil, err
			}
			return &runtimeartifact.CanonicalAudioInfo{SampleRateHz: facts.SampleRateHz, Channels: facts.Channels, FrameCount: facts.FrameCount, DataOffset: facts.DataOffset}, nil
		})
		if err != nil {
			if ctx.Err() == nil && errors.Is(err, audiomedia.ErrCodecUnavailable) {
				return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE, err, grpcerr.ReasonOptions{})
			}
			if ctx.Err() == nil && errors.Is(err, audiomedia.ErrInvalidAudio) {
				return invalidCloudMusicOutput(err)
			}
			return err
		}
	}
	preparedPath, releaseMix, err := store.BorrowJobBodyFile(ctx, jobID, mixID)
	if err != nil {
		return err
	}
	defer releaseMix()
	wav, err := inspectMusicWAV(ctx, preparedPath)
	if err != nil {
		return err
	}
	if err := validateCloudMusicMeasuredDuration(effective.wireDialect, effective.modelResolved(), effective.request.GetSpec().GetMusicGenerate().GetDurationSeconds(), wav.DurationMS); err != nil {
		return invalidCloudMusicOutput(err)
	}
	releaseMix()
	releaseInput()
	var actualSeed *uint32
	if effective.wireDialect == nimillm.DialectStabilityAudio || effective.wireDialect == nimillm.DialectStabilityAudioAsync {
		value, ok := artifact.GetMetadata().GetFields()["actual_seed"]
		if !ok || math.IsNaN(value.GetNumberValue()) || value.GetNumberValue() < 0 || value.GetNumberValue() > math.MaxUint32 || math.Trunc(value.GetNumberValue()) != value.GetNumberValue() {
			return invalidCloudMusicOutput(fmt.Errorf("Stable Audio result seed is invalid"))
		}
		seed := uint32(value.GetNumberValue())
		actualSeed = &seed
	}
	return s.commitMusicGeneration(ctx, jobID, effective.request.GetHead(), musicGenerationPublication{WAV: wav, ActualSeed: actualSeed, Termination: runtimev1.MusicGenerationTermination_MUSIC_GENERATION_TERMINATION_UNKNOWN, Usage: result.Usage})
}

// @nimi-authority: rule.nimi.runtime.ai-provider.music-generation
func validateCloudMusicMeasuredDuration(wireDialect string, modelID string, budgetSeconds int32, durationMS int64) error {
	_ = modelID
	base, err := connector.CloudDialectRegistry().Resolve(wireDialect, aicapabilities.MusicGenerate)
	if err != nil || base == nil {
		return nil
	}
	policy := base.Surface(nil).MusicDuration
	if policy == nil {
		return nil
	}
	if !policy.ValidateMeasuredDurationMS(budgetSeconds, durationMS) {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return nil
}
