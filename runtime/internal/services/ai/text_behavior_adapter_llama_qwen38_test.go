package ai

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestQwen38BehaviorMatchesTemplateAcrossCommunityWeights(t *testing.T) {
	driver := capabilitydriver.LlamaTextDriver{}
	communitySHA := strings.Repeat("b", 64)
	ctxWindow := uint64(32768)
	binding := capabilitydriver.ProfileBindingFacts{
		RequirementID:            capabilitydriver.MainGGUFRequirementID,
		ModelContextWindowTokens: &ctxWindow,
		TemplateIdentity:         capabilitydriver.LlamaVerifiedCohortIdentity("qwen38-27b"),
		Architecture:             "qwen35",
		TokenizerFacts:           capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolQwen3Coder),
	}
	specProfile, state, reason := driver.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract,
		RecipeID:           capabilitydriver.LlamaGenericGGUFRecipeID,
		Bindings:           []capabilitydriver.ProfileBindingFacts{binding},
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || state != capabilitydriver.VerificationStateVerified || specProfile == nil || specProfile.Text == nil {
		t.Fatalf("Qwen3.8 verified cohort projection failed: profile=%+v state=%q reason=%v", specProfile, state, reason)
	}

	exactBindings := []capabilitydriver.InvocationExactBinding{{
		RequirementID:     capabilitydriver.MainGGUFRequirementID,
		ModelAssetID:      "qwen38-community",
		AbsolutePath:      filepath.Join(t.TempDir(), "qwen38.gguf"),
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
	structuredThinking.Reasoning = &runtimev1.ReasoningConfig{Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE, Intensity: &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_XHIGH}}
	// A saved effort stays portable when the machine selection changes, but
	// this exact template cannot encode high. An explicit budget still wins.
	inherited, err := normalizeLocalTextRequest(structured, slotReasoningDefaults(t, "required", "high"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
		ModelContextWindowTokens: ctxWindow, ExactBindings: exactBindings, BehaviorMatch: match, Request: inherited,
	})
	if reason, _ := grpcerr.ExtractReasonCode(localTextInvocationError(err)); reason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("unsupported inherited level: %v", err)
	}
	reasoning, err = normalizeLocalTextRequest(reasoning, slotReasoningDefaults(t, "required", "high"))
	if err != nil {
		t.Fatal(err)
	}
	for _, stream := range []bool{false, true} {
		for name, spec := range map[string]*runtimev1.TextGenerateScenarioSpec{"tools": tools, "reasoning": reasoning, "schema": structured, "schema with effort": structuredThinking} {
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
			if name == "schema with effort" && (body["chat_template_kwargs"].(map[string]any)["reasoning_effort"] != "xhigh" || body["reasoning_budget_tokens"] != nil || body["response_format"] == nil) {
				t.Fatalf("effort/schema mapping=%v", body)
			}
		}
	}

	// Empty template cannot inherit Qwen3.8 verified cohort behavior.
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
