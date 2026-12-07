package nimillm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws/protocol/eventstream"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/bedrocktarget"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

var _ TextDialect = (*AnthropicMessagesDialect)(nil)

const (
	defaultAnthropicMaxTokens = int32(4096)
	bedrockAnthropicVersion   = "bedrock-2023-05-31"
	maxAnthropicMediaBytes    = 32 << 20
)

// AnthropicMessagesDialect implements TextDialect for the canonical D-02 wire
// dialect "anthropic.messages", serving Anthropic direct (/v1/messages),
// Bedrock Claude Bearer (/model/{id}/invoke & /invoke-with-response-stream),
// and Anthropic-compatible providers such as MiniMax with zero model_id locks.
type AnthropicMessagesDialect struct{}

// NewAnthropicMessagesDialect constructs an AnthropicMessagesDialect.
func NewAnthropicMessagesDialect() *AnthropicMessagesDialect {
	return &AnthropicMessagesDialect{}
}

func (d *AnthropicMessagesDialect) ID() string         { return DialectAnthropicMessages }
func (d *AnthropicMessagesDialect) Capability() string { return aicapabilities.TextGenerate }

func (d *AnthropicMessagesDialect) Surface(quirks *DialectQuirks) WireSurface {
	allowHTTPS := dialectQuirkFlag(quirks, QuirkFlagAllowRemoteHTTPS)
	if dialectQuirkFlag(quirks, QuirkFlagBedrockClaudeBearer) {
		allowHTTPS = false
	}
	mediaKinds := []mediacustody.MediaKind{
		mediacustody.MediaKindImage,
		mediacustody.MediaKindDocument,
	}
	acceptedMIMEs := []string{
		"image/png", "image/jpeg", "image/webp", "image/gif",
		"application/pdf",
	}
	if dialectQuirkFlag(quirks, QuirkFlagAllowVideoInput) {
		mediaKinds = append(mediaKinds, mediacustody.MediaKindVideo)
		acceptedMIMEs = append(acceptedMIMEs, "video/mp4", "video/webm")
	}
	var allowMap map[mediacustody.Role]bool
	if allowHTTPS {
		allowMap = map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
		}
	}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       mediaKinds,
				MaxItems:         -1,
				MaxBytes:         maxAnthropicMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: allowHTTPS,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       mediaKinds,
				MaxItems:         -1,
				MaxBytes:         maxAnthropicMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: allowHTTPS,
			},
		},
		SupportedFields: map[string]bool{
			"system_prompt":       true,
			"messages":            true,
			"max_tokens":          true,
			"temperature":         true,
			"top_p":               true,
			"stop":                true,
			"tools":               true,
			"tool_choice":         true,
			"parallel_tool_calls": true,
			"structured_output":   true,
			"reasoning":           true,
		},
		SupportsStreaming:         true,
		SupportsTools:             true,
		SupportsToolChoice:        true,
		SupportsParallelToolCalls: true,
		SupportsStructuredOutput:  true,
		SupportsJSONSchema:        true,
		SupportsReasoning:         true,
		SupportsReasoningEffort:   true,
		SupportsReasoningBudget:   true,
		SupportsThoughtSignature:  true,
		AllowRemoteHTTPS:          allowMap,
	}
}

func (d *AnthropicMessagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *AnthropicMessagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectAnthropicMessages, status, body, hdr)
}

func isBedrockClaudeTarget(target DialectTarget) bool {
	if dialectQuirkFlag(target.Quirks, QuirkFlagBedrockClaudeBearer) {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(target.Provider), "bedrock")
}

func (d *AnthropicMessagesDialect) GenerateSync(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
) (*TextResponse, error) {
	bedrock := isBedrockClaudeTarget(target)
	payload, declaredTools, err := d.buildPayload(ctx, target, req, media, false, bedrock)
	if err != nil {
		return nil, err
	}
	targetURL, err := resolveAnthropicMessagesURL(d.ID(), target, false, bedrock)
	if err != nil {
		return nil, err
	}
	effTarget, defaultKeyHdr := prepareAnthropicRequestTarget(target, bedrock)
	resp, err := doDialectHTTPRequest(ctx, d, effTarget, http.MethodPost, targetURL, "application/json", "application/json", defaultKeyHdr, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectTextRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading Anthropic response body", err)
	}
	out, err := d.decodeSyncResponse(rawResp, req, declaredTools)
	if err != nil {
		return nil, err
	}
	out.TraceID = dialectTraceID(resp.Header)
	return out, nil
}

func (d *AnthropicMessagesDialect) GenerateStream(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	emit TextStreamEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emitter", "text stream emitter is required", nil)
	}
	bedrock := isBedrockClaudeTarget(target)
	payload, declaredTools, err := d.buildPayload(ctx, target, req, media, true, bedrock)
	if err != nil {
		return err
	}
	targetURL, err := resolveAnthropicMessagesURL(d.ID(), target, true, bedrock)
	if err != nil {
		return err
	}
	effTarget, defaultKeyHdr := prepareAnthropicRequestTarget(target, bedrock)
	accept := "text/event-stream"
	if bedrock {
		accept = "application/vnd.amazon.eventstream"
	}
	resp, err := doDialectHTTPRequest(ctx, d, effTarget, http.MethodPost, targetURL, "application/json", accept, defaultKeyHdr, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	if bedrock {
		return d.decodeBedrockEventStream(ctx, resp, req, declaredTools, emit)
	}
	return d.decodeSSEStream(ctx, resp, req, declaredTools, emit)
}

