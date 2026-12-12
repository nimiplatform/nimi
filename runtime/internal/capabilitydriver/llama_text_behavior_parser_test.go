package capabilitydriver

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestGemma4SerializerPreservesSystemBoundariesAndPositions(t *testing.T) {
	spec := &runtimev1.TextGenerateScenarioSpec{SystemPrompt: "policy", Input: []*runtimev1.ChatMessage{
		{Role: "system", Content: "identity"}, {Role: "user", Content: "request"},
		{Role: "system", Content: "context"}, {Role: "assistant", Content: "answer"},
	}}
	for _, stream := range []bool{false, true} {
		serialized, err := serializeLlamaOpenAIChatRequest(spec, stream, true)
		if err != nil {
			t.Fatal(err)
		}
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		if err := json.Unmarshal(serialized.Payload, &body); err != nil {
			t.Fatal(err)
		}
		if len(body.Messages) != 5 {
			t.Fatalf("messages: %#v", body.Messages)
		}
		for i, want := range append([]*runtimev1.ChatMessage{{Role: "system", Content: spec.SystemPrompt}}, spec.Input...) {
			if body.Messages[i].Role != want.Role || body.Messages[i].Content != want.Content {
				t.Fatalf("message %d changed: %#v", i, body.Messages)
			}
		}
	}
}

func TestGemma4BehaviorSerializerMapsToolsRoundTripStructuredAndReasoning(t *testing.T) {
	tool := gemma4ToolForTest(t, "weather")
	toolResult := structpb.NewStringValue("sunny")
	spec := &runtimev1.TextGenerateScenarioSpec{
		SystemPrompt: "Use tools precisely.",
		Input: []*runtimev1.ChatMessage{
			{Role: "user", Content: "Weather in Paris?"},
			{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: &runtimev1.ToolCall{Id: "call-1", Name: "weather", ArgumentsJson: `{"city":"Paris"}`}}}}}}},
			{Role: "tool", TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{ToolCallId: "call-1", ToolName: "weather", Result: toolResult}}}}},
		},
		Tools: []*runtimev1.ToolSpec{tool}, ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED,
	}
	serialized, err := LlamaStructuredOutputRequestSerializer(spec, true)
	if err != nil {
		t.Fatalf("serialize tools round-trip: %v", err)
	}
	var body map[string]any
	if err := json.Unmarshal(serialized.Payload, &body); err != nil {
		t.Fatal(err)
	}
	if serialized.ContentType != "application/json" || body["tool_choice"] != "required" || body["stream"] != true {
		t.Fatalf("serialized tool request = %#v", body)
	}
	messages, _ := body["messages"].([]any)
	if len(messages) != 4 {
		t.Fatalf("serialized messages = %#v", messages)
	}
	assistant, _ := messages[2].(map[string]any)
	toolMessage, _ := messages[3].(map[string]any)
	if len(assistant["tool_calls"].([]any)) != 1 || toolMessage["tool_call_id"] != "call-1" || toolMessage["content"] != `"sunny"` {
		t.Fatalf("serialized round-trip messages = %#v / %#v", assistant, toolMessage)
	}

	reasoning := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Solve it."}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 32},
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	serialized, err = LlamaStructuredOutputRequestSerializer(reasoning, false)
	if err != nil {
		t.Fatalf("serialize reasoning: %v", err)
	}
	if err := json.Unmarshal(serialized.Payload, &body); err != nil {
		t.Fatal(err)
	}
	if body["reasoning_budget_tokens"] != float64(32) || body["reasoning_format"] != "deepseek" {
		t.Fatalf("serialized reasoning request = %#v", body)
	}
}

func TestGemma4BehaviorSerializerLowersNamedChoiceToOneRequiredTool(t *testing.T) {
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Use lookup."}},
		Tools: []*runtimev1.ToolSpec{
			gemma4ToolForTest(t, "weather"),
			gemma4ToolForTest(t, "lookup"),
		},
		ToolChoice:     runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL,
		ToolChoiceName: "lookup",
	}
	serialized, err := LlamaStructuredOutputRequestSerializer(spec, false)
	if err != nil {
		t.Fatal(err)
	}
	var body map[string]any
	if err := json.Unmarshal(serialized.Payload, &body); err != nil {
		t.Fatal(err)
	}
	tools, _ := body["tools"].([]any)
	if len(tools) != 1 {
		t.Fatalf("named tool choice tools = %#v", tools)
	}
	tool, _ := tools[0].(map[string]any)
	function, _ := tool["function"].(map[string]any)
	if body["tool_choice"] != "required" || function["name"] != "lookup" {
		t.Fatalf("named tool choice mapping = %#v", body)
	}
}

