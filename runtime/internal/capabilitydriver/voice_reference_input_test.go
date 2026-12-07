package capabilitydriver

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestVoiceReferenceInputReflectsConfiguredSource(t *testing.T) {
	designSpec, _, reason := (Qwen3VoiceCreateDriver{}).ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: VoiceCreateContract,
		RecipeID:           Qwen3VoiceDesignRecipeID,
		ConfiguredFeatures: []string{"input.text"},
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || designSpec == nil || designSpec.Speech == nil {
		t.Fatalf("design profile failed: spec=%+v reason=%v", designSpec, reason)
	}
	if designSpec.Speech.SupportsVoiceCloning || designSpec.Speech.ReferenceTextMode != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED {
		t.Fatalf("design-only configuration advertised cloning: %+v", designSpec.Speech)
	}
	for _, tc := range []struct {
		name      string
		projector CapabilityProfileProjector
		recipeID  string
		features  []string
	}{
		{"qwen3-clone", Qwen3VoiceCreateDriver{}, Qwen3VoiceCloneRecipeID, []string{"input.audio"}},
		{"qwen3-library", Qwen3VoiceLibraryDriver{}, Qwen3VoiceLibraryRecipeID, []string{"input.audio", "input.text"}},
	} {
		spec, _, r := tc.projector.ProjectCapabilityProfile(ProfileContext{
			CapabilityContract: VoiceCreateContract,
			RecipeID:           tc.recipeID,
			ConfiguredFeatures: tc.features,
		})
		if r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || spec == nil || spec.Speech == nil {
			t.Fatalf("%s profile failed: spec=%+v reason=%v", tc.name, spec, r)
		}
		if !spec.Speech.SupportsVoiceCloning || spec.Speech.ReferenceTextMode != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL {
			t.Fatalf("%s reference text mode lost: %+v", tc.name, spec.Speech)
		}
		if pb := spec.ToProto(); pb.GetSpeech().GetReferenceTextMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL {
			t.Fatalf("%s proto reference_text_mode = %v, want OPTIONAL", tc.name, pb.GetSpeech().GetReferenceTextMode())
		}
	}
}
