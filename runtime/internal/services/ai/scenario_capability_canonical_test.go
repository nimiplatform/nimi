package ai

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestScenarioRequiredCapabilitiesUseCanonicalTokens(t *testing.T) {
	cases := []struct {
		scenario runtimev1.ScenarioType
		want     []string
	}{
		{runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, []string{aicapabilities.TextGenerate}},
		{runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED, []string{aicapabilities.TextEmbed}},
		{runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE, []string{aicapabilities.ImageGenerate}},
		{runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE, []string{aicapabilities.VideoGenerate}},
		{runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE, []string{aicapabilities.AudioSynthesize}},
		{runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE, []string{aicapabilities.AudioTranscribe}},
		{runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE, []string{aicapabilities.VoiceCreate}},
		{runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE, []string{aicapabilities.WorldGenerate}},
	}

	for _, tc := range cases {
		got := scenarioRequiredCapabilities(tc.scenario)
		if len(got) != len(tc.want) || got[0] != tc.want[0] {
			t.Fatalf("scenarioRequiredCapabilities(%v)=%v, want=%v", tc.scenario, got, tc.want)
		}
	}
	if got := scenarioRequiredCapabilities(runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED); got != nil {
		t.Fatalf("unspecified scenario should have nil required capabilities, got %v", got)
	}
}

func TestCloudMediaDriverOwnsProviderCapabilityAndDialectResolution(t *testing.T) {
	if got, ok := connector.ResolveProviderWireDialect("worldlabs", "world.generate", ""); !ok || got != nimillm.DialectWorldLabsWorlds {
		t.Fatalf("worldlabs world dialect=(%q,%v)", got, ok)
	}
	if got, ok := connector.ResolveProviderWireDialect("dashscope", "audio.synthesize", ""); !ok || got != nimillm.DialectDashScopeTTS {
		t.Fatalf("dashscope TTS dialect=(%q,%v)", got, ok)
	}
	if got, ok := connector.ResolveProviderWireDialect("anthropic", "image.generate", ""); ok || got != "" {
		t.Fatalf("unsupported media capability gained dialect=(%q,%v)", got, ok)
	}
}
