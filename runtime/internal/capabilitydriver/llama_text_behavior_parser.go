package capabilitydriver

import (
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
)

func llamaApplySampling(body map[string]any, spec *runtimev1.TextGenerateScenarioSpec) {
	if spec.Temperature != nil {
		body["temperature"] = spec.GetTemperature()
	}
	if spec.TopP != nil {
		body["top_p"] = spec.GetTopP()
	}
	if spec.MaxTokens != nil {
		body["max_tokens"] = spec.GetMaxTokens()
	}
	if spec.TopK != nil {
		body["top_k"] = spec.GetTopK()
	}
	if spec.PresencePenalty != nil {
		body["presence_penalty"] = spec.GetPresencePenalty()
	}
	if spec.FrequencyPenalty != nil {
		body["frequency_penalty"] = spec.GetFrequencyPenalty()
	}
	if len(spec.GetStop()) > 0 {
		body["stop"] = append([]string(nil), spec.GetStop()...)
	}
	if spec.Seed != nil {
		body["seed"] = spec.GetSeed()
	}
}

func llamaBehaviorMessages(spec *runtimev1.TextGenerateScenarioSpec) ([]map[string]any, error) {
	messages := make([]map[string]any, 0, len(spec.GetInput())+1)
	if systemPrompt := spec.GetSystemPrompt(); systemPrompt != "" {
		messages = append(messages, map[string]any{"role": "system", "content": systemPrompt})
	}
	for _, message := range spec.GetInput() {
		if message == nil {
			continue
		}
		if len(message.GetTurnItems()) == 0 {
			projected, ok, err := projectLlamaTextMessage(message)
			if err != nil {
				return nil, err
			}
			if ok {
				messages = append(messages, projected)
			}
			continue
		}
		projected, err := llamaBehaviorTurnMessages(message)
		if err != nil {
			return nil, err
		}
		messages = append(messages, projected...)
	}
	if len(messages) == 0 {
		return nil, fmt.Errorf("llama text behavior request has no renderable input")
	}
	return messages, nil
}

func llamaBehaviorTurnMessages(message *runtimev1.ChatMessage) ([]map[string]any, error) {
	role := strings.TrimSpace(message.GetRole())
	switch role {
	case "assistant":
		// @nimi-authority: rule.nimi.runtime.ai-provider.r119
		// A canonical turn can contain the assistant's calls followed by the
		// external Host's results. Project contiguous roles without reordering
		// those items into the engine's separate assistant/tool messages.
		hasResults := false
		for _, item := range message.GetTurnItems() {
			hasResults = hasResults || item.GetToolResult() != nil
		}
		if hasResults {
			segments := make([]*runtimev1.ChatMessage, 0)
			for _, item := range message.GetTurnItems() {
				itemRole := "assistant"
				if item.GetToolResult() != nil {
					itemRole = "tool"
				}
				if len(segments) == 0 || segments[len(segments)-1].Role != itemRole {
					segments = append(segments, &runtimev1.ChatMessage{Role: itemRole})
				}
				segment := segments[len(segments)-1]
				segment.TurnItems = append(segment.TurnItems, item)
			}
			projected := make([]map[string]any, 0, len(segments))
			for _, segment := range segments {
				values, err := llamaBehaviorTurnMessages(segment)
				if err != nil {
					return nil, err
				}
				projected = append(projected, values...)
			}
			return projected, nil
		}
		var text strings.Builder
		toolCalls := make([]map[string]any, 0)
		seenToolCall := false
		for _, item := range message.GetTurnItems() {
			if item == nil || item.GetOutput() == nil {
				return nil, llamaBehaviorInvalidRequest("assistant behavior transcript item is invalid")
			}
			switch value := item.GetOutput().GetItem().(type) {
			case *runtimev1.TextOutputItem_Text:
				if seenToolCall || value.Text == nil || value.Text.GetText() == "" {
					return nil, llamaBehaviorInvalidRequest("assistant text must precede complete tool calls")
				}
				text.WriteString(value.Text.GetText())
			case *runtimev1.TextOutputItem_ToolCall:
				seenToolCall = true
				call := value.ToolCall
				if call == nil || call.GetDynamic() || call.GetProviderMetadata() != nil {
					return nil, llamaBehaviorInvalidRequest("assistant tool call is not portable")
				}
				toolCalls = append(toolCalls, map[string]any{"id": call.GetId(), "type": "function", "function": map[string]any{"name": call.GetName(), "arguments": call.GetArgumentsJson()}})
			default:
				return nil, llamaBehaviorInvalidRequest("assistant reasoning transcript is unsupported by this adapter")
			}
		}
		if text.Len() == 0 && len(toolCalls) == 0 {
			return nil, llamaBehaviorInvalidRequest("assistant behavior transcript is empty")
		}
		projected := map[string]any{"role": "assistant", "content": nil}
		if text.Len() > 0 {
			projected["content"] = text.String()
		}
		if len(toolCalls) > 0 {
			projected["tool_calls"] = toolCalls
		}
		return []map[string]any{projected}, nil
	case "tool":
		projected := make([]map[string]any, 0, len(message.GetTurnItems()))
		for _, item := range message.GetTurnItems() {
			if item == nil {
				return nil, llamaBehaviorInvalidRequest("tool result transcript is unsupported")
			}
			result := item.GetToolResult()
			if result == nil || result.GetPreliminary() || result.GetDynamic() || result.GetProviderMetadata() != nil {
				return nil, llamaBehaviorInvalidRequest("tool result transcript is unsupported")
			}
			content, err := llamaToolResultContent(result)
			if err != nil {
				return nil, err
			}
			projected = append(projected, map[string]any{"role": "tool", "tool_call_id": result.GetToolCallId(), "name": result.GetToolName(), "content": content})
		}
		if len(projected) == 0 {
			return nil, llamaBehaviorInvalidRequest("tool result transcript is empty")
		}
		return projected, nil
	default:
		return nil, llamaBehaviorInvalidRequest("ordered behavior transcript role is unsupported")
	}
}