func prepareAnthropicRequestTarget(target DialectTarget, bedrock bool) (DialectTarget, string) {
	eff := target
	headers := make(map[string]string, len(target.Headers)+4)
	for k, v := range target.Headers {
		headers[k] = v
	}
	if bedrock || dialectQuirkFlag(target.Quirks, QuirkFlagAnthropicBearerAuth) {
		eff.AuthKind = AuthKindBearer
		if !bedrock {
			version := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueAnthropicVersion), anthropicVersionHeaderValue)
			if _, has := headers["anthropic-version"]; !has {
				headers["anthropic-version"] = version
			}
		}
		eff.Headers = headers
		return eff, ""
	}
	version := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueAnthropicVersion), anthropicVersionHeaderValue)
	if _, has := headers["anthropic-version"]; !has {
		headers["anthropic-version"] = version
	}
	if eff.AuthKind == AuthKindOAuthBearer || (eff.AuthKind == AuthKindUnspecified && isAnthropicOAuthToken(eff.APIKey)) {
		eff.AuthKind = AuthKindOAuthBearer
		for k, v := range anthropicCredentialHeaders(eff.APIKey) {
			if _, exists := headers[k]; !exists {
				headers[k] = v
			}
		}
		eff.Headers = headers
		return eff, ""
	}
	eff.Headers = headers
	return eff, "x-api-key"
}

func resolveAnthropicMessagesURL(dialectID string, target DialectTarget, stream, bedrock bool) (string, error) {
	if bedrock {
		bedrockBase, err := bedrocktarget.Endpoint(target.Endpoint)
		if err != nil {
			return "", dialectConfigError(dialectID, "endpoint", err.Error(), err)
		}
		invocation := wireModelID(target)
		if !bedrocktarget.ValidInvocation(target.ModelID, invocation) {
			return "", dialectConfigError(dialectID, "model_id", "invalid Bedrock invocation syntax", ErrInvalidDialectTarget)
		}
		model := url.PathEscape(invocation)
		suffix := "/model/" + model + "/invoke"
		if stream {
			suffix += "-with-response-stream"
		}
		if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
			suffix = strings.ReplaceAll(strings.TrimSpace(target.Quirks.PathOverride), "{model}", model)
		}
		return JoinURL(bedrockBase, suffix), nil
	}
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "Anthropic endpoint is required", ErrInvalidDialectTarget)
	}
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		return JoinURL(base, strings.TrimSpace(target.Quirks.PathOverride)), nil
	}
	path := resolveOpenAIDialectResourcePath(base, "/messages")
	return JoinURL(base, path), nil
}

func (d *AnthropicMessagesDialect) buildPayload(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	stream bool,
	bedrock bool,
) ([]byte, map[string]TextToolDefinition, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, nil, err
	}
	if req == nil {
		return nil, nil, dialectInputError(d.ID(), "request", "text request is required", nil)
	}
	if req.Seed != nil {
		return nil, nil, dialectSurfaceError(d.ID(), "seed", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "anthropic.messages does not support seed")
	}
	if strings.TrimSpace(req.PreviousResponseID) != "" {
		return nil, nil, dialectSurfaceError(d.ID(), "previous_response_id", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "anthropic.messages does not support previous_response_id")
	}
	if req.Temperature != nil && req.TopP != nil {
		return nil, nil, dialectSurfaceError(d.ID(), "top_p", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "anthropic.messages does not allow both temperature and top_p simultaneously")
	}

	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, nil, err
	}

	systemParts, messages, err := encodeAnthropicDialectMessages(ctx, d.ID(), surface, req, media)
	if err != nil {
		return nil, nil, err
	}
	if len(messages) == 0 {
		return nil, nil, dialectInputError(d.ID(), "messages", "at least one message is required", nil)
	}

	maxTokens := defaultAnthropicMaxTokens
	if req.MaxTokens != nil {
		if *req.MaxTokens <= 0 {
			return nil, nil, dialectInputError(d.ID(), "max_tokens", "max_tokens must be positive", nil)
		}
		maxTokens = *req.MaxTokens
	}

	body := map[string]any{
		"messages":   messages,
		"max_tokens": maxTokens,
	}
	if bedrock {
		body["anthropic_version"] = bedrockAnthropicVersion
	} else {
		body["model"] = wireModelID(target)
		body["stream"] = stream
	}
	if len(systemParts) > 0 {
		body["system"] = strings.Join(systemParts, "\n\n")
	}
	if req.Temperature != nil {
		body["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		body["top_p"] = *req.TopP
	}
	if len(req.Stop) > 0 {
		body["stop_sequences"] = append([]string(nil), req.Stop...)
	}

	declaredTools, err := encodeAnthropicDialectTools(d.ID(), body, req)
	if err != nil {
		return nil, nil, err
	}
	if err := encodeAnthropicDialectStructuredOutput(d.ID(), body, req.StructuredOutput); err != nil {
		return nil, nil, err
	}
	hasSamplingControl := req.Temperature != nil || req.TopP != nil
	if err := encodeAnthropicDialectReasoning(d.ID(), body, req.Reasoning, target.Quirks, hasSamplingControl); err != nil {
		return nil, nil, err
	}
	if thinking, ok := body["thinking"].(map[string]any); ok {
		if tt, _ := thinking["type"].(string); tt == "enabled" || tt == "adaptive" {
			if req.Temperature != nil {
				return nil, nil, dialectSurfaceError(d.ID(), "temperature", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "anthropic.messages does not allow temperature when thinking is enabled")
			}
			if req.TopP != nil {
				return nil, nil, dialectSurfaceError(d.ID(), "top_p", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "anthropic.messages does not allow top_p when thinking is enabled")
			}
			if tt == "enabled" && req.ToolChoice != nil {
				tcMode := strings.ToLower(strings.TrimSpace(req.ToolChoice.Mode))
				if tcMode == "required" || tcMode == "tool" {
					return nil, nil, dialectSurfaceError(d.ID(), "tool_choice", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "anthropic.messages does not allow forced tool_choice when budgeted thinking is enabled")
				}
			}
		}
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return nil, nil, dialectInputError(d.ID(), "request", "marshal anthropic.messages request", err)
	}
	return raw, declaredTools, nil
}

