package ai

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestGemma4E2BAdmitsOrderedSystemMessagesViaGenericLlamaDriver(t *testing.T) {
	driver := capabilitydriver.LlamaTextDriver{}
	communitySHA := strings.Repeat("4", 64)
	ctxWindow := uint64(32768)
	exactBindings := []capabilitydriver.InvocationExactBinding{{
		RequirementID:     capabilitydriver.MainGGUFRequirementID,
		ModelAssetID:      "gemma4-e2b",
		AbsolutePath:      filepath.Join(t.TempDir(), "gemma4.gguf"),
		VerifiedContentID: "sha256:" + communitySHA,
		EntrySHA256:       communitySHA,
		TemplateIdentity:  capabilitydriver.LlamaVerifiedCohortIdentity("gemma4-e2b"),
		Architecture:      "gemma4",
		TokenizerFacts:    capabilitydriver.LlamaTokenizerFactsForProtocol(capabilitydriver.LlamaTokenizerProtocolGemma4),
	}}
	match := capabilitydriver.TextBehaviorAdapterMatchFacts{
		RecipeID:          capabilitydriver.LlamaGenericGGUFRecipeID,
		RecipeRevision:    "1",
		DriverDialect:     capabilitydriver.LlamaDriverDialect,
		ModelAssetID:      exactBindings[0].ModelAssetID,
		VerifiedContentID: exactBindings[0].VerifiedContentID,
		EntrySHA256:       exactBindings[0].EntrySHA256,
		TemplateIdentity:  capabilitydriver.LlamaVerifiedCohortIdentity("gemma4-e2b"),
		Architecture:      "gemma4",
	}
	for _, tools := range []bool{false, true} {
		spec := &runtimev1.TextGenerateScenarioSpec{}
		if tools {
			spec = testTextBehaviorToolSpec()
		}
		spec.Input = []*runtimev1.ChatMessage{
			{Role: "system", Content: "policy"},
			{Role: "user", Content: "request"},
			{Role: "system", Content: "context"},
		}
		for _, stream := range []bool{false, true} {
			plan, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
				ModelContextWindowTokens: ctxWindow,
				ExactBindings:            exactBindings,
				BehaviorMatch:            match,
				Request:                  spec,
				Stream:                   stream,
			})
			if err != nil || plan == nil {
				t.Fatalf("E2B ordered messages tools=%t stream=%t: %v", tools, stream, err)
			}
		}
	}
}

func TestTextBehaviorRequestRejectsMalformedNamedToolChoice(t *testing.T) {
	spec := testTextBehaviorToolSpec()
	spec.ToolChoice = runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL
	spec.ToolChoiceName = "missing"
	_, err := requestedTextBehaviorsForSpec(spec)
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("malformed named tool choice = %v", err)
	}
}

func TestTextBehaviorRequestRejectsMismatchedToolTranscriptBeforeDispatch(t *testing.T) {
	for _, test := range []struct {
		name       string
		call       *runtimev1.ToolCall
		toolResult *runtimev1.ToolResult
	}{
		{name: "unknown result id", call: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "{}"}, toolResult: &runtimev1.ToolResult{ToolCallId: "call-2", ToolName: "lookup"}},
		{name: "mismatched result name", call: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "{}"}, toolResult: &runtimev1.ToolResult{ToolCallId: "call-1", ToolName: "weather"}},
		{name: "unresolved undeclared call", call: &runtimev1.ToolCall{Id: "call-1", Name: "weather", ArgumentsJson: "{}"}},
		{name: "malformed call arguments", call: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "not-json"}, toolResult: &runtimev1.ToolResult{ToolCallId: "call-1", ToolName: "lookup"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			spec := testTextBehaviorToolSpec()
			items := []*runtimev1.TextTurnItem{
				{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: test.call}}}},
			}
			if test.toolResult != nil {
				items = append(items, &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: test.toolResult}})
			}
			spec.Input = []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: items}}
			_, err := requestedTextBehaviorsForSpec(spec)
			if textBehaviorReason(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
				t.Fatalf("mismatched transcript error = %v", err)
			}
		})
	}
}