func llamaToolResultContent(result *runtimev1.ToolResult) (string, error) {
	var value any
	if result.GetResult() != nil {
		value = result.GetResult().AsInterface()
	}
	if result.GetIsError() {
		value = map[string]any{"error": value}
	}
	payload, err := json.Marshal(value)
	if err != nil {
		return "", llamaBehaviorInvalidRequest("tool result is not JSON serializable")
	}
	return string(payload), nil
}

func llamaApplyTools(body map[string]any, spec *runtimev1.TextGenerateScenarioSpec) error {
	if len(spec.GetTools()) == 0 {
		return nil
	}
	selectedToolName := ""
	if spec.GetToolChoice() == runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL {
		selectedToolName = strings.TrimSpace(spec.GetToolChoiceName())
	}
	tools := make([]map[string]any, 0, len(spec.GetTools()))
	for _, tool := range spec.GetTools() {
		if tool == nil || tool.GetKind() != runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION || tool.GetProviderToolId() != "" || tool.GetProviderArgs() != nil || tool.GetProviderMetadata() != nil {
			return llamaBehaviorInvalidRequest("llama text behavior admits only portable function tools")
		}
		if selectedToolName != "" && tool.GetName() != selectedToolName {
			continue
		}
		schema := map[string]any{"type": "object", "properties": map[string]any{}}
		if tool.GetInputSchema() != nil {
			schema = tool.GetInputSchema().AsMap()
		}
		if _, err := textbehavior.CompileJSONSchema(schema); err != nil {
			return llamaBehaviorInvalidRequest("tool input schema is invalid")
		}
		function := map[string]any{"name": tool.GetName(), "parameters": schema}
		if description := strings.TrimSpace(tool.GetDescription()); description != "" {
			function["description"] = description
		}
		tools = append(tools, map[string]any{"type": "function", "function": function})
	}
	body["tools"] = tools
	switch spec.GetToolChoice() {
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_UNSPECIFIED, runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO:
		body["tool_choice"] = "auto"
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE:
		body["tool_choice"] = "none"
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED:
		body["tool_choice"] = "required"
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL:
		if selectedToolName == "" || len(tools) != 1 {
			return llamaBehaviorInvalidRequest("selected tool choice is unavailable")
		}
		body["tool_choice"] = "required"
	default:
		return llamaBehaviorInvalidRequest("tool choice is invalid")
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r123
func llamaApplyResponseFormat(body map[string]any, spec *runtimev1.TextGenerateScenarioSpec) error {
	format := spec.GetResponseFormat()
	if format == nil {
		return nil
	}
	switch format.GetKind() {
	case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_UNSPECIFIED, runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_TEXT:
		return nil
	case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT:
		if format.GetJsonSchema() != nil || format.GetStrict() {
			return llamaBehaviorInvalidRequest("JSON object response format cannot carry a schema or strictness")
		}
		// llama.cpp's autoparser skips structured grammar for the empty schema
		// implied by bare json_object. State the public object constraint
		// explicitly so generation and final validation enforce the same shape.
		body["response_format"] = map[string]any{
			"type": "json_object", "schema": map[string]any{"type": "object"},
		}
		return nil
	case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA:
		if format.GetJsonSchema() == nil || len(format.GetJsonSchema().GetFields()) == 0 {
			return llamaBehaviorInvalidRequest("JSON Schema response format requires a schema")
		}
		schema := format.GetJsonSchema().AsMap()
		if _, err := textbehavior.CompileJSONSchema(schema); err != nil {
			return llamaBehaviorInvalidRequest("response JSON Schema is invalid")
		}
		name := strings.TrimSpace(format.GetSchemaName())
		if name == "" {
			name = "nimi_response"
		}
		wrapper := map[string]any{"name": name, "schema": schema, "strict": format.GetStrict()}
		if description := strings.TrimSpace(format.GetSchemaDescription()); description != "" {
			wrapper["description"] = description
		}
		body["response_format"] = map[string]any{"type": "json_schema", "json_schema": wrapper}
		return nil
	default:
		return llamaBehaviorInvalidRequest("response format is unsupported")
	}
}

// LlamaTextBehaviorNonStreamParser parses a llama-server OpenAI-chat non-stream
// completion payload into normalized text/tool items, hiding private reasoning
// and validating structured output against the captured schema.
func LlamaTextBehaviorNonStreamParser(payload []byte, spec *runtimev1.TextGenerateScenarioSpec) (textbehavior.NormalizedResult, error) {
	root, err := llamaDecodeObject(payload)
	if err != nil {
		return textbehavior.NormalizedResult{}, llamaOutputInvalid()
	}
	choices, ok := root["choices"].([]any)
	if !ok || len(choices) != 1 {
		return textbehavior.NormalizedResult{}, llamaOutputInvalid()
	}
	choice, ok := choices[0].(map[string]any)
	if !ok {
		return textbehavior.NormalizedResult{}, llamaOutputInvalid()
	}
	finish, err := llamaFinishReason(llamaString(choice["finish_reason"]))
	if err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	message, ok := choice["message"].(map[string]any)
	if !ok {
		return textbehavior.NormalizedResult{}, llamaOutputInvalid()
	}
	items := make([]textbehavior.OrderedItem, 0, 1)
	if content := llamaTextContent(message["content"]); content != "" {
		items = append(items, textbehavior.OrderedItem{Kind: textbehavior.OrderedItemText, Text: content})
	}
	toolCalls, err := llamaParseToolCalls(message["tool_calls"], spec)
	if err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	for _, call := range toolCalls {
		items = append(items, textbehavior.OrderedItem{Kind: textbehavior.OrderedItemToolCall, ToolCall: call})
	}
	if len(toolCalls) > 0 && finish != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		return textbehavior.NormalizedResult{}, llamaOutputInvalid()
	}
	if err := llamaValidateStructuredItems(spec, items); err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	return textbehavior.NormalizedResult{
		Items: items, FinishReason: finish, Usage: LlamaTextTokenUsage(root["usage"]), ComputeMS: LlamaTextComputeMS(root),
	}, nil
}

func llamaParseToolCalls(value any, spec *runtimev1.TextGenerateScenarioSpec) ([]*runtimev1.ToolCall, error) {
	if value == nil {
		return nil, nil
	}
	rows, ok := value.([]any)
	if !ok || len(rows) == 0 {
		return nil, llamaToolCallInvalid()
	}
	out := make([]*runtimev1.ToolCall, 0, len(rows))
	seen := map[string]struct{}{}
	for _, row := range rows {
		item, ok := row.(map[string]any)
		if !ok || (item["type"] != nil && llamaString(item["type"]) != "function") {
			return nil, llamaToolCallInvalid()
		}
		function, ok := item["function"].(map[string]any)
		if !ok {
			return nil, llamaToolCallInvalid()
		}
		id, name := llamaString(item["id"]), llamaString(function["name"])
		arguments, _ := function["arguments"].(string)
		if id == "" || name == "" || strings.TrimSpace(arguments) == "" {
			return nil, llamaToolCallInvalid()
		}
		if _, duplicate := seen[id]; duplicate {
			return nil, llamaToolCallInvalid()
		}
		tool := llamaDeclaredTool(spec, name)
		if tool == nil || llamaValidateToolArguments(tool, arguments) != nil {
			return nil, llamaToolCallInvalid()
		}
		seen[id] = struct{}{}
		out = append(out, &runtimev1.ToolCall{Id: id, Name: name, ArgumentsJson: strings.TrimSpace(arguments)})
	}
	return out, nil
}

// LlamaTextBehaviorStreamAssembler builds a streaming fragment assembler for
// llama-server OpenAI-chat SSE chunks.
func LlamaTextBehaviorStreamAssembler(spec *runtimev1.TextGenerateScenarioSpec) (textbehavior.StreamFragmentAssembler, error) {
	if spec == nil {
		return nil, llamaBehaviorInvalidRequest("llama stream request is missing")
	}
	for _, tool := range spec.GetTools() {
		if tool != nil && tool.GetInputSchema() != nil {
			if _, err := textbehavior.CompileJSONSchema(tool.GetInputSchema().AsMap()); err != nil {
				return nil, llamaBehaviorInvalidRequest("tool input schema is invalid")
			}
		}
	}
	return &llamaStreamAssembler{spec: spec, ordered: textbehavior.NewOrderedStreamAssembler(spec.GetTools(), llamaValidateToolArguments), toolItems: map[int]uint32{}, openItems: map[uint32]textbehavior.OrderedItemKind{}}, nil
}

type llamaStreamAssembler struct {
	spec      *runtimev1.TextGenerateScenarioSpec
	ordered   *textbehavior.OrderedStreamAssembler
	textItem  *uint32
	toolItems map[int]uint32
	openItems map[uint32]textbehavior.OrderedItemKind
	nextItem  uint32
	usage     *runtimev1.UsageStats
	computeMS int64
	finish    runtimev1.FinishReason
	sealed    bool
	usageTail bool
}

func (assembler *llamaStreamAssembler) Append(payload []byte) ([]textbehavior.OrderedDelta, error) {
	if assembler == nil {
		return nil, llamaOutputInvalid()
	}
	root, err := llamaDecodeObject(payload)
	if err != nil {
		return nil, llamaOutputInvalid()
	}
	usage := LlamaTextTokenUsage(root["usage"])
	computeMS := LlamaTextComputeMS(root)
	choices, ok := root["choices"].([]any)
	if assembler.sealed {
		_, hasUsage := root["usage"].(map[string]any)
		if !ok || len(choices) != 0 || (!hasUsage && computeMS == 0) || assembler.usageTail {
			return nil, llamaOutputInvalid()
		}
	}
	if usage != nil {
		assembler.usage = usage
	}
	if computeMS > 0 {
		assembler.computeMS = computeMS
	}
	if assembler.sealed {
		assembler.usageTail = true
		return nil, nil
	}
	if !ok {
		return nil, llamaOutputInvalid()
	}
	if len(choices) == 0 {
		return nil, nil
	}
	if len(choices) != 1 {
		return nil, llamaOutputInvalid()
	}
	choice, ok := choices[0].(map[string]any)
	if !ok {
		return nil, llamaOutputInvalid()
	}
	deltas := make([]textbehavior.OrderedDelta, 0)
	delta, _ := choice["delta"].(map[string]any)
	if content := llamaTextContent(delta["content"]); content != "" {
		index, err := assembler.ensureTextItem()
		if err != nil {
			return nil, err
		}
		part, err := assembler.ordered.AppendFragment(textbehavior.PrivateFragment{ItemIndex: index, Kind: textbehavior.OrderedItemText, Text: content})
		if err != nil {
			return nil, err
		}
		deltas = append(deltas, part...)
	}
	toolDeltas, err := assembler.appendToolFragments(delta["tool_calls"])
	if err != nil {
		return nil, err
	}
	deltas = append(deltas, toolDeltas...)
	if rawFinish := llamaString(choice["finish_reason"]); rawFinish != "" {
		assembler.finish, err = llamaFinishReason(rawFinish)
		if err != nil {
			return nil, err
		}
		sealed, err := assembler.sealOpenItems()
		if err != nil {
			return nil, err
		}
		deltas = append(deltas, sealed...)
		assembler.sealed = true
	}
	return deltas, nil
}

func (assembler *llamaStreamAssembler) ensureTextItem() (uint32, error) {
	if assembler.textItem != nil {
		return *assembler.textItem, nil
	}
	if len(assembler.toolItems) > 0 {
		return 0, llamaOutputInvalid()
	}
	index := assembler.nextItem
	assembler.nextItem++
	assembler.textItem = &index
	assembler.openItems[index] = textbehavior.OrderedItemText
	return index, nil
}

func (assembler *llamaStreamAssembler) appendToolFragments(value any) ([]textbehavior.OrderedDelta, error) {
	if value == nil {
		return nil, nil
	}
	rows, ok := value.([]any)
	if !ok {
		return nil, llamaToolCallInvalid()
	}
	type fragment struct {
		engineIndex         int
		id, name, arguments string
	}
	fragments := make([]fragment, 0, len(rows))
	for _, row := range rows {
		item, ok := row.(map[string]any)
		if !ok || (item["type"] != nil && llamaString(item["type"]) != "function") {
			return nil, llamaToolCallInvalid()
		}
		engineIndex, ok := llamaInteger(item["index"])
		if !ok || engineIndex < 0 || engineIndex > 31 {
			return nil, llamaToolCallInvalid()
		}
		function, _ := item["function"].(map[string]any)
		arguments, _ := function["arguments"].(string)
		fragments = append(fragments, fragment{engineIndex: engineIndex, id: llamaRawString(item["id"]), name: llamaRawString(function["name"]), arguments: arguments})
	}
	sort.SliceStable(fragments, func(i, j int) bool { return fragments[i].engineIndex < fragments[j].engineIndex })
	deltas := make([]textbehavior.OrderedDelta, 0, len(fragments))
	for _, value := range fragments {
		itemIndex, exists := assembler.toolItems[value.engineIndex]
		if !exists {
			if value.engineIndex != len(assembler.toolItems) {
				return nil, llamaToolCallInvalid()
			}
			itemIndex = assembler.nextItem
			assembler.nextItem++
			assembler.toolItems[value.engineIndex] = itemIndex
			assembler.openItems[itemIndex] = textbehavior.OrderedItemToolCall
		}
		part, err := assembler.ordered.AppendFragment(textbehavior.PrivateFragment{ItemIndex: itemIndex, Kind: textbehavior.OrderedItemToolCall, ToolCall: &textbehavior.ToolCallFragment{IDPart: value.id, NamePart: value.name, ArgumentsJSONPart: value.arguments}})
		if err != nil {
			return nil, err
		}
		deltas = append(deltas, part...)
	}
	return deltas, nil
}

func (assembler *llamaStreamAssembler) sealOpenItems() ([]textbehavior.OrderedDelta, error) {
	indices := make([]int, 0, len(assembler.openItems))
	for index := range assembler.openItems {
		indices = append(indices, int(index))
	}
	sort.Ints(indices)
	deltas := make([]textbehavior.OrderedDelta, 0, len(indices))
	for _, raw := range indices {
		index := uint32(raw)
		kind := assembler.openItems[index]
		fragment := textbehavior.PrivateFragment{ItemIndex: index, Kind: kind, Complete: true}
		if kind == textbehavior.OrderedItemToolCall {
			fragment.ToolCall = &textbehavior.ToolCallFragment{}
		}
		part, err := assembler.ordered.AppendFragment(fragment)
		if err != nil {
			return nil, err
		}
		deltas = append(deltas, part...)
		delete(assembler.openItems, index)
	}
	return deltas, nil
}

func (assembler *llamaStreamAssembler) Finish() (textbehavior.NormalizedResult, error) {
	if assembler == nil || !assembler.sealed || assembler.finish == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		return textbehavior.NormalizedResult{}, llamaOutputInvalid()
	}
	items, err := assembler.ordered.FinishItems()
	if err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	if assembler.finish == runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		hasCall := false
		for _, item := range items {
			hasCall = hasCall || item.Kind == textbehavior.OrderedItemToolCall
		}
		if !hasCall {
			return textbehavior.NormalizedResult{}, llamaOutputInvalid()
		}
	}
	if err := llamaValidateStructuredItems(assembler.spec, items); err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	return textbehavior.NormalizedResult{Items: items, Usage: assembler.usage, ComputeMS: assembler.computeMS, FinishReason: assembler.finish}, nil
}

