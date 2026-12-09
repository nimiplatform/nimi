package ai

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"github.com/nimiplatform/nimi/runtime/internal/usagemetrics"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const maxExternalInlineImageBytes = 20 << 20

type externalSyncResolution struct {
	accountID     string
	resolved      *externalexecservice.ResolvedExecution
	executor      externalexec.TextEmbedExecutor
	capture       *externalexec.ExternalExecutionCapture
	declaredTools map[string]struct{}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func (s *Service) resolveExternalTextExecution(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.TextGenerateScenarioSpec,
	intent executionintent.Intent,
) (*externalSyncResolution, error) {
	if s == nil || head == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s.externalExecSvc == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if !intent.IsExternal() || intent.CapabilityContract != aicapabilities.TextGenerate {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	caller, err := scenarioAppAIConfigCaller(ctx, head)
	if err != nil {
		return nil, err
	}
	resolved, err := s.externalExecSvc.ResolveForCapabilityExecution(
		ctx,
		caller.accountNamespace,
		intent.ExternalExecutorRef,
		intent.ExternalTargetRef,
		aicapabilities.TextGenerate,
	)
	if err != nil {
		return nil, sanitizeExternalExecError(err, externalexec.ResolvedEndpoint{})
	}
	exec, ok := registry.TextEmbed(resolved.Endpoint.AdapterKind)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	supportedFeatures := resolvedSupportedFeatures(resolved)
	if err := validateExternalRequiredFeatures(intent.RequiredFeatures, supportedFeatures); err != nil {
		return nil, err
	}
	if spec.GetIncludeRawChunks() {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	supportsTools := resolvedSupportsToolUse(resolved)
	supportsReasoning := resolvedSupportsReasoning(resolved)
	if err := validateExternalTextBehavior(resolved, spec, supportsTools, supportsReasoning); err != nil {
		return nil, err
	}
	if err := validateReasoningConfig(spec); err != nil {
		return nil, err
	}
	if err := validateTextBehaviorTurnTranscriptShape(spec); err != nil {
		return nil, err
	}
	if err := s.checkTextInputRiskForScope(externalTextRiskScope(resolved.Endpoint.Locality), spec); err != nil {
		return nil, err
	}
	messages, err := s.buildExternalTextMessages(ctx, head, spec.GetInput(), supportedFeatures, supportsTools, supportsReasoning)
	if err != nil {
		return nil, err
	}
	textCapture, declaredTools, err := buildExternalTextCapture(resolved, spec, intent.Defaults, messages)
	if err != nil {
		return nil, err
	}
	capture := &externalexec.ExternalExecutionCapture{
		ExecutorID:         resolved.Executor.ExecutorID,
		ExecutorGeneration: resolved.Endpoint.Generation,
		ResolvedOrigin:     resolved.Endpoint.BaseURL,
		AdapterKind:        resolved.Endpoint.AdapterKind,
		Locality:           resolved.Endpoint.Locality,
		AuthKind:           resolved.Endpoint.AuthKind,
		TargetID:           intent.ExternalTargetRef,
		CapabilityContract: aicapabilities.TextGenerate,
		DriverDialect:      resolved.Endpoint.AdapterKind.DriverDialect(),
		TargetContentSHA:   resolvedTargetContentSHA(resolved),
		CapturedAt:         time.Now().UTC(),
		Text:               textCapture,
	}
	return &externalSyncResolution{
		accountID:     caller.accountNamespace,
		resolved:      resolved,
		executor:      exec,
		capture:       capture,
		declaredTools: declaredTools,
	}, nil
}

func resolvedSupportsToolUse(resolved *externalexecservice.ResolvedExecution) bool {
	if resolved == nil || resolved.Discovered == nil {
		return false
	}
	for _, tb := range resolved.Discovered.TextBehaviors {
		if tb.GetKind() == runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE &&
			tb.GetImplementationSupported() &&
			tb.GetConfigurationState() == runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
			return true
		}
	}
	return false
}

func resolvedSupportsReasoning(resolved *externalexecservice.ResolvedExecution) bool {
	if resolved == nil || resolved.Discovered == nil {
		return false
	}
	for _, tb := range resolved.Discovered.TextBehaviors {
		if tb.GetKind() == runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING &&
			tb.GetImplementationSupported() &&
			tb.GetConfigurationState() == runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
			return true
		}
	}
	return false
}

func externalSpecUsesTools(spec *runtimev1.TextGenerateScenarioSpec) bool {
	if spec == nil {
		return false
	}
	if len(spec.GetTools()) > 0 ||
		spec.GetToolChoice() != runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_UNSPECIFIED ||
		strings.TrimSpace(spec.GetToolChoiceName()) != "" {
		return true
	}
	for _, msg := range spec.GetInput() {
		if msg == nil {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(msg.GetRole()), "tool") {
			return true
		}
		for _, item := range msg.GetTurnItems() {
			if item == nil {
				continue
			}
			if item.GetToolResult() != nil || item.GetOutput().GetToolCall() != nil {
				return true
			}
		}
	}
	return false
}

func externalDialectSurfaceError(resolved *externalexecservice.ResolvedExecution, field, message string) error {
	dialect := externalexec.OllamaChatWireDialect
	if resolved != nil && resolved.Endpoint.AdapterKind != "" && resolved.Endpoint.AdapterKind != externalexec.AdapterOllama {
		dialect = resolved.Endpoint.AdapterKind.DriverDialect()
	}
	return aidiagnostic.New(
		codes.InvalidArgument,
		runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.DialectSurface,
			Dialect: dialect,
			Field:   field,
		},
		message,
	)
}

func validateExternalTextBehavior(
	resolved *externalexecservice.ResolvedExecution,
	spec *runtimev1.TextGenerateScenarioSpec,
	supportsTools bool,
	supportsReasoning bool,
) error {
	if spec == nil {
		return nil
	}
	var declared []string
	if resolved != nil && resolved.Discovered != nil && resolved.Discovered.OllamaModel != nil {
		declared = resolved.Discovered.OllamaModel.DeclaredCapabilities
	}
	switch spec.GetToolChoice() {
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED,
		runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL:
		return externalDialectSurfaceError(resolved, "tool_choice", "external text dialect does not support required or forced tool_choice")
	}
	for _, tool := range spec.GetTools() {
		if tool != nil && tool.GetKind() == runtimev1.ToolSpecKind_TOOL_SPEC_KIND_PROVIDER {
			return externalDialectSurfaceError(resolved, "tools", "external text dialect does not support provider tools")
		}
	}
	if externalSpecUsesTools(spec) {
		toolsDeclared := len(declared) == 0 || slices.Contains(declared, "tools")
		if !supportsTools || !toolsDeclared {
			return externalDialectSurfaceError(resolved, "tools", "selected external target does not support tool use")
		}
		if err := validateTextBehaviorToolRequestShape(spec); err != nil {
			return err
		}
	}
	if r := spec.GetReasoning(); r != nil {
		if _, isExactBudget := r.GetIntensity().(*runtimev1.ReasoningConfig_ExactBudgetTokens); isExactBudget {
			return externalDialectSurfaceError(resolved, "reasoning.budget", "external text dialect does not support exact reasoning token budgets")
		}
		switch r.GetActivation() {
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED:
			thinkingDeclared := len(declared) == 0 || slices.Contains(declared, "thinking")
			if !supportsReasoning || !thinkingDeclared {
				return externalDialectSurfaceError(resolved, "reasoning", "selected external target does not support required reasoning")
			}
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE:
			thinkingDeclared := len(declared) == 0 || slices.Contains(declared, "thinking")
			if !supportsReasoning || !thinkingDeclared {
				return externalDialectSurfaceError(resolved, "reasoning", "selected external target does not support adaptive reasoning")
			}
		}
	}
	return nil
}

