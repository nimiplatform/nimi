package capabilitydriver

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

type fakeTopologyDriver struct {
	recipes  []RecipeDescriptor
	features []string
	reqs     []*LocalCapabilityRequirement
}

func (f fakeTopologyDriver) Interpret(InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return f.reqs, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (f fakeTopologyDriver) ProjectModelAssetBinding(ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (f fakeTopologyDriver) ValidateBinding(*LocalCapabilityRequirement, *ModelAssetExactBinding, ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (f fakeTopologyDriver) ValidateCombination([]*LocalCapabilityRequirement, []*ModelAssetExactBinding, []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (f fakeTopologyDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (f fakeTopologyDriver) ImplementationSupportedFeatures(string) ([]string, runtimev1.LocalCapabilityReason) {
	return append([]string(nil), f.features...), runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (f fakeTopologyDriver) ProjectRecipe(string, *structpb.Struct, []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return f.reqs, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (f fakeTopologyDriver) DeclaredRecipes(string, Identity) []RecipeDescriptor {
	return f.recipes
}

func TestRegistryValidateTopologyDetectsInconsistenciesWithoutCatalog(t *testing.T) {
	id := Identity{ImplementationID: "local.test.impl", DriverID: "nimi.test.driver", DriverDialect: "test/v1"}
	validReq := &LocalCapabilityRequirement{
		RequirementId: "main.model",
		DisplayLabel:  "Main model",
		Presence:      runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
	}

	// Valid topology passes.
	reg, err := NewRegistry(map[RegistrationKey]Driver{
		{CapabilityContract: "text.embed", Identity: id}: fakeTopologyDriver{
			recipes: []RecipeDescriptor{{
				RecipeID:           "test.embed.v1",
				RecipeRevision:     "1",
				CapabilityContract: "text.embed",
				Identity:           id,
			}},
			reqs: []*LocalCapabilityRequirement{validReq},
		},
	})
	if err != nil {
		t.Fatalf("NewRegistry valid: %v", err)
	}
	if err := reg.ValidateTopology(); err != nil {
		t.Fatalf("ValidateTopology valid: %v", err)
	}
	desc, drv, ok := reg.ResolveRecipe("test.embed.v1")
	if !ok || drv == nil || desc.RecipeID != "test.embed.v1" {
		t.Fatalf("ResolveRecipe = (%+v, %T, %v)", desc, drv, ok)
	}

	// Feature mismatch fails closed.
	mismatchReg, err := NewRegistry(map[RegistrationKey]Driver{
		{CapabilityContract: "text.embed", Identity: id}: fakeTopologyDriver{
			recipes: []RecipeDescriptor{{
				RecipeID:           "test.embed.mismatch",
				RecipeRevision:     "1",
				CapabilityContract: "text.embed",
				Identity:           id,
				SupportedFeatures:  []string{"input.image"},
			}},
			features: nil,
			reqs:     []*LocalCapabilityRequirement{validReq},
		},
	})
	if err != nil {
		t.Fatalf("NewRegistry mismatch: %v", err)
	}
	if err := mismatchReg.ValidateTopology(); err == nil {
		t.Fatal("expected ValidateTopology to reject feature mismatch")
	}

	// Duplicate slot projection fails closed.
	dupReg, err := NewRegistry(map[RegistrationKey]Driver{
		{CapabilityContract: "text.embed", Identity: id}: fakeTopologyDriver{
			recipes: []RecipeDescriptor{{
				RecipeID:           "test.embed.dup",
				RecipeRevision:     "1",
				CapabilityContract: "text.embed",
				Identity:           id,
			}},
			reqs: []*LocalCapabilityRequirement{validReq, validReq},
		},
	})
	if err != nil {
		t.Fatalf("NewRegistry dup: %v", err)
	}
	if err := dupReg.ValidateTopology(); err == nil {
		t.Fatal("expected ValidateTopology to reject duplicate slot IDs")
	}
}

func TestProductionRegistryValidateTopologyPassesForAllDriverOwnedRecipes(t *testing.T) {
	registry := NewProductionRegistry()
	if err := registry.ValidateTopology(); err != nil {
		t.Fatalf("NewProductionRegistry().ValidateTopology(): %v", err)
	}
	recipes := registry.Recipes()
	if len(recipes) < 136 {
		t.Fatalf("expected at least 136 driver-owned recipes, got %d", len(recipes))
	}
	for _, mustExist := range []string{
		LlamaGenericGGUFRecipeID,
		LlamaEmbedGGUFRecipeID,
		LlamaQwen3EmbedRecipeID,
		LlamaEmbeddingGemma2RecipeID,
		LlamaRerankRecipeID,
		LlamaGenericRerankRecipeID,
		StableDiffusionSDXLRecipeID,
		StableDiffusionFluxSchnellRecipeID,
		StableDiffusionVideoRecipeID,
		HyperFlowH3VideoRecipeID,
		Wan22VideoRecipeID,
		"sdcpp.checkpoint.generic",
		"sdcpp.split.generic",
	} {
		if _, _, ok := registry.ResolveRecipe(mustExist); !ok {
			t.Fatalf("ProductionRegistry missing driver-owned recipe %q", mustExist)
		}
	}
}
