package ai

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

func TestLocalScenarioCapabilityMapping(t *testing.T) {
	cases := []struct {
		scenario runtimev1.ScenarioType
		want     string
		ok       bool
	}{
		{runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, "text.generate", true},
		{runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK, aicapabilities.TextRerank, true},
		{runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT, aicapabilities.DocumentLayout, true},
		{runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE, "voice.create", true},
		{runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED, "", false},
	}
	for _, tc := range cases {
		got, ok := localScenarioCapability(tc.scenario)
		if ok != tc.ok || got != tc.want {
			t.Fatalf("localScenarioCapability(%v) = (%q, %v), want (%q, %v)", tc.scenario, got, ok, tc.want, tc.ok)
		}
	}
}

func TestRequiredVoiceCreationFeature(t *testing.T) {
	if got := requiredVoiceCreationFeature(nil); got != "" {
		t.Fatalf("nil spec feature = %q, want empty", got)
	}
	audioSpec := &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Source: &runtimev1.VoiceCreateScenarioSpec_ReferenceAudio{ReferenceAudio: &runtimev1.VoiceV2VInput{}},
			},
		},
	}
	if got := requiredVoiceCreationFeature(audioSpec); got != aicapabilities.FeatureInputAudio {
		t.Fatalf("reference audio feature = %q, want %q", got, aicapabilities.FeatureInputAudio)
	}
	textSpec := &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{}},
			},
		},
	}
	if got := requiredVoiceCreationFeature(textSpec); got != aicapabilities.FeatureInputText {
		t.Fatalf("text description feature = %q, want %q", got, aicapabilities.FeatureInputText)
	}
}