func (s *Service) buildExternalTextMessages(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	input []*runtimev1.ChatMessage,
	supportedFeatures map[string]struct{},
	supportsTools bool,
	supportsReasoning bool,
) ([]externalexec.TextMessage, error) {
	messages := make([]externalexec.TextMessage, 0, len(input))
	for _, msg := range input {
		if msg == nil {
			continue
		}
		role := strings.TrimSpace(msg.GetRole())
		if role == "" {
			role = "user"
		}
		converted := externalexec.TextMessage{
			Role:    role,
			Content: msg.GetContent(),
			Name:    strings.TrimSpace(msg.GetName()),
		}
		if len(msg.GetTurnItems()) > 0 {
			if msg.GetContent() != "" || len(msg.GetParts()) != 0 {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			switch role {
			case "assistant":
				var turnBuf strings.Builder
				var thinkBuf strings.Builder
				var toolCalls []externalexec.TextToolCall
				flushAssistant := func() {
					if turnBuf.Len() == 0 && thinkBuf.Len() == 0 && len(toolCalls) == 0 {
						return
					}
					messages = append(messages, externalexec.TextMessage{
						Role:      "assistant",
						Name:      converted.Name,
						Content:   turnBuf.String(),
						Thinking:  thinkBuf.String(),
						ToolCalls: toolCalls,
					})
					turnBuf.Reset()
					thinkBuf.Reset()
					toolCalls = nil
				}
				for _, item := range msg.GetTurnItems() {
					if item == nil {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
					if result := item.GetToolResult(); result != nil {
						if !supportsTools {
							return nil, externalDialectSurfaceError(nil, "tools", "selected external target does not support tool results")
						}
						flushAssistant()
						content, err := marshalExternalToolResultContent(result)
						if err != nil {
							return nil, err
						}
						toolName := strings.TrimSpace(result.GetToolName())
						messages = append(messages, externalexec.TextMessage{
							Role:       "tool",
							Content:    content,
							Name:       toolName,
							ToolName:   toolName,
							ToolCallID: strings.TrimSpace(result.GetToolCallId()),
						})
						continue
					}
					output := item.GetOutput()
					if output == nil {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
					switch v := output.GetItem().(type) {
					case *runtimev1.TextOutputItem_Text:
						if v.Text == nil || v.Text.GetText() == "" {
							return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
						}
						turnBuf.WriteString(v.Text.GetText())
					case *runtimev1.TextOutputItem_ReasoningSummary:
						if !supportsReasoning {
							return nil, externalDialectSurfaceError(nil, "reasoning", "selected external target does not support reasoning summary replay")
						}
						if v.ReasoningSummary == nil || v.ReasoningSummary.GetText() == "" {
							return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
						}
						thinkBuf.WriteString(v.ReasoningSummary.GetText())
					case *runtimev1.TextOutputItem_ToolCall:
						if !supportsTools {
							return nil, externalDialectSurfaceError(nil, "tools", "selected external target does not support tool calls")
						}
						if v.ToolCall == nil {
							return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
						}
						toolCalls = append(toolCalls, externalexec.TextToolCall{
							ID:            strings.TrimSpace(v.ToolCall.GetId()),
							Name:          strings.TrimSpace(v.ToolCall.GetName()),
							ArgumentsJSON: v.ToolCall.GetArgumentsJson(),
						})
					case *runtimev1.TextOutputItem_ReasoningContinuity:
						if !supportsReasoning {
							return nil, externalDialectSurfaceError(nil, "reasoning", "selected external target does not support reasoning continuity replay")
						}
						if v.ReasoningContinuity != nil && len(v.ReasoningContinuity.GetPayload()) > 0 {
							thinkBuf.WriteString(string(v.ReasoningContinuity.GetPayload()))
						}
					default:
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
				}
				flushAssistant()
			case "tool":
				if !supportsTools {
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				}
				for _, item := range msg.GetTurnItems() {
					if item == nil {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
					result := item.GetToolResult()
					if result == nil {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
					content, err := marshalExternalToolResultContent(result)
					if err != nil {
						return nil, err
					}
					toolName := strings.TrimSpace(result.GetToolName())
					messages = append(messages, externalexec.TextMessage{
						Role:       "tool",
						Content:    content,
						Name:       toolName,
						ToolName:   toolName,
						ToolCallID: strings.TrimSpace(result.GetToolCallId()),
					})
				}
			default:
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			continue
		}
		if strings.EqualFold(role, "tool") {
			if !supportsTools {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if len(msg.GetParts()) > 0 {
			var textBuf strings.Builder
			if converted.Content != "" {
				textBuf.WriteString(converted.Content)
			}
			for _, part := range msg.GetParts() {
				if part == nil {
					continue
				}
				switch content := part.GetContent().(type) {
				case *runtimev1.ChatContentPart_Text:
					textBuf.WriteString(content.Text)
				case *runtimev1.ChatContentPart_ImageUrl,
					*runtimev1.ChatContentPart_VideoUrl,
					*runtimev1.ChatContentPart_AudioUrl:
					// V02: Consumer Apps must never inject external URLs into External Executors.
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				case *runtimev1.ChatContentPart_ArtifactRef:
					if content.ArtifactRef.GetMimeType() == "application/pdf" {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
					}
					if !strings.EqualFold(role, "user") {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
					if _, ok := supportedFeatures["input.image"]; !ok {
						return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
					}
					artifactID := strings.TrimSpace(content.ArtifactRef.GetArtifactId())
					payload, _, err := s.resolveOwnedMediaArtifactBytes(ctx, head, artifactID, "image/", maxExternalInlineImageBytes)
					if err != nil {
						return nil, err
					}
					converted.Images = append(converted.Images, payload)
				default:
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				}
			}
			converted.Content = textBuf.String()
		}
		messages = append(messages, converted)
	}
	return messages, nil
}

func marshalExternalToolResultContent(result *runtimev1.ToolResult) (string, error) {
	if result == nil || strings.TrimSpace(result.GetToolCallId()) == "" || strings.TrimSpace(result.GetToolName()) == "" {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TOOL_CALL_INVALID)
	}
	if result.GetPreliminary() || result.GetDynamic() || result.GetProviderMetadata() != nil {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	var value any
	if result.GetResult() != nil {
		value = result.GetResult().AsInterface()
	}
	payload, err := json.Marshal(value)
	if err != nil {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TOOL_CALL_INVALID)
	}
	return string(payload), nil
}

func buildExternalTextCapture(
	resolved *externalexecservice.ResolvedExecution,
	spec *runtimev1.TextGenerateScenarioSpec,
	defaults *structpb.Struct,
	messages []externalexec.TextMessage,
) (*externalexec.TextCapture, map[string]struct{}, error) {
	modelName := ""
	modelDigest := ""
	if resolved != nil && resolved.Discovered != nil {
		modelName = strings.TrimSpace(resolved.Discovered.TargetID)
		if resolved.Discovered.OllamaModel != nil {
			if name := strings.TrimSpace(resolved.Discovered.OllamaModel.ModelName); name != "" {
				modelName = name
			}
			modelDigest = strings.TrimSpace(resolved.Discovered.OllamaModel.Digest)
		}
	}
	if modelName == "" {
		return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}

	capture := &externalexec.TextCapture{
		ModelName:    modelName,
		ModelDigest:  modelDigest,
		SystemPrompt: spec.GetSystemPrompt(),
		Messages:     messages,
	}

	// Apply AIConfig capability defaults first, then explicit request overrides.
	if defaults != nil {
		fields := defaults.GetFields()
		if v, ok := defaultFloat64(fields, "temperature"); ok {
			capture.Temperature = &v
		}
		if v, ok := defaultFloat64(fields, "top_p"); ok {
			capture.TopP = &v
		}
		if v, ok := defaultInt32(fields, "top_k"); ok {
			capture.TopK = &v
		}
		if v, ok := defaultInt32(fields, "max_tokens"); ok {
			capture.MaxTokens = &v
		}
		if v, ok := defaultFloat64(fields, "presence_penalty"); ok {
			capture.PresencePenalty = &v
		}
		if v, ok := defaultFloat64(fields, "frequency_penalty"); ok {
			capture.FrequencyPenalty = &v
		}
		if v, ok := defaultInt64(fields, "seed"); ok {
			capture.Seed = &v
		}
		if stop := defaultStringSlice(fields, "stop"); len(stop) > 0 {
			capture.Stop = stop
		}
	}

	if spec.Temperature != nil {
		v := float64(spec.GetTemperature())
		capture.Temperature = &v
	}
	if spec.TopP != nil {
		v := float64(spec.GetTopP())
		capture.TopP = &v
	}
	if spec.TopK != nil {
		v := spec.GetTopK()
		capture.TopK = &v
	}
	if spec.MaxTokens != nil {
		v := spec.GetMaxTokens()
		capture.MaxTokens = &v
	}
	if spec.PresencePenalty != nil {
		v := float64(spec.GetPresencePenalty())
		capture.PresencePenalty = &v
	}
	if spec.FrequencyPenalty != nil {
		v := float64(spec.GetFrequencyPenalty())
		capture.FrequencyPenalty = &v
	}
	if spec.Seed != nil {
		v := spec.GetSeed()
		capture.Seed = &v
	}
	if len(spec.GetStop()) > 0 {
		capture.Stop = append([]string(nil), spec.GetStop()...)
	}

	switch spec.GetToolChoice() {
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO:
		capture.ToolChoice = &externalexec.TextToolChoice{Mode: "auto"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE:
		capture.ToolChoice = &externalexec.TextToolChoice{Mode: "none"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED:
		capture.ToolChoice = &externalexec.TextToolChoice{Mode: "required"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL:
		capture.ToolChoice = &externalexec.TextToolChoice{Mode: "tool", ToolName: strings.TrimSpace(spec.GetToolChoiceName())}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_UNSPECIFIED:
	default:
		return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}

	var declaredTools map[string]struct{}
	if len(spec.GetTools()) > 0 {
		capture.Tools = make([]externalexec.TextToolDefinition, 0, len(spec.GetTools()))
		if capture.ToolChoice == nil || capture.ToolChoice.Mode != "none" {
			declaredTools = make(map[string]struct{}, len(spec.GetTools()))
		}
		for _, tool := range spec.GetTools() {
			if tool == nil {
				continue
			}
			name := strings.TrimSpace(tool.GetName())
			var schemaRaw json.RawMessage
			if tool.GetInputSchema() != nil {
				if encoded, err := json.Marshal(tool.GetInputSchema().AsMap()); err == nil {
					schemaRaw = encoded
				}
			}
			capture.Tools = append(capture.Tools, externalexec.TextToolDefinition{
				Name:                 name,
				Description:          strings.TrimSpace(tool.GetDescription()),
				ParametersJSONSchema: schemaRaw,
			})
			if declaredTools != nil {
				declaredTools[name] = struct{}{}
			}
		}
	}

	if r := spec.GetReasoning(); r != nil {
		opt := &externalexec.TextReasoningOptions{}
		switch r.GetActivation() {
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED:
			opt.Mode = "off"
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED:
			opt.Mode = "on"
		case runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE:
			opt.Mode = "adaptive"
		default:
			opt.Mode = "default"
		}
		switch r.GetPresentation() {
		case runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN:
			opt.Presentation = "hidden"
		case runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY:
			opt.Presentation = "summary"
		}
		if effort, ok := r.GetIntensity().(*runtimev1.ReasoningConfig_Effort); ok {
			opt.Effort = externalReasoningEffortString(effort.Effort)
		}
		capture.Reasoning = opt
	}
	if rf := spec.GetResponseFormat(); rf != nil {
		switch rf.GetKind() {
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_UNSPECIFIED,
			runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_TEXT:
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT:
			capture.ResponseFormat = "json_object"
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA:
			if rf.GetJsonSchema() == nil {
				return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			encoded, err := json.Marshal(rf.GetJsonSchema().AsMap())
			if err != nil {
				return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			capture.ResponseFormat = "json_schema"
			capture.JSONSchema = string(encoded)
		default:
			return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}

	return capture, declaredTools, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func executeExternalTextGenerateScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.ExecuteScenarioRequest,
	intent executionintent.Intent,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.ExecuteScenarioResponse, error) {
	resolvedExec, err := s.resolveExternalTextExecution(ctx, req.GetHead(), req.GetSpec().GetTextGenerate(), intent)
	if err != nil {
		return nil, err
	}

	endpointKey := scheduler.ExternalEndpointKey(string(resolvedExec.capture.Locality), resolvedExec.capture.ExecutorID)
	admission, _ := scheduler.ExecutionAdmissionFromContext(ctx)
	release, acquireResult, acquireErr := s.scheduler.AcquireForEndpoint(ctx, endpointKey, admission.Priority, admission.Preempt)
	if acquireErr != nil {
		return nil, schedulerAcquireError(acquireErr)
	}
	defer release()
	s.attachQueueWaitUnary(ctx, acquireResult)
	s.logQueueWait("execute_scenario_external_text_generate", req.GetHead().GetAppId(), acquireResult)

	requestCtx, cancel, err := withTimeout(ctx, req.GetHead().GetTimeoutMs(), defaultGenerateTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()

	// V02: verify executor is still active immediately before outbound dispatch.
	if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
		return nil, sanitizeExternalExecError(err, resolvedExec.resolved.Endpoint)
	}

	markImmediateCloudExecution(requestCtx)
	markImmediateCloudDispatchPossible(requestCtx)

	outcome, err := resolvedExec.executor.ExecuteTextSync(s.externalIOContext(requestCtx, resolvedExec.accountID, resolvedExec.capture.ExecutorID, ""), resolvedExec.resolved.Endpoint, resolvedExec.capture.Text)
	if err != nil {
		return nil, sanitizeExternalExecError(err, resolvedExec.resolved.Endpoint)
	}

	// V02: disabling executor while in flight blocks result publication.
	if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
		return nil, sanitizeExternalExecError(err, resolvedExec.resolved.Endpoint)
	}

	if err := validateExternalReturnedToolCalls(outcome.ToolCalls, resolvedExec.declaredTools); err != nil {
		return nil, err
	}

	items := orderedItemsFromExternalTextOutcome(outcome)
	if err := s.checkTextResultRiskForScope(externalTextRiskScope(resolvedExec.capture.Locality), outcome.Text, items, req.GetSpec().GetTextGenerate().GetResponseFormat()); err != nil {
		return nil, err
	}

	finishReason := outcome.FinishReason
	if len(outcome.ToolCalls) > 0 && (finishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED || finishReason == runtimev1.FinishReason_FINISH_REASON_STOP) {
		finishReason = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
	} else if finishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		finishReason = runtimev1.FinishReason_FINISH_REASON_STOP
	}
	modelResolved := strings.TrimSpace(outcome.ModelResolved)
	if modelResolved == "" {
		modelResolved = resolvedExec.capture.Text.ModelName
	}

	return &runtimev1.ExecuteScenarioResponse{
		Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{
			TextGenerate: canonicalTextGenerateOutputFromOrdered(items),
		}},
		FinishReason:      finishReason,
		Usage:             outcome.Usage,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ModelResolved:     modelResolved,
		TraceId:           ulid.Make().String(),
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func streamExternalTextGenerateScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.StreamScenarioRequest,
	intent executionintent.Intent,
	stream grpc.ServerStreamingServer[runtimev1.StreamScenarioEvent],
) error {
	resolvedExec, err := s.resolveExternalTextExecution(ctx, req.GetHead(), req.GetSpec().GetTextGenerate(), intent)
	if err != nil {
		s.logScenarioStreamFailure("external-text-resolve", req, err)
		return err
	}

	endpointKey := scheduler.ExternalEndpointKey(string(resolvedExec.capture.Locality), resolvedExec.capture.ExecutorID)
	admission, _ := scheduler.ExecutionAdmissionFromContext(ctx)
	release, acquireResult, acquireErr := s.scheduler.AcquireForEndpoint(ctx, endpointKey, admission.Priority, admission.Preempt)
	if acquireErr != nil {
		return schedulerAcquireError(acquireErr)
	}
	defer release()
	waitMs := s.attachQueueWait(ctx, acquireResult)
	stream.SetTrailer(usagemetrics.QueueWaitTrailer(waitMs))
	s.logQueueWait("stream_scenario_external_text_generate", req.GetHead().GetAppId(), acquireResult)

	totalTimeout, err := timeoutDuration(req.GetHead().GetTimeoutMs(), defaultStreamTotalTimeout)
	if err != nil {
		return err
	}

	// V02: check active status before opening outbound stream.
	if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
		return sanitizeExternalExecError(err, resolvedExec.resolved.Endpoint)
	}

	requestBaseCtx, baseCancel := context.WithTimeout(ctx, totalTimeout)
	defer baseCancel()
	requestCtx, requestCancel := context.WithCancel(requestBaseCtx)
	defer requestCancel()
	backendCtx, backendCancel := context.WithCancel(requestCtx)
	defer backendCancel()

	firstPacketTimedOut := &atomic.Bool{}
	idleTimedOut := &atomic.Bool{}
	firstPacketSeen := &atomic.Bool{}
	firstTimeout := s.streamFirstPacketTimeout
	if textbehavior.IsSessionInference(requestCtx) || (totalTimeout > 0 && totalTimeout < firstTimeout) {
		firstTimeout = totalTimeout
	}
	var firstPacketTimer *time.Timer
	var firstPacketTimerMu sync.Mutex
	startFirstPacketTimer := func() {
		if firstTimeout <= 0 {
			return
		}
		firstPacketTimerMu.Lock()
		defer firstPacketTimerMu.Unlock()
		if firstPacketTimer != nil || firstPacketSeen.Load() {
			return
		}
		firstPacketTimer = time.AfterFunc(firstTimeout, func() {
			if firstPacketSeen.Load() {
				return
			}
			firstPacketTimedOut.Store(true)
			requestCancel()
		})
	}
	stopFirstPacketTimer := func() {
		firstPacketTimerMu.Lock()
		defer firstPacketTimerMu.Unlock()
		if firstPacketTimer != nil {
			firstPacketTimer.Stop()
		}
	}
	idleTimeout := s.streamIdleTimeout
	if textbehavior.IsSessionInference(requestCtx) || (totalTimeout > 0 && totalTimeout < idleTimeout) {
		idleTimeout = totalTimeout
	}
	var idleTimer *time.Timer
	var idleTimerMu sync.Mutex
	resetIdleTimer := func() {
		if idleTimeout <= 0 || idleTimedOut.Load() {
			return
		}
		idleTimerMu.Lock()
		defer idleTimerMu.Unlock()
		if idleTimer == nil {
			idleTimer = time.AfterFunc(idleTimeout, func() {
				idleTimedOut.Store(true)
				requestCancel()
			})
			return
		}
		idleTimer.Reset(idleTimeout)
	}
	if idleTimeout > 0 {
		defer func() {
			idleTimerMu.Lock()
			defer idleTimerMu.Unlock()
			if idleTimer != nil {
				idleTimer.Stop()
			}
		}()
	}
	recordActivity := func() {
		if firstPacketSeen.CompareAndSwap(false, true) {
			markImmediatePartialOutput(requestCtx)
			stopFirstPacketTimer()
		}
		resetIdleTimer()
	}

	traceID := ulid.Make().String()
	modelResolved := resolvedExec.capture.Text.ModelName
	deliveryFailure := &scenarioStreamDeliveryFailure{}
	var seq atomic.Uint64
	send := func(event *runtimev1.StreamScenarioEvent) error {
		event.Sequence = seq.Add(1)
		event.TraceId = traceID
		event.Timestamp = timestamppb.New(time.Now().UTC())
		if err := stream.Send(event); err != nil {
			deliveryFailure.record(err)
			return err
		}
		return nil
	}

	var usage *runtimev1.UsageStats
	failAndStop := func(cause error) error {
		if rpcctx.WasServerShutdown(requestCtx) {
			return rpcctx.ServerShutdownError()
		}
		if firstPacketTimedOut.Load() && !firstPacketSeen.Load() {
			cause = grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		} else if idleTimedOut.Load() {
			cause = grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		}
		if deliveryCause := deliveryFailure.durableCause(); deliveryCause != nil {
			cause = deliveryCause
		}
		sanitized := sanitizeExternalExecError(cause, resolvedExec.resolved.Endpoint)
		projected := s.projectImmediateExecutionError(requestCtx, sanitized)
		if deliveryFailure.transportCause() != nil || ctx.Err() != nil {
			return projected
		}
		if usage != nil {
			if err := send(&runtimev1.StreamScenarioEvent{
				EventType: runtimev1.StreamEventType_STREAM_EVENT_USAGE,
				Payload:   &runtimev1.StreamScenarioEvent_Usage{Usage: usage},
			}); err != nil {
				return err
			}
		}
		reason := reasonCodeFromStreamError(projected)
		return send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_FAILED,
			Payload: &runtimev1.StreamScenarioEvent_Failed{
				Failed: &runtimev1.ScenarioStreamFailed{
					ReasonCode:   reason,
					ActionHint:   actionHintFromStreamError(projected),
					Interruption: executionInterruptionFromError(projected),
					Diagnostic:   scenarioJobDiagnostic(projected, reason),
				},
			},
		})
	}

	if err := send(&runtimev1.StreamScenarioEvent{
		EventType: runtimev1.StreamEventType_STREAM_EVENT_STARTED,
		Payload: &runtimev1.StreamScenarioEvent_Started{
			Started: &runtimev1.ScenarioStreamStarted{
				ModelResolved: modelResolved,
				RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
			},
		},
	}); err != nil {
		return err
	}

	startFirstPacketTimer()
	defer stopFirstPacketTimer()

	markImmediateCloudExecution(requestCtx)
	markImmediateCloudDispatchPossible(requestCtx)

	risk := textRiskStream{s: s, scope: externalTextRiskScope(resolvedExec.capture.Locality)}
	hideReasoning := req.GetSpec().GetTextGenerate().GetReasoning().GetPresentation() == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN
	var (
		nextItemIndex  uint32
		reasoningOpen  bool
		reasoningIndex uint32
		textOpen       bool
		textIndex      uint32
		hasToolCall    bool
		streamEmitErr  error
	)
	closeReasoningItem := func() error {
		if !reasoningOpen {
			return nil
		}
		reasoningOpen = false
		closed := textbehavior.OrderedDelta{
			ItemIndex:     reasoningIndex,
			ItemCompleted: true,
			Kind:          textbehavior.OrderedItemReasoningSummary,
		}
		if err := risk.delta(closed); err != nil {
			return err
		}
		return send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
			Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(closed)},
		})
	}
	closeTextItem := func() error {
		if !textOpen {
			return nil
		}
		textOpen = false
		closed := textbehavior.OrderedDelta{
			ItemIndex:     textIndex,
			ItemCompleted: true,
			Kind:          textbehavior.OrderedItemText,
		}
		if err := risk.delta(closed); err != nil {
			return err
		}
		return send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
			Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(closed)},
		})
	}

	emit := func(delta externalexec.TextDelta) error {
		if streamEmitErr != nil {
			return streamEmitErr
		}
		// V02: block further streamed output immediately if executor was disabled or deleted.
		if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
			streamEmitErr = err
			backendCancel()
			return err
		}
		if delta.PrivateActivity {
			recordActivity()
		}
		if delta.ReasoningText != "" {
			recordActivity()
			if !hideReasoning {
				if !reasoningOpen {
					reasoningIndex = nextItemIndex
					nextItemIndex++
					reasoningOpen = true
				}
				ordered := textbehavior.OrderedDelta{
					ItemIndex: reasoningIndex,
					Kind:      textbehavior.OrderedItemReasoningSummary,
					Text:      delta.ReasoningText,
				}
				if err := risk.delta(ordered); err != nil {
					streamEmitErr = err
					backendCancel()
					return err
				}
				if err := send(&runtimev1.StreamScenarioEvent{
					EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
					Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(ordered)},
				}); err != nil {
					streamEmitErr = err
					backendCancel()
					return err
				}
			}
		}
		if delta.Text != "" {
			recordActivity()
			if err := closeReasoningItem(); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
			if !textOpen {
				textIndex = nextItemIndex
				nextItemIndex++
				textOpen = true
			}
			ordered := textbehavior.OrderedDelta{
				ItemIndex: textIndex,
				Kind:      textbehavior.OrderedItemText,
				Text:      delta.Text,
			}
			if err := risk.delta(ordered); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
			if err := send(&runtimev1.StreamScenarioEvent{
				EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
				Payload: &runtimev1.StreamScenarioEvent_Delta{
					Delta: orderedTextOutputDelta(ordered),
				},
			}); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
		}
		for _, tc := range delta.ToolCalls {
			if err := validateExternalReturnedToolCalls([]externalexec.TextToolCall{tc}, resolvedExec.declaredTools); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
			recordActivity()
			if err := closeReasoningItem(); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
			if err := closeTextItem(); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
			idx := nextItemIndex
			nextItemIndex++
			hasToolCall = true
			ordered := textbehavior.OrderedDelta{
				ItemIndex:     idx,
				ItemCompleted: true,
				Kind:          textbehavior.OrderedItemToolCall,
				ToolCall: &runtimev1.ToolCall{
					Id:            tc.ID,
					Name:          tc.Name,
					ArgumentsJson: tc.ArgumentsJSON,
				},
			}
			if err := risk.delta(ordered); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
			if err := send(&runtimev1.StreamScenarioEvent{
				EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
				Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(ordered)},
			}); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
		}
		return nil
	}

	outcome, execErr := resolvedExec.executor.ExecuteTextStream(s.externalIOContext(backendCtx, resolvedExec.accountID, resolvedExec.capture.ExecutorID, ""), resolvedExec.resolved.Endpoint, resolvedExec.capture.Text, emit)
	if outcome.Usage != nil {
		usage = outcome.Usage
	}
	if streamEmitErr != nil {
		return failAndStop(streamEmitErr)
	}
	if execErr != nil {
		return failAndStop(execErr)
	}

	// V02: re-check executor access right before committing completion.
	if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
		return failAndStop(err)
	}

	// Close open ordered items cleanly.
	if err := closeReasoningItem(); err != nil {
		return failAndStop(err)
	}
	if err := closeTextItem(); err != nil {
		return failAndStop(err)
	}
	if err := risk.finish(); err != nil {
		return failAndStop(err)
	}

	if usage != nil {
		if err := send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_USAGE,
			Payload:   &runtimev1.StreamScenarioEvent_Usage{Usage: usage},
		}); err != nil {
			return err
		}
	}
	finishReason := outcome.FinishReason
	if hasToolCall && (finishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED || finishReason == runtimev1.FinishReason_FINISH_REASON_STOP) {
		finishReason = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
	} else if finishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		finishReason = runtimev1.FinishReason_FINISH_REASON_STOP
	}
	return send(&runtimev1.StreamScenarioEvent{
		EventType: runtimev1.StreamEventType_STREAM_EVENT_COMPLETED,
		Payload: &runtimev1.StreamScenarioEvent_Completed{
			Completed: &runtimev1.ScenarioStreamCompleted{
				FinishReason: finishReason,
			},
		},
	})
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func executeExternalTextEmbedScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.ExecuteScenarioRequest,
	intent executionintent.Intent,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.ExecuteScenarioResponse, error) {
	if s == nil || req == nil || req.GetHead() == nil || req.GetSpec().GetTextEmbed() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s.externalExecSvc == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if !intent.IsExternal() || intent.CapabilityContract != aicapabilities.TextEmbed {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	spec := req.GetSpec().GetTextEmbed()
	if spec.GetPurpose() != runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	caller, err := scenarioAppAIConfigCaller(ctx, req.GetHead())
	if err != nil {
		return nil, err
	}
	resolved, err := s.externalExecSvc.ResolveForCapabilityExecution(
		ctx,
		caller.accountNamespace,
		intent.ExternalExecutorRef,
		intent.ExternalTargetRef,
		aicapabilities.TextEmbed,
	)
	if err != nil {
		return nil, sanitizeExternalExecError(err, externalexec.ResolvedEndpoint{})
	}
	exec, ok := registry.TextEmbed(resolved.Endpoint.AdapterKind)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if err := validateExternalRequiredFeatures(intent.RequiredFeatures, resolvedSupportedFeatures(resolved)); err != nil {
		return nil, err
	}

	modelName := ""
	modelDigest := ""
	expectedDimensions := 0
	if resolved.Discovered != nil {
		modelName = strings.TrimSpace(resolved.Discovered.TargetID)
		if resolved.Discovered.OllamaModel != nil {
			if name := strings.TrimSpace(resolved.Discovered.OllamaModel.ModelName); name != "" {
				modelName = name
			}
			modelDigest = strings.TrimSpace(resolved.Discovered.OllamaModel.Digest)
			if resolved.Discovered.OllamaModel.EmbeddingDimensions != nil && *resolved.Discovered.OllamaModel.EmbeddingDimensions > 0 {
				expectedDimensions = int(*resolved.Discovered.OllamaModel.EmbeddingDimensions)
			}
		}
	}
	if modelName == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}

	var requestedDimensions *int
	if spec.Dimensions != nil {
		if spec.GetDimensions() == 0 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		v := int(spec.GetDimensions())
		requestedDimensions = &v
		expectedDimensions = v
	} else if intent.Defaults != nil {
		if rawDim, hasDim := intent.Defaults.GetFields()["dimensions"]; hasDim && rawDim != nil {
			dim32, ok := defaultInt32(intent.Defaults.GetFields(), "dimensions")
			if !ok || dim32 <= 0 {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
			}
			v := int(dim32)
			requestedDimensions = &v
			expectedDimensions = v
		}
	}

	embedCapture := &externalexec.EmbedCapture{
		ModelName:          modelName,
		ModelDigest:        modelDigest,
		Inputs:             append([]string(nil), spec.GetInputs()...),
		Truncate:           false, // V06: never silently truncate embedding inputs
		ExpectedDimensions: expectedDimensions,
		Dimensions:         requestedDimensions,
	}
	capture := &externalexec.ExternalExecutionCapture{
		ExecutorID:         resolved.Executor.ExecutorID,
		ExecutorGeneration: resolved.Endpoint.Generation,
		ResolvedOrigin:     resolved.Endpoint.BaseURL,
		AdapterKind:        resolved.Endpoint.AdapterKind,
		Locality:           resolved.Endpoint.Locality,
		AuthKind:           resolved.Endpoint.AuthKind,
		TargetID:           intent.ExternalTargetRef,
		CapabilityContract: aicapabilities.TextEmbed,
		DriverDialect:      resolved.Endpoint.AdapterKind.DriverDialect(),
		TargetContentSHA:   resolvedTargetContentSHA(resolved),
		CapturedAt:         time.Now().UTC(),
		Embed:              embedCapture,
	}

	endpointKey := scheduler.ExternalEndpointKey(string(capture.Locality), capture.ExecutorID)
	admission, _ := scheduler.ExecutionAdmissionFromContext(ctx)
	release, acquireResult, acquireErr := s.scheduler.AcquireForEndpoint(ctx, endpointKey, admission.Priority, admission.Preempt)
	if acquireErr != nil {
		return nil, schedulerAcquireError(acquireErr)
	}
	defer release()
	s.attachQueueWaitUnary(ctx, acquireResult)
	s.logQueueWait("execute_scenario_external_text_embed", req.GetHead().GetAppId(), acquireResult)

	requestCtx, cancel, err := withTimeout(ctx, req.GetHead().GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()

	// V02: verify executor is still active immediately before outbound dispatch.
	if _, err := s.externalExecSvc.CheckExecutionAccess(caller.accountNamespace, capture.ExecutorID, 0); err != nil {
		return nil, sanitizeExternalExecError(err, resolved.Endpoint)
	}

	markImmediateCloudExecution(requestCtx)
	markImmediateCloudDispatchPossible(requestCtx)

	outcome, err := exec.ExecuteEmbed(s.externalIOContext(requestCtx, caller.accountNamespace, capture.ExecutorID, ""), resolved.Endpoint, embedCapture)
	if err != nil {
		if resolved.FromCache {
			if reason, ok := grpcerr.ExtractReasonCode(err); ok &&
				(reason == runtimev1.ReasonCode_AI_OUTPUT_INVALID || reason == runtimev1.ReasonCode_AI_MODEL_NOT_FOUND) {
				s.externalExecSvc.InvalidateDiscoveryCache(capture.ExecutorID)
			}
		}
		return nil, sanitizeExternalExecError(err, resolved.Endpoint)
	}

	// V02: disabling executor while in flight blocks result publication.
	if _, err := s.externalExecSvc.CheckExecutionAccess(caller.accountNamespace, capture.ExecutorID, 0); err != nil {
		return nil, sanitizeExternalExecError(err, resolved.Endpoint)
	}

	if modelDigest != "" && outcome.ModelDigest != modelDigest {
		s.externalExecSvc.InvalidateDiscoveryCache(capture.ExecutorID)
		if !resolved.FromCache {
			return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_OUTPUT_INVALID, grpcerr.ReasonOptions{Message: "embedding model changed during execution"})
		}
		liveResolved, refreshErr := s.externalExecSvc.ResolveForCapabilityExecution(
			requestCtx,
			caller.accountNamespace,
			intent.ExternalExecutorRef,
			intent.ExternalTargetRef,
			aicapabilities.TextEmbed,
		)
		if refreshErr != nil {
			s.externalExecSvc.InvalidateDiscoveryCache(capture.ExecutorID)
			return nil, sanitizeExternalExecError(refreshErr, resolved.Endpoint)
		}
		if err := validateExternalRequiredFeatures(intent.RequiredFeatures, resolvedSupportedFeatures(liveResolved)); err != nil {
			return nil, err
		}
		liveDigest := ""
		liveExpectedDimensions := 0
		if liveResolved.Discovered != nil && liveResolved.Discovered.OllamaModel != nil {
			liveDigest = strings.TrimSpace(liveResolved.Discovered.OllamaModel.Digest)
			if liveResolved.Discovered.OllamaModel.EmbeddingDimensions != nil && *liveResolved.Discovered.OllamaModel.EmbeddingDimensions > 0 {
				liveExpectedDimensions = int(*liveResolved.Discovered.OllamaModel.EmbeddingDimensions)
			}
		}
		if liveDigest == "" || liveDigest != outcome.ModelDigest {
			s.externalExecSvc.InvalidateDiscoveryCache(capture.ExecutorID)
			return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_OUTPUT_INVALID, grpcerr.ReasonOptions{Message: "embedding model changed during execution"})
		}
		if requestedDimensions == nil {
			expectedDimensions = liveExpectedDimensions
		}
	}
	vectors := make([]*runtimev1.EmbeddingVector, 0, len(outcome.Vectors))
	for _, row := range outcome.Vectors {
		values := append([]float64(nil), row...)
		vectors = append(vectors, &runtimev1.EmbeddingVector{Values: values})
	}
	validateDim := expectedDimensions
	if validateDim <= 0 && len(vectors) > 0 {
		validateDim = len(vectors[0].GetValues())
	}
	if err := validateEmbeddingOutput(vectors, len(spec.GetInputs()), validateDim); err != nil {
		return nil, err
	}
	if resolved.Endpoint.AdapterKind == externalexec.AdapterOllama &&
		strings.TrimSpace(outcome.ModelDigest) != "" &&
		requestedDimensions == nil &&
		len(vectors) > 0 &&
		len(vectors[0].GetValues()) > 0 {
		s.externalExecSvc.RecordObservedOllamaEmbedSnapshot(
			caller.accountNamespace,
			capture.ExecutorID,
			capture.ExecutorGeneration,
			embedCapture.ModelName,
			outcome.ModelDigest,
			uint32(len(vectors[0].GetValues())),
		)
	}
	spaceID, err := externalEmbeddingSpaceID(capture, outcome.ModelDigest, vectors)
	if err != nil {
		return nil, err
	}
	modelResolved := strings.TrimSpace(outcome.ModelResolved)
	if modelResolved == "" {
		modelResolved = embedCapture.ModelName
	}

	return &runtimev1.ExecuteScenarioResponse{
		Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedOutput{
				Vectors: vectors,
				SpaceId: spaceID,
			},
		}},
		FinishReason:      runtimev1.FinishReason_FINISH_REASON_STOP,
		Usage:             outcome.Usage,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ModelResolved:     modelResolved,
		TraceId:           ulid.Make().String(),
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}, nil
}

