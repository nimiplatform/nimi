package localexecution

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

func TestProjectLocalResourceUsesInjectedRegistryWithoutFallback(t *testing.T) {
	option := LoadoutOption{
		LoadoutID:          "loadout-1",
		DisplayName:        "Test Qwen Image Edit",
		CapabilityContract: capabilitydriver.StableDiffusionCapabilityContract,
		RecipeID:           capabilitydriver.StableDiffusionQwenImageEditRecipeID,
		Implementation: &runtimev1.CapabilityImplementationIdentity{
			ImplementationId: capabilitydriver.StableDiffusionImplementationID,
			DriverId:         capabilitydriver.StableDiffusionDriverID,
			DriverDialect:    capabilitydriver.StableDiffusionDriverDialect,
		},
		ValidationState:     runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED,
		ContextWindowTokens: 4096,
	}

	withoutRegistry := ProjectLocalResource(nil, option)
	if withoutRegistry.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		t.Fatalf("state = %s, want READY", withoutRegistry.GetState())
	}
	if withoutRegistry.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("nil registry must not fabricate verified profile: state = %s", withoutRegistry.GetVerificationState())
	}
	if withoutRegistry.GetCapabilityProfile().GetImage() != nil {
		t.Fatalf("nil registry must not fabricate driver profile: %+v", withoutRegistry.GetCapabilityProfile())
	}
	if withoutRegistry.GetCapabilityProfile().GetContextWindowTokens() != 4096 {
		t.Fatalf("context window = %d, want 4096", withoutRegistry.GetCapabilityProfile().GetContextWindowTokens())
	}

	withRegistry := ProjectLocalResource(capabilitydriver.NewProductionRegistry(), option)
	if withRegistry.GetCapabilityProfile().GetImage() == nil {
		t.Fatal("injected registry must project driver image capability profile")
	}
}
