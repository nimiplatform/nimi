package nimillm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/bedrocktarget"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

var _ TextDialect = (*OpenAIResponsesDialect)(nil)

// OpenAIResponsesDialect implements TextDialect for the canonical D-02 wire
// dialect "openai.responses" (sync + streaming, ForceStreamOnWire, tools,
// tool_choice, text.format json_object/json_schema, reasoning effort/summary,
// input_image/input_audio/input_file via mediacustody, and Azure api-key +
// provider_binding_id deployment override with zero model_id allowlists).
type OpenAIResponsesDialect struct{}

// NewOpenAIResponsesDialect constructs an OpenAIResponsesDialect.
func NewOpenAIResponsesDialect() *OpenAIResponsesDialect {
	return &OpenAIResponsesDialect{}
}

func (d *OpenAIResponsesDialect) ID() string         { return DialectOpenAIResponses }
func (d *OpenAIResponsesDialect) Capability() string { return aicapabilities.TextGenerate }

func (d *OpenAIResponsesDialect) Surface(quirks *DialectQuirks) WireSurface {
	mediaKinds := []mediacustody.MediaKind{
		mediacustody.MediaKindImage,
		mediacustody.MediaKindAudio,
		mediacustody.MediaKindDocument,
	}
	acceptedMIMEs := []string{
		"image/png", "image/jpeg", "image/webp", "image/gif",
		"audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3",
		"application/pdf",
	}
	disallowGenControls := dialectQuirkFlag(quirks, QuirkFlagDisallowGenControls)
	supportedFields := map[string]bool{
		"system_prompt":        true,
		"messages":             true,
		"max_tokens":           !disallowGenControls,
		"temperature":          !disallowGenControls,
		"top_p":                !disallowGenControls,
		"tools":                true,
		"tool_choice":          true,
		"parallel_tool_calls":  true,
		"structured_output":    true,
		"reasoning":            true,
		"previous_response_id": !disallowGenControls,
	}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       mediaKinds,
				MaxItems:         -1,
				MaxBytes:         maxInlineOpenAIMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       mediaKinds,
				MaxItems:         -1,
				MaxBytes:         maxInlineOpenAIMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: true,
			},
		},
		SupportedFields:           supportedFields,
		SupportsStreaming:         true,
		SupportsTools:             true,
		SupportsToolChoice:        true,
		SupportsParallelToolCalls: true,
		SupportsStructuredOutput:  true,
		SupportsJSONSchema:        true,
		Reasoning:                 openAIReasoningControls(),
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
		},
	}
}

func (d *OpenAIResponsesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIResponsesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	base := normalizeOpenAITextHTTPError(d.ID(), status, body, hdr)
	code := strings.TrimSpace(base.Diagnostic.UpstreamCode)
	switch code {
	case "subscription_sharing_usage_limit_exceeded":
		return aidiagnostic.New(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, base.Diagnostic, "ChatGPT plan usage limit exceeded").WithActionHint(ChatGPTPlanManageUsageHint)
	case "subscription_sharing_user_not_eligible":
		return aidiagnostic.New(codes.PermissionDenied, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, base.Diagnostic, "ChatGPT plan account is not eligible").WithActionHint("chatgpt_plan_not_eligible")
	case "subscription_sharing_invalid_user", "chatpass_v2_scope_not_authorized", "chatpass_v2_invalid_authorization_context":
		return aidiagnostic.New(codes.Unauthenticated, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, base.Diagnostic, "ChatGPT plan account authorization invalid").WithActionHint("check_chatgpt_plan_account")
	case "subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable":
		return aidiagnostic.New(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, base.Diagnostic, "ChatGPT plan service unavailable").WithActionHint("retry_later")
	case "subscription_sharing_route_not_supported":
		return aidiagnostic.New(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED, base.Diagnostic, "ChatGPT plan route not supported")
	case "subscription_sharing_unsupported_capability":
		return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, base.Diagnostic, "ChatGPT plan capability not supported")
	}
	return base
}

func forceResponsesStreamOnWire(quirks *DialectQuirks) bool {
	if quirks == nil || len(quirks.Flags) == 0 {
		return false
	}
	return quirks.Flags[QuirkFlagForceStreamOnWire] || quirks.Flags["ForceStreamOnWire"]
}

func resolveOpenAIResponsesURL(dialectID string, target DialectTarget) (string, error) {
	provider := strings.ToLower(strings.TrimSpace(target.Provider))
	if provider == "bedrock" {
		bedrockBase, err := bedrocktarget.Endpoint(target.Endpoint)
		if err != nil {
			return "", dialectConfigError(dialectID, "endpoint", err.Error(), err)
		}
		if !bedrocktarget.ValidInvocation(target.ModelID, wireModelID(target)) {
			return "", dialectConfigError(dialectID, "model_id", "invalid Bedrock invocation syntax", ErrInvalidDialectTarget)
		}
		path := "/openai/v1/responses"
		if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
			path = strings.TrimSpace(target.Quirks.PathOverride)
		}
		return JoinURL(bedrockBase, path), nil
	}
	if provider == "spark_maas" {
		base := strings.TrimRight(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/")
		if base == "" {
			return "", dialectConfigError(dialectID, "endpoint", "endpoint is required", ErrInvalidDialectTarget)
		}
		base = strings.TrimSuffix(base, "/v2")
		path := "/v1/responses"
		if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
			path = strings.TrimSpace(target.Quirks.PathOverride)
		}
		return JoinURL(base, path), nil
	}
	return resolveOpenAIDialectURL(dialectID, target, "/responses")
}

func (d *OpenAIResponsesDialect) GenerateSync(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
) (*TextResponse, error) {
	wireStream := forceResponsesStreamOnWire(target.Quirks)
	payload, declaredTools, err := d.buildResponsesPayload(ctx, target, req, media, wireStream)
	if err != nil {
		return nil, err
	}
	targetURL, err := resolveOpenAIResponsesURL(d.ID(), target)
	if err != nil {
		return nil, err
	}
	accept := "application/json"
	if wireStream {
		accept = "text/event-stream"
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", accept, "", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if strings.Contains(ct, "text/event-stream") || (wireStream && !strings.Contains(ct, "application/json")) {
		return d.collectResponsesSSE(ctx, resp, req, declaredTools, nil)
	}

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectTextRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading Responses API JSON body", err)
	}
	return d.decodeResponsesJSON(rawResp, req, declaredTools)
}

func (d *OpenAIResponsesDialect) GenerateStream(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	emit TextStreamEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emitter", "text stream emitter is required", nil)
	}
	payload, declaredTools, err := d.buildResponsesPayload(ctx, target, req, media, true)
	if err != nil {
		return err
	}
	targetURL, err := resolveOpenAIResponsesURL(d.ID(), target)
	if err != nil {
		return err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "text/event-stream", "", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	_, err = d.collectResponsesSSE(ctx, resp, req, declaredTools, emit)
	return err
}