func externalReasoningEffortString(effort runtimev1.ReasoningEffort) string {
	switch effort {
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MINIMAL:
		return "minimal"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_LOW:
		return "low"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MEDIUM:
		return "medium"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH:
		return "high"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM, runtimev1.ReasoningEffort_REASONING_EFFORT_XHIGH:
		return "max"
	default:
		return ""
	}
}

func validateExternalReturnedToolCalls(calls []externalexec.TextToolCall, declared map[string]struct{}) error {
	for _, call := range calls {
		name := strings.TrimSpace(call.Name)
		if name == "" || strings.TrimSpace(call.ID) == "" {
			return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_TOOL_CALL_INVALID)
		}
		if _, ok := declared[name]; !ok {
			return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_TOOL_CALL_INVALID)
		}
	}
	return nil
}

func orderedItemsFromExternalTextOutcome(outcome externalexec.TextOutcome) []textbehavior.OrderedItem {
	items := make([]textbehavior.OrderedItem, 0, 2+len(outcome.ToolCalls))
	if outcome.ReasoningText != "" {
		items = append(items, textbehavior.OrderedItem{
			Kind: textbehavior.OrderedItemReasoningSummary,
			Text: outcome.ReasoningText,
		})
	}
	if outcome.Text != "" {
		items = append(items, textbehavior.OrderedItem{
			Kind: textbehavior.OrderedItemText,
			Text: outcome.Text,
		})
	}
	for _, tc := range outcome.ToolCalls {
		items = append(items, textbehavior.OrderedItem{
			Kind: textbehavior.OrderedItemToolCall,
			ToolCall: &runtimev1.ToolCall{
				Id:            tc.ID,
				Name:          tc.Name,
				ArgumentsJson: tc.ArgumentsJSON,
			},
		})
	}
	return items
}