func llamaValidateStructuredItems(spec *runtimev1.TextGenerateScenarioSpec, items []textbehavior.OrderedItem) error {
	format := spec.GetResponseFormat()
	if format == nil || format.GetKind() == runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_UNSPECIFIED || format.GetKind() == runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_TEXT {
		return nil
	}
	var text strings.Builder
	for _, item := range items {
		if item.Kind != textbehavior.OrderedItemText {
			return llamaOutputInvalid()
		}
		text.WriteString(item.Text)
	}
	var instance any
	if err := llamaDecodeJSON([]byte(strings.TrimSpace(text.String())), &instance); err != nil {
		return llamaOutputInvalid()
	}
	switch format.GetKind() {
	case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT:
		if _, ok := instance.(map[string]any); !ok {
			return llamaOutputInvalid()
		}
		return nil
	case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA:
		if format.GetJsonSchema() == nil {
			return llamaOutputInvalid()
		}
		schema, err := textbehavior.CompileJSONSchema(format.GetJsonSchema().AsMap())
		if err != nil || schema.Validate(instance) != nil {
			return llamaOutputInvalid()
		}
		return nil
	default:
		return llamaOutputInvalid()
	}
}

func llamaValidateToolArguments(tool *runtimev1.ToolSpec, arguments string) error {
	if err := textbehavior.ValidateToolArguments(tool, arguments); err != nil {
		return llamaToolCallInvalid()
	}
	return nil
}