func encodeAnthropicDialectMessages(
	ctx context.Context,
	dialectID string,
	surface WireSurface,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
) ([]string, []map[string]any, error) {
	var systemParts []string
	if sys := strings.TrimSpace(req.SystemPrompt); sys != "" {
		systemParts = append(systemParts, req.SystemPrompt)
	}

	messages := make([]map[string]any, 0, len(req.Messages))
	appendBlock := func(role string, block map[string]any) {
		if len(messages) == 0 || messages[len(messages)-1]["role"] != role {
			messages = append(messages, map[string]any{
				"role":    role,
				"content": []map[string]any{},
			})
		}
		last := messages[len(messages)-1]
		last["content"] = append(last["content"].([]map[string]any), block)
	}

	for msgIdx, msg := range req.Messages {
		role := msg.Role
		if role == "" {
			role = TextMessageRoleUser
		}
		switch role {
		case TextMessageRoleSystem, TextMessageRoleDeveloper:
			var sb strings.Builder
			for _, p := range msg.Parts {
				if p.Kind != TextContentPartKindText {
					return nil, nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "system message only supports text parts")
				}
				sb.WriteString(p.Text)
			}
			if sb.Len() > 0 {
				systemParts = append(systemParts, sb.String())
			}

		case TextMessageRoleTool:
			emitted := false
			for _, p := range msg.Parts {
				if p.Kind != TextContentPartKindToolResult || p.ToolResult == nil {
					return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d]", msgIdx), "tool message must contain only tool_result parts", nil)
				}
				callID := strings.TrimSpace(p.ToolResult.ToolCallID)
				if callID == "" {
					return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_call_id", msgIdx), "tool result tool_call_id is required", nil)
				}
				appendBlock("user", map[string]any{
					"type":        "tool_result",
					"tool_use_id": callID,
					"content":     p.ToolResult.Content,
					"is_error":    p.ToolResult.IsError,
				})
				emitted = true
			}
			if !emitted {
				return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d]", msgIdx), "tool message contains no tool results", nil)
			}

		case TextMessageRoleAssistant:
			emitted := false
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					appendBlock("assistant", map[string]any{"type": "text", "text": p.Text})
					emitted = true
				case TextContentPartKindReasoning:
					if p.Reasoning == nil {
						continue
					}
					if p.Reasoning.RedactedData != "" {
						appendBlock("assistant", map[string]any{
							"type": "redacted_thinking",
							"data": p.Reasoning.RedactedData,
						})
						emitted = true
					} else if p.Reasoning.Text != "" || p.Reasoning.Signature != "" {
						blk := map[string]any{
							"type":     "thinking",
							"thinking": p.Reasoning.Text,
						}
						if p.Reasoning.Signature != "" {
							blk["signature"] = p.Reasoning.Signature
						}
						appendBlock("assistant", blk)
						emitted = true
					}
				case TextContentPartKindToolCall:
					if p.ToolCall == nil || strings.TrimSpace(p.ToolCall.ID) == "" || strings.TrimSpace(p.ToolCall.Name) == "" {
						return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call requires id and name", nil)
					}
					args := strings.TrimSpace(p.ToolCall.ArgumentsJSON)
					if args == "" {
						args = "{}"
					}
					var argsObj map[string]any
					if err := json.Unmarshal([]byte(args), &argsObj); err != nil || argsObj == nil {
						return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call arguments must be a JSON object", err)
					}
					appendBlock("assistant", map[string]any{
						"type":  "tool_use",
						"id":    p.ToolCall.ID,
						"name":  p.ToolCall.Name,
						"input": argsObj,
					})
					emitted = true
				default:
					return nil, nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("assistant message does not support part kind %q", p.Kind))
				}
			}
			if !emitted {
				return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d]", msgIdx), "assistant message contains no content blocks", nil)
			}

		case TextMessageRoleUser:
			emitted := false
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					appendBlock("user", map[string]any{"type": "text", "text": p.Text})
					emitted = true
				case TextContentPartKindMediaRef:
					blk, err := encodeAnthropicDialectMediaPart(ctx, dialectID, surface, media, p)
					if err != nil {
						return nil, nil, err
					}
					appendBlock("user", blk)
					emitted = true
				case TextContentPartKindToolResult:
					if p.ToolResult == nil || strings.TrimSpace(p.ToolResult.ToolCallID) == "" {
						return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_call_id", msgIdx), "tool result tool_call_id is required", nil)
					}
					appendBlock("user", map[string]any{
						"type":        "tool_result",
						"tool_use_id": strings.TrimSpace(p.ToolResult.ToolCallID),
						"content":     p.ToolResult.Content,
						"is_error":    p.ToolResult.IsError,
					})
					emitted = true
				default:
					return nil, nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("user message does not support part kind %q", p.Kind))
				}
			}
			if !emitted {
				return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d]", msgIdx), "user message contains no content blocks", nil)
			}

		default:
			return nil, nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].role", msgIdx), fmt.Sprintf("unsupported message role %q", msg.Role), nil)
		}
	}
	return systemParts, messages, nil
}