func TestGemma4BehaviorSerializerProjectsResultsInAnOrderedAssistantTurn(t *testing.T) {
	items := []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "Checking.\n"}}}}}}
	for _, id := range []string{"first", "second"} {
		items = append(items, &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: &runtimev1.ToolCall{Id: id, Name: "weather", ArgumentsJson: `{"city":"Paris"}`}}}}})
	}
	for _, id := range []string{"first", "second"} {
		items = append(items, &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{ToolCallId: id, ToolName: "weather", Result: structpb.NewStringValue(id)}}})
	}
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Compare weather."}, {Role: "assistant", TurnItems: items}},
		Tools: []*runtimev1.ToolSpec{gemma4ToolForTest(t, "weather")},
	}
	serialized, err := LlamaStructuredOutputRequestSerializer(spec, true)
	if err != nil {
		t.Fatal(err)
	}
	var body struct {
		Messages []map[string]any `json:"messages"`
	}
	if err := json.Unmarshal(serialized.Payload, &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Messages) != 4 || body.Messages[1]["role"] != "assistant" || body.Messages[1]["content"] != "Checking.\n" ||
		len(body.Messages[1]["tool_calls"].([]any)) != 2 || body.Messages[2]["role"] != "tool" || body.Messages[2]["tool_call_id"] != "first" ||
		body.Messages[3]["role"] != "tool" || body.Messages[3]["tool_call_id"] != "second" || len(spec.Input[1].TurnItems) != 5 {
		t.Fatalf("ordered result projection = %+v", body.Messages)
	}
}

func TestGemma4BehaviorParsersNormalizeParallelCallsAndHiddenReasoning(t *testing.T) {
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "Compare weather."}},
		Tools:      []*runtimev1.ToolSpec{gemma4ToolForTest(t, "weather")},
		ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED,
	}
	payload, _ := json.Marshal(map[string]any{
		"choices": []any{map[string]any{
			"finish_reason": "tool_calls",
			"message": map[string]any{"content": nil, "tool_calls": []any{
				map[string]any{"id": "call-1", "type": "function", "function": map[string]any{"name": "weather", "arguments": `{"city":"Paris"}`}},
				map[string]any{"id": "call-2", "type": "function", "function": map[string]any{"name": "weather", "arguments": `{"city":"Berlin"}`}},
			}},
		}},
		"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 8},
	})
	result, err := LlamaTextBehaviorNonStreamParser(payload, spec)
	if err != nil || len(result.Items) != 2 || result.Items[0].ToolCall.GetId() != "call-1" || result.Items[1].ToolCall.GetId() != "call-2" ||
		result.FinishReason != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		t.Fatalf("parallel non-stream result = %+v err=%v", result, err)
	}

	reasoningSpec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Answer."}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 16},
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	payload, _ = json.Marshal(map[string]any{"choices": []any{map[string]any{
		"finish_reason": "stop", "message": map[string]any{"reasoning_content": "private", "content": "public"},
	}}})
	result, err = LlamaTextBehaviorNonStreamParser(payload, reasoningSpec)
	if err != nil || len(result.Items) != 1 || result.Items[0].Kind != textbehavior.OrderedItemText || result.Items[0].Text != "public" {
		t.Fatalf("hidden reasoning result = %+v err=%v", result, err)
	}
}