func resolvedSupportedFeatures(resolved *externalexecservice.ResolvedExecution) map[string]struct{} {
	out := make(map[string]struct{})
	if resolved == nil {
		return out
	}
	if resolved.Target != nil {
		for _, f := range resolved.Target.SupportedFeatures {
			if trimmed := strings.TrimSpace(f); trimmed != "" {
				out[trimmed] = struct{}{}
			}
		}
	}
	if resolved.Discovered != nil {
		for _, f := range resolved.Discovered.SupportedFeatures {
			if trimmed := strings.TrimSpace(f); trimmed != "" {
				out[trimmed] = struct{}{}
			}
		}
	}
	return out
}

func resolvedTargetContentSHA(resolved *externalexecservice.ResolvedExecution) string {
	if resolved == nil {
		return ""
	}
	if resolved.Target != nil && strings.TrimSpace(resolved.Target.ContentSHA256) != "" {
		return strings.TrimSpace(resolved.Target.ContentSHA256)
	}
	if resolved.Discovered != nil && strings.TrimSpace(resolved.Discovered.ContentSHA256) != "" {
		return strings.TrimSpace(resolved.Discovered.ContentSHA256)
	}
	return ""
}

func validateExternalRequiredFeatures(required []string, supported map[string]struct{}) error {
	for _, feature := range required {
		trimmed := strings.TrimSpace(feature)
		if trimmed == "" {
			continue
		}
		if _, ok := supported[trimmed]; !ok {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	return nil
}

type externalSafeDetailError interface {
	SafePublicDetail() string
}

type externalSanitizedDetailError struct {
	detail string
}

func (e *externalSanitizedDetailError) Error() string            { return e.detail }
func (e *externalSanitizedDetailError) SafePublicDetail() string { return e.detail }

func extractSafeExternalDetail(err error, ep externalexec.ResolvedEndpoint) string {
	if err == nil {
		return ""
	}
	var safeErr externalSafeDetailError
	if !errors.As(err, &safeErr) || safeErr == nil {
		return ""
	}
	detail := strings.TrimSpace(safeErr.SafePublicDetail())
	if detail == "" || containsExternalSecretOrOrigin(detail, ep) {
		return ""
	}
	if len(detail) > 512 {
		detail = strings.TrimSpace(detail[:512])
	}
	return detail
}

// sanitizeExternalExecError maps external adapter errors into safe gRPC reason
// errors that NEVER disclose BaseURL, raw IP addresses, or Bearer tokens while
// preserving sanitized typed ExecutionDiagnostic attribution.
func sanitizeExternalExecError(err error, ep externalexec.ResolvedEndpoint) error {
	if err == nil {
		return nil
	}
	code := status.Code(err)
	reason, hasReason := grpcerr.ExtractReasonCode(err)
	if !hasReason || reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		switch {
		case errors.Is(err, context.DeadlineExceeded):
			code = codes.DeadlineExceeded
			reason = runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
		case errors.Is(err, context.Canceled):
			code = codes.Canceled
			reason = runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED
		default:
			if code == codes.OK || code == codes.Unknown {
				code = codes.Unavailable
			}
			reason = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		}
	}
	if code == codes.OK || code == codes.Unknown {
		code = codes.Unavailable
	}
	actionHint := ""
	if meta, ok := grpcerr.ExtractReasonMetadata(err); ok {
		candidate := strings.TrimSpace(meta["action_hint"])
		if candidate != "" && !containsExternalSecretOrOrigin(candidate, ep) {
			actionHint = candidate
		}
	}
	msg := safeExternalErrorMessage(reason)
	safeDetail := extractSafeExternalDetail(err, ep)
	var cause error
	if safeDetail != "" {
		msg = safeDetail
		cause = &externalSanitizedDetailError{detail: safeDetail}
	}
	if diag, hasDiag := aidiagnostic.Extract(err); hasDiag {
		sanitizedDiag := sanitizeExternalDiagnostic(diag, ep)
		if !sanitizedDiag.IsZero() {
			return aidiagnostic.Wrap(code, reason, sanitizedDiag, msg, cause).WithActionHint(actionHint)
		}
	}
	if cause != nil {
		return grpcerr.WrapWithReasonCode(code, reason, cause, grpcerr.ReasonOptions{
			Message:    msg,
			ActionHint: actionHint,
		})
	}
	return grpcerr.WithReasonCodeOptions(code, reason, grpcerr.ReasonOptions{
		Message:    msg,
		ActionHint: actionHint,
	})
}

func sanitizeExternalDiagnostic(diag aidiagnostic.ExecutionDiagnostic, ep externalexec.ResolvedEndpoint) aidiagnostic.ExecutionDiagnostic {
	sanitized := diag.Normalize()
	if containsExternalSecretOrOrigin(sanitized.Dialect, ep) {
		sanitized.Dialect = ""
	}
	if containsExternalSecretOrOrigin(sanitized.Field, ep) {
		sanitized.Field = ""
	}
	if containsExternalSecretOrOrigin(sanitized.UpstreamCode, ep) {
		sanitized.UpstreamCode = ""
	}
	if containsExternalSecretOrOrigin(sanitized.UpstreamMessage, ep) {
		sanitized.UpstreamMessage = ""
	}
	return sanitized
}

var reExternalRawIPv4 = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)