func encodeAnthropicDialectMediaPart(
	ctx context.Context,
	dialectID string,
	surface WireSurface,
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
		if strings.HasPrefix(mimeType, "image/") {
			kind = mediacustody.MediaKindImage
		} else if mimeType == "application/pdf" {
			kind = mediacustody.MediaKindDocument
		} else if strings.HasPrefix(mimeType, "video/") {
			kind = mediacustody.MediaKindVideo
		}
	}
	switch kind {
	case mediacustody.MediaKindImage:
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			if !surface.AllowsRemoteHTTPS(item.Role) {
				return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "anthropic.messages https_url pass-through is disabled")
			}
			return map[string]any{
				"type": "image",
				"source": map[string]any{
					"type": "url",
					"url":  item.RemoteURL,
				},
			}, nil
		}
		raw, err := media.Bytes(ctx, item)
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(dialectID, string(item.Role), "read managed image attachment", err)
		}
		return map[string]any{
			"type": "image",
			"source": map[string]any{
				"type":       "base64",
				"media_type": FirstNonEmpty(mimeType, "image/png"),
				"data":       base64.StdEncoding.EncodeToString(raw),
			},
		}, nil

	case mediacustody.MediaKindDocument:
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "anthropic.messages PDF document requires managed artifact bytes, not https_url")
		}
		raw, err := media.Bytes(ctx, item)
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(dialectID, string(item.Role), "read managed PDF document", err)
		}
		return map[string]any{
			"type": "document",
			"source": map[string]any{
				"type":       "base64",
				"media_type": FirstNonEmpty(mimeType, "application/pdf"),
				"data":       base64.StdEncoding.EncodeToString(raw),
			},
		}, nil

	case mediacustody.MediaKindVideo:
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "anthropic.messages video requires managed artifact bytes, not https_url")
		}
		raw, err := media.Bytes(ctx, item)
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(dialectID, string(item.Role), "read managed video attachment", err)
		}
		return map[string]any{
			"type": "video",
			"source": map[string]any{
				"type":       "base64",
				"media_type": FirstNonEmpty(mimeType, "video/mp4"),
				"data":       base64.StdEncoding.EncodeToString(raw),
			},
		}, nil

	default:
		return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("anthropic.messages does not support media kind %q", item.MediaKind))
	}
}

func encodeAnthropicDialectTools(dialectID string, body map[string]any, req *TextRequest) (map[string]TextToolDefinition, error) {
	declared := make(map[string]TextToolDefinition, len(req.Tools))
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
			schemaObj := map[string]any{"type": "object"}
			if len(bytes.TrimSpace(tool.ParametersJSONSchema)) > 0 {
				parsed, err := parseSchemaObject(tool.ParametersJSONSchema)
				if err != nil {
					return nil, dialectInputError(dialectID, fmt.Sprintf("tools[%d].parameters", idx), "tool parameters schema must be a JSON object", err)
				}
				if _, err := textbehavior.CompileJSONSchema(parsed); err != nil {
					return nil, dialectInputError(dialectID, fmt.Sprintf("tools[%d].parameters", idx), "tool parameters JSON Schema is invalid", err)
				}
				schemaObj = parsed
			}
			entry := map[string]any{
				"name":         name,
				"input_schema": schemaObj,
			}
			if desc := strings.TrimSpace(tool.Description); desc != "" {
				entry["description"] = desc
			}
			wireTools = append(wireTools, entry)
		}
		body["tools"] = wireTools
	}

	if req.ToolChoice != nil {
		mode := strings.ToLower(strings.TrimSpace(req.ToolChoice.Mode))
		if mode != "" {
			choice := map[string]any{}
			switch mode {
			case "auto":
				if len(declared) == 0 {
					return nil, dialectSurfaceError(dialectID, "tool_choice", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "tool_choice requires at least one tool definition")
				}
				choice["type"] = "auto"
			case "none":
				choice["type"] = "none"
			case "required":
				if len(declared) == 0 {
					return nil, dialectSurfaceError(dialectID, "tool_choice", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "tool_choice requires at least one tool definition")
				}
				choice["type"] = "any"
			case "tool":
				name := strings.TrimSpace(req.ToolChoice.ToolName)
				if name == "" {
					return nil, dialectInputError(dialectID, "tool_choice.tool_name", "tool_choice mode \"tool\" requires tool_name", nil)
				}
				if _, ok := declared[name]; !ok {
					return nil, dialectInputError(dialectID, "tool_choice.tool_name", fmt.Sprintf("tool_choice tool %q is not declared in tools", name), nil)
				}
				choice["type"] = "tool"
				choice["name"] = name
			default:
				return nil, dialectSurfaceError(dialectID, "tool_choice.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported tool_choice mode %q", req.ToolChoice.Mode))
			}
			if req.ParallelToolCalls != nil && !*req.ParallelToolCalls && choice["type"] != "none" {
				choice["disable_parallel_tool_use"] = true
			}
			body["tool_choice"] = choice
		}
	} else if len(declared) > 0 && req.ParallelToolCalls != nil && !*req.ParallelToolCalls {
		body["tool_choice"] = map[string]any{
			"type":                      "auto",
			"disable_parallel_tool_use": true,
		}
	}
	return declared, nil
}