func llamaDeclaredTool(spec *runtimev1.TextGenerateScenarioSpec, name string) *runtimev1.ToolSpec {
	for _, tool := range spec.GetTools() {
		if tool != nil && tool.GetName() == name {
			return tool
		}
	}
	return nil
}

func llamaTextContent(value any) string {
	switch typed := value.(type) {
	case string:
		return typed
	case []any:
		var result strings.Builder
		for _, raw := range typed {
			part, _ := raw.(map[string]any)
			if text := llamaRawString(part["text"]); text != "" {
				result.WriteString(text)
			}
		}
		return result.String()
	default:
		return ""
	}
}

func llamaFinishReason(value string) (runtimev1.FinishReason, error) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "stop":
		return runtimev1.FinishReason_FINISH_REASON_STOP, nil
	case "length", "max_tokens":
		return runtimev1.FinishReason_FINISH_REASON_LENGTH, nil
	case "tool_calls", "function_call":
		return runtimev1.FinishReason_FINISH_REASON_TOOL_CALL, nil
	case "content_filter":
		return runtimev1.FinishReason_FINISH_REASON_CONTENT_FILTER, nil
	default:
		return runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED, llamaOutputInvalid()
	}
}

func llamaDecodeObject(payload []byte) (map[string]any, error) {
	var root map[string]any
	if err := llamaDecodeJSON(payload, &root); err != nil || root == nil {
		return nil, fmt.Errorf("invalid JSON object")
	}
	return root, nil
}

