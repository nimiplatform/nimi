package ai

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.voice-conversion
func validateVoiceConvertSpec(spec *runtimev1.AudioVoiceConvertScenarioSpec) error {
	invalid := func() error {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	sourceInput := capabilitydriver.VoiceConvertSourceInput(spec)
	if spec == nil || !localAppBoundedIdentifier(sourceInput.GetRef().GetArtifactId()) {
		return invalid()
	}
	if spec.GetSourceKind() != runtimev1.VoiceConvertSourceKind_VOICE_CONVERT_SOURCE_KIND_SINGING {
		return invalid()
	}
	if r := sourceInput.GetAttributes().GetAudioRange(); r != nil && (r.GetEndFrame() <= r.GetStartFrame() || r.GetEndFrame() > 96000*600) {
		return invalid()
	}
	target := spec.GetTargetVoice()
	carriers := 0
	if refInput := capabilitydriver.VoiceConvertReferenceInput(spec); refInput != nil {
		carriers++
		if !localAppBoundedIdentifier(refInput.GetRef().GetArtifactId()) {
			return invalid()
		}
		if refInput.GetRef().GetArtifactId() == sourceInput.GetRef().GetArtifactId() {
			return invalid()
		}
		if r := refInput.GetAttributes().GetAudioRange(); r != nil && (r.GetEndFrame() <= r.GetStartFrame() || r.GetEndFrame() > 96000*600) {
			return invalid()
		}
	}
	if target != nil && target.GetPresetVoiceId() != "" {
		carriers++
		if !localAppBoundedIdentifier(target.GetPresetVoiceId()) {
			return invalid()
		}
	}
	if target != nil && target.GetVoiceAssetId() != "" {
		carriers++
		if !localAppBoundedIdentifier(target.GetVoiceAssetId()) {
			return invalid()
		}
	}
	if carriers != 1 {
		return invalid()
	}
	if spec.SemitoneShift != nil {
		if shift := spec.GetSemitoneShift(); shift < -12 || shift > 12 {
			return invalid()
		}
	}
	return nil
}

func canonicalVoiceConvertSpec(spec *runtimev1.AudioVoiceConvertScenarioSpec) *runtimev1.AudioVoiceConvertScenarioSpec {
	return proto.Clone(spec).(*runtimev1.AudioVoiceConvertScenarioSpec)
}
