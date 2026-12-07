package ai

import (
	"encoding/json"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
)

type requestedTextBehaviors struct {
	toolUse               bool
	reasoning             bool
	structured            bool
	toolRoundTrip         bool
	reasoningSummaryTurn  bool
	reasoningContinuity   bool
	orderedSystemMessages bool
}

func (requested requestedTextBehaviors) any() bool {
	return requested.toolUse || requested.reasoning || requested.structured || requested.orderedSystemMessages
}

func exactNonEmptyTextBehaviorValue(value string) bool {
	return strings.TrimSpace(value) != "" && value == strings.TrimSpace(value)
}

func requestedTextBehaviorsForSpec(spec *runtimev1.TextGenerateScenarioSpec) (requestedTextBehaviors, error) {
	if spec == nil {
		return requestedTextBehaviors{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if err := validateReasoningConfig(spec); err != nil {
		return requestedTextBehaviors{}, err
	}
	if err := validateTextBehaviorTurnTranscriptShape(spec); err != nil {
		return requestedTextBehaviors{}, err
	}
	if err := validateTextBehaviorToolRequestShape(spec); err != nil {
		return requestedTextBehaviors{}, err
	}
	requested := requestedTextBehaviors{
		orderedSystemMessages: textbehavior.RequiresOrderedSystemMessages(spec),
		toolUse: len(spec.GetTools()) > 0 ||
			spec.GetToolChoice() != runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_UNSPECIFIED ||
			strings.TrimSpace(spec.GetToolChoiceName()) != "",
		reasoning: requestedReasoningEnabled(spec),
	}
	if format := spec.GetResponseFormat(); format != nil {
		switch format.GetKind() {
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_UNSPECIFIED,
			runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_TEXT:
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT,
			runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA:
			requested.structured = true
		default:
			return requestedTextBehaviors{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	}
	for _, message := range spec.GetInput() {
		for _, item := range message.GetTurnItems() {
			if item.GetToolResult() != nil || item.GetOutput().GetToolCall() != nil {
				requested.toolUse = true
				requested.toolRoundTrip = true
			}
			if item.GetOutput().GetReasoningSummary() != nil {
				requested.reasoning = true
				requested.reasoningSummaryTurn = true
			}
			if item.GetOutput().GetReasoningContinuity() != nil {
				if !textbehavior.ValidContinuity(item.GetOutput().GetReasoningContinuity()) {
					return requestedTextBehaviors{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID)
				}
				requested.reasoning = true
				requested.reasoningContinuity = true
			}
		}
	}
	return requested, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r087
func validateTextBehaviorTurnTranscriptShape(spec *runtimev1.TextGenerateScenarioSpec) error {
	for _, message := range spec.GetInput() {
		if message == nil || len(message.GetTurnItems()) == 0 {
			continue
		}
		if message.GetContent() != "" || len(message.GetParts()) != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		role := strings.TrimSpace(message.GetRole())
		if role != "assistant" && role != "tool" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		for _, turnItem := range message.GetTurnItems() {
			if turnItem == nil {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			if output := turnItem.GetOutput(); output != nil {
				if role == "tool" {
					return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
				switch value := output.GetItem().(type) {
				case *runtimev1.TextOutputItem_Text:
					if value.Text == nil || value.Text.GetText() == "" {
						return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
				case *runtimev1.TextOutputItem_ReasoningSummary:
					if value.ReasoningSummary == nil || value.ReasoningSummary.GetText() == "" {
						return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
				case *runtimev1.TextOutputItem_ToolCall:
					if value.ToolCall == nil {
						return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
				case *runtimev1.TextOutputItem_ReasoningContinuity:
					if value.ReasoningContinuity == nil {
						return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
				default:
					return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
				continue
			}
			if turnItem.GetToolResult() == nil {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
		}
	}
	return nil
}

func validateTextBehaviorToolRequestShape(spec *runtimev1.TextGenerateScenarioSpec) error {
	declared := make(map[string]struct{}, len(spec.GetTools()))
	for _, tool := range spec.GetTools() {
		if tool == nil || !exactNonEmptyTextBehaviorValue(tool.GetName()) ||
			(tool.GetKind() != runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION && tool.GetKind() != runtimev1.ToolSpecKind_TOOL_SPEC_KIND_PROVIDER) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if _, duplicate := declared[tool.GetName()]; duplicate {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		declared[tool.GetName()] = struct{}{}
	}
	choice := spec.GetToolChoice()
	choiceName := strings.TrimSpace(spec.GetToolChoiceName())
	switch choice {
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_UNSPECIFIED:
		if choiceName != "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE:
		if choiceName != "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
		runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED:
		if choiceName != "" || len(declared) == 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL:
		if !exactNonEmptyTextBehaviorValue(spec.GetToolChoiceName()) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if _, ok := declared[spec.GetToolChoiceName()]; !ok {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	return validateTextBehaviorToolTranscript(spec, declared)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r119
func validateTextBehaviorToolTranscript(spec *runtimev1.TextGenerateScenarioSpec, declared map[string]struct{}) error {
	priorCalls := map[string]string{}
	resolved := map[string]bool{}
	for _, message := range spec.GetInput() {
		for _, item := range message.GetTurnItems() {
			if item == nil {
				continue
			}
			if call := item.GetOutput().GetToolCall(); call != nil {
				if !exactNonEmptyTextBehaviorValue(call.GetId()) || !exactNonEmptyTextBehaviorValue(call.GetName()) {
					return invalidTextBehaviorToolTranscriptError()
				}
				if _, duplicate := priorCalls[call.GetId()]; duplicate {
					return invalidTextBehaviorToolTranscriptError()
				}
				var arguments map[string]any
				if err := json.Unmarshal([]byte(call.GetArgumentsJson()), &arguments); err != nil || arguments == nil {
					return invalidTextBehaviorToolTranscriptError()
				}
				priorCalls[call.GetId()] = call.GetName()
				continue
			}
			if result := item.GetToolResult(); result != nil {
				if !exactNonEmptyTextBehaviorValue(result.GetToolCallId()) || !exactNonEmptyTextBehaviorValue(result.GetToolName()) ||
					priorCalls[result.GetToolCallId()] != result.GetToolName() || resolved[result.GetToolCallId()] {
					return invalidTextBehaviorToolTranscriptError()
				}
				resolved[result.GetToolCallId()] = true
			}
		}
	}
	for id, name := range priorCalls {
		if _, active := declared[name]; !active && !resolved[id] {
			return invalidTextBehaviorToolTranscriptError()
		}
	}
	return nil
}

func invalidTextBehaviorToolTranscriptError() error {
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TOOL_CALL_INVALID)
}
