package ai

import (
	"context"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"strings"
)

type speechInputCapabilities struct {
	SupportsIdentityAudio       bool
	SupportsPerformanceAudio    bool
	MaxReferenceBytes           uint32
	MaxReferenceDurationSeconds uint32
	MaxPerformanceTextBytes     uint32
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r112
func (s *Service) captureSpeechReferences(ctx context.Context, head *runtimev1.ScenarioRequestHead, spec *runtimev1.SpeechSynthesizeScenarioSpec, capabilities *speechInputCapabilities) (*capabilitydriver.SpeechReferenceInputs, error) {
	identityInput := capabilitydriver.SpeechSpecIdentityInput(spec)
	performanceInput := capabilitydriver.SpeechSpecPerformanceInput(spec)
	if identityInput == nil && performanceInput == nil {
		return nil, nil
	}
	if capabilities == nil || (identityInput != nil && !capabilities.SupportsIdentityAudio) || (performanceInput != nil && !capabilities.SupportsPerformanceAudio) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if performanceInput != nil && (len(performanceInput.GetAttributes().GetTranscriptText()) > int(capabilities.MaxPerformanceTextBytes) || strings.TrimSpace(performanceInput.GetAttributes().GetTranscriptText()) == "") {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	capture := func(id string) ([]byte, error) {
		source, err := s.openMusicInputSource(ctx, head, id)
		if err != nil {
			return nil, err
		}
		defer func() { _ = source.Body.Close() }() // ReadRange errors remain authoritative for this read-only source.
		info := source.Record.CanonicalAudio
		if info == nil || source.Record.MimeType != "audio/wav" || info.SampleRateHz == 0 || info.FrameCount > uint64(info.SampleRateHz)*uint64(capabilities.MaxReferenceDurationSeconds) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		result, err := audiomedia.ReadRange(ctx, source.Body, audiomedia.Facts{SampleRateHz: info.SampleRateHz, Channels: info.Channels, FrameCount: info.FrameCount, SizeBytes: source.Record.SizeBytes, DataOffset: info.DataOffset}, 0, info.FrameCount, int64(capabilities.MaxReferenceBytes))
		if err != nil {
			return nil, err
		}
		return result, nil
	}
	references := &capabilitydriver.SpeechReferenceInputs{}
	var err error
	if identityInput != nil {
		references.IdentityAudio, err = capture(identityInput.GetRef().GetArtifactId())
		if err != nil {
			return nil, err
		}
	}
	if performanceInput != nil {
		references.PerformanceAudio, err = capture(performanceInput.GetRef().GetArtifactId())
		if err != nil {
			return nil, err
		}
	}
	return references, nil
}