func (d *OpenAIResponsesDialect) buildResponsesPayload(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	stream bool,
) ([]byte, map[string]TextToolDefinition, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, nil, err
	}
	if req == nil {
		return nil, nil, dialectInputError(d.ID(), "request", "text request is required", nil)
	}
	if len(req.Stop) > 0 {
		return nil, nil, dialectSurfaceError(d.ID(), "stop", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "openai.responses does not support stop sequences")
	}
	if req.Seed != nil {
		return nil, nil, dialectSurfaceError(d.ID(), "seed", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "openai.responses does not support seed")
	}
	if req.Reasoning != nil && req.Reasoning.BudgetTokens != nil {
		return nil, nil, dialectSurfaceError(d.ID(), "reasoning.budget_tokens", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "openai.responses does not support reasoning budget_tokens")
	}
	if dialectQuirkFlag(target.Quirks, QuirkFlagDisallowGenControls) {
		if req.MaxTokens != nil {
			return nil, nil, dialectSurfaceError(d.ID(), "max_tokens", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "provider route does not support max_output_tokens")
		}
		if req.Temperature != nil {
			return nil, nil, dialectSurfaceError(d.ID(), "temperature", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "provider route does not support temperature")
		}
		if req.TopP != nil {
			return nil, nil, dialectSurfaceError(d.ID(), "top_p", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "provider route does not support top_p")
		}
		if strings.TrimSpace(req.PreviousResponseID) != "" {
			return nil, nil, dialectSurfaceError(d.ID(), "previous_response_id", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "provider route does not support previous_response_id")
		}
	}

	if dialectQuirkFlag(target.Quirks, QuirkFlagChatGPTPlanNamespaceTools) {
		if req.ToolChoice != nil && strings.EqualFold(strings.TrimSpace(req.ToolChoice.Mode), "tool") {
			return nil, nil, dialectSurfaceError(d.ID(), "tool_choice", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "ChatGPT plan route does not support named tool_choice")
		}
		if req.StructuredOutput != nil && strings.EqualFold(strings.TrimSpace(req.StructuredOutput.Mode), "json_schema") {
			if !req.StructuredOutput.Strict {
				return nil, nil, dialectSurfaceError(d.ID(), "structured_output", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "ChatGPT plan route requires strict json_schema")
			}
			if len(req.Tools) > 0 {
				return nil, nil, dialectSurfaceError(d.ID(), "structured_output", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "ChatGPT plan route does not combine tools with structured output")
			}
		}
	}

	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, nil, err
	}

	inputItems, err := encodeOpenAIResponsesInput(ctx, d.ID(), req, media, target.Quirks)
	if err != nil {
		return nil, nil, err
	}
	if len(inputItems) == 0 {
		return nil, nil, dialectInputError(d.ID(), "messages", "at least one input item is required", nil)
	}

	store := dialectQuirkFlag(target.Quirks, QuirkFlagStoreResponse) || strings.TrimSpace(req.PreviousResponseID) != ""
	body := map[string]any{
		"model":  wireModelID(target),
		"input":  inputItems,
		"stream": stream,
		"store":  store,
	}
	if instr := strings.TrimSpace(req.SystemPrompt); instr != "" {
		body["instructions"] = req.SystemPrompt
	}
	if prevID := strings.TrimSpace(req.PreviousResponseID); prevID != "" {
		body["previous_response_id"] = prevID
	}
	if req.MaxTokens != nil {
		if *req.MaxTokens <= 0 {
			return nil, nil, dialectInputError(d.ID(), "max_tokens", "max_tokens must be positive", nil)
		}
		body["max_output_tokens"] = *req.MaxTokens
	}
	if req.Temperature != nil {
		body["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		body["top_p"] = *req.TopP
	}

	declaredTools, err := encodeOpenAIResponsesTools(d.ID(), body, req, target.Quirks)
	if err != nil {
		return nil, nil, err
	}
	if err := encodeOpenAIResponsesTextFormat(d.ID(), body, req.StructuredOutput); err != nil {
		return nil, nil, err
	}
	if err := encodeOpenAIResponsesReasoning(d.ID(), body, req.Reasoning, target.Quirks); err != nil {
		return nil, nil, err
	}
	if target.Quirks != nil {
		if target.Quirks.OpenRouterRequireParameters {
			body["provider"] = map[string]any{
				"require_parameters": true,
				"allow_fallbacks":    false,
			}
			body["plugins"] = []any{}
			body["truncation"] = "disabled"
		}
		if target.Quirks.MaxSteps > 0 {
			body["max_steps"] = target.Quirks.MaxSteps
		}
	}
	if dialectQuirkFlag(target.Quirks, QuirkFlagPerplexityAgent) || strings.EqualFold(strings.TrimSpace(target.Provider), "perplexity") {
		delete(body, "include")
		delete(body, "parallel_tool_calls")
		if len(req.Tools) == 0 {
			body["tools"] = []any{}
			body["tool_choice"] = "none"
		}
		for _, rawItem := range inputItems {
			if item, ok := rawItem.(map[string]any); ok && item["role"] != nil {
				item["type"] = "message"
			}
		}
		if textObj, ok := body["text"].(map[string]any); ok {
			if format, ok := textObj["format"].(map[string]any); ok {
				fmtType, _ := format["type"].(string)
				switch fmtType {
				case "json_schema":
					schemaCopy := make(map[string]any, len(format))
					for k, v := range format {
						if k != "type" {
							schemaCopy[k] = v
						}
					}
					body["response_format"] = map[string]any{
						"type":        "json_schema",
						"json_schema": schemaCopy,
					}
				case "json_object":
					body["response_format"] = map[string]any{"type": "json_object"}
				}
			}
			delete(body, "text")
		}
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return nil, nil, dialectInputError(d.ID(), "request", "marshal openai.responses request", err)
	}
	return raw, declaredTools, nil
}