func TestGemma4BehaviorStreamKeepsParallelFragmentsPrivateUntilComplete(t *testing.T) {
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "Compare weather."}},
		Tools:      []*runtimev1.ToolSpec{gemma4ToolForTest(t, "weather")},
		ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED,
	}
	assembler, err := LlamaTextBehaviorStreamAssembler(spec)
	if err != nil {
		t.Fatal(err)
	}
	first := gemma4ChunkForTest(t, map[string]any{"tool_calls": []any{
		map[string]any{"index": 0, "id": "call-1", "type": "function", "function": map[string]any{"name": "weather", "arguments": `{"city":"Pa`}},
		map[string]any{"index": 1, "id": "call-2", "type": "function", "function": map[string]any{"name": "weather", "arguments": `{"city":"Ber`}},
	}}, nil)
	deltas, err := assembler.Append(first)
	if err != nil {
		t.Fatal(err)
	}
	for _, delta := range deltas {
		if delta.HasPublicPayload() {
			t.Fatalf("private tool fragment leaked: %+v", delta)
		}
	}
	second := gemma4ChunkForTest(t, map[string]any{"tool_calls": []any{
		map[string]any{"index": 0, "function": map[string]any{"arguments": `ris"}`}},
		map[string]any{"index": 1, "function": map[string]any{"arguments": `lin"}`}},
	}}, nil)
	if _, err := assembler.Append(second); err != nil {
		t.Fatal(err)
	}
	final := gemma4ChunkForTest(t, map[string]any{}, "tool_calls")
	deltas, err = assembler.Append(final)
	if err != nil || len(deltas) != 2 || deltas[0].ToolCall.GetId() != "call-1" || deltas[1].ToolCall.GetId() != "call-2" {
		t.Fatalf("completed stream deltas = %+v err=%v", deltas, err)
	}
	result, err := assembler.Finish()
	if err != nil || len(result.Items) != 2 {
		t.Fatalf("stream result = %+v err=%v", result, err)
	}
}

func TestGemma4BehaviorStreamAcceptsHiddenReasoningThenUsageTail(t *testing.T) {
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "What is 8 times 8?"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 32},
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	assembler, err := LlamaTextBehaviorStreamAssembler(spec)
	if err != nil {
		t.Fatal(err)
	}
	for _, reasoning := range []string{"We need answer.", " Eight times eight is sixty-four."} {
		deltas, appendErr := assembler.Append(gemma4ChunkForTest(t, map[string]any{"reasoning_content": reasoning}, nil))
		if appendErr != nil || len(deltas) != 0 {
			t.Fatalf("hidden reasoning chunk deltas=%+v err=%v", deltas, appendErr)
		}
	}
	for _, content := range []string{"6", "4"} {
		if _, err := assembler.Append(gemma4ChunkForTest(t, map[string]any{"content": content}, nil)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := assembler.Append(gemma4ChunkForTest(t, map[string]any{}, "stop")); err != nil {
		t.Fatal(err)
	}
	usageTail, err := json.Marshal(map[string]any{
		"choices": []any{},
		"usage":   map[string]any{"prompt_tokens": 31, "completion_tokens": 18, "total_tokens": 49},
	})
	if err != nil {
		t.Fatal(err)
	}
	if deltas, err := assembler.Append(usageTail); err != nil || len(deltas) != 0 {
		t.Fatalf("usage tail deltas=%+v err=%v", deltas, err)
	}
	result, err := assembler.Finish()
	if err != nil || len(result.Items) != 1 || result.Items[0].Kind != textbehavior.OrderedItemText || result.Items[0].Text != "64" ||
		result.Usage.GetInputTokens() != 31 || result.Usage.GetOutputTokens() != 18 || result.FinishReason != runtimev1.FinishReason_FINISH_REASON_STOP {
		t.Fatalf("hidden reasoning stream result=%+v err=%v", result, err)
	}
}

func TestGemma4BehaviorStreamPreservesWhitespaceAcrossTokenBoundaries(t *testing.T) {
	spec := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Answer."}}}
	assembler, err := LlamaTextBehaviorStreamAssembler(spec)
	if err != nil {
		t.Fatal(err)
	}
	var streamed strings.Builder
	for _, content := range []string{"Hello", " ", "world", "\n", "  next line "} {
		deltas, err := assembler.Append(gemma4ChunkForTest(t, map[string]any{"content": content}, nil))
		if err != nil {
			t.Fatal(err)
		}
		for _, delta := range deltas {
			streamed.WriteString(delta.Text)
		}
	}
	if _, err := assembler.Append(gemma4ChunkForTest(t, map[string]any{}, "stop")); err != nil {
		t.Fatal(err)
	}
	result, err := assembler.Finish()
	const expected = "Hello world\n  next line "
	if err != nil || len(result.Items) != 1 || result.Items[0].Text != expected || streamed.String() != expected {
		t.Fatalf("whitespace changed: stream=%q result=%+v err=%v", streamed.String(), result, err)
	}
}

func TestGemma4JSONObjectActivatesObjectGrammar(t *testing.T) {
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "Extract terms as JSON."}},
		ResponseFormat: &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT},
	}
	for _, stream := range []bool{false, true} {
		serialized, err := LlamaStructuredOutputRequestSerializer(spec, stream)
		if err != nil {
			t.Fatal(err)
		}
		var body struct {
			ResponseFormat struct {
				Type   string         `json:"type"`
				Schema map[string]any `json:"schema"`
			} `json:"response_format"`
		}
		if err := json.Unmarshal(serialized.Payload, &body); err != nil {
			t.Fatal(err)
		}
		// llama.cpp b8645 treats an empty schema as no structured grammar.
		if body.ResponseFormat.Type != "json_object" || body.ResponseFormat.Schema["type"] != "object" {
			t.Fatalf("JSON-object must activate an object grammar (stream=%v): %s", stream, serialized.Payload)
		}
	}
	for _, invalid := range []string{"```json\n{\"terms\":[]}\n```", `[]`} {
		if _, err := LlamaTextBehaviorNonStreamParser(gemma4CompletionForTest(t, invalid, "stop"), spec); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("invalid JSON-object output %q was accepted: %v", invalid, err)
		}
	}
}