func containsRawIPAddress(text string) bool {
	for _, match := range reExternalRawIPv4.FindAllString(text, -1) {
		if net.ParseIP(match) != nil {
			return true
		}
	}
	lower := strings.ToLower(text)
	return strings.Contains(lower, "[::1]") || strings.Contains(lower, "::ffff:")
}

func containsExternalSecretOrOrigin(text string, ep externalexec.ResolvedEndpoint) bool {
	if text == "" {
		return false
	}
	if containsRawIPAddress(text) {
		return true
	}
	lower := strings.ToLower(text)
	if strings.Contains(lower, "http://") || strings.Contains(lower, "https://") ||
		strings.Contains(lower, "ws://") || strings.Contains(lower, "wss://") ||
		strings.Contains(lower, "bearer ") {
		return true
	}
	if tok := strings.TrimSpace(ep.BearerToken); tok != "" && strings.Contains(text, tok) {
		return true
	}
	if base := strings.TrimSpace(ep.BaseURL); base != "" {
		if strings.Contains(lower, strings.ToLower(base)) {
			return true
		}
		if parsed, err := url.Parse(base); err == nil {
			if host := strings.ToLower(strings.TrimSpace(parsed.Host)); host != "" && strings.Contains(lower, host) {
				return true
			}
			if hostname := strings.ToLower(strings.TrimSpace(parsed.Hostname())); hostname != "" && strings.Contains(lower, hostname) {
				return true
			}
		}
	}
	return false
}

