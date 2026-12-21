package ai

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

func requiredVoiceCreationFeature(spec *runtimev1.ScenarioSpec) string {
	if spec == nil || spec.GetVoiceCreate() == nil {
		return ""
	}
	creation := spec.GetVoiceCreate()
	switch creation.GetSource().(type) {
	case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
		return aicapabilities.FeatureInputAudio
	case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
		return aicapabilities.FeatureInputText
	default:
		if len(creation.GetInputs()) > 0 {
			return aicapabilities.FeatureInputAudio
		}
		return ""
	}
}
