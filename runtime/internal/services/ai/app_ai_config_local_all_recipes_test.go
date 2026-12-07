package ai

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

type fixedOptionLocalResolver struct {
	option localexecution.LoadoutOption
}

func (r *fixedOptionLocalResolver) ProjectSelectedLocalLoadout(_ context.Context, contract string) (localexecution.LoadoutOption, bool, error) {
	if contract != r.option.CapabilityContract {
		return localexecution.LoadoutOption{}, false, nil
	}
	return r.option, true, nil
}

func (r *fixedOptionLocalResolver) ResolveSelectedLocalExecution(string) (*localexecution.SelectedLocalExecution, error) {
	return nil, nil
}

func (r *fixedOptionLocalResolver) ResolveLocalExecution(string, string) (*localexecution.SelectedLocalExecution, error) {
	return nil, nil
}

// TestGetAppAIConfigProjectsNonEmptyDialectForAllProductionRecipes verifies P1-L09:
// calling real GetAppAIConfig across EVERY production recipe in
// capabilitydriver.NewProductionRegistry() produces 0 empty WireDialects,
// non-nil CapabilityProfiles, VERIFIED state when verified slot bindings are
// supplied, and preserves llama ToolUse + embedding dimensions.
func TestGetAppAIConfigProjectsNonEmptyDialectForAllProductionRecipes(t *testing.T) {
	reg := capabilitydriver.NewProductionRegistry()
	recipes := reg.Recipes()
	if len(recipes) < 139 {
		t.Fatalf("production recipe count = %d, want >= 139", len(recipes))
	}

	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	resolver := &fixedOptionLocalResolver{}
	svc.SetLocalExecutionResolver(resolver)

	const (
		accountID = "acct-all-recipes"
		appID     = "app.all-recipes"
	)
	writeCtx := protectedAppAIConfigPrincipalContext(accountID, appID)
	readCtx := localAppAIConfigContext(accountID, appID, accountservice.LocalAppOperationAppAIConfigRead)

	verifiedDigest := strings.Repeat("a", 64)
	revision := "0"
	var emptyDialects []string

	for _, recipe := range recipes {
		// Construct verified slot bindings from the recipe's own required slots when available.
		driver, reason := reg.Resolve(recipe.CapabilityContract, recipe.Identity)
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
			t.Fatalf("failed to resolve recipe %q (%s): reason=%v", recipe.RecipeID, recipe.CapabilityContract, reason)
		}
		features := append([]string(nil), recipe.SupportedFeatures...)
		var reqs []*capabilitydriver.LocalCapabilityRequirement
		if rd, ok := driver.(capabilitydriver.RecipeDriver); ok {
			if r, rReason := rd.ProjectRecipe(recipe.RecipeID, nil, features); rReason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
				reqs = r
			}
		} else {
			if r, rReason := driver.Interpret(capabilitydriver.InterpretInput{RecipeID: recipe.RecipeID, SupportedFeatures: features}); rReason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
				reqs = r
			}
		}

		bindings := make([]capabilitydriver.ProfileBindingFacts, 0, len(reqs))
		for _, req := range reqs {
			b := capabilitydriver.ProfileBindingFacts{
				RequirementID:     req.GetRequirementId(),
				ModelAssetID:      "asset-" + req.GetRequirementId(),
				VerifiedContentID: "sha256:" + verifiedDigest,
				EntrySHA256:       verifiedDigest,
			}
			if recipe.CapabilityContract == capabilitydriver.LlamaCapabilityContract && req.GetRequirementId() == capabilitydriver.MainGGUFRequirementID {
				ctxLen := uint64(32768)
				b.ModelContextWindowTokens = &ctxLen
				b.TemplateIdentity = capabilitydriver.LlamaVerifiedCohortIdentity("gemma4-e2b")
				b.Architecture = "gemma4"
				b.TokenizerFacts = capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolGemma4)
			}
			if recipe.CapabilityContract == capabilitydriver.TextEmbedCapabilityContract && req.GetRequirementId() == capabilitydriver.EmbeddingGGUFRequirementID {
				ctxLen := uint64(8192)
				embedDim := uint32(768)
				b.ModelContextWindowTokens = &ctxLen
				b.EmbeddingDimension = &embedDim
			}
			bindings = append(bindings, b)
		}

		resolver.option = localexecution.LoadoutOption{
			LoadoutID:                       "loadout-" + recipe.RecipeID,
			DisplayName:                     recipe.Title,
			CapabilityContract:              recipe.CapabilityContract,
			RecipeID:                        recipe.RecipeID,
			Implementation:                  recipe.Identity.Proto(),
			ImplementationSupportedFeatures: features,
			ConfiguredFeatures:              features,
			ValidationState:                 runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED,
			PlatformTuple:                   "windows/amd64",
			Bindings:                        bindings,
		}

		ow, err := svc.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
			ExpectedRevision: revision,
			Config:           appAIConfig(appID, localAppAIConfigIntent(recipe.CapabilityContract)),
		})
		if err != nil || !ow.GetCommitted() {
			t.Fatalf("OverwriteAppAIConfig(%s/%s): committed=%v err=%v", recipe.RecipeID, recipe.CapabilityContract, ow.GetCommitted(), err)
		}
		revision = ow.GetRevision()

		got, err := svc.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
		if err != nil {
			t.Fatalf("GetAppAIConfig(%s/%s): %v", recipe.RecipeID, recipe.CapabilityContract, err)
		}
		if len(got.GetEffectiveSelections()) != 1 {
			t.Fatalf("GetAppAIConfig(%s): effective selections = %d, want 1", recipe.RecipeID, len(got.GetEffectiveSelections()))
		}
		localRes := got.GetEffectiveSelections()[0].GetLocal()
		if localRes == nil || localRes.GetCapabilityProfile() == nil {
			t.Fatalf("GetAppAIConfig(%s): missing local CapabilityProfile: %+v", recipe.RecipeID, got.GetEffectiveSelections()[0])
		}
		cp := localRes.GetCapabilityProfile()
		if strings.TrimSpace(cp.GetWireDialect()) == "" {
			emptyDialects = append(emptyDialects, fmt.Sprintf("%s (%s)", recipe.RecipeID, recipe.CapabilityContract))
		}
		if recipe.CapabilityContract == capabilitydriver.LlamaCapabilityContract && recipe.RecipeID == capabilitydriver.LlamaGenericGGUFRecipeID {
			if localRes.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
				t.Fatalf("llama verified cohort VerificationState = %v, want VERIFIED", localRes.GetVerificationState())
			}
			if cp.GetText() == nil || cp.GetText().GetToolUse() == nil {
				t.Fatalf("llama verified cohort missing ToolUse projection: %+v", cp.GetText())
			}
			if cp.GetContextWindowTokens() != 32768 {
				t.Fatalf("llama ContextWindowTokens = %d, want 32768", cp.GetContextWindowTokens())
			}
		}
		if recipe.CapabilityContract == capabilitydriver.TextEmbedCapabilityContract && recipe.RecipeID == capabilitydriver.LlamaEmbedGGUFRecipeID {
			if cp.GetEmbed() == nil || cp.GetEmbed().GetOutputDimension() != 768 {
				t.Fatalf("llama text.embed missing OutputDimension=768: %+v", cp.GetEmbed())
			}
		}
	}

	if len(emptyDialects) > 0 {
		t.Fatalf("%d/%d production recipes projected empty WireDialect via GetAppAIConfig:\n%s", len(emptyDialects), len(recipes), strings.Join(emptyDialects, "\n"))
	}
}