func TestTextBehaviorRequestRejectsMalformedReasoningContinuity(t *testing.T) {
	spec := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{
		Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningContinuity{
			ReasoningContinuity: &runtimev1.ReasoningContinuityCarrier{Kind: "native", Version: 1},
		}}},
	}}}}}
	_, err := requestedTextBehaviorsForSpec(spec)
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID {
		t.Fatalf("malformed reasoning continuity error = %v", err)
	}

	spec.Input[0].TurnItems[0].GetOutput().GetReasoningContinuity().Payload = make([]byte, textbehavior.MaxReasoningContinuityPayloadBytes+1)
	_, err = requestedTextBehaviorsForSpec(spec)
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID {
		t.Fatalf("oversized reasoning continuity error = %v", err)
	}

	spec.Input[0].TurnItems[0].GetOutput().GetReasoningContinuity().Payload = []byte("opaque")
	requested, err := requestedTextBehaviorsForSpec(spec)
	if err != nil || !requested.reasoning || !requested.reasoningContinuity {
		t.Fatalf("valid reasoning continuity = (%+v, %v)", requested, err)
	}
}

func TestTextBehaviorRequestRejectsConflictingOrderedTranscript(t *testing.T) {
	validCall := func() *runtimev1.TextTurnItem {
		return &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ToolCall{
			ToolCall: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "{}"},
		}}}}
	}
	for _, message := range []*runtimev1.ChatMessage{
		{Role: "assistant", Content: "legacy", TurnItems: []*runtimev1.TextTurnItem{validCall()}},
		{Role: "user", TurnItems: []*runtimev1.TextTurnItem{validCall()}},
		{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningSummary{
			ReasoningSummary: &runtimev1.ReasoningSummary{},
		}}}}}},
	} {
		spec := testTextBehaviorToolSpec()
		spec.Input = []*runtimev1.ChatMessage{message}
		_, err := requestedTextBehaviorsForSpec(spec)
		if textBehaviorReason(err) != runtimev1.ReasonCode_AI_INPUT_INVALID {
			t.Fatalf("conflicting ordered transcript error = %v", err)
		}
	}
}

func TestTextBehaviorOrderedAssemblerKeepsToolFragmentsPrivateUntilComplete(t *testing.T) {
	schema := map[string]any{"type": "object"}
	schemaStruct, err := runtimev1Struct(schema)
	if err != nil {
		t.Fatal(err)
	}
	tool := &runtimev1.ToolSpec{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup", InputSchema: schemaStruct}
	assembler := textbehavior.NewOrderedStreamAssembler([]*runtimev1.ToolSpec{tool}, func(_ *runtimev1.ToolSpec, arguments string) error {
		var value map[string]any
		if err := json.Unmarshal([]byte(arguments), &value); err != nil || value["city"] != "Paris" {
			return errors.New("city is required")
		}
		return nil
	})
	if _, err := assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemReasoningSummary, Text: "checking", Complete: true}); err != nil {
		t.Fatal(err)
	}
	deltas, err := assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 1, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-", NamePart: "look", ArgumentsJSONPart: `{"city":`}})
	if err != nil || len(deltas) != 1 || deltas[0].ToolCall != nil || deltas[0].ItemCompleted {
		t.Fatalf("private fragment leaked = deltas=%+v err=%v", deltas, err)
	}
	deltas, err = assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 1, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "1", NamePart: "up", ArgumentsJSONPart: `"Paris"}`}, Complete: true})
	if err != nil || len(deltas) != 1 || deltas[0].ToolCall.GetId() != "call-1" || deltas[0].ToolCall.GetName() != "lookup" || !deltas[0].ItemCompleted {
		t.Fatalf("completed tool delta = deltas=%+v err=%v", deltas, err)
	}
	if _, err := assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 2, Kind: textbehavior.OrderedItemText, Text: "done", Complete: true}); err != nil {
		t.Fatal(err)
	}
	items, err := assembler.FinishItems()
	if err != nil || len(items) != 3 || items[0].Kind != textbehavior.OrderedItemReasoningSummary || items[1].ToolCall.GetId() != "call-1" || items[2].Text != "done" {
		t.Fatalf("ordered items = %+v err=%v", items, err)
	}
}