func TestGemma4StructuredOutputValidatesCapturedSchema(t *testing.T) {
	schema, err := structpb.NewStruct(map[string]any{
		"type": "object", "properties": map[string]any{"city": map[string]any{"type": "string"}},
		"required": []any{"city"}, "additionalProperties": false,
	})
	if err != nil {
		t.Fatal(err)
	}
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "Return a city."}},
		ResponseFormat: &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA, JsonSchema: schema, SchemaName: "city", Strict: true},
	}
	valid := gemma4CompletionForTest(t, `{"city":"Paris"}`, "stop")
	result, err := LlamaTextBehaviorNonStreamParser(valid, spec)
	if err != nil || len(result.Items) != 1 {
		t.Fatalf("valid schema result = %+v err=%v", result, err)
	}
	invalid := gemma4CompletionForTest(t, `{"city":7}`, "stop")
	if _, err := LlamaTextBehaviorNonStreamParser(invalid, spec); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("invalid schema output error = %v", err)
	}
	remote, _ := structpb.NewStruct(map[string]any{"$ref": "https://example.invalid/schema.json"})
	spec.ResponseFormat.JsonSchema = remote
	if _, err := LlamaStructuredOutputRequestSerializer(spec, false); err == nil {
		t.Fatal("remote schema reference was accepted")
	}
}

