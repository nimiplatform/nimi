package ai

import (
	"context"
	"encoding/json"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

type cloudTextResult struct {
	Items        []textbehavior.OrderedItem
	Text         string
	ToolCalls    []*runtimev1.ToolCall
	Usage        *runtimev1.UsageStats
	FinishReason runtimev1.FinishReason
}

func applyCloudTextDefaults(spec *runtimev1.TextGenerateScenarioSpec, defaults *structpb.Struct) error {
	if spec == nil || defaults == nil || len(defaults.GetFields()) == 0 {
		return nil
	}
	fields := defaults.GetFields()
	if spec.Temperature == nil {
		if v, ok := defaultFloat64(fields, "temperature"); ok {
			spec.Temperature = proto.Float32(float32(v))
		}
	}
	if spec.TopP == nil {
		if v, ok := defaultFloat64(fields, "top_p", "topP"); ok {
			spec.TopP = proto.Float32(float32(v))
		}
	}
	if spec.MaxTokens == nil {
		if v, ok := defaultInt32(fields, "max_tokens", "maxTokens"); ok {
			spec.MaxTokens = proto.Int32(v)
		}
	}
	if spec.Seed == nil {
		if v, ok := defaultInt64(fields, "seed"); ok {
			spec.Seed = proto.Int64(v)
		}
	}
	if len(spec.GetStop()) == 0 {
		if stop := defaultStringSlice(fields, "stop"); len(stop) > 0 {
			spec.Stop = stop
		}
	}
	return applyTextReasoningDefault(spec, defaults)
}

func buildCloudTextRequestWithMedia(
	spec *runtimev1.TextGenerateScenarioSpec,
	capturedMedia mediacustody.ResolvedMedia,
	partMediaOrdinals map[textMediaPartKey]int,
) (*nimillm.TextRequest, mediacustody.ResolvedMedia) {
	req := &nimillm.TextRequest{
		SystemPrompt: spec.GetSystemPrompt(),
		Stop:         append([]string(nil), spec.GetStop()...),
	}
	if spec.MaxTokens != nil {
		v := spec.GetMaxTokens()
		req.MaxTokens = &v
	}
	if spec.Temperature != nil {
		v := spec.GetTemperature()
		req.Temperature = &v
	}
	if spec.TopP != nil {
		v := spec.GetTopP()
		req.TopP = &v
	}
	if spec.Seed != nil {
		v := spec.GetSeed()
		req.Seed = &v
	}

	if len(spec.GetTools()) > 0 {
		req.Tools = make([]nimillm.TextToolDefinition, 0, len(spec.GetTools()))
		for _, tool := range spec.GetTools() {
			if tool == nil {
				continue
			}
			var schemaRaw json.RawMessage
			if tool.GetInputSchema() != nil {
				if encoded, err := json.Marshal(tool.GetInputSchema().AsMap()); err == nil {
					schemaRaw = encoded
				}
			}
			req.Tools = append(req.Tools, nimillm.TextToolDefinition{
				Name:                 strings.TrimSpace(tool.GetName()),
				Description:          strings.TrimSpace(tool.GetDescription()),
				ParametersJSONSchema: schemaRaw,
			})
		}
	}

	switch spec.GetToolChoice() {
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO:
		req.ToolChoice = &nimillm.TextToolChoice{Mode: "auto"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE:
		req.ToolChoice = &nimillm.TextToolChoice{Mode: "none"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED:
		req.ToolChoice = &nimillm.TextToolChoice{Mode: "required"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL:
		req.ToolChoice = &nimillm.TextToolChoice{Mode: "tool", ToolName: strings.TrimSpace(spec.GetToolChoiceName())}
	}

	if rf := spec.GetResponseFormat(); rf != nil {
		switch rf.GetKind() {
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT:
			req.StructuredOutput = &nimillm.TextStructuredOutput{Mode: "json_object"}
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA:
			var schemaRaw json.RawMessage
			if rf.GetJsonSchema() != nil {
				if encoded, err := json.Marshal(rf.GetJsonSchema().AsMap()); err == nil {
					schemaRaw = encoded
				}
			}
			schemaName := strings.TrimSpace(rf.GetSchemaName())
			if schemaName == "" {
				schemaName = "response"
			}
			req.StructuredOutput = &nimillm.TextStructuredOutput{
				Mode:              "json_schema",
				SchemaName:        schemaName,
				SchemaDescription: strings.TrimSpace(rf.GetSchemaDescription()),
				JSONSchema:        schemaRaw,
				Strict:            rf.GetStrict(),
			}
		}
	}

	if r := spec.GetReasoning(); r != nil {
		opt := &nimillm.TextReasoningOptions{}
		switch r.GetActivation() {
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED:
			opt.Mode = "off"
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED:
			opt.Mode = "on"
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE:
			opt.Mode = "default"
		default:
			opt.Mode = "default"
		}
		if r.GetPresentation() == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY {
			opt.IncludeSummary = true
		} else if r.GetPresentation() == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN && opt.Mode == "default" {
			opt.Mode = "hidden"
		}
		switch intensity := r.GetIntensity().(type) {
		case *runtimev1.ReasoningConfig_Effort:
			opt.Effort = cloudReasoningEffortString(intensity.Effort)
		case *runtimev1.ReasoningConfig_ExactBudgetTokens:
			v := int32(intensity.ExactBudgetTokens)
			opt.BudgetTokens = &v
		}
		req.Reasoning = opt
	}

	for msgIdx, msg := range spec.GetInput() {
		if msg == nil {
			continue
		}
		role := cloudTextMessageRole(msg.GetRole())
		if len(msg.GetTurnItems()) > 0 {
			var assistantParts []nimillm.TextContentPart
			pendingToolSigs := map[string]string{}
			var pendingUnnamedToolSigs []string
			flushAssistant := func() {
				if len(pendingToolSigs) > 0 || len(pendingUnnamedToolSigs) > 0 {
					for i := range assistantParts {
						if assistantParts[i].Kind != nimillm.TextContentPartKindToolCall || assistantParts[i].ToolCall == nil || assistantParts[i].ToolCall.ThoughtSignature != "" {
							continue
						}
						if sig, ok := pendingToolSigs[assistantParts[i].ToolCall.ID]; ok {
							assistantParts[i].ToolCall.ThoughtSignature = sig
							delete(pendingToolSigs, assistantParts[i].ToolCall.ID)
						} else if len(pendingUnnamedToolSigs) > 0 {
							assistantParts[i].ToolCall.ThoughtSignature = pendingUnnamedToolSigs[0]
							pendingUnnamedToolSigs = pendingUnnamedToolSigs[1:]
						}
					}
					for _, sig := range pendingToolSigs {
						assistantParts = append(assistantParts, nimillm.TextContentPart{
							Kind:      nimillm.TextContentPartKindReasoning,
							Reasoning: &nimillm.TextReasoningBlock{Signature: sig},
						})
					}
					for _, sig := range pendingUnnamedToolSigs {
						assistantParts = append(assistantParts, nimillm.TextContentPart{
							Kind:      nimillm.TextContentPartKindReasoning,
							Reasoning: &nimillm.TextReasoningBlock{Signature: sig},
						})
					}
					clear(pendingToolSigs)
					pendingUnnamedToolSigs = nil
				}
				if len(assistantParts) == 0 {
					return
				}
				req.Messages = append(req.Messages, nimillm.TextMessage{
					Role:  role,
					Name:  strings.TrimSpace(msg.GetName()),
					Parts: assistantParts,
				})
				assistantParts = nil
			}
			for _, item := range msg.GetTurnItems() {
				if item == nil {
					continue
				}
				if out := item.GetOutput(); out != nil {
					switch v := out.GetItem().(type) {
					case *runtimev1.TextOutputItem_Text:
						if v.Text != nil && v.Text.GetText() != "" {
							assistantParts = append(assistantParts, nimillm.TextContentPart{
								Kind: nimillm.TextContentPartKindText,
								Text: v.Text.GetText(),
							})
						}
					case *runtimev1.TextOutputItem_ReasoningSummary:
						// Reasoning summaries are display-only projections; wire replay uses ReasoningContinuity.
					case *runtimev1.TextOutputItem_ToolCall:
						if v.ToolCall != nil {
							tcID := v.ToolCall.GetId()
							thoughtSig := ""
							if tcID != "" {
								if sig, ok := pendingToolSigs[tcID]; ok {
									thoughtSig = sig
									delete(pendingToolSigs, tcID)
								}
							}
							if thoughtSig == "" && len(pendingUnnamedToolSigs) > 0 {
								thoughtSig = pendingUnnamedToolSigs[0]
								pendingUnnamedToolSigs = pendingUnnamedToolSigs[1:]
							}
							assistantParts = append(assistantParts, nimillm.TextContentPart{
								Kind: nimillm.TextContentPartKindToolCall,
								ToolCall: &nimillm.TextToolCall{
									ID:               tcID,
									Name:             v.ToolCall.GetName(),
									ArgumentsJSON:    v.ToolCall.GetArgumentsJson(),
									ThoughtSignature: thoughtSig,
								},
							})
						}
					case *runtimev1.TextOutputItem_ReasoningContinuity:
						if v.ReasoningContinuity != nil && len(v.ReasoningContinuity.GetPayload()) > 0 {
							block, sigKind := decodeReasoningContinuityPayload(v.ReasoningContinuity.GetPayload())
							if sigKind == "thought_signature" && block != nil && block.Signature != "" {
								attached := false
								if block.ID != "" {
									for i := range assistantParts {
										if assistantParts[i].Kind == nimillm.TextContentPartKindToolCall &&
											assistantParts[i].ToolCall != nil &&
											assistantParts[i].ToolCall.ID == block.ID &&
											assistantParts[i].ToolCall.ThoughtSignature == "" {
											assistantParts[i].ToolCall.ThoughtSignature = block.Signature
											attached = true
											break
										}
									}
									if !attached {
										pendingToolSigs[block.ID] = block.Signature
									}
								} else {
									pendingUnnamedToolSigs = append(pendingUnnamedToolSigs, block.Signature)
								}
							} else {
								assistantParts = append(assistantParts, nimillm.TextContentPart{
									Kind:      nimillm.TextContentPartKindReasoning,
									Reasoning: block,
								})
							}
						}
					}
					continue
				}
				if tr := item.GetToolResult(); tr != nil {
					flushAssistant()
					content := ""
					if val := tr.GetResult(); val != nil {
						if sv, ok := val.GetKind().(*structpb.Value_StringValue); ok {
							content = sv.StringValue
						} else if encoded, err := json.Marshal(val.AsInterface()); err == nil {
							content = string(encoded)
						}
					}
					req.Messages = append(req.Messages, nimillm.TextMessage{
						Role: nimillm.TextMessageRoleTool,
						Parts: []nimillm.TextContentPart{{
							Kind: nimillm.TextContentPartKindToolResult,
							ToolResult: &nimillm.TextToolResult{
								ToolCallID: tr.GetToolCallId(),
								Name:       tr.GetToolName(),
								Content:    content,
								IsError:    tr.GetIsError(),
							},
						}},
					})
				}
			}
			flushAssistant()
			continue
		}

		var parts []nimillm.TextContentPart
		if msg.GetContent() != "" {
			parts = append(parts, nimillm.TextContentPart{
				Kind: nimillm.TextContentPartKindText,
				Text: msg.GetContent(),
			})
		}
		for partIdx, part := range msg.GetParts() {
			if part == nil {
				continue
			}
			if capturedMedia != nil && len(partMediaOrdinals) > 0 {
				if ord, hasCaptured := partMediaOrdinals[textMediaPartKey{msgIndex: msgIdx, partIndex: partIdx}]; hasCaptured {
					parts = append(parts, nimillm.TextContentPart{
						Kind:         nimillm.TextContentPartKindMediaRef,
						MediaRole:    mediacustody.RoleSource,
						MediaOrdinal: ord,
					})
					continue
				}
			}
			switch part.GetType() {
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT:
				if part.GetText() != "" {
					parts = append(parts, nimillm.TextContentPart{
						Kind: nimillm.TextContentPartKindText,
						Text: part.GetText(),
					})
				}
			}
		}
		if len(parts) > 0 {
			req.Messages = append(req.Messages, nimillm.TextMessage{
				Role:  role,
				Name:  strings.TrimSpace(msg.GetName()),
				Parts: parts,
			})
		}
	}

	return req, capturedMedia
}

func cloudTextMessageRole(raw string) nimillm.TextMessageRole {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "system":
		return nimillm.TextMessageRoleSystem
	case "developer":
		return nimillm.TextMessageRoleDeveloper
	case "assistant":
		return nimillm.TextMessageRoleAssistant
	case "tool":
		return nimillm.TextMessageRoleTool
	default:
		return nimillm.TextMessageRoleUser
	}
}

func cloudReasoningEffortString(effort runtimev1.ReasoningEffort) string {
	switch effort {
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM:
		return "max"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MODEL_DEFAULT:
		// Only admitted for dialects with a separate activation control.
		return ""
	default:
		return textbehavior.EffortName(effort)
	}
}

func mediaKindFromTextPartMIME(mime string, fallback mediacustody.MediaKind) mediacustody.MediaKind {
	lower := strings.ToLower(strings.TrimSpace(mime))
	switch {
	case lower == "application/pdf":
		return mediacustody.MediaKindDocument
	case strings.HasPrefix(lower, "image/"):
		return mediacustody.MediaKindImage
	case strings.HasPrefix(lower, "audio/"):
		return mediacustody.MediaKindAudio
	case strings.HasPrefix(lower, "video/"):
		return mediacustody.MediaKindVideo
	default:
		return fallback
	}
}

func decodeReasoningContinuityPayload(raw []byte) (*nimillm.TextReasoningBlock, string) {
	var rawStr string
	if err := json.Unmarshal(raw, &rawStr); err == nil {
		return &nimillm.TextReasoningBlock{Text: rawStr}, ""
	}
	var parsed struct {
		Type             string `json:"type"`
		ID               string `json:"id"`
		ToolCallID       string `json:"tool_call_id"`
		Text             string `json:"text"`
		Thinking         any    `json:"thinking"`
		Signature        string `json:"signature"`
		Data             string `json:"data"`
		RedactedData     string `json:"redacted_data"`
		EncryptedContent string `json:"encrypted_content"`
		Summary          []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"summary"`
	}
	if err := json.Unmarshal(raw, &parsed); err == nil &&
		(parsed.Type != "" || parsed.ID != "" || parsed.ToolCallID != "" || parsed.Text != "" || parsed.Thinking != nil ||
			parsed.Signature != "" || parsed.Data != "" || parsed.RedactedData != "" || parsed.EncryptedContent != "" || len(parsed.Summary) > 0) {
		text := parsed.Text
		if text == "" {
			if s, ok := parsed.Thinking.(string); ok {
				text = s
			}
		}
		var summaryParts []string
		for _, s := range parsed.Summary {
			if s.Text != "" {
				summaryParts = append(summaryParts, s.Text)
			}
		}
		if text == "" && len(summaryParts) > 0 {
			text = strings.Join(summaryParts, "")
		}
		redacted := parsed.RedactedData
		if redacted == "" {
			redacted = parsed.EncryptedContent
		}
		if redacted == "" && parsed.Type == "redacted_thinking" {
			redacted = parsed.Data
		}
		id := parsed.ID
		if id == "" {
			id = parsed.ToolCallID
		}
		return &nimillm.TextReasoningBlock{
			ID:             id,
			Text:           text,
			SummaryParts:   summaryParts,
			Signature:      parsed.Signature,
			RedactedData:   redacted,
			RawJSON:        append(json.RawMessage(nil), raw...),
			AttachedToText: parsed.Type == "text_thought_signature",
		}, parsed.Type
	}
	return &nimillm.TextReasoningBlock{Text: string(raw)}, ""
}

func validateCloudReasoningContinuityReplay(provider, wireDialect, modelID string, spec *runtimev1.TextGenerateScenarioSpec) error {
	if spec == nil {
		return nil
	}
	expectedKind := connector.CloudReasoningContinuityKind(provider, wireDialect, modelID)
	for _, msg := range spec.GetInput() {
		if msg == nil {
			continue
		}
		for _, item := range msg.GetTurnItems() {
			carrier := item.GetOutput().GetReasoningContinuity()
			if carrier == nil {
				continue
			}
			if expectedKind == "" || strings.TrimSpace(carrier.GetKind()) != expectedKind ||
				carrier.GetVersion() != 1 || len(carrier.GetPayload()) == 0 ||
				len(carrier.GetPayload()) > textbehavior.MaxReasoningContinuityPayloadBytes {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID)
			}
		}
	}
	return nil
}

func boundedCloudReasoningContinuity(kind string, payload []byte) (*runtimev1.ReasoningContinuityCarrier, error) {
	if len(payload) > textbehavior.MaxReasoningContinuityPayloadBytes {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return &runtimev1.ReasoningContinuityCarrier{Kind: kind, Version: 1, Payload: payload}, nil
}

func encodeCloudReasoningContinuity(kind, wireDialect string, quirks *nimillm.DialectQuirks, blk *nimillm.TextReasoningBlock) (*runtimev1.ReasoningContinuityCarrier, error) {
	if kind == "" || blk == nil {
		return nil, nil
	}
	switch wireDialect {
	case nimillm.DialectOpenAIResponses:
		if blk.RedactedData == "" {
			return nil, nil
		}
		obj := map[string]any{
			"type":              "reasoning",
			"encrypted_content": blk.RedactedData,
			"summary":           []map[string]any{},
		}
		if blk.ID != "" {
			obj["id"] = blk.ID
		}
		if len(blk.SummaryParts) > 0 {
			summaries := make([]map[string]any, 0, len(blk.SummaryParts))
			for _, sp := range blk.SummaryParts {
				summaries = append(summaries, map[string]any{"type": "summary_text", "text": sp})
			}
			obj["summary"] = summaries
		}
		payload, err := json.Marshal(obj)
		if err != nil {
			return nil, nil
		}
		return boundedCloudReasoningContinuity(kind, payload)

	case nimillm.DialectAnthropicMessages:
		var obj map[string]any
		if blk.RedactedData != "" {
			obj = map[string]any{"type": "redacted_thinking", "data": blk.RedactedData}
		} else if blk.Text != "" || blk.Signature != "" {
			obj = map[string]any{"type": "thinking", "thinking": blk.Text}
			if blk.Signature != "" {
				obj["signature"] = blk.Signature
			}
		} else {
			return nil, nil
		}
		payload, err := json.Marshal(obj)
		if err != nil {
			return nil, nil
		}
		return boundedCloudReasoningContinuity(kind, payload)

	case nimillm.DialectGeminiInteractions:
		if blk.Signature == "" {
			return nil, nil
		}
		obj := map[string]any{"type": "thought", "signature": blk.Signature}
		if len(blk.SummaryParts) > 0 {
			summaries := make([]map[string]any, 0, len(blk.SummaryParts))
			for _, sp := range blk.SummaryParts {
				summaries = append(summaries, map[string]any{"type": "text", "text": sp})
			}
			obj["summary"] = summaries
		}
		payload, err := json.Marshal(obj)
		if err != nil {
			return nil, nil
		}
		return boundedCloudReasoningContinuity(kind, payload)

	case nimillm.DialectGeminiGenerateContent:
		if blk.Text == "" && blk.Signature == "" {
			return nil, nil
		}
		var obj map[string]any
		if blk.Text == "" && blk.Signature != "" && blk.ID != "" {
			obj = map[string]any{
				"type":         "thought_signature",
				"signature":    blk.Signature,
				"tool_call_id": blk.ID,
			}
		} else if blk.Text == "" && blk.Signature != "" && blk.AttachedToText {
			obj = map[string]any{
				"type":      "text_thought_signature",
				"signature": blk.Signature,
			}
		} else {
			obj = map[string]any{"type": "thought"}
			if blk.Text != "" {
				obj["text"] = blk.Text
			}
			if blk.Signature != "" {
				obj["signature"] = blk.Signature
			}
		}
		payload, err := json.Marshal(obj)
		if err != nil {
			return nil, nil
		}
		return boundedCloudReasoningContinuity(kind, payload)

	case nimillm.DialectOpenAIChatCompletions:
		if quirks == nil || quirks.ContinuityCarrier == nimillm.ContinuityCarrierNone {
			return nil, nil
		}
		if quirks.ContinuityCarrier == nimillm.ContinuityCarrierContentThinking {
			if len(blk.RawJSON) == 0 {
				return nil, nil
			}
			return boundedCloudReasoningContinuity(kind, append([]byte(nil), blk.RawJSON...))
		}
		if blk.Text == "" {
			return nil, nil
		}
		payload, err := json.Marshal(blk.Text)
		if err != nil {
			return nil, nil
		}
		return boundedCloudReasoningContinuity(kind, payload)
	}
	return nil, nil
}

func cloudTextResultFromResponse(spec *runtimev1.TextGenerateScenarioSpec, provider, wireDialect, modelID string, resp *nimillm.TextResponse) (cloudTextResult, error) {
	if resp == nil {
		return cloudTextResult{}, nil
	}
	wantSummary := spec.GetReasoning().GetPresentation() == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY
	quirks := connector.DialectQuirksForTarget(provider, wireDialect, modelID, nil)
	continuityKind := connector.CloudReasoningContinuityKind(provider, wireDialect, modelID)

	var items []textbehavior.OrderedItem
	var toolCalls []*runtimev1.ToolCall
	appendReasoningBlock := func(blk *nimillm.TextReasoningBlock) error {
		if blk == nil {
			return nil
		}
		if wantSummary && len(blk.SummaryParts) > 0 {
			for _, sp := range blk.SummaryParts {
				if sp != "" {
					items = append(items, textbehavior.OrderedItem{
						Kind: textbehavior.OrderedItemReasoningSummary,
						Text: sp,
					})
				}
			}
		}
		carrier, err := encodeCloudReasoningContinuity(continuityKind, wireDialect, quirks, blk)
		if err != nil {
			return err
		}
		if carrier != nil {
			items = append(items, textbehavior.OrderedItem{
				Kind:                textbehavior.OrderedItemReasoningContinuity,
				ReasoningContinuity: carrier,
			})
		}
		return nil
	}
	appendToolCall := func(tc *nimillm.TextToolCall) error {
		if tc == nil {
			return nil
		}
		if sig := strings.TrimSpace(tc.ThoughtSignature); sig != "" && continuityKind != "" && wireDialect == nimillm.DialectGeminiGenerateContent {
			carrier, err := encodeCloudReasoningContinuity(continuityKind, wireDialect, quirks, &nimillm.TextReasoningBlock{
				ID:        tc.ID,
				Signature: sig,
			})
			if err != nil {
				return err
			}
			if carrier != nil {
				items = append(items, textbehavior.OrderedItem{
					Kind:                textbehavior.OrderedItemReasoningContinuity,
					ReasoningContinuity: carrier,
				})
			}
		}
		call := &runtimev1.ToolCall{
			Id:            tc.ID,
			Name:          tc.Name,
			ArgumentsJson: tc.ArgumentsJSON,
		}
		toolCalls = append(toolCalls, call)
		items = append(items, textbehavior.OrderedItem{
			Kind:     textbehavior.OrderedItemToolCall,
			ToolCall: call,
		})
		return nil
	}

	if len(resp.OrderedParts) > 0 {
		for _, part := range resp.OrderedParts {
			switch part.Kind {
			case nimillm.TextContentPartKindReasoning:
				if err := appendReasoningBlock(part.Reasoning); err != nil {
					return cloudTextResult{Usage: resp.Usage}, err
				}
			case nimillm.TextContentPartKindText:
				if part.Text != "" {
					items = append(items, textbehavior.OrderedItem{
						Kind: textbehavior.OrderedItemText,
						Text: part.Text,
					})
				}
				if sig := strings.TrimSpace(part.ThoughtSignature); sig != "" && continuityKind != "" && wireDialect == nimillm.DialectGeminiGenerateContent {
					carrier, err := encodeCloudReasoningContinuity(continuityKind, wireDialect, quirks, &nimillm.TextReasoningBlock{
						Signature:      sig,
						AttachedToText: part.Text != "",
					})
					if err != nil {
						return cloudTextResult{Usage: resp.Usage}, err
					}
					if carrier != nil {
						items = append(items, textbehavior.OrderedItem{
							Kind:                textbehavior.OrderedItemReasoningContinuity,
							ReasoningContinuity: carrier,
						})
					}
				}
			case nimillm.TextContentPartKindToolCall:
				if err := appendToolCall(part.ToolCall); err != nil {
					return cloudTextResult{Usage: resp.Usage}, err
				}
			}
		}
	} else {
		for i := range resp.ReasoningBlocks {
			if err := appendReasoningBlock(&resp.ReasoningBlocks[i]); err != nil {
				return cloudTextResult{Usage: resp.Usage}, err
			}
		}
		if resp.Text != "" {
			items = append(items, textbehavior.OrderedItem{
				Kind: textbehavior.OrderedItemText,
				Text: resp.Text,
			})
		}
		for i := range resp.ToolCalls {
			if err := appendToolCall(&resp.ToolCalls[i]); err != nil {
				return cloudTextResult{Usage: resp.Usage}, err
			}
		}
	}
	finish := resp.FinishReason
	if finish == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		if len(toolCalls) > 0 {
			finish = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
		} else {
			finish = runtimev1.FinishReason_FINISH_REASON_STOP
		}
	}
	return cloudTextResult{
		Items:        items,
		Text:         resp.Text,
		ToolCalls:    toolCalls,
		Usage:        resp.Usage,
		FinishReason: finish,
	}, nil
}

type cloudStreamAccumulator struct {
	ctx            context.Context
	wantSummary    bool
	provider       string
	wireDialect    string
	modelID        string
	quirks         *nimillm.DialectQuirks
	continuityKind string
	onDelta        func(textbehavior.OrderedDelta) error

	nextItemIndex            uint32
	rawReasoningBuf          strings.Builder
	rawReasoningSig          string
	rawReasoningTextAttached bool
	textOpen                 bool
	textIndex                uint32
	currentTextBuf           strings.Builder
	fullTextBuf              strings.Builder
	toolCallsByIdx           map[int]*cloudStreamToolCall
	emittedToolCalls         map[int]bool
	items                    []textbehavior.OrderedItem
	toolCalls                []*runtimev1.ToolCall
	usage                    *runtimev1.UsageStats
	finishReason             runtimev1.FinishReason
}

type cloudStreamToolCall struct {
	id               string
	name             string
	thoughtSignature string
	args             strings.Builder
}

func newCloudStreamAccumulator(
	ctx context.Context,
	spec *runtimev1.TextGenerateScenarioSpec,
	provider, wireDialect, modelID string,
	onDelta func(textbehavior.OrderedDelta) error,
) *cloudStreamAccumulator {
	return &cloudStreamAccumulator{
		ctx:              ctx,
		wantSummary:      spec.GetReasoning().GetPresentation() == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY,
		provider:         provider,
		wireDialect:      wireDialect,
		modelID:          modelID,
		quirks:           connector.DialectQuirksForTarget(provider, wireDialect, modelID, nil),
		continuityKind:   connector.CloudReasoningContinuityKind(provider, wireDialect, modelID),
		onDelta:          onDelta,
		toolCallsByIdx:   make(map[int]*cloudStreamToolCall),
		emittedToolCalls: make(map[int]bool),
	}
}

func (a *cloudStreamAccumulator) flushRawReasoningContinuity() error {
	if a.rawReasoningBuf.Len() == 0 && a.rawReasoningSig == "" {
		return nil
	}
	raw := a.rawReasoningBuf.String()
	sig := a.rawReasoningSig
	attachedToText := a.rawReasoningTextAttached
	a.rawReasoningBuf.Reset()
	a.rawReasoningSig = ""
	a.rawReasoningTextAttached = false
	switch a.wireDialect {
	case nimillm.DialectOpenAIChatCompletions:
		if raw == "" {
			return nil
		}
		if a.wantSummary {
			idx := a.nextItemIndex
			a.nextItemIndex++
			a.items = append(a.items, textbehavior.OrderedItem{
				Kind: textbehavior.OrderedItemReasoningSummary,
				Text: raw,
			})
			if err := a.onDelta(textbehavior.OrderedDelta{
				ItemIndex:     idx,
				Kind:          textbehavior.OrderedItemReasoningSummary,
				Text:          raw,
				ItemCompleted: true,
			}); err != nil {
				return err
			}
		}
		if a.continuityKind == "" ||
			a.quirks == nil ||
			a.quirks.ContinuityCarrier == nimillm.ContinuityCarrierNone ||
			a.quirks.ContinuityCarrier == nimillm.ContinuityCarrierContentThinking {
			return nil
		}
		carrier, err := encodeCloudReasoningContinuity(a.continuityKind, a.wireDialect, a.quirks, &nimillm.TextReasoningBlock{Text: raw})
		if err != nil {
			return err
		}
		if carrier == nil {
			return nil
		}
		idx := a.nextItemIndex
		a.nextItemIndex++
		a.items = append(a.items, textbehavior.OrderedItem{
			Kind:                textbehavior.OrderedItemReasoningContinuity,
			ReasoningContinuity: carrier,
		})
		return a.onDelta(textbehavior.OrderedDelta{
			ItemIndex:           idx,
			Kind:                textbehavior.OrderedItemReasoningContinuity,
			ReasoningContinuity: carrier,
			ItemCompleted:       true,
		})
	case nimillm.DialectGeminiGenerateContent:
		if err := a.closeText(true); err != nil {
			return err
		}
		if a.wantSummary && raw != "" {
			idx := a.nextItemIndex
			a.nextItemIndex++
			a.items = append(a.items, textbehavior.OrderedItem{
				Kind: textbehavior.OrderedItemReasoningSummary,
				Text: raw,
			})
			if err := a.onDelta(textbehavior.OrderedDelta{
				ItemIndex:     idx,
				Kind:          textbehavior.OrderedItemReasoningSummary,
				Text:          raw,
				ItemCompleted: true,
			}); err != nil {
				return err
			}
		}
		if a.continuityKind == "" {
			return nil
		}
		carrier, err := encodeCloudReasoningContinuity(a.continuityKind, a.wireDialect, a.quirks, &nimillm.TextReasoningBlock{
			Text:           raw,
			Signature:      sig,
			AttachedToText: attachedToText,
		})
		if err != nil {
			return err
		}
		if carrier == nil {
			return nil
		}
		idx := a.nextItemIndex
		a.nextItemIndex++
		a.items = append(a.items, textbehavior.OrderedItem{
			Kind:                textbehavior.OrderedItemReasoningContinuity,
			ReasoningContinuity: carrier,
		})
		return a.onDelta(textbehavior.OrderedDelta{
			ItemIndex:           idx,
			Kind:                textbehavior.OrderedItemReasoningContinuity,
			ReasoningContinuity: carrier,
			ItemCompleted:       true,
		})
	default:
		return nil
	}
}

func (a *cloudStreamAccumulator) emitToolCall(tc *cloudStreamToolCall) error {
	if tc == nil {
		return nil
	}
	if sig := strings.TrimSpace(tc.thoughtSignature); sig != "" && a.continuityKind != "" && a.wireDialect == nimillm.DialectGeminiGenerateContent {
		carrier, err := encodeCloudReasoningContinuity(a.continuityKind, a.wireDialect, a.quirks, &nimillm.TextReasoningBlock{
			ID:        tc.id,
			Signature: sig,
		})
		if err != nil {
			return err
		}
		if carrier != nil {
			carrierIdx := a.nextItemIndex
			a.nextItemIndex++
			a.items = append(a.items, textbehavior.OrderedItem{
				Kind:                textbehavior.OrderedItemReasoningContinuity,
				ReasoningContinuity: carrier,
			})
			if err := a.onDelta(textbehavior.OrderedDelta{
				ItemIndex:           carrierIdx,
				Kind:                textbehavior.OrderedItemReasoningContinuity,
				ReasoningContinuity: carrier,
				ItemCompleted:       true,
			}); err != nil {
				return err
			}
		}
	}
	call := &runtimev1.ToolCall{
		Id:            tc.id,
		Name:          tc.name,
		ArgumentsJson: tc.args.String(),
	}
	itemIdx := a.nextItemIndex
	a.nextItemIndex++
	if err := a.onDelta(textbehavior.OrderedDelta{
		ItemIndex:     itemIdx,
		Kind:          textbehavior.OrderedItemToolCall,
		ToolCall:      call,
		ItemCompleted: true,
	}); err != nil {
		return err
	}
	a.toolCalls = append(a.toolCalls, call)
	a.items = append(a.items, textbehavior.OrderedItem{
		Kind:     textbehavior.OrderedItemToolCall,
		ToolCall: call,
	})
	return nil
}

func (a *cloudStreamAccumulator) closeText(emitCompletion bool) error {
	if !a.textOpen {
		return nil
	}
	a.textOpen = false
	if a.currentTextBuf.Len() > 0 {
		a.items = append(a.items, textbehavior.OrderedItem{
			Kind: textbehavior.OrderedItemText,
			Text: a.currentTextBuf.String(),
		})
		a.currentTextBuf.Reset()
	}
	if !emitCompletion {
		return nil
	}
	return a.onDelta(textbehavior.OrderedDelta{
		ItemIndex:     a.textIndex,
		Kind:          textbehavior.OrderedItemText,
		ItemCompleted: true,
	})
}

func (a *cloudStreamAccumulator) Emit(delta nimillm.TextStreamDelta) error {
	if delta.Usage != nil {
		a.usage = delta.Usage
	}
	if delta.FinishReason != runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		a.finishReason = delta.FinishReason
	}
	if delta.ReasoningSummaryPart != "" && a.wantSummary {
		if err := a.closeText(true); err != nil {
			return err
		}
		idx := a.nextItemIndex
		a.nextItemIndex++
		a.items = append(a.items, textbehavior.OrderedItem{
			Kind: textbehavior.OrderedItemReasoningSummary,
			Text: delta.ReasoningSummaryPart,
		})
		if err := a.onDelta(textbehavior.OrderedDelta{
			ItemIndex:     idx,
			Kind:          textbehavior.OrderedItemReasoningSummary,
			Text:          delta.ReasoningSummaryPart,
			ItemCompleted: true,
		}); err != nil {
			return err
		}
	}
	if delta.ReasoningBlock != nil {
		if err := a.closeText(true); err != nil {
			return err
		}
		carrier, err := encodeCloudReasoningContinuity(a.continuityKind, a.wireDialect, a.quirks, delta.ReasoningBlock)
		if err != nil {
			return err
		}
		if carrier != nil {
			idx := a.nextItemIndex
			a.nextItemIndex++
			a.items = append(a.items, textbehavior.OrderedItem{
				Kind:                textbehavior.OrderedItemReasoningContinuity,
				ReasoningContinuity: carrier,
			})
			if err := a.onDelta(textbehavior.OrderedDelta{
				ItemIndex:           idx,
				Kind:                textbehavior.OrderedItemReasoningContinuity,
				ReasoningContinuity: carrier,
				ItemCompleted:       true,
			}); err != nil {
				return err
			}
		}
	}
	// Seal both kinds of text before appending a new provider part.
	// Otherwise a signature can bind to buffered, unrelated thought text.
	if delta.TextPartStart {
		if err := a.flushRawReasoningContinuity(); err != nil {
			return err
		}
		if err := a.closeText(true); err != nil {
			return err
		}
	}
	if delta.ReasoningDelta != "" {
		a.rawReasoningBuf.WriteString(delta.ReasoningDelta)
	}
	if delta.ReasoningSignatureDelta != "" {
		a.rawReasoningSig = delta.ReasoningSignatureDelta
	}
	if delta.TextDelta != "" || delta.TextCompleted {
		if err := a.flushRawReasoningContinuity(); err != nil {
			return err
		}
		if delta.TextDelta != "" {
			if !a.textOpen {
				a.textIndex = a.nextItemIndex
				a.nextItemIndex++
				a.textOpen = true
			}
			a.currentTextBuf.WriteString(delta.TextDelta)
			a.fullTextBuf.WriteString(delta.TextDelta)
			if err := a.onDelta(textbehavior.OrderedDelta{
				ItemIndex:     a.textIndex,
				Kind:          textbehavior.OrderedItemText,
				Text:          delta.TextDelta,
				ItemCompleted: delta.TextCompleted,
			}); err != nil {
				return err
			}
			if delta.TextCompleted {
				a.textOpen = false
				a.items = append(a.items, textbehavior.OrderedItem{
					Kind: textbehavior.OrderedItemText,
					Text: a.currentTextBuf.String(),
				})
				a.currentTextBuf.Reset()
			}
		} else if delta.TextCompleted {
			if a.textOpen {
				if err := a.closeText(true); err != nil {
					return err
				}
			}
		}
	}
	if delta.ToolCallID != "" || delta.ToolCallName != "" || delta.ToolCallArgumentsDelta != "" || delta.ToolCallCompleted {
		if err := a.flushRawReasoningContinuity(); err != nil {
			return err
		}
		if err := a.closeText(true); err != nil {
			return err
		}
		tc := a.toolCallsByIdx[delta.ToolCallIndex]
		if tc == nil {
			tc = &cloudStreamToolCall{}
			a.toolCallsByIdx[delta.ToolCallIndex] = tc
		}
		if delta.ToolCallID != "" {
			tc.id = delta.ToolCallID
		}
		if delta.ToolCallName != "" {
			tc.name = delta.ToolCallName
		}
		if delta.ThoughtSignature != "" {
			tc.thoughtSignature = delta.ThoughtSignature
		}
		if delta.ToolCallArgumentsDelta != "" {
			tc.args.WriteString(delta.ToolCallArgumentsDelta)
		}
		if obs := textbehavior.ToolCallActivityObserverFromContext(a.ctx); obs != nil {
			if err := obs(textbehavior.ToolCallActivity{
				CallID:              tc.id,
				ToolName:            tc.name,
				ArgumentsDeltaBytes: len(delta.ToolCallArgumentsDelta),
				AccumulatedBytes:    tc.args.Len(),
			}); err != nil {
				return err
			}
		}
		if delta.ToolCallCompleted && !a.emittedToolCalls[delta.ToolCallIndex] {
			a.emittedToolCalls[delta.ToolCallIndex] = true
			if err := a.emitToolCall(tc); err != nil {
				return err
			}
		}
	} else if delta.ThoughtSignature != "" && delta.ReasoningSignatureDelta == "" && delta.ReasoningDelta == "" {
		a.rawReasoningSig = delta.ThoughtSignature
		a.rawReasoningTextAttached = delta.TextDelta != ""
	}
	// GenerateContent supplies a complete signature per signed part. Seal
	// that part before another signature can replace it. Unsigned chunks
	// still accumulate, and function signatures stay with their calls.
	if a.wireDialect == nimillm.DialectGeminiGenerateContent && a.rawReasoningSig != "" {
		return a.flushRawReasoningContinuity()
	}
	return nil
}

func (a *cloudStreamAccumulator) finalize() (cloudTextResult, error) {
	if err := a.flushRawReasoningContinuity(); err != nil {
		return cloudTextResult{Usage: a.usage}, err
	}
	if err := a.closeText(false); err != nil {
		return cloudTextResult{Usage: a.usage}, err
	}
	indices := make([]int, 0, len(a.toolCallsByIdx))
	for idx := range a.toolCallsByIdx {
		if a.emittedToolCalls[idx] {
			continue
		}
		indices = append(indices, idx)
	}
	sort.Ints(indices)
	for _, idx := range indices {
		if err := a.emitToolCall(a.toolCallsByIdx[idx]); err != nil {
			return cloudTextResult{Usage: a.usage}, err
		}
	}
	finish := a.finishReason
	if finish == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		if len(a.toolCalls) > 0 {
			finish = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
		} else {
			finish = runtimev1.FinishReason_FINISH_REASON_STOP
		}
	}
	return cloudTextResult{
		Items:        a.items,
		Text:         a.fullTextBuf.String(),
		ToolCalls:    a.toolCalls,
		Usage:        a.usage,
		FinishReason: finish,
	}, nil
}