func encodeOpenAIResponsesInput(
	ctx context.Context,
	dialectID string,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	quirks *DialectQuirks,
) ([]any, error) {
	items := make([]any, 0, len(req.Messages))
	for msgIdx, msg := range req.Messages {
		role := msg.Role
		if role == "" {
			role = TextMessageRoleUser
		}
		switch role {
		case TextMessageRoleTool:
			emitted := false
			for _, p := range msg.Parts {
				if p.Kind != TextContentPartKindToolResult || p.ToolResult == nil {
					return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d]", msgIdx), "tool message must contain only tool_result parts", nil)
				}
				tr := p.ToolResult
				callID := strings.TrimSpace(tr.ToolCallID)
				if callID == "" {
					return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_call_id", msgIdx), "tool result tool_call_id is required", nil)
				}
				output := tr.Content
				if tr.IsError {
					encoded, _ := json.Marshal(map[string]any{"isError": true, "error": tr.Content})
					output = string(encoded)
				}
				items = append(items, map[string]any{
					"type":    "function_call_output",
					"call_id": callID,
					"output":  output,
				})
				emitted = true
			}
			if !emitted {
				return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d]", msgIdx), "tool message contains no tool results", nil)
			}

		case TextMessageRoleAssistant:
			var textBuf strings.Builder
			flushText := func() {
				if textBuf.Len() > 0 {
					items = append(items, map[string]any{
						"role":    "assistant",
						"content": textBuf.String(),
					})
					textBuf.Reset()
				}
			}
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					textBuf.WriteString(p.Text)
				case TextContentPartKindReasoning:
					flushText()
					if p.Reasoning == nil {
						continue
					}
					if len(bytes.TrimSpace(p.Reasoning.RawJSON)) > 0 {
						var rawItem map[string]any
						if err := json.Unmarshal(p.Reasoning.RawJSON, &rawItem); err == nil && rawItem != nil {
							items = append(items, rawItem)
							continue
						}
					}
					if p.Reasoning.RedactedData != "" {
						reasoningItem := map[string]any{
							"type":              "reasoning",
							"encrypted_content": p.Reasoning.RedactedData,
							"summary":           []map[string]any{},
						}
						if p.Reasoning.ID != "" {
							reasoningItem["id"] = p.Reasoning.ID
						}
						if len(p.Reasoning.SummaryParts) > 0 {
							summaries := make([]map[string]any, 0, len(p.Reasoning.SummaryParts))
							for _, part := range p.Reasoning.SummaryParts {
								summaries = append(summaries, map[string]any{"type": "summary_text", "text": part})
							}
							reasoningItem["summary"] = summaries
						} else if p.Reasoning.Text != "" {
							reasoningItem["summary"] = []map[string]any{
								{"type": "summary_text", "text": p.Reasoning.Text},
							}
						}
						items = append(items, reasoningItem)
					}
				case TextContentPartKindToolCall:
					flushText()
					if p.ToolCall == nil || strings.TrimSpace(p.ToolCall.ID) == "" || strings.TrimSpace(p.ToolCall.Name) == "" {
						return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed function_call requires id and name", nil)
					}
					args := strings.TrimSpace(p.ToolCall.ArgumentsJSON)
					if args == "" {
						args = "{}"
					}
					var checkObj map[string]any
					if err := json.Unmarshal([]byte(args), &checkObj); err != nil || checkObj == nil {
						return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed function_call arguments must be a JSON object", err)
					}
					callItem := map[string]any{
						"type":      "function_call",
						"call_id":   p.ToolCall.ID,
						"name":      p.ToolCall.Name,
						"arguments": args,
					}
					if dialectQuirkFlag(quirks, QuirkFlagChatGPTPlanNamespaceTools) {
						callItem["namespace"] = "nimi_app_tools"
					}
					items = append(items, callItem)
				default:
					return nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("assistant message does not support part kind %q", p.Kind))
				}
			}
			flushText()

		case TextMessageRoleUser, TextMessageRoleSystem, TextMessageRoleDeveloper:
			hasMedia := false
			for _, p := range msg.Parts {
				if p.Kind == TextContentPartKindMediaRef {
					hasMedia = true
					break
				}
			}
			if hasMedia && role != TextMessageRoleUser {
				return nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d]", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("role %q does not support multimodal media parts", role))
			}
			if !hasMedia {
				var textBuf strings.Builder
				for _, p := range msg.Parts {
					if p.Kind != TextContentPartKindText {
						return nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("role %q does not support part kind %q", role, p.Kind))
					}
					textBuf.WriteString(p.Text)
				}
				items = append(items, map[string]any{
					"role":    string(role),
					"content": textBuf.String(),
				})
			} else {
				content := make([]map[string]any, 0, len(msg.Parts))
				for _, p := range msg.Parts {
					switch p.Kind {
					case TextContentPartKindText:
						if p.Text != "" {
							content = append(content, map[string]any{
								"type": "input_text",
								"text": p.Text,
							})
						}
					case TextContentPartKindMediaRef:
						partWire, err := encodeOpenAIResponsesMediaPart(ctx, dialectID, media, p)
						if err != nil {
							return nil, err
						}
						content = append(content, partWire)
					default:
						return nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("user message does not support part kind %q", p.Kind))
					}
				}
				items = append(items, map[string]any{
					"role":    "user",
					"content": content,
				})
			}

		default:
			return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].role", msgIdx), fmt.Sprintf("unsupported message role %q", msg.Role), nil)
		}
	}
	return items, nil
}

func encodeOpenAIResponsesMediaPart(
	ctx context.Context,
	dialectID string,
	media mediacustody.ResolvedMedia,
	part TextContentPart,
) (map[string]any, error) {
	item, ok := findResolvedMediaInput(media, part.MediaRole, part.MediaOrdinal)
	if !ok {
		return nil, dialectInputError(dialectID, string(part.MediaRole), fmt.Sprintf("referenced media (%s, ordinal=%d) was not found in ResolvedMedia", part.MediaRole, part.MediaOrdinal), nil)
	}
	mimeType := strings.ToLower(strings.TrimSpace(item.MIMEType))
	kind := item.MediaKind
	if kind == "" {
		switch {
		case strings.HasPrefix(mimeType, "image/"):
			kind = mediacustody.MediaKindImage
		case strings.HasPrefix(mimeType, "audio/"):
			kind = mediacustody.MediaKindAudio
		case mimeType == "application/pdf":
			kind = mediacustody.MediaKindDocument
		}
	}

	switch kind {
	case mediacustody.MediaKindImage:
		partWire := map[string]any{"type": "input_image"}
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			// D-05: pure pass-through without ever fetching caller URL.
			partWire["image_url"] = item.RemoteURL
		} else {
			raw, err := media.Bytes(ctx, item)
			if err != nil {
				if diagErr, ok := aidiagnostic.FromError(err); ok {
					return nil, diagErr
				}
				return nil, dialectInputError(dialectID, string(item.Role), "read managed image attachment", err)
			}
			partWire["image_url"] = "data:" + FirstNonEmpty(mimeType, "image/png") + ";base64," + base64.StdEncoding.EncodeToString(raw)
		}
		if detail := strings.TrimSpace(item.Attributes["detail"]); detail != "" {
			partWire["detail"] = detail
		}
		return partWire, nil

	case mediacustody.MediaKindAudio:
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.responses input_audio requires managed artifact bytes, not https_url")
		}
		audioFmt, ok := openAIAudioFormatFromMIME(mimeType)
		if !ok {
			return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.responses input_audio does not support MIME %q", item.MIMEType))
		}
		raw, err := media.Bytes(ctx, item)
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(dialectID, string(item.Role), "read managed audio attachment", err)
		}
		return map[string]any{
			"type": "input_audio",
			"input_audio": map[string]any{
				"data":   base64.StdEncoding.EncodeToString(raw),
				"format": audioFmt,
			},
		}, nil

	case mediacustody.MediaKindDocument:
		partWire := map[string]any{"type": "input_file"}
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			// D-05: pure pass-through via file_url without fetching caller URL.
			partWire["file_url"] = item.RemoteURL
		} else {
			raw, err := media.Bytes(ctx, item)
			if err != nil {
				if diagErr, ok := aidiagnostic.FromError(err); ok {
					return nil, diagErr
				}
				return nil, dialectInputError(dialectID, string(item.Role), "read managed file attachment", err)
			}
			partWire["filename"] = FirstNonEmpty(strings.TrimSpace(item.Attributes["filename"]), "document.pdf")
			partWire["file_data"] = "data:" + FirstNonEmpty(mimeType, "application/pdf") + ";base64," + base64.StdEncoding.EncodeToString(raw)
		}
		return partWire, nil

	default:
		return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.responses does not support media kind %q", item.MediaKind))
	}
}