func encodeAnthropicDialectStructuredOutput(dialectID string, body map[string]any, so *TextStructuredOutput) error {
	if so == nil {
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(so.Mode))
	switch mode {
	case "", "text":
		return nil
	case "json_object":
		output, _ := body["output_config"].(map[string]any)
		if output == nil {
			output = map[string]any{}
		}
		output["format"] = map[string]any{"type": "json_schema", "schema": map[string]any{"type": "object"}}
		body["output_config"] = output
		return nil
	case "json_schema":
		schemaObj, err := parseSchemaObject(so.JSONSchema)
		if err != nil {
			return dialectInputError(dialectID, "structured_output.json_schema", "structured_output json_schema must be a JSON object", err)
		}
		if _, err := textbehavior.CompileJSONSchema(schemaObj); err != nil {
			return dialectInputError(dialectID, "structured_output.json_schema", "structured_output JSON Schema failed compilation", err)
		}
		if badKey := findAnthropicUnsupportedSchemaKeyword(schemaObj); badKey != "" {
			return dialectSurfaceError(dialectID, "structured_output.json_schema", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("anthropic.messages structured output does not support JSON Schema keyword %q", badKey))
		}
		output, _ := body["output_config"].(map[string]any)
		if output == nil {
			output = map[string]any{}
		}
		output["format"] = map[string]any{
			"type":   "json_schema",
			"schema": schemaObj,
		}
		body["output_config"] = output
		return nil
	default:
		return dialectSurfaceError(dialectID, "structured_output.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported structured_output mode %q", so.Mode))
	}
}

func findAnthropicUnsupportedSchemaKeyword(node any) string {
	switch typed := node.(type) {
	case map[string]any:
		for k, v := range typed {
			switch k {
			case "minProperties", "maxProperties", "patternProperties",
				"dependentRequired", "dependentSchemas", "unevaluatedProperties",
				"minItems", "maxItems", "uniqueItems",
				"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
				"minLength", "maxLength", "not":
				return k
			}
			if bad := findAnthropicUnsupportedSchemaKeyword(v); bad != "" {
				return bad
			}
		}
	case []any:
		for _, elem := range typed {
			if bad := findAnthropicUnsupportedSchemaKeyword(elem); bad != "" {
				return bad
			}
		}
	}
	return ""
}

func encodeAnthropicDialectReasoning(dialectID string, body map[string]any, opt *TextReasoningOptions, quirks *DialectQuirks, hasSamplingControl bool) error {
	if opt == nil {
		if dialectQuirkFlag(quirks, QuirkFlagDefaultAdaptiveThinking) && !hasSamplingControl {
			body["thinking"] = map[string]any{"type": "adaptive"}
		}
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(opt.Mode))
	effort := strings.ToLower(strings.TrimSpace(opt.Effort))
	if mode == "" && effort == "" && opt.BudgetTokens == nil && !opt.IncludeSummary {
		if dialectQuirkFlag(quirks, QuirkFlagDefaultAdaptiveThinking) && !hasSamplingControl {
			body["thinking"] = map[string]any{"type": "adaptive"}
		}
		return nil
	}
	if mode == "off" {
		body["thinking"] = map[string]any{"type": "disabled"}
		return nil
	}
	thinking := map[string]any{}
	if opt.BudgetTokens != nil {
		if *opt.BudgetTokens <= 0 {
			return dialectInputError(dialectID, "reasoning.budget_tokens", "reasoning budget_tokens must be positive", nil)
		}
		thinking["type"] = "enabled"
		thinking["budget_tokens"] = *opt.BudgetTokens
	} else {
		thinking["type"] = "adaptive"
	}
	if mode == "hidden" && !opt.IncludeSummary {
		thinking["display"] = "omitted"
	} else if opt.IncludeSummary {
		thinking["display"] = "summarized"
	}
	body["thinking"] = thinking
	if effort != "" {
		output, _ := body["output_config"].(map[string]any)
		if output == nil {
			output = map[string]any{}
		}
		output["effort"] = effort
		body["output_config"] = output
	}
	return nil
}

// ---------------------------------------------------------------------------
// Sync + Stream Decoding for anthropic.messages
// ---------------------------------------------------------------------------

