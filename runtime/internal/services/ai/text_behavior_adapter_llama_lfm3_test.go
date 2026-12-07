package ai

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestLFM3BehaviorMatchesTemplateAcrossCommunityWeights(t *testing.T) {
	driver := capabilitydriver.LlamaTextDriver{}
	communitySHA := strings.Repeat("a", 64)
	ctxWindow := uint64(32768)
	binding := capabilitydriver.ProfileBindingFacts{
		RequirementID:            capabilitydriver.MainGGUFRequirementID,
		ModelContextWindowTokens: &ctxWindow,
		TemplateIdentity:         capabilitydriver.LlamaVerifiedCohortIdentity("lfm3-1.7b"),
		Architecture:             "lfm3",
		TokenizerFacts:           capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolLFM3),
	}
	specProfile, state, reason := driver.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract,
		RecipeID:           capabilitydriver.LlamaGenericGGUFRecipeID,
		Bindings:           []capabilitydriver.ProfileBindingFacts{binding},
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || state != capabilitydriver.VerificationStateVerified || specProfile == nil || specProfile.Text == nil {
		t.Fatalf("LFM3 verified cohort projection failed: profile=%+v state=%q reason=%v", specProfile, state, reason)
	}
	if specProfile.Text.ToolUse == nil || specProfile.Text.Reasoning == nil || specProfile.Text.StructuredOutput == nil {
		t.Fatalf("LFM3 verified cohort missing behaviors: %+v", specProfile.Text)
	}

	exactBindings := []capabilitydriver.InvocationExactBinding{{
		RequirementID:     capabilitydriver.MainGGUFRequirementID,
		ModelAssetID:      "lfm3-community",
		AbsolutePath:      filepath.Join(t.TempDir(), "lfm3.gguf"),
		VerifiedContentID: "sha256:" + communitySHA,
		EntrySHA256:       communitySHA,
		TemplateIdentity:  binding.TemplateIdentity,
		Architecture:      binding.Architecture,
		TokenizerFacts:    binding.TokenizerFacts,
	}}
	match := capabilitydriver.TextBehaviorAdapterMatchFacts{
		RecipeID:          capabilitydriver.LlamaGenericGGUFRecipeID,
		RecipeRevision:    "1",
		DriverDialect:     capabilitydriver.LlamaDriverDialect,
		ModelAssetID:      exactBindings[0].ModelAssetID,
		VerifiedContentID: exactBindings[0].VerifiedContentID,
		EntrySHA256:       exactBindings[0].EntrySHA256,
		TemplateIdentity:  binding.TemplateIdentity,
		Architecture:      binding.Architecture,
	}
	schema, _ := structpb.NewStruct(map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}}, "required": []any{"ok"}, "additionalProperties": false})
	tools := testTextBehaviorToolSpec()
	tools.SystemPrompt = "  Keep exact boundaries.\n"
	tools.Input = []*runtimev1.ChatMessage{{Role: "user", Content: "Use lookup"}}
	reasoning := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Solve 17*19"}}, Reasoning: &runtimev1.ReasoningConfig{Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE, Intensity: &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 128}}}
	structured := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Return JSON"}}, ResponseFormat: &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA, Strict: true, JsonSchema: schema}}
	structuredThinking := proto.Clone(structured).(*runtimev1.TextGenerateScenarioSpec)
	structuredThinking.Reasoning = proto.Clone(reasoning.Reasoning).(*runtimev1.ReasoningConfig)
	for _, stream := range []bool{false, true} {
		for name, spec := range map[string]*runtimev1.TextGenerateScenarioSpec{"tools": tools, "reasoning": reasoning, "schema": structured, "schema with budget": structuredThinking} {
			plan, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
				ModelContextWindowTokens: ctxWindow,
				ExactBindings:            exactBindings,
				BehaviorMatch:            match,
				Request:                  spec,
				Stream:                   stream,
			})
			if err != nil || plan == nil {
				t.Fatalf("%s stream=%t: err=%v", name, stream, err)
			}
			var body map[string]any
			if err := json.Unmarshal(plan.RequestBody(), &body); err != nil {
				t.Fatalf("%s unmarshal payload: %v", name, err)
			}
			if name == "tools" && body["messages"].([]any)[0].(map[string]any)["content"] != "  Keep exact boundaries.\n" {
				t.Fatal("system whitespace lost")
			}
			if name == "reasoning" && (body["reasoning_budget_tokens"] != float64(128) || body["reasoning_format"] != "deepseek" || body["chat_template_kwargs"].(map[string]any)["enable_thinking"] != true) {
				t.Fatalf("reasoning mapping=%v", body)
			}
			if name == "schema with budget" && (body["chat_template_kwargs"].(map[string]any)["enable_thinking"] != true || body["reasoning_budget_tokens"] != float64(128) || body["response_format"] == nil) {
				t.Fatalf("budget/schema mapping=%v", body)
			}
		}
	}

	// Empty template cannot inherit LFM3 verified cohort behavior.
	unverifiedBinding := binding
	unverifiedBinding.TemplateIdentity = ""
	unverifiedBinding.TokenizerFacts = capabilitydriver.LlamaTokenizerFacts{}
	_, unverifiedState, _ := driver.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract,
		RecipeID:           capabilitydriver.LlamaGenericGGUFRecipeID,
		Bindings:           []capabilitydriver.ProfileBindingFacts{unverifiedBinding},
	})
	if unverifiedState != capabilitydriver.VerificationStateUnverified {
		t.Fatalf("empty template got state=%q, want unverified", unverifiedState)
	}
	noTemplateBindings := append([]capabilitydriver.InvocationExactBinding(nil), exactBindings...)
	noTemplateBindings[0].TemplateIdentity = ""
	noTemplateBindings[0].TokenizerFacts = capabilitydriver.LlamaTokenizerFacts{}
	if _, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
		ModelContextWindowTokens: ctxWindow,
		ExactBindings:            noTemplateBindings,
		Request:                  tools,
	}); err == nil {
		t.Fatal("empty-template binding unexpectedly admitted tool use")
	}
}
