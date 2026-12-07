package nimillm

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func scenarioVoiceRef(spec *runtimev1.SpeechSynthesizeScenarioSpec) string {
	if spec == nil || spec.GetVoiceRef() == nil {
		return ""
	}
	ref := spec.GetVoiceRef()
	switch ref.GetKind() {
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF:
		return strings.TrimSpace(ref.GetProviderVoiceRef())
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET:
		return strings.TrimSpace(ref.GetPresetVoiceId())
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET:
		return strings.TrimSpace(ref.GetVoiceAssetId())
	default:
		return ""
	}
}

func scenarioExtensionNamespaceForType(scenarioType runtimev1.ScenarioType) string {
	switch scenarioType {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		return "nimi.scenario.image.request"
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		return "nimi.scenario.video.request"
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		return "nimi.scenario.speech_synthesize.request"
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		return "nimi.scenario.speech_transcribe.request"
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return "nimi.scenario.world_generate.request"
	default:
		return ""
	}
}

// ScenarioExtensionPayloadForType returns the namespaced scenario extension
// payload for the given scenario type.
func ScenarioExtensionPayloadForType(scenarioType runtimev1.ScenarioType, extensions []*runtimev1.ScenarioExtension) map[string]any {
	namespace := scenarioExtensionNamespaceForType(scenarioType)
	if namespace == "" {
		return nil
	}
	for _, ext := range extensions {
		if strings.TrimSpace(ext.GetNamespace()) != namespace {
			continue
		}
		return StructToMap(ext.GetPayload())
	}
	return nil
}