func encodeOpenAIResponsesTools(dialectID string, body map[string]any, req *TextRequest, quirks *DialectQuirks) (map[string]TextToolDefinition, error) {
	declared := make(map[string]TextToolDefinition, len(req.Tools))
	xaiStrict := dialectQuirkFlag(quirks, QuirkFlagXAIResponsesToolStrict)
	if len(req.Tools) > 0 {
		wireTools := make([]map[string]any, 0, len(req.Tools))
		for idx, tool := range req.Tools {
			name := strings.TrimSpace(tool.Name)
			if name == "" {
				return nil, dialectInputError(dialectID, fmt.Sprintf("tools[%d].name", idx), "tool name is required", nil)
			}
			if _, dup := declared[name]; dup {
				return nil, dialectInputError(dialectID, fmt.Sprintf("tools[%d].name", idx), fmt.Sprintf("duplicate tool name %q", name), nil)
			}
			declared[name] = tool
			strictVal := tool.Strict
			if xaiStrict {
				strictVal = true
			}
			entry := map[string]any{
				"type":   "function",
				"name":   name,
				"strict": strictVal,
			}
			if desc := strings.TrimSpace(tool.Description); desc != "" {
				entry["description"] = desc
			}
			if len(bytes.TrimSpace(tool.ParametersJSONSchema)) > 0 {
				schemaObj, err := parseSchemaObject(tool.ParametersJSONSchema)
				if err != nil {
					return nil, dialectInputError(dialectID, fmt.Sprintf("tools[%d].parameters", idx), "tool parameters schema must be a JSON object", err)
				}
				if _, err := textbehavior.CompileJSONSchema(schemaObj); err != nil {
					return nil, dialectInputError(dialectID, fmt.Sprintf("tools[%d].parameters", idx), "tool parameters JSON Schema is invalid", err)
				}
				if xaiStrict {
					if _, hasAP := schemaObj["additionalProperties"]; !hasAP {
						schemaObj["additionalProperties"] = true
					}
				}
				entry["parameters"] = schemaObj
			}
			wireTools = append(wireTools, entry)
		}
		if dialectQuirkFlag(quirks, QuirkFlagChatGPTPlanNamespaceTools) {
			body["tools"] = []map[string]any{{
				"type":  "namespace",
				"name":  "nimi_app_tools",
				"tools": wireTools,
			}}
			body["parallel_tool_calls"] = false
		} else {
			body["tools"] = wireTools
			if req.ParallelToolCalls != nil {
				body["parallel_tool_calls"] = *req.ParallelToolCalls
			} else if dialectQuirkFlag(quirks, QuirkFlagForceParallelToolsTrue) {
				body["parallel_tool_calls"] = true
			}
		}
	}

	if req.ToolChoice != nil {
		mode := strings.ToLower(strings.TrimSpace(req.ToolChoice.Mode))
		switch mode {
		case "":
		case "auto", "none", "required":
			if len(declared) == 0 && mode != "none" {
				return nil, dialectSurfaceError(dialectID, "tool_choice", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "tool_choice requires at least one tool definition")
			}
			body["tool_choice"] = mode
		case "tool":
			toolName := strings.TrimSpace(req.ToolChoice.ToolName)
			if toolName == "" {
				return nil, dialectInputError(dialectID, "tool_choice.tool_name", "tool_choice mode \"tool\" requires tool_name", nil)
			}
			if _, ok := declared[toolName]; !ok {
				return nil, dialectInputError(dialectID, "tool_choice.tool_name", fmt.Sprintf("tool_choice tool %q is not declared in tools", toolName), nil)
			}
			body["tool_choice"] = map[string]any{
				"type": "function",
				"name": toolName,
			}
		default:
			return nil, dialectSurfaceError(dialectID, "tool_choice.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported tool_choice mode %q", req.ToolChoice.Mode))
		}
	}
	return declared, nil
}

func encodeOpenAIResponsesTextFormat(dialectID string, body map[string]any, so *TextStructuredOutput) error {
	if so == nil {
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(so.Mode))
	switch mode {
	case "", "text":
		return nil
	case "json_object":
		body["text"] = map[string]any{
			"format": map[string]any{"type": "json_object"},
		}
		return nil
	case "json_schema":
		schemaObj, err := parseSchemaObject(so.JSONSchema)
		if err != nil {
			return dialectInputError(dialectID, "structured_output.json_schema", "structured_output json_schema must be a JSON object", err)
		}
		if _, err := textbehavior.CompileJSONSchema(schemaObj); err != nil {
			return dialectInputError(dialectID, "structured_output.json_schema", "structured_output JSON Schema failed compilation", err)
		}
		name := FirstNonEmpty(strings.TrimSpace(so.SchemaName), "response")
		format := map[string]any{
			"type":   "json_schema",
			"name":   name,
			"schema": schemaObj,
			"strict": so.Strict,
		}
		if desc := strings.TrimSpace(so.SchemaDescription); desc != "" {
			format["description"] = desc
		}
		body["text"] = map[string]any{"format": format}
		return nil
	default:
		return dialectSurfaceError(dialectID, "structured_output.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported structured_output mode %q", so.Mode))
	}
}

func encodeOpenAIResponsesReasoning(dialectID string, body map[string]any, opt *TextReasoningOptions, quirks *DialectQuirks) error {
	alwaysInclude := dialectQuirkFlag(quirks, QuirkFlagIncludeEncryptedReasoning)
	if opt == nil {
		if alwaysInclude {
			body["include"] = []string{"reasoning.encrypted_content"}
		}
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(opt.Mode))
	effort := strings.ToLower(strings.TrimSpace(opt.Effort))
	if mode == "" && effort == "" && !opt.IncludeSummary {
		if alwaysInclude {
			body["include"] = []string{"reasoning.encrypted_content"}
		}
		return nil
	}
	if mode == "off" {
		body["reasoning"] = map[string]any{"effort": "none"}
		if alwaysInclude {
			body["include"] = []string{"reasoning.encrypted_content"}
		}
		return nil
	}
	wire := map[string]any{}
	if effort != "" {
		wire["effort"] = effort
	} else if mode == "on" || mode == "hidden" {
		return dialectSurfaceError(dialectID, "reasoning.effort", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "this protocol needs an explicit reasoning effort")
	}
	if opt.IncludeSummary {
		wire["summary"] = "auto"
	}
	if len(wire) > 0 {
		body["reasoning"] = wire
		body["include"] = []string{"reasoning.encrypted_content"}
	} else if alwaysInclude {
		body["include"] = []string{"reasoning.encrypted_content"}
	}
	return nil
}

// ---------------------------------------------------------------------------
// Responses JSON & SSE Decoding
// ---------------------------------------------------------------------------

type openAIResponsesWireUsage struct {
	InputTokens        *int64 `json:"input_tokens"`
	OutputTokens       *int64 `json:"output_tokens"`
	TotalTokens        *int64 `json:"total_tokens"`
	InputTokensDetails *struct {
		CachedTokens *int64 `json:"cached_tokens"`
	} `json:"input_tokens_details"`
	OutputTokensDetails *struct {
		ReasoningTokens *int64 `json:"reasoning_tokens"`
	} `json:"output_tokens_details"`
}