func TestGemma4ThinkingIsARequestFieldSoEveryModeSharesOneProcessAndHidesRawOnlyExhaustion(t *testing.T) {
	templateIdentity := "sha256:" + strings.Repeat("c", 64)
	main := InvocationExactBinding{
		RequirementID: MainGGUFRequirementID, ModelAssetID: "main", AbsolutePath: filepath.Join(t.TempDir(), "main.gguf"),
		VerifiedContentID: "sha256:" + strings.Repeat("a", 64), EntrySHA256: strings.Repeat("b", 64), TemplateIdentity: templateIdentity,
	}
	adapter, err := textbehavior.NewAdapter(textbehavior.AdapterCapture{
		AdapterID: "llama.openai_chat", Version: "1", RequestSerializerID: "request/v1", NonStreamParserID: "sync/v1", StreamAssemblerID: "stream/v1",
		RequiredTemplateIdentity: templateIdentity, ProcessIdentityImpact: textbehavior.ProcessIdentityUnaffected,
	}, LlamaStructuredOutputRequestSerializer, LlamaTextBehaviorNonStreamParser, LlamaTextBehaviorStreamAssembler)
	if err != nil {
		t.Fatal(err)
	}
	planFor := func(spec *runtimev1.TextGenerateScenarioSpec) *TextInvocationPlan {
		plan, err := (LlamaTextDriver{}).PlanTextInvocation(TextInvocationInput{
			ModelContextWindowTokens: 32768, ExactBindings: []InvocationExactBinding{main},
			BehaviorMatch: llamaBehaviorMatchFactsForTest(main), BehaviorAdapter: adapter, Request: spec,
		})
		if err != nil {
			t.Fatal(err)
		}
		return plan
	}
	plainPlan, err := (LlamaTextDriver{}).PlanTextInvocation(TextInvocationInput{
		ModelContextWindowTokens: 32768, ExactBindings: []InvocationExactBinding{main}, BehaviorMatch: llamaBehaviorMatchFactsForTest(main),
		Request: &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "plain"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	toolPlan := planFor(&runtimev1.TextGenerateScenarioSpec{
		Input:     []*runtimev1.ChatMessage{{Role: "user", Content: "tool"}},
		Tools:     []*runtimev1.ToolSpec{gemma4ToolForTest(t, "weather")},
		Reasoning: &runtimev1.ReasoningConfig{Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED},
	})
	reasoningSpec := &runtimev1.TextGenerateScenarioSpec{
		Input:     []*runtimev1.ChatMessage{{Role: "user", Content: "reason"}},
		Reasoning: &runtimev1.ReasoningConfig{Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED, Intensity: &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 8}, Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN},
	}
	reasoningPlan := planFor(reasoningSpec)
	for name, plan := range map[string]*TextInvocationPlan{"tool": toolPlan, "reasoning": reasoningPlan} {
		if plan.ProcessKey() != plainPlan.ProcessKey() || !slices.Equal(plan.ProcessArgs(), plainPlan.ProcessArgs()) {
			t.Fatalf("%s request needs its own process: args=%q plain=%q", name, plan.ProcessArgs(), plainPlan.ProcessArgs())
		}
	}
	if !strings.HasPrefix(strings.Join(plainPlan.ProcessArgs(), " "), "--reasoning off ") {
		t.Fatalf("launch default must be thinking off: %q", plainPlan.ProcessArgs())
	}
	for name, want := range map[string]struct {
		plan     *TextInvocationPlan
		thinking bool
	}{"tool": {toolPlan, false}, "reasoning": {reasoningPlan, true}} {
		var body struct {
			Kwargs struct {
				EnableThinking *bool `json:"enable_thinking"`
			} `json:"chat_template_kwargs"`
		}
		if err := json.Unmarshal(want.plan.RequestBody(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Kwargs.EnableThinking == nil || *body.Kwargs.EnableThinking != want.thinking {
			t.Fatalf("%s request must state enable_thinking=%v, got %s", name, want.thinking, want.plan.RequestBody())
		}
	}
	invocation, err := adapter.Bind(reasoningSpec)
	if err != nil {
		t.Fatal(err)
	}
	rawOnly := gemma4CompletionForTestWithReasoning(t, "", "private", "length")
	if _, err := invocation.ParseNonStream(rawOnly); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE {
		t.Fatalf("raw-only exhausted reasoning error = %v", err)
	}
}

func gemma4ToolForTest(t *testing.T, name string) *runtimev1.ToolSpec {
	t.Helper()
	schema, err := structpb.NewStruct(map[string]any{
		"type": "object", "properties": map[string]any{"city": map[string]any{"type": "string"}},
		"required": []any{"city"}, "additionalProperties": false,
	})
	if err != nil {
		t.Fatal(err)
	}
	return &runtimev1.ToolSpec{Name: name, Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, InputSchema: schema}
}

func gemma4ChunkForTest(t *testing.T, delta map[string]any, finish any) []byte {
	t.Helper()
	payload, err := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": delta, "finish_reason": finish}}})
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

func gemma4CompletionForTest(t *testing.T, content, finish string) []byte {
	return gemma4CompletionForTestWithReasoning(t, content, "", finish)
}

func gemma4CompletionForTestWithReasoning(t *testing.T, content, reasoning, finish string) []byte {
	t.Helper()
	payload, err := json.Marshal(map[string]any{"choices": []any{map[string]any{"finish_reason": finish, "message": map[string]any{"content": content, "reasoning_content": reasoning}}}})
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

func textBehaviorReasonForDriverTest(err error) runtimev1.ReasonCode {
	if err == nil {
		return runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED
	}
	reason, _ := grpcerr.ExtractReasonCode(err)
	return reason
}

func TestLlamaModelDefaultEnablesThinkingWithoutInventingIntensity(t *testing.T) {
	for _, activation := range []runtimev1.ReasoningActivation{runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE, runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED} {
		req, err := serializeLlamaOpenAIChatRequest(&runtimev1.TextGenerateScenarioSpec{
			Input:     []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}},
			Reasoning: &runtimev1.ReasoningConfig{Activation: activation, Intensity: &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_MODEL_DEFAULT}},
		}, false, false)
		if err != nil {
			t.Fatal(err)
		}
		var body map[string]any
		if err := json.Unmarshal(req.Payload, &body); err != nil {
			t.Fatal(err)
		}
		params := body["chat_template_kwargs"].(map[string]any)
		if params["enable_thinking"] != true || params["reasoning_effort"] != nil || body["reasoning_budget_tokens"] != nil {
			t.Fatalf("unexpected native intensity %v", body)
		}
	}
}
