package ai

import (
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestQwen35BehaviorCohortProjectsSingleCallToolAndStructuredOutput(t *testing.T) {
	driver := capabilitydriver.LlamaTextDriver{}
	communitySHA := strings.Repeat("c", 64)
	ctxWindow := uint64(32768)
	binding := capabilitydriver.ProfileBindingFacts{
		RequirementID:            capabilitydriver.MainGGUFRequirementID,
		ModelContextWindowTokens: &ctxWindow,
		TemplateIdentity:         capabilitydriver.LlamaVerifiedCohortIdentity("qwen35-4b"),
		Architecture:             "qwen35",
		TokenizerFacts:           capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolQwen3Coder),
	}
	specProfile, state, reason := driver.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract,
		RecipeID:           capabilitydriver.LlamaGenericGGUFRecipeID,
		Bindings:           []capabilitydriver.ProfileBindingFacts{binding},
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || state != capabilitydriver.VerificationStateVerified || specProfile == nil || specProfile.Text == nil {
		t.Fatalf("Qwen3.5 verified cohort projection failed: profile=%+v state=%q reason=%v", specProfile, state, reason)
	}
	if specProfile.Text.ToolUse == nil || !specProfile.Text.ToolUse.GetSupportsSingleCall() || specProfile.Text.ToolUse.GetSupportsStream() || specProfile.Text.StructuredOutput == nil {
		t.Fatalf("Qwen3.5 verified cohort tool/schema projection mismatch: %+v", specProfile.Text)
	}
	if specProfile.Text.Reasoning.GetSupportsRequired() || specProfile.Text.Reasoning.GetSupportsAdaptive() {
		t.Fatalf("Qwen3.5 verified cohort unexpectedly advertised enabled reasoning: %+v", specProfile.Text.Reasoning)
	}

	exactBindings := []capabilitydriver.InvocationExactBinding{{
		RequirementID:     capabilitydriver.MainGGUFRequirementID,
		ModelAssetID:      "qwen35-community",
		AbsolutePath:      filepath.Join(t.TempDir(), "qwen35.gguf"),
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
	tool := testTextBehaviorToolSpec()
	tool.Input = []*runtimev1.ChatMessage{{Role: "user", Content: "Use lookup"}}
	tool.ToolChoice = runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO
	if plan, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
		ModelContextWindowTokens: ctxWindow,
		ExactBindings:            exactBindings,
		BehaviorMatch:            match,
		Request:                  tool,
	}); err != nil || plan == nil {
		t.Fatalf("Qwen3.5 sync tool plan failed: plan=%+v err=%v", plan, err)
	}

	schema, _ := structpb.NewStruct(map[string]any{"type": "object"})
	structured := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Return JSON"}},
		ResponseFormat: &runtimev1.ResponseFormat{
			Kind:       runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA,
			JsonSchema: schema,
			Strict:     true,
		},
	}
	if plan, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
		ModelContextWindowTokens: ctxWindow,
		ExactBindings:            exactBindings,
		BehaviorMatch:            match,
		Request:                  structured,
	}); err != nil || plan == nil {
		t.Fatalf("Qwen3.5 sync structured plan failed: plan=%+v err=%v", plan, err)
	}

	// Unknown template stays UNVERIFIED (never inherits Qwen3.5 VERIFIED state),
	// and empty template fails closed on tool use.
	wrongBinding := binding
	wrongBinding.TemplateIdentity = "sha256:" + strings.Repeat("a", 64)
	wrongBinding.TokenizerFacts = capabilitydriver.LlamaTokenizerFacts{}
	_, wrongState, _ := driver.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract,
		RecipeID:           capabilitydriver.LlamaGenericGGUFRecipeID,
		Bindings:           []capabilitydriver.ProfileBindingFacts{wrongBinding},
	})
	if wrongState != capabilitydriver.VerificationStateUnverified {
		t.Fatalf("unknown template state=%q, want unverified", wrongState)
	}
	emptyExact := append([]capabilitydriver.InvocationExactBinding(nil), exactBindings...)
	emptyExact[0].TemplateIdentity = ""
	emptyExact[0].TokenizerFacts = capabilitydriver.LlamaTokenizerFacts{}
	emptyMatch := match
	emptyMatch.TemplateIdentity = ""
	if _, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
		ModelContextWindowTokens: ctxWindow,
		ExactBindings:            emptyExact,
		BehaviorMatch:            emptyMatch,
		Request:                  tool,
	}); err == nil {
		t.Fatal("empty template admitted tool use")
	}
}