type openAIResponsesWireItem struct {
	Type             string `json:"type"`
	ID               string `json:"id"`
	CallID           string `json:"call_id"`
	Name             string `json:"name"`
	Arguments        string `json:"arguments"`
	EncryptedContent string `json:"encrypted_content"`
	Summary          []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"summary"`
	Content []struct {
		Type    string `json:"type"`
		Text    string `json:"text"`
		Refusal string `json:"refusal"`
	} `json:"content"`
}

type openAIResponsesWireEnvelope struct {
	ID                string                    `json:"id"`
	Status            string                    `json:"status"`
	Output            []openAIResponsesWireItem `json:"output"`
	Error             *openAITextWireError      `json:"error"`
	IncompleteDetails *struct {
		Reason string `json:"reason"`
	} `json:"incomplete_details"`
	Usage *openAIResponsesWireUsage `json:"usage"`
}

func (d *OpenAIResponsesDialect) decodeResponsesJSON(
	rawResp []byte,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
) (*TextResponse, error) {
	var env openAIResponsesWireEnvelope
	if err := json.Unmarshal(rawResp, &env); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "Responses API body is not valid JSON", err)
	}
	if env.Error != nil || strings.EqualFold(env.Status, "failed") {
		return nil, d.upstreamStreamError(env.Error, rawResp)
	}

	usage, usageErr := decodeOpenAIResponsesUsage(d.ID(), env.Usage)
	rejected := rejectedTextResponse(usage)
	var (
		textBuf         strings.Builder
		reasoningBuf    strings.Builder
		reasoningBlocks []TextReasoningBlock
		toolCalls       []TextToolCall
		orderedParts    []TextContentPart
		seenCallIDs     = map[string]struct{}{}
	)

	for idx, item := range env.Output {
		switch item.Type {
		case "message":
			var msgText strings.Builder
			for _, part := range item.Content {
				switch part.Type {
				case "output_text", "text":
					msgText.WriteString(part.Text)
					textBuf.WriteString(part.Text)
				case "refusal":
					return rejected, dialectContentBlockedError(d.ID(), "refusal", FirstNonEmpty(part.Refusal, part.Text, "output refused"))
				}
			}
			if msgText.Len() > 0 {
				orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindText, Text: msgText.String()})
			}
		case "function_call":
			callID := strings.TrimSpace(item.CallID)
			if callID == "" {
				return rejected, dialectWireDecodeError(d.ID(), fmt.Sprintf("output[%d].call_id", idx), "function_call missing call_id", nil)
			}
			if _, dup := seenCallIDs[callID]; dup {
				return rejected, dialectWireDecodeError(d.ID(), fmt.Sprintf("output[%d].call_id", idx), "duplicate function_call call_id", nil)
			}
			seenCallIDs[callID] = struct{}{}
			if err := validateStrictToolCallArguments(d.ID(), item.Name, item.Arguments, declaredTools); err != nil {
				return rejected, err
			}
			tc := TextToolCall{
				ID:            callID,
				Name:          strings.TrimSpace(item.Name),
				ArgumentsJSON: item.Arguments,
			}
			toolCalls = append(toolCalls, tc)
			orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindToolCall, ToolCall: &tc})
		case "reasoning":
			var itemSummary strings.Builder
			var summaryParts []string
			for _, s := range item.Summary {
				if s.Text != "" {
					itemSummary.WriteString(s.Text)
					reasoningBuf.WriteString(s.Text)
					summaryParts = append(summaryParts, s.Text)
				}
			}
			if itemSummary.Len() > 0 || item.EncryptedContent != "" {
				blk := TextReasoningBlock{
					ID:           item.ID,
					Text:         itemSummary.String(),
					SummaryParts: summaryParts,
					RedactedData: item.EncryptedContent,
				}
				reasoningBlocks = append(reasoningBlocks, blk)
				orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindReasoning, Reasoning: &blk})
			}
		}
	}

	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return rejected, err
	}

	finishReason, err := resolveResponsesFinishReason(d.ID(), env.Status, env.IncompleteDetails, len(toolCalls))
	if err != nil {
		return rejected, err
	}

	text := textBuf.String()
	if text == "" && len(toolCalls) == 0 && reasoningBuf.Len() == 0 {
		if len(reasoningBlocks) > 0 {
			return rejected, aidiagnostic.New(
				codes.ResourceExhausted,
				runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE,
				aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.WireDecode, Dialect: d.ID(), Field: "output"},
				"Responses API returned reasoning continuity without visible output or tool calls",
			)
		}
		return rejected, dialectWireDecodeError(d.ID(), "output", "Responses API returned empty output", nil)
	}

	isStructured := req.StructuredOutput != nil && len(toolCalls) == 0 &&
		(strings.EqualFold(strings.TrimSpace(req.StructuredOutput.Mode), "json_object") ||
			strings.EqualFold(strings.TrimSpace(req.StructuredOutput.Mode), "json_schema"))
	if finishReason == runtimev1.FinishReason_FINISH_REASON_LENGTH {
		if isStructured {
			return rejected, dialectWireDecodeError(d.ID(), "structured_output", "structured output truncated at token limit", nil)
		}
		return rejected, aidiagnostic.New(
			codes.ResourceExhausted,
			runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE,
			aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.WireDecode, Dialect: d.ID(), Field: "incomplete_details"},
			"Responses output incomplete: max_output_tokens",
		)
	}
	if isStructured {
		if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, text); err != nil {
			return rejected, err
		}
	}

	if usageErr != nil {
		return nil, usageErr
	}

	return &TextResponse{
		Text:               text,
		ReasoningText:      reasoningBuf.String(),
		ReasoningBlocks:    reasoningBlocks,
		ToolCalls:          toolCalls,
		OrderedParts:       orderedParts,
		FinishReason:       finishReason,
		Usage:              usage,
		ProviderResponseID: strings.TrimSpace(env.ID),
	}, nil
}

type responsesStreamCallState struct {
	toolIdx     int
	outputIndex int
	itemID      string
	callID      string
	name        string
	args        strings.Builder
}

func (d *OpenAIResponsesDialect) collectResponsesSSE(
	ctx context.Context,
	resp *http.Response,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
	emit TextStreamEmitter,
) (*TextResponse, error) {
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), maxDialectSSEScanBytes)

	var (
		dataLines       []string
		respID          string
		fullText        strings.Builder
		fullReasoning   strings.Builder
		reasoningBlocks []TextReasoningBlock
		orderedParts    []TextContentPart
		callsByOutput   = map[int]*responsesStreamCallState{}
		callsByItemID   = map[string]*responsesStreamCallState{}
		orderedCalls    []*responsesStreamCallState
		completed       bool
		usage           *runtimev1.UsageStats
		usageErr        error
		incomplete      bool
		incompleteCause string
	)

	getOrCreateCall := func(outputIdx int, itemID, callID, name string) *responsesStreamCallState {
		if st, ok := callsByOutput[outputIdx]; ok {
			if st.itemID == "" && itemID != "" {
				st.itemID = itemID
				callsByItemID[itemID] = st
			}
			if st.callID == "" && callID != "" {
				st.callID = callID
			}
			if st.name == "" && name != "" {
				st.name = name
			}
			return st
		}
		if itemID != "" {
			if st, ok := callsByItemID[itemID]; ok {
				if st.callID == "" && callID != "" {
					st.callID = callID
				}
				if st.name == "" && name != "" {
					st.name = name
				}
				return st
			}
		}
		st := &responsesStreamCallState{
			toolIdx:     len(orderedCalls),
			outputIndex: outputIdx,
			itemID:      itemID,
			callID:      callID,
			name:        name,
		}
		orderedCalls = append(orderedCalls, st)
		callsByOutput[outputIdx] = st
		if itemID != "" {
			callsByItemID[itemID] = st
		}
		return st
	}

	var pendingSummaryBuf strings.Builder
	flushPendingSummary := func() error {
		if pendingSummaryBuf.Len() == 0 {
			return nil
		}
		part := pendingSummaryBuf.String()
		pendingSummaryBuf.Reset()
		if emit != nil {
			return emit.Emit(TextStreamDelta{
				ReasoningSummaryPart: part,
				ProviderResponseID:   respID,
			})
		}
		return nil
	}

	consumeEvent := func() error {
		if len(dataLines) == 0 {
			return nil
		}
		rawEvent := strings.TrimSpace(strings.Join(dataLines, "\n"))
		dataLines = dataLines[:0]
		if rawEvent == "" || rawEvent == "[DONE]" {
			return nil
		}

		var ev struct {
			Type        string                       `json:"type"`
			OutputIndex int                          `json:"output_index"`
			ItemID      string                       `json:"item_id"`
			Delta       string                       `json:"delta"`
			Text        string                       `json:"text"`
			Arguments   string                       `json:"arguments"`
			Code        string                       `json:"code"`
			Message     string                       `json:"message"`
			Param       json.RawMessage              `json:"param"`
			Error       *openAITextWireError         `json:"error"`
			Item        *openAIResponsesWireItem     `json:"item"`
			Response    *openAIResponsesWireEnvelope `json:"response"`
		}
		if err := json.Unmarshal([]byte(rawEvent), &ev); err != nil {
			return dialectWireDecodeError(d.ID(), "sse", "Responses API SSE frame is not valid JSON", err)
		}
		if ev.Response != nil && strings.TrimSpace(ev.Response.ID) != "" {
			respID = strings.TrimSpace(ev.Response.ID)
		}

		switch ev.Type {
		case "response.created", "response.in_progress", "response.queued", "response.metadata",
			"response.content_part.added", "response.content_part.done", "response.output_text.done",
			"response.reasoning_summary_part.added", "response.reasoning_summary_part.done",
			"response.reasoning_summary_text.done":
			return nil

		case "error":
			errObj := ev.Error
			if errObj == nil && (ev.Code != "" || ev.Message != "") {
				errObj = &openAITextWireError{Code: ev.Code, Message: ev.Message, Param: ev.Param}
			}
			return d.upstreamStreamError(errObj, []byte(rawEvent))

		case "response.failed":
			var errObj *openAITextWireError
			if ev.Response != nil {
				errObj = ev.Response.Error
			}
			return d.upstreamStreamError(errObj, []byte(rawEvent))

		case "response.incomplete":
			incomplete = true
			if ev.Response != nil {
				usage, usageErr = decodeOpenAIResponsesUsage(d.ID(), ev.Response.Usage)
				if ev.Response.IncompleteDetails != nil {
					incompleteCause = ev.Response.IncompleteDetails.Reason
				}
			}
			return nil

		case "response.output_item.added":
			if ev.Item == nil {
				return dialectWireDecodeError(d.ID(), "sse", "response.output_item.added missing item", nil)
			}
			if ev.Item.Type == "function_call" {
				if err := flushPendingSummary(); err != nil {
					return err
				}
				st := getOrCreateCall(ev.OutputIndex, ev.Item.ID, ev.Item.CallID, ev.Item.Name)
				if emit != nil && (st.callID != "" || st.name != "") {
					if err := emit.Emit(TextStreamDelta{
						ToolCallIndex:      st.toolIdx,
						ToolCallID:         st.callID,
						ToolCallName:       st.name,
						ProviderResponseID: respID,
					}); err != nil {
						return err
					}
				}
			}
			return nil

		case "response.output_text.delta":
			if ev.Delta != "" {
				if err := flushPendingSummary(); err != nil {
					return err
				}
				fullText.WriteString(ev.Delta)
				if emit != nil {
					if err := emit.Emit(TextStreamDelta{
						TextDelta:          ev.Delta,
						ProviderResponseID: respID,
					}); err != nil {
						return err
					}
				}
			}
			return nil

		case "response.refusal.delta":
			if strings.TrimSpace(ev.Delta) != "" {
				return dialectContentBlockedError(d.ID(), "refusal", ev.Delta)
			}
			return nil

		case "response.function_call_arguments.delta":
			st := getOrCreateCall(ev.OutputIndex, ev.ItemID, "", "")
			if ev.Delta != "" {
				st.args.WriteString(ev.Delta)
				if emit != nil {
					if err := emit.Emit(TextStreamDelta{
						ToolCallIndex:          st.toolIdx,
						ToolCallID:             st.callID,
						ToolCallName:           st.name,
						ToolCallArgumentsDelta: ev.Delta,
						ProviderResponseID:     respID,
					}); err != nil {
						return err
					}
				}
			}
			return nil

		case "response.function_call_arguments.done":
			st := getOrCreateCall(ev.OutputIndex, ev.ItemID, "", "")
			if st.args.Len() == 0 && ev.Arguments != "" {
				st.args.WriteString(ev.Arguments)
				if emit != nil {
					if err := emit.Emit(TextStreamDelta{
						ToolCallIndex:          st.toolIdx,
						ToolCallID:             st.callID,
						ToolCallName:           st.name,
						ToolCallArgumentsDelta: ev.Arguments,
						ProviderResponseID:     respID,
					}); err != nil {
						return err
					}
				}
			} else if st.args.Len() > 0 && ev.Arguments != "" && st.args.String() != ev.Arguments {
				return dialectWireDecodeError(d.ID(), "function_call.arguments", "streamed function_call arguments disagree with done payload", nil)
			}
			return nil

		case "response.reasoning_summary_text.delta":
			if ev.Delta != "" {
				fullReasoning.WriteString(ev.Delta)
				pendingSummaryBuf.WriteString(ev.Delta)
				if emit != nil {
					if err := emit.Emit(TextStreamDelta{
						ReasoningDelta:     ev.Delta,
						ProviderResponseID: respID,
					}); err != nil {
						return err
					}
				}
			}
			return nil

		case "response.output_item.done":
			if ev.Item == nil {
				return dialectWireDecodeError(d.ID(), "sse", "response.output_item.done missing item", nil)
			}
			switch ev.Item.Type {
			case "message":
				var itemText strings.Builder
				for _, part := range ev.Item.Content {
					if part.Type == "refusal" {
						return dialectContentBlockedError(d.ID(), "refusal", FirstNonEmpty(part.Refusal, part.Text, "output refused"))
					}
					if part.Type == "output_text" || part.Type == "text" {
						itemText.WriteString(part.Text)
					}
				}
				if itemText.Len() > 0 {
					orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindText, Text: itemText.String()})
				}
				if fullText.Len() == 0 && itemText.Len() > 0 {
					fullText.WriteString(itemText.String())
					if emit != nil {
						if err := emit.Emit(TextStreamDelta{
							TextDelta:          itemText.String(),
							ProviderResponseID: respID,
						}); err != nil {
							return err
						}
					}
				}
			case "function_call":
				st := getOrCreateCall(ev.OutputIndex, ev.Item.ID, ev.Item.CallID, ev.Item.Name)
				if st.args.Len() == 0 && ev.Item.Arguments != "" {
					st.args.WriteString(ev.Item.Arguments)
					if emit != nil {
						if err := emit.Emit(TextStreamDelta{
							ToolCallIndex:          st.toolIdx,
							ToolCallID:             st.callID,
							ToolCallName:           st.name,
							ToolCallArgumentsDelta: ev.Item.Arguments,
							ProviderResponseID:     respID,
						}); err != nil {
							return err
						}
					}
				}
				orderedParts = append(orderedParts, TextContentPart{
					Kind: TextContentPartKindToolCall,
					ToolCall: &TextToolCall{
						ID:            strings.TrimSpace(st.callID),
						Name:          strings.TrimSpace(st.name),
						ArgumentsJSON: st.args.String(),
					},
				})
			case "reasoning":
				pendingSummaryBuf.Reset()
				var sum strings.Builder
				var summaryParts []string
				for _, s := range ev.Item.Summary {
					if s.Text != "" {
						sum.WriteString(s.Text)
						summaryParts = append(summaryParts, s.Text)
					}
				}
				if fullReasoning.Len() == 0 && sum.Len() > 0 {
					fullReasoning.WriteString(sum.String())
				}
				if emit != nil {
					for _, sp := range summaryParts {
						if err := emit.Emit(TextStreamDelta{
							ReasoningSummaryPart: sp,
							ProviderResponseID:   respID,
						}); err != nil {
							return err
						}
					}
				}
				if sum.Len() > 0 || ev.Item.EncryptedContent != "" {
					blk := TextReasoningBlock{
						ID:           ev.Item.ID,
						Text:         sum.String(),
						SummaryParts: summaryParts,
						RedactedData: ev.Item.EncryptedContent,
					}
					reasoningBlocks = append(reasoningBlocks, blk)
					orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindReasoning, Reasoning: &blk})
					if emit != nil {
						blkCopy := blk
						if err := emit.Emit(TextStreamDelta{
							ReasoningBlock:     &blkCopy,
							ProviderResponseID: respID,
						}); err != nil {
							return err
						}
					}
				}
			}
			return nil

		case "response.completed":
			if err := flushPendingSummary(); err != nil {
				return err
			}
			if ev.Response == nil {
				return dialectWireDecodeError(d.ID(), "response.completed", "response.completed event missing response envelope", nil)
			}
			if ev.Response.Status != "" && ev.Response.Status != "completed" {
				return dialectWireDecodeError(d.ID(), "response.completed", fmt.Sprintf("response.completed had unexpected status %q", ev.Response.Status), nil)
			}
			completed = true
			usage, usageErr = decodeOpenAIResponsesUsage(d.ID(), ev.Response.Usage)
			if len(orderedCalls) == 0 && fullText.Len() == 0 && len(reasoningBlocks) == 0 && len(ev.Response.Output) > 0 {
				// Fallback if server only placed items on response.completed.
				for i, item := range ev.Response.Output {
					switch item.Type {
					case "message":
						var msgText strings.Builder
						for _, part := range item.Content {
							if part.Type == "refusal" {
								return dialectContentBlockedError(d.ID(), "refusal", FirstNonEmpty(part.Refusal, part.Text, "output refused"))
							}
							if part.Type == "output_text" || part.Type == "text" {
								msgText.WriteString(part.Text)
								fullText.WriteString(part.Text)
								if emit != nil && part.Text != "" {
									if err := emit.Emit(TextStreamDelta{
										TextDelta:          part.Text,
										ProviderResponseID: respID,
									}); err != nil {
										return err
									}
								}
							}
						}
						if msgText.Len() > 0 {
							orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindText, Text: msgText.String()})
						}
					case "function_call":
						st := getOrCreateCall(i, item.ID, item.CallID, item.Name)
						st.args.WriteString(item.Arguments)
						orderedParts = append(orderedParts, TextContentPart{
							Kind: TextContentPartKindToolCall,
							ToolCall: &TextToolCall{
								ID:            strings.TrimSpace(st.callID),
								Name:          strings.TrimSpace(st.name),
								ArgumentsJSON: item.Arguments,
							},
						})
						if emit != nil {
							if err := emit.Emit(TextStreamDelta{
								ToolCallIndex:          st.toolIdx,
								ToolCallID:             st.callID,
								ToolCallName:           st.name,
								ToolCallArgumentsDelta: item.Arguments,
								ProviderResponseID:     respID,
							}); err != nil {
								return err
							}
						}
					case "reasoning":
						var sum strings.Builder
						var summaryParts []string
						for _, s := range item.Summary {
							if s.Text != "" {
								sum.WriteString(s.Text)
								fullReasoning.WriteString(s.Text)
								summaryParts = append(summaryParts, s.Text)
							}
						}
						if emit != nil {
							for _, sp := range summaryParts {
								if err := emit.Emit(TextStreamDelta{
									ReasoningSummaryPart: sp,
									ProviderResponseID:   respID,
								}); err != nil {
									return err
								}
							}
						}
						if sum.Len() > 0 || item.EncryptedContent != "" {
							blk := TextReasoningBlock{
								ID:           item.ID,
								Text:         sum.String(),
								SummaryParts: summaryParts,
								RedactedData: item.EncryptedContent,
							}
							reasoningBlocks = append(reasoningBlocks, blk)
							orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindReasoning, Reasoning: &blk})
							if emit != nil {
								blkCopy := blk
								if err := emit.Emit(TextStreamDelta{
									ReasoningBlock:     &blkCopy,
									ProviderResponseID: respID,
								}); err != nil {
									return err
								}
							}
						}
					}
				}
			}
			return nil

		default:
			// Ignore unrecognized advisory SSE events cleanly unless malformed.
			return nil
		}
	}

	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return nil, dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			if err := consumeEvent(); err != nil {
				return rejectedTextResponse(usage), err
			}
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		if strings.HasPrefix(line, "data:") {
			dataLines = append(dataLines, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, dialectTransportError(ctx, d.ID(), err)
	}
	if err := consumeEvent(); err != nil {
		return rejectedTextResponse(usage), err
	}

	if !completed && !incomplete {
		return nil, aidiagnostic.New(
			codes.ResourceExhausted,
			runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE,
			aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.WireDecode, Dialect: d.ID(), Field: "sse"},
			"Responses API stream ended without response.completed",
		)
	}

	rejected := rejectedTextResponse(usage)
	toolCalls := make([]TextToolCall, 0, len(orderedCalls))
	seenCallIDs := make(map[string]struct{}, len(orderedCalls))
	for idx, st := range orderedCalls {
		callID := strings.TrimSpace(st.callID)
		if callID == "" {
			return rejected, dialectWireDecodeError(d.ID(), fmt.Sprintf("tool_calls[%d].call_id", idx), "streamed function_call missing call_id", nil)
		}
		if _, dup := seenCallIDs[callID]; dup {
			return rejected, dialectWireDecodeError(d.ID(), fmt.Sprintf("tool_calls[%d].call_id", idx), "duplicate streamed function_call call_id", nil)
		}
		seenCallIDs[callID] = struct{}{}
		args := st.args.String()
		if err := validateStrictToolCallArguments(d.ID(), st.name, args, declaredTools); err != nil {
			return rejected, err
		}
		toolCalls = append(toolCalls, TextToolCall{
			ID:            callID,
			Name:          strings.TrimSpace(st.name),
			ArgumentsJSON: args,
		})
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return rejected, err
	}

	text := fullText.String()
	isStructured := req.StructuredOutput != nil && len(toolCalls) == 0 &&
		(strings.EqualFold(strings.TrimSpace(req.StructuredOutput.Mode), "json_object") ||
			strings.EqualFold(strings.TrimSpace(req.StructuredOutput.Mode), "json_schema"))

	var finishReason runtimev1.FinishReason
	if incomplete {
		switch strings.ToLower(strings.TrimSpace(incompleteCause)) {
		case "content_filter":
			return rejected, dialectContentBlockedError(d.ID(), "content_filter", "Responses stream blocked by content filter")
		case "max_output_tokens":
			if isStructured {
				return rejected, dialectWireDecodeError(d.ID(), "structured_output", "structured output truncated at token limit", nil)
			}
			return rejected, aidiagnostic.New(
				codes.ResourceExhausted,
				runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE,
				aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.WireDecode, Dialect: d.ID(), Field: "response.incomplete"},
				"Responses stream incomplete: max_output_tokens",
			)
		default:
			return rejected, dialectWireDecodeError(d.ID(), "response.incomplete", fmt.Sprintf("Responses stream incomplete: %s", incompleteCause), nil)
		}
	} else if len(toolCalls) > 0 {
		finishReason = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
	} else {
		finishReason = runtimev1.FinishReason_FINISH_REASON_STOP
	}

	if text == "" && len(toolCalls) == 0 && fullReasoning.Len() == 0 {
		if len(reasoningBlocks) > 0 {
			return rejected, aidiagnostic.New(
				codes.ResourceExhausted,
				runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE,
				aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.WireDecode, Dialect: d.ID(), Field: "output"},
				"Responses stream returned reasoning continuity without visible output or tool calls",
			)
		}
		return rejected, dialectWireDecodeError(d.ID(), "output", "Responses stream returned empty output", nil)
	}

	if isStructured {
		if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, text); err != nil {
			return rejected, err
		}
	}

	if usageErr != nil {
		return nil, usageErr
	}

	if len(reasoningBlocks) == 0 && fullReasoning.Len() > 0 {
		reasoningBlocks = []TextReasoningBlock{{Text: fullReasoning.String()}}
	}

	if emit != nil {
		if err := emit.Emit(TextStreamDelta{
			FinishReason:       finishReason,
			Usage:              usage,
			ProviderResponseID: respID,
		}); err != nil {
			return nil, err
		}
	}

	return &TextResponse{
		Text:               text,
		ReasoningText:      fullReasoning.String(),
		ReasoningBlocks:    reasoningBlocks,
		ToolCalls:          toolCalls,
		OrderedParts:       orderedParts,
		FinishReason:       finishReason,
		Usage:              usage,
		ProviderResponseID: respID,
	}, nil
}

func (d *OpenAIResponsesDialect) upstreamStreamError(errObj *openAITextWireError, raw []byte) *aidiagnostic.Error {
	if rejection := errObj.embeddedParameterError(d.ID()); rejection != nil {
		return rejection
	}
	statusCode := http.StatusServiceUnavailable
	if errObj != nil {
		switch strings.ToLower(strings.TrimSpace(errObj.Code)) {
		case "rate_limit_exceeded", "insufficient_quota", "subscription_sharing_usage_limit_exceeded":
			statusCode = http.StatusTooManyRequests
		case "subscription_sharing_user_not_eligible", "subscription_sharing_invalid_user",
			"chatpass_v2_scope_not_authorized", "chatpass_v2_invalid_authorization_context":
			statusCode = http.StatusForbidden
		case "model_not_found":
			statusCode = http.StatusNotFound
		case "invalid_prompt", "context_length_exceeded", "invalid_request_error":
			statusCode = http.StatusBadRequest
		}
	}
	res := d.NormalizeError(statusCode, raw, http.Header{"Content-Type": []string{"application/json"}})
	if errObj != nil && strings.TrimSpace(errObj.Code) != "" && res.Diagnostic.UpstreamCode == "" {
		res.Diagnostic.UpstreamCode = strings.TrimSpace(errObj.Code)
	}
	if errObj != nil {
		switch strings.ToLower(strings.TrimSpace(errObj.Code)) {
		case "subscription_sharing_usage_limit_exceeded":
			return aidiagnostic.New(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, res.Diagnostic, "ChatGPT plan usage limit exceeded").WithActionHint(ChatGPTPlanManageUsageHint)
		case "subscription_sharing_user_not_eligible":
			return aidiagnostic.New(codes.PermissionDenied, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, res.Diagnostic, "ChatGPT plan account is not eligible").WithActionHint("chatgpt_plan_not_eligible")
		}
	}
	return res
}

func resolveResponsesFinishReason(
	dialectID string,
	status string,
	incomplete *struct {
		Reason string `json:"reason"`
	},
	toolCallCount int,
) (runtimev1.FinishReason, error) {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "", "completed":
		if toolCallCount > 0 {
			return runtimev1.FinishReason_FINISH_REASON_TOOL_CALL, nil
		}
		return runtimev1.FinishReason_FINISH_REASON_STOP, nil
	case "incomplete":
		reason := ""
		if incomplete != nil {
			reason = strings.ToLower(strings.TrimSpace(incomplete.Reason))
		}
		switch reason {
		case "max_output_tokens":
			return runtimev1.FinishReason_FINISH_REASON_LENGTH, nil
		case "content_filter":
			return runtimev1.FinishReason_FINISH_REASON_CONTENT_FILTER, dialectContentBlockedError(dialectID, "content_filter", "Responses output blocked by content filter")
		default:
			return runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED, dialectWireDecodeError(dialectID, "incomplete_details", fmt.Sprintf("Responses output incomplete: %s", reason), nil)
		}
	default:
		return runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED, dialectWireDecodeError(dialectID, "status", fmt.Sprintf("unexpected Responses status %q", status), nil)
	}
}

func decodeOpenAIResponsesUsage(dialectID string, u *openAIResponsesWireUsage) (*runtimev1.UsageStats, error) {
	if u == nil {
		return nil, nil
	}
	if (u.InputTokens != nil && *u.InputTokens < 0) ||
		(u.OutputTokens != nil && *u.OutputTokens < 0) ||
		(u.TotalTokens != nil && *u.TotalTokens < 0) {
		return nil, dialectWireDecodeError(dialectID, "usage", "negative token count in Responses usage", nil)
	}
	if u.InputTokens == nil && u.OutputTokens == nil {
		return nil, nil
	}
	stats := &runtimev1.UsageStats{}
	if u.InputTokens != nil {
		stats.InputTokens = *u.InputTokens
	}
	if u.OutputTokens != nil {
		stats.OutputTokens = *u.OutputTokens
	}
	if u.InputTokensDetails != nil && u.InputTokensDetails.CachedTokens != nil {
		if *u.InputTokensDetails.CachedTokens < 0 {
			return nil, dialectWireDecodeError(dialectID, "usage", "negative cached_tokens in Responses usage", nil)
		}
		stats.CachedInputTokens = *u.InputTokensDetails.CachedTokens
	}
	if u.OutputTokensDetails != nil && u.OutputTokensDetails.ReasoningTokens != nil {
		if *u.OutputTokensDetails.ReasoningTokens < 0 {
			return nil, dialectWireDecodeError(dialectID, "usage", "negative reasoning_tokens in Responses usage", nil)
		}
		stats.ReasoningOutputTokens = *u.OutputTokensDetails.ReasoningTokens
	}
	return stats, nil
}