func TestTextBehaviorOrderedAssemblerSupportsInterleavedParallelFragmentsAndRejectsIncomplete(t *testing.T) {
	tools := []*runtimev1.ToolSpec{
		{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "first"},
		{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "second"},
	}
	assembler := textbehavior.NewOrderedStreamAssembler(tools, nil)
	_, _ = assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-1", NamePart: "first", ArgumentsJSONPart: "{"}})
	_, _ = assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 1, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-2", NamePart: "second", ArgumentsJSONPart: "{}"}, Complete: true})
	_, err := assembler.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{ArgumentsJSONPart: "}"}, Complete: true})
	if err != nil {
		t.Fatalf("interleaved parallel completion = %v", err)
	}
	items, err := assembler.FinishItems()
	if err != nil || len(items) != 2 || items[0].ToolCall.GetId() != "call-1" || items[1].ToolCall.GetId() != "call-2" {
		t.Fatalf("parallel item order = %+v err=%v", items, err)
	}

	incomplete := textbehavior.NewOrderedStreamAssembler(tools, nil)
	_, _ = incomplete.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-1", NamePart: "first", ArgumentsJSONPart: "{"}})
	if _, err := incomplete.FinishItems(); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("incomplete tool fragment error = %v", err)
	}

	malformed := textbehavior.NewOrderedStreamAssembler(tools, nil)
	_, err = malformed.AppendFragment(textbehavior.PrivateFragment{ItemIndex: 0, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: "call-1", NamePart: "first", ArgumentsJSONPart: "not-json"}, Complete: true})
	if textBehaviorReason(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("malformed tool fragment error = %v", err)
	}
}