func llamaDecodeJSON(payload []byte, destination any) error {
	decoder := json.NewDecoder(strings.NewReader(string(payload)))
	decoder.UseNumber()
	if err := decoder.Decode(destination); err != nil {
		return err
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		if err == nil {
			return fmt.Errorf("multiple JSON values")
		}
		return err
	}
	return nil
}

func llamaInteger(value any) (int, bool) {
	switch typed := value.(type) {
	case json.Number:
		integer, err := typed.Int64()
		return int(integer), err == nil && integer >= 0 && int64(int(integer)) == integer
	case float64:
		integer := int(typed)
		return integer, float64(integer) == typed && integer >= 0
	default:
		return 0, false
	}
}

func llamaRawString(value any) string { text, _ := value.(string); return text }
func llamaString(value any) string    { return strings.TrimSpace(llamaRawString(value)) }
func llamaBehaviorInvalidRequest(message string) error {
	return fmt.Errorf("llama text behavior request: %s", message)
}
func llamaOutputInvalid() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}
func llamaToolCallInvalid() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_TOOL_CALL_INVALID)
}

func llamaBehaviorReasoningEnabled(spec *runtimev1.TextGenerateScenarioSpec) bool {
	if spec == nil || spec.GetReasoning() == nil {
		return false
	}
	switch spec.GetReasoning().GetActivation() {
	case runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE, runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED:
		return true
	default:
		return false
	}
}