type anthropicWireUsage struct {
	InputTokens              *int64 `json:"input_tokens"`
	OutputTokens             *int64 `json:"output_tokens"`
	CacheCreationInputTokens *int64 `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     *int64 `json:"cache_read_input_tokens"`
}

func (u anthropicWireUsage) toStats(dialectID string) (*runtimev1.UsageStats, error) {
	if u.InputTokens == nil && u.OutputTokens == nil && u.CacheCreationInputTokens == nil && u.CacheReadInputTokens == nil {
		return nil, nil
	}
	var inTotal, outTotal int64
	for _, ptr := range []*int64{u.InputTokens, u.CacheCreationInputTokens, u.CacheReadInputTokens} {
		if ptr != nil {
			if *ptr < 0 {
				return nil, dialectWireDecodeError(dialectID, "usage", "negative input token count", nil)
			}
			inTotal += *ptr
		}
	}
	if u.OutputTokens != nil {
		if *u.OutputTokens < 0 {
			return nil, dialectWireDecodeError(dialectID, "usage", "negative output token count", nil)
		}
		outTotal = *u.OutputTokens
	}
	return &runtimev1.UsageStats{
		InputTokens:  inTotal,
		OutputTokens: outTotal,
	}, nil
}

type anthropicWireContentBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Input     json.RawMessage `json:"input"`
	Thinking  string          `json:"thinking"`
	Signature string          `json:"signature"`
	Data      string          `json:"data"`
}

type anthropicWireMessage struct {
	ID         string                      `json:"id"`
	Content    []anthropicWireContentBlock `json:"content"`
	StopReason string                      `json:"stop_reason"`
	Usage      anthropicWireUsage          `json:"usage"`
}

func (d *AnthropicMessagesDialect) decodeSyncResponse(
	rawResp []byte,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
) (*TextResponse, error) {
	var msg anthropicWireMessage
	if err := json.Unmarshal(rawResp, &msg); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "Anthropic response is not valid JSON", err)
	}
	finish := mapAnthropicStopReason(msg.StopReason)
	if finish == runtimev1.FinishReason_FINISH_REASON_CONTENT_FILTER {
		return nil, dialectContentBlockedError(d.ID(), msg.StopReason, "Anthropic refused response")
	}

	var textBuf strings.Builder
	var reasoningBuf strings.Builder
	var reasoningBlocks []TextReasoningBlock
	var toolCalls []TextToolCall
	var orderedParts []TextContentPart
	seenIDs := make(map[string]struct{})

	for _, blk := range msg.Content {
		switch blk.Type {
		case "text":
			textBuf.WriteString(blk.Text)
			if blk.Text != "" {
				orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindText, Text: blk.Text})
			}
		case "thinking":
			if blk.Thinking != "" {
				reasoningBuf.WriteString(blk.Thinking)
			}
			rb := TextReasoningBlock{
				Text:      blk.Thinking,
				Signature: blk.Signature,
			}
			reasoningBlocks = append(reasoningBlocks, rb)
			orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindReasoning, Reasoning: &rb})
		case "redacted_thinking":
			rb := TextReasoningBlock{
				RedactedData: blk.Data,
			}
			reasoningBlocks = append(reasoningBlocks, rb)
			orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindReasoning, Reasoning: &rb})
		case "tool_use":
			id := strings.TrimSpace(blk.ID)
			name := strings.TrimSpace(blk.Name)
			if id == "" || name == "" {
				return nil, dialectWireDecodeError(d.ID(), "tool_calls", "Anthropic tool_use missing id or name", nil)
			}
			if _, dup := seenIDs[id]; dup {
				return nil, dialectWireDecodeError(d.ID(), "tool_calls", fmt.Sprintf("duplicate Anthropic tool_use id %q", id), nil)
			}
			seenIDs[id] = struct{}{}
			args := "{}"
			if trimmed := bytes.TrimSpace(blk.Input); len(trimmed) > 0 {
				args = string(trimmed)
			}
			if err := validateStrictToolCallArguments(d.ID(), name, args, declaredTools); err != nil {
				return nil, err
			}
			tc := TextToolCall{
				ID:            id,
				Name:          name,
				ArgumentsJSON: args,
			}
			toolCalls = append(toolCalls, tc)
			orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindToolCall, ToolCall: &tc})
		}
	}

	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return nil, err
	}
	if len(toolCalls) == 0 && req.StructuredOutput != nil {
		if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, textBuf.String()); err != nil {
			return nil, err
		}
	}
	usage, err := msg.Usage.toStats(d.ID())
	if err != nil {
		return nil, err
	}
	return &TextResponse{
		Text:               textBuf.String(),
		ReasoningText:      reasoningBuf.String(),
		ReasoningBlocks:    reasoningBlocks,
		ToolCalls:          toolCalls,
		OrderedParts:       orderedParts,
		FinishReason:       finish,
		Usage:              usage,
		ProviderResponseID: strings.TrimSpace(msg.ID),
	}, nil
}

type anthropicStreamState struct {
	dialectID       string
	req             *TextRequest
	declaredTools   map[string]TextToolDefinition
	emit            TextStreamEmitter
	responseID      string
	stopReason      string
	usage           anthropicWireUsage
	stopped         bool
	blocks          map[int]*anthropicStreamBlock
	textAccum       strings.Builder
	completedCalls  []TextToolCall
	toolCallCounter int
}

type anthropicStreamBlock struct {
	kind          string
	toolCallIndex int
	toolCallID    string
	toolCallName  string
	argsAccum     strings.Builder
	initialInput  string
	hasArgDeltas  bool
	thinkingAccum strings.Builder
	sigAccum      strings.Builder
	redactedData  string
}

func (s *anthropicStreamState) handleJSONEvent(raw []byte) error {
	var ev struct {
		Type         string                    `json:"type"`
		Index        int                       `json:"index"`
		Message      anthropicWireMessage      `json:"message"`
		ContentBlock anthropicWireContentBlock `json:"content_block"`
		Delta        struct {
			Type        string `json:"type"`
			Text        string `json:"text"`
			Thinking    string `json:"thinking"`
			Signature   string `json:"signature"`
			PartialJSON string `json:"partial_json"`
			StopReason  string `json:"stop_reason"`
		} `json:"delta"`
		Usage anthropicWireUsage `json:"usage"`
		Error *struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &ev); err != nil {
		return dialectWireDecodeError(s.dialectID, "stream", "Anthropic SSE event is not valid JSON", err)
	}
	switch ev.Type {
	case "ping":
		return nil
	case "error":
		return NormalizeDialectHTTPError(s.dialectID, http.StatusBadGateway, raw, nil)
	case "message_start":
		s.responseID = strings.TrimSpace(ev.Message.ID)
		s.usage = ev.Message.Usage
		s.usage.OutputTokens = nil
		return nil
	case "content_block_start":
		blk := &anthropicStreamBlock{kind: ev.ContentBlock.Type}
		switch ev.ContentBlock.Type {
		case "text":
			if ev.ContentBlock.Text != "" {
				s.textAccum.WriteString(ev.ContentBlock.Text)
				if err := s.emit.Emit(TextStreamDelta{TextDelta: ev.ContentBlock.Text, ProviderResponseID: s.responseID}); err != nil {
					return err
				}
			}
		case "thinking":
			if ev.ContentBlock.Thinking != "" {
				blk.thinkingAccum.WriteString(ev.ContentBlock.Thinking)
				if err := s.emit.Emit(TextStreamDelta{ReasoningDelta: ev.ContentBlock.Thinking, ProviderResponseID: s.responseID}); err != nil {
					return err
				}
			}
			if ev.ContentBlock.Signature != "" {
				blk.sigAccum.WriteString(ev.ContentBlock.Signature)
				if err := s.emit.Emit(TextStreamDelta{ReasoningSignatureDelta: ev.ContentBlock.Signature, ProviderResponseID: s.responseID}); err != nil {
					return err
				}
			}
		case "redacted_thinking":
			if ev.ContentBlock.Data != "" {
				blk.redactedData = ev.ContentBlock.Data
				if err := s.emit.Emit(TextStreamDelta{ReasoningSignatureDelta: ev.ContentBlock.Data, ProviderResponseID: s.responseID}); err != nil {
					return err
				}
			}
		case "tool_use":
			blk.toolCallIndex = s.toolCallCounter
			s.toolCallCounter++
			blk.toolCallID = strings.TrimSpace(ev.ContentBlock.ID)
			blk.toolCallName = strings.TrimSpace(ev.ContentBlock.Name)
			if trimmed := bytes.TrimSpace(ev.ContentBlock.Input); len(trimmed) > 0 && string(trimmed) != "{}" {
				blk.initialInput = string(trimmed)
			}
			if err := s.emit.Emit(TextStreamDelta{
				ToolCallIndex:      blk.toolCallIndex,
				ToolCallID:         blk.toolCallID,
				ToolCallName:       blk.toolCallName,
				ProviderResponseID: s.responseID,
			}); err != nil {
				return err
			}
		}
		s.blocks[ev.Index] = blk
		return nil

	case "content_block_delta":
		blk := s.blocks[ev.Index]
		if blk == nil {
			return dialectWireDecodeError(s.dialectID, "stream", "Anthropic content_block_delta without start", nil)
		}
		switch ev.Delta.Type {
		case "text_delta":
			if ev.Delta.Text != "" {
				s.textAccum.WriteString(ev.Delta.Text)
				return s.emit.Emit(TextStreamDelta{TextDelta: ev.Delta.Text, ProviderResponseID: s.responseID})
			}
		case "thinking_delta":
			if ev.Delta.Thinking != "" {
				blk.thinkingAccum.WriteString(ev.Delta.Thinking)
				return s.emit.Emit(TextStreamDelta{ReasoningDelta: ev.Delta.Thinking, ProviderResponseID: s.responseID})
			}
		case "signature_delta":
			if ev.Delta.Signature != "" {
				blk.sigAccum.WriteString(ev.Delta.Signature)
				return s.emit.Emit(TextStreamDelta{ReasoningSignatureDelta: ev.Delta.Signature, ProviderResponseID: s.responseID})
			}
		case "input_json_delta":
			if ev.Delta.PartialJSON != "" {
				blk.hasArgDeltas = true
				blk.argsAccum.WriteString(ev.Delta.PartialJSON)
				return s.emit.Emit(TextStreamDelta{
					ToolCallIndex:          blk.toolCallIndex,
					ToolCallID:             blk.toolCallID,
					ToolCallName:           blk.toolCallName,
					ToolCallArgumentsDelta: ev.Delta.PartialJSON,
					ProviderResponseID:     s.responseID,
				})
			}
		}
		return nil

	case "content_block_stop":
		blk := s.blocks[ev.Index]
		if blk != nil {
			switch blk.kind {
			case "thinking":
				if blk.thinkingAccum.Len() > 0 || blk.sigAccum.Len() > 0 {
					rb := &TextReasoningBlock{
						Text:      blk.thinkingAccum.String(),
						Signature: blk.sigAccum.String(),
					}
					if err := s.emit.Emit(TextStreamDelta{
						ReasoningBlock:     rb,
						ProviderResponseID: s.responseID,
					}); err != nil {
						return err
					}
				}
			case "redacted_thinking":
				if blk.redactedData != "" {
					rb := &TextReasoningBlock{RedactedData: blk.redactedData}
					if err := s.emit.Emit(TextStreamDelta{
						ReasoningBlock:     rb,
						ProviderResponseID: s.responseID,
					}); err != nil {
						return err
					}
				}
			case "tool_use":
				args := strings.TrimSpace(blk.argsAccum.String())
				if !blk.hasArgDeltas {
					if blk.initialInput != "" {
						args = blk.initialInput
						if err := s.emit.Emit(TextStreamDelta{
							ToolCallIndex:          blk.toolCallIndex,
							ToolCallID:             blk.toolCallID,
							ToolCallName:           blk.toolCallName,
							ToolCallArgumentsDelta: args,
							ProviderResponseID:     s.responseID,
						}); err != nil {
							return err
						}
					} else {
						args = "{}"
					}
				}
				if err := validateStrictToolCallArguments(s.dialectID, blk.toolCallName, args, s.declaredTools); err != nil {
					return err
				}
				s.completedCalls = append(s.completedCalls, TextToolCall{
					ID:            blk.toolCallID,
					Name:          blk.toolCallName,
					ArgumentsJSON: args,
				})
			}
		}
		return nil

	case "message_delta":
		if ev.Delta.StopReason != "" {
			s.stopReason = ev.Delta.StopReason
		}
		if ev.Usage.InputTokens != nil {
			s.usage.InputTokens = ev.Usage.InputTokens
		}
		if ev.Usage.OutputTokens != nil {
			s.usage.OutputTokens = ev.Usage.OutputTokens
		}
		if ev.Usage.CacheCreationInputTokens != nil {
			s.usage.CacheCreationInputTokens = ev.Usage.CacheCreationInputTokens
		}
		if ev.Usage.CacheReadInputTokens != nil {
			s.usage.CacheReadInputTokens = ev.Usage.CacheReadInputTokens
		}
		return nil

	case "message_stop":
		s.stopped = true
		return nil
	}
	return nil
}

func (s *anthropicStreamState) finalize() error {
	if !s.stopped {
		return dialectWireDecodeError(s.dialectID, "stream", "Anthropic stream ended without message_stop", nil)
	}
	finish := mapAnthropicStopReason(s.stopReason)
	if finish == runtimev1.FinishReason_FINISH_REASON_CONTENT_FILTER {
		return dialectContentBlockedError(s.dialectID, s.stopReason, "Anthropic refused stream response")
	}
	if err := validateReturnedToolChoice(s.dialectID, s.req.ToolChoice, s.completedCalls); err != nil {
		return err
	}
	if len(s.completedCalls) == 0 && s.req.StructuredOutput != nil {
		if err := validateStrictStructuredOutput(s.dialectID, s.req.StructuredOutput, s.textAccum.String()); err != nil {
			return err
		}
	}
	usage, err := s.usage.toStats(s.dialectID)
	if err != nil {
		return err
	}
	return s.emit.Emit(TextStreamDelta{
		FinishReason:       finish,
		Usage:              usage,
		ProviderResponseID: s.responseID,
	})
}

func (d *AnthropicMessagesDialect) decodeSSEStream(
	ctx context.Context,
	resp *http.Response,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
	emit TextStreamEmitter,
) error {
	state := &anthropicStreamState{
		dialectID:     d.ID(),
		req:           req,
		declaredTools: declaredTools,
		emit:          emit,
		blocks:        make(map[int]*anthropicStreamBlock),
	}
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64<<10), maxDialectSSEScanBytes)
	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") || strings.HasPrefix(line, "event:") {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		if err := state.handleJSONEvent([]byte(data)); err != nil {
			return err
		}
	}
	if err := scanner.Err(); err != nil {
		return dialectTransportError(ctx, d.ID(), err)
	}
	return state.finalize()
}

func (d *AnthropicMessagesDialect) decodeBedrockEventStream(
	ctx context.Context,
	resp *http.Response,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
	emit TextStreamEmitter,
) error {
	state := &anthropicStreamState{
		dialectID:     d.ID(),
		req:           req,
		declaredTools: declaredTools,
		emit:          emit,
		blocks:        make(map[int]*anthropicStreamBlock),
	}
	decoder := eventstream.NewDecoder()
	for {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		msg, err := decoder.Decode(resp.Body, nil)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			var checksumErr eventstream.ChecksumError
			var lenErr eventstream.LengthError
			if errors.As(err, &checksumErr) || errors.As(err, &lenErr) {
				return dialectWireDecodeError(d.ID(), "stream", "Bedrock eventstream frame integrity failed", err)
			}
			return dialectTransportError(ctx, d.ID(), err)
		}
		kind, _ := msg.Headers.Get(":message-type").(eventstream.StringValue)
		if kind == "exception" {
			excType, _ := msg.Headers.Get(":exception-type").(eventstream.StringValue)
			return NormalizeDialectHTTPError(d.ID(), bedrockExceptionHTTPStatus(string(excType)), msg.Payload, nil)
		}
		var chunk struct {
			Bytes string `json:"bytes"`
		}
		if err := json.Unmarshal(msg.Payload, &chunk); err != nil {
			return dialectWireDecodeError(d.ID(), "stream", "Bedrock Claude chunk payload is not valid JSON", err)
		}
		rawEvent, err := base64.StdEncoding.DecodeString(chunk.Bytes)
		if err != nil {
			return dialectWireDecodeError(d.ID(), "stream", "Bedrock Claude chunk bytes invalid base64", err)
		}
		if err := state.handleJSONEvent(rawEvent); err != nil {
			return err
		}
	}
	return state.finalize()
}

func mapAnthropicStopReason(stop string) runtimev1.FinishReason {
	switch strings.TrimSpace(stop) {
	case "max_tokens", "model_context_window_exceeded":
		return runtimev1.FinishReason_FINISH_REASON_LENGTH
	case "tool_use":
		return runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
	case "refusal":
		return runtimev1.FinishReason_FINISH_REASON_CONTENT_FILTER
	default:
		return runtimev1.FinishReason_FINISH_REASON_STOP
	}
}

func bedrockExceptionHTTPStatus(excType string) int {
	switch strings.TrimSpace(excType) {
	case "throttlingException":
		return http.StatusTooManyRequests
	case "validationException":
		return http.StatusBadRequest
	case "modelTimeoutException":
		return http.StatusRequestTimeout
	case "serviceUnavailableException":
		return http.StatusServiceUnavailable
	case "accessDeniedException":
		return http.StatusForbidden
	case "resourceNotFoundException":
		return http.StatusNotFound
	default:
		return http.StatusInternalServerError
	}
}