func TestTextBehaviorOrderedAssemblerRejectsSummaryOnlySuccess(t *testing.T) {
	assembler := textbehavior.NewOrderedStreamAssembler(nil, nil)
	_, err := assembler.AppendFragment(textbehavior.PrivateFragment{
		ItemIndex: 0, Kind: textbehavior.OrderedItemReasoningSummary, Text: "summary", Complete: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := assembler.FinishItems(); textBehaviorReason(err) != runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE {
		t.Fatalf("summary-only output = %v", err)
	}
}

func testTextBehaviorToolSpec() *runtimev1.TextGenerateScenarioSpec {
	return &runtimev1.TextGenerateScenarioSpec{Tools: []*runtimev1.ToolSpec{{
		Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup",
	}}}
}

func runtimev1Struct(value map[string]any) (*structpb.Struct, error) {
	return structpb.NewStruct(value)
}

func textBehaviorReason(err error) runtimev1.ReasonCode {
	reason, _ := grpcerr.ExtractReasonCode(err)
	return reason
}

func TestLlamaV3ThreeTierTextBehaviorResolution(t *testing.T) {
	driver := capabilitydriver.LlamaTextDriver{}
	communitySHA := strings.Repeat("9", 64)
	ctxWindow := uint64(32768)
	makeBinding := func(templateID, arch string, tokenizer capabilitydriver.LlamaTokenizerFacts) ([]capabilitydriver.InvocationExactBinding, capabilitydriver.TextBehaviorAdapterMatchFacts, capabilitydriver.ProfileBindingFacts) {
		exact := []capabilitydriver.InvocationExactBinding{{
			RequirementID:     capabilitydriver.MainGGUFRequirementID,
			ModelAssetID:      "community-gguf",
			AbsolutePath:      filepath.Join(t.TempDir(), "model.gguf"),
			VerifiedContentID: "sha256:" + communitySHA,
			EntrySHA256:       communitySHA,
			TemplateIdentity:  templateID,
			Architecture:      arch,
			TokenizerFacts:    tokenizer,
		}}
		match := capabilitydriver.TextBehaviorAdapterMatchFacts{
			RecipeID:          capabilitydriver.LlamaGenericGGUFRecipeID,
			RecipeRevision:    "1",
			DriverDialect:     capabilitydriver.LlamaDriverDialect,
			ModelAssetID:      exact[0].ModelAssetID,
			VerifiedContentID: exact[0].VerifiedContentID,
			EntrySHA256:       exact[0].EntrySHA256,
			TemplateIdentity:  templateID,
			Architecture:      arch,
		}
		profileBinding := capabilitydriver.ProfileBindingFacts{
			RequirementID:            capabilitydriver.MainGGUFRequirementID,
			ModelContextWindowTokens: &ctxWindow,
			TemplateIdentity:         templateID,
			Architecture:             arch,
			TokenizerFacts:           tokenizer,
		}
		return exact, match, profileBinding
	}
	schema, err := structpb.NewStruct(map[string]any{"type": "object", "properties": map[string]any{"answer": map[string]any{"type": "integer"}}, "required": []any{"answer"}})
	if err != nil {
		t.Fatal(err)
	}
	plain := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "2+3"}}}
	structured := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "2+3"}},
		ResponseFormat: &runtimev1.ResponseFormat{
			Kind:       runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA,
			JsonSchema: schema,
			Strict:     true,
		},
	}
	tool := testTextBehaviorToolSpec()
	tool.Input = []*runtimev1.ChatMessage{{Role: "user", Content: "Use lookup"}}
	reasoningEnabled := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "2+3"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 32},
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	plainDisabledReasoning := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "2+3"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED,
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	structuredDisabledReasoning := proto.Clone(structured).(*runtimev1.TextGenerateScenarioSpec)
	structuredDisabledReasoning.Reasoning = proto.Clone(plainDisabledReasoning.Reasoning).(*runtimev1.ReasoningConfig)

	// Tier 1: embedded verified cohorts project VERIFIED and emit enable_thinking=false on explicit DISABLED.
	for _, tc := range []struct {
		recipeID   string
		templateID string
		arch       string
		protocol   string
	}{
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.LlamaVerifiedCohortIdentity("gemma4-e2b"), "gemma4", capabilitydriver.LlamaTokenizerProtocolGemma4},
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.LlamaVerifiedCohortIdentity("gemma4-26b"), "gemma4", capabilitydriver.LlamaTokenizerProtocolGemma4},
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.LlamaVerifiedCohortIdentity("qwen35-4b"), "qwen35", capabilitydriver.LlamaTokenizerProtocolQwen3Coder},
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.LlamaVerifiedCohortIdentity("qwen38-27b"), "qwen35", capabilitydriver.LlamaTokenizerProtocolQwen3Coder},
		{capabilitydriver.LlamaGenericGGUFRecipeID, capabilitydriver.LlamaVerifiedCohortIdentity("lfm3-1.7b"), "lfm3", capabilitydriver.LlamaTokenizerProtocolLFM3},
	} {
		tok := capabilitydriver.LlamaTokenizerFactsForProtocol(tc.protocol)
		exact, match, pBinding := makeBinding(tc.templateID, tc.arch, tok)
		specProfile, state, reason := driver.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
			CapabilityContract: capabilitydriver.LlamaCapabilityContract,
			RecipeID:           tc.recipeID,
			Bindings:           []capabilitydriver.ProfileBindingFacts{pBinding},
		})
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || state != capabilitydriver.VerificationStateVerified || specProfile == nil || specProfile.Text == nil {
			t.Fatalf("Tier 1 %s/%s projection failed: profile=%+v state=%q reason=%v", tc.recipeID, tc.arch, specProfile, state, reason)
		}
		if _, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
			ModelContextWindowTokens: ctxWindow,
			ExactBindings:            exact,
			BehaviorMatch:            match,
			Request:                  structured,
		}); err != nil {
			t.Fatalf("Tier 1 %s structured plan: %v", tc.arch, err)
		}
		disabledPlan, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
			ModelContextWindowTokens: ctxWindow,
			ExactBindings:            exact,
			BehaviorMatch:            match,
			Request:                  plainDisabledReasoning,
		})
		if err != nil {
			t.Fatalf("Tier 1 %s explicit DISABLED plan: %v", tc.arch, err)
		}
		var disabledBody map[string]any
		if err := json.Unmarshal(disabledPlan.RequestBody(), &disabledBody); err != nil {
			t.Fatalf("Tier 1 %s explicit DISABLED json: %v", tc.arch, err)
		}
		kwargs, _ := disabledBody["chat_template_kwargs"].(map[string]any)
		if enabled, ok := kwargs["enable_thinking"].(bool); !ok || enabled {
			t.Fatalf("Tier 1 %s explicit DISABLED did not emit enable_thinking=false: %v", tc.arch, disabledBody)
		}
		// Missing tokenizer degrades cleanly to UNVERIFIED.
		_, _, missingTokBinding := makeBinding(tc.templateID, tc.arch, capabilitydriver.LlamaTokenizerFacts{})
		_, degradedState, _ := driver.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
			CapabilityContract: capabilitydriver.LlamaCapabilityContract,
			RecipeID:           tc.recipeID,
			Bindings:           []capabilitydriver.ProfileBindingFacts{missingTokBinding},
		})
		if degradedState != capabilitydriver.VerificationStateUnverified {
			t.Fatalf("missing-tokenizer %s state=%q, want unverified", tc.arch, degradedState)
		}
	}

	// Tier 2: unknown non-empty template with detected tool+reasoning markers works without any hardcoded SHA-256 lock.
	unknownTemplateID := "sha256:" + strings.Repeat("d", 64)
	exactUnknown, matchUnknown, pUnknown := makeBinding(unknownTemplateID, "llama", capabilitydriver.LlamaTokenizerFacts{
		TemplateToolUse:   true,
		TemplateReasoning: true,
	})
	specUnknown, stateUnknown, reasonUnknown := driver.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
		CapabilityContract: capabilitydriver.LlamaCapabilityContract,
		RecipeID:           capabilitydriver.LlamaGenericGGUFRecipeID,
		Bindings:           []capabilitydriver.ProfileBindingFacts{pUnknown},
	})
	if reasonUnknown != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || stateUnknown != capabilitydriver.VerificationStateUnverified || specUnknown == nil || specUnknown.Text == nil {
		t.Fatalf("Tier 2 capable projection failed: profile=%+v state=%q reason=%v", specUnknown, stateUnknown, reasonUnknown)
	}
	if specUnknown.Text.ToolUse == nil || !specUnknown.Text.Reasoning.GetSupportsRequired() {
		t.Fatalf("Tier 2 capable GGUF missing template-derived tool/reasoning projection: %+v", specUnknown.Text)
	}
	for name, spec := range map[string]*runtimev1.TextGenerateScenarioSpec{
		"plain":               plain,
		"structured":          structured,
		"tool":                tool,
		"reasoning":           reasoningEnabled,
		"plain-disabled":      plainDisabledReasoning,
		"structured-disabled": structuredDisabledReasoning,
	} {
		if _, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
			ModelContextWindowTokens: ctxWindow,
			ExactBindings:            exactUnknown,
			BehaviorMatch:            matchUnknown,
			Request:                  spec,
		}); err != nil {
			t.Fatalf("Tier 2 capable %s plan failed: %v", name, err)
		}
	}

	// Tier 3: empty template admits plain + explicit DISABLED reasoning, rejects structured/tool/enabled reasoning.
	exactEmpty, matchEmpty, _ := makeBinding("", "gemma4", capabilitydriver.LlamaTokenizerFacts{})
	for name, okSpec := range map[string]*runtimev1.TextGenerateScenarioSpec{
		"plain":          plain,
		"plain-disabled": plainDisabledReasoning,
	} {
		if _, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
			ModelContextWindowTokens: ctxWindow,
			ExactBindings:            exactEmpty,
			BehaviorMatch:            matchEmpty,
			Request:                  okSpec,
		}); err != nil {
			t.Fatalf("Tier 3 %s failed: %v", name, err)
		}
	}
	for name, rejected := range map[string]*runtimev1.TextGenerateScenarioSpec{
		"structured":         structured,
		"tool":               tool,
		"reasoning-required": reasoningEnabled,
	} {
		if _, err := driver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
			ModelContextWindowTokens: ctxWindow,
			ExactBindings:            exactEmpty,
			BehaviorMatch:            matchEmpty,
			Request:                  rejected,
		}); err == nil {
			t.Fatalf("Tier 3 %s unexpectedly admitted", name)
		}
	}
}