func safeExternalErrorMessage(reason runtimev1.ReasonCode) string {
	switch reason {
	case runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
		return "external executor request timed out"
	case runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED:
		return "external executor is disabled"
	case runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND:
		return "external executor is unavailable"
	case runtimev1.ReasonCode_AI_MODEL_NOT_FOUND:
		return "external target is unavailable"
	case runtimev1.ReasonCode_AI_MODEL_NOT_READY:
		return "external target is not ready"
	case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED:
		return "external executor authentication failed"
	case runtimev1.ReasonCode_AI_OUTPUT_INVALID:
		return "external executor returned invalid output"
	case runtimev1.ReasonCode_AI_INPUT_INVALID:
		return "external execution input is invalid"
	case runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED:
		return "external target does not support the requested option"
	case runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED:
		return "external execution was interrupted"
	default:
		return "external executor request failed"
	}
}

func defaultFloat64(fields map[string]*structpb.Value, key string) (float64, bool) {
	v, ok := fields[key]
	if !ok || v == nil {
		return 0, false
	}
	num, ok := v.GetKind().(*structpb.Value_NumberValue)
	if !ok || math.IsNaN(num.NumberValue) || math.IsInf(num.NumberValue, 0) {
		return 0, false
	}
	return num.NumberValue, true
}

func defaultInt32(fields map[string]*structpb.Value, key string) (int32, bool) {
	n, ok := defaultFloat64(fields, key)
	if !ok || math.Trunc(n) != n || n < math.MinInt32 || n > math.MaxInt32 {
		return 0, false
	}
	return int32(n), true
}

func defaultInt64(fields map[string]*structpb.Value, key string) (int64, bool) {
	n, ok := defaultFloat64(fields, key)
	if !ok || math.Trunc(n) != n || n < math.MinInt64 || n > math.MaxInt64 {
		return 0, false
	}
	return int64(n), true
}

func defaultStringSlice(fields map[string]*structpb.Value, key string) []string {
	v, ok := fields[key]
	if !ok || v == nil {
		return nil
	}
	list := v.GetListValue()
	if list == nil {
		return nil
	}
	out := make([]string, 0, len(list.GetValues()))
	for _, item := range list.GetValues() {
		if sv, ok := item.GetKind().(*structpb.Value_StringValue); ok {
			out = append(out, sv.StringValue)
		}
	}
	return out
}
