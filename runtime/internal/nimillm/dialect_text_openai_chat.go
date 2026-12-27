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

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

var _ TextDialect = (*OpenAIChatCompletionsDialect)(nil)

// OpenAIChatCompletionsDialect implements TextDialect for the canonical D-02
// wire dialect "openai.chat_completions" (sync + streaming, tools, tool_choice,
// response_format json_object/json_schema, quirk-parameterized reasoning and
// continuity replay, and L1 mediacustody multimodal inputs).
type OpenAIChatCompletionsDialect struct{}

// NewOpenAIChatCompletionsDialect constructs an OpenAIChatCompletionsDialect.
func NewOpenAIChatCompletionsDialect() *OpenAIChatCompletionsDialect {
	return &OpenAIChatCompletionsDialect{}
}

func (d *OpenAIChatCompletionsDialect) ID() string         { return DialectOpenAIChatCompletions }
func (d *OpenAIChatCompletionsDialect) Capability() string { return aicapabilities.TextGenerate }

func (d *OpenAIChatCompletionsDialect) Surface(quirks *DialectQuirks) WireSurface {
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
	if dialectQuirkFlag(quirks, QuirkFlagAllowVideoInput) {
		mediaKinds = append(mediaKinds, mediacustody.MediaKindVideo)
		acceptedMIMEs = append(acceptedMIMEs, "video/mp4", "video/webm")
	}
	supportsThoughtSig := quirks != nil && quirks.ContinuityCarrier == ContinuityCarrierThoughtSignature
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
		SupportedFields: map[string]bool{
			"system_prompt":       true,
			"messages":            true,
			"max_tokens":          true,
			"temperature":         true,
			"top_p":               true,
			"stop":                true,
			"seed":                true,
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
		Reasoning:                 chatReasoningControls(quirks),
		SupportsThoughtSignature:  supportsThoughtSig,
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
		},
	}
}

func (d *OpenAIChatCompletionsDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIChatCompletionsDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return normalizeOpenAITextHTTPError(d.ID(), status, body, hdr)
}

func (d *OpenAIChatCompletionsDialect) embeddedError(rawError json.RawMessage, body []byte, hdr http.Header) *aidiagnostic.Error {
	var wire openAITextWireError
	if json.Unmarshal(rawError, &wire) == nil {
		if rejection := wire.embeddedParameterError(d.ID()); rejection != nil {
			return rejection
		}
	}
	return d.NormalizeError(http.StatusBadGateway, body, hdr)
}

func resolveOpenAIChatDialectURL(dialectID string, target DialectTarget) (string, error) {
	provider := strings.ToLower(strings.TrimSpace(target.Provider))
	if (provider == "spark" || provider == "spark_reasoning") &&
		(target.Quirks == nil || strings.TrimSpace(target.Quirks.PathOverride) == "") {
		base := strings.TrimRight(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/")
		if base == "" {
			return "", dialectConfigError(dialectID, "endpoint", "endpoint is required", ErrInvalidDialectTarget)
		}
		path, err := sparkAPIPath(provider, base, "/chat/completions")
		if err != nil {
			return "", dialectConfigError(dialectID, "endpoint", "invalid Spark endpoint path", err)
		}
		return JoinURL(base, path), nil
	}
	return resolveOpenAIDialectURL(dialectID, target, "/chat/completions")
}

func (d *OpenAIChatCompletionsDialect) GenerateSync(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
) (*TextResponse, error) {
	payload, declaredTools, err := d.buildChatPayload(ctx, target, req, media, false)
	if err != nil {
		return nil, err
	}
	targetURL, err := resolveOpenAIChatDialectURL(d.ID(), target)
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "application/json", "", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectTextRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading chat completion response", err)
	}
	return d.decodeSyncResponse(rawResp, req, declaredTools)
}

func (d *OpenAIChatCompletionsDialect) GenerateStream(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	emit TextStreamEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emitter", "text stream emitter is required", nil)
	}
	payload, declaredTools, err := d.buildChatPayload(ctx, target, req, media, true)
	if err != nil {
		return err
	}
	targetURL, err := resolveOpenAIChatDialectURL(d.ID(), target)
	if err != nil {
		return err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "text/event-stream", "", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	return d.decodeSSEStream(ctx, resp, req, declaredTools, emit)
}

func (d *OpenAIChatCompletionsDialect) buildChatPayload(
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
	if strings.TrimSpace(req.PreviousResponseID) != "" {
		return nil, nil, dialectSurfaceError(d.ID(), "previous_response_id", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "openai.chat_completions does not support previous_response_id")
	}

	if dialectQuirkFlag(target.Quirks, QuirkFlagDisallowToolsWithStrictSchema) &&
		len(req.Tools) > 0 && req.StructuredOutput != nil &&
		strings.EqualFold(strings.TrimSpace(req.StructuredOutput.Mode), "json_schema") && req.StructuredOutput.Strict {
		return nil, nil, dialectSurfaceError(d.ID(), "structured_output", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "provider does not allow active tools with strict json_schema")
	}

	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, nil, err
	}

	carrier := ContinuityCarrierNone
	if target.Quirks != nil {
		carrier = target.Quirks.ContinuityCarrier
	}
	messages, err := encodeOpenAIChatMessages(ctx, d.ID(), req, media, carrier, target.Quirks)
	if err != nil {
		return nil, nil, err
	}
	if len(messages) == 0 {
		return nil, nil, dialectInputError(d.ID(), "messages", "at least one chat message is required", nil)
	}

	body := map[string]any{
		"model":    wireModelID(target),
		"messages": messages,
		"stream":   stream,
	}
	if stream && !dialectQuirkFlag(target.Quirks, QuirkFlagDisableStreamOptions) {
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	if stream && len(req.Tools) > 0 && dialectQuirkFlag(target.Quirks, QuirkFlagToolStream) {
		body["tool_stream"] = true
	}
	if req.MaxTokens != nil {
		if *req.MaxTokens <= 0 {
			return nil, nil, dialectInputError(d.ID(), "max_tokens", "max_tokens must be positive", nil)
		}
		if dialectQuirkFlag(target.Quirks, QuirkFlagUseMaxCompletionToken) {
			body["max_completion_tokens"] = *req.MaxTokens
		} else {
			body["max_tokens"] = *req.MaxTokens
		}
	}
	if req.Temperature != nil {
		body["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		body["top_p"] = *req.TopP
	}
	if len(req.Stop) > 0 {
		body["stop"] = append([]string(nil), req.Stop...)
	}
	if req.Seed != nil {
		body["seed"] = *req.Seed
	}

	declaredTools, err := encodeOpenAIChatTools(d.ID(), body, req)
	if err != nil {
		return nil, nil, err
	}
	if err := encodeOpenAIChatResponseFormat(d.ID(), body, req.StructuredOutput); err != nil {
		return nil, nil, err
	}
	if err := encodeOpenAIChatReasoning(d.ID(), body, req.Reasoning, target.Quirks); err != nil {
		return nil, nil, err
	}
	if target.Quirks != nil && target.Quirks.OpenRouterRequireParameters {
		body["provider"] = map[string]any{
			"require_parameters": true,
			"allow_fallbacks":    false,
		}
		body["plugins"] = []any{}
		body["truncation"] = "disabled"
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return nil, nil, dialectInputError(d.ID(), "request", "marshal openai.chat_completions request", err)
	}
	return raw, declaredTools, nil
}

func encodeOpenAIChatMessages(
	ctx context.Context,
	dialectID string,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	carrier ContinuityCarrier,
	quirks *DialectQuirks,
) ([]map[string]any, error) {
	out := make([]map[string]any, 0, len(req.Messages)+1)
	if sys := strings.TrimSpace(req.SystemPrompt); sys != "" {
		out = append(out, map[string]any{
			"role":    "system",
			"content": req.SystemPrompt,
		})
	}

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
				content := tr.Content
				if tr.IsError {
					errPayload, _ := json.Marshal(map[string]any{"error": tr.Content})
					content = string(errPayload)
				}
				wireMsg := map[string]any{
					"role":         "tool",
					"tool_call_id": callID,
					"content":      content,
				}
				if name := strings.TrimSpace(tr.Name); name != "" {
					wireMsg["name"] = name
				}
				out = append(out, wireMsg)
				emitted = true
			}
			if !emitted {
				return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d]", msgIdx), "tool message contains no tool results", nil)
			}

		case TextMessageRoleAssistant:
			wireMsg := map[string]any{"role": "assistant"}
			if name := strings.TrimSpace(msg.Name); name != "" {
				wireMsg["name"] = name
			}
			var textBuf strings.Builder
			var reasoningBuf strings.Builder
			var thinkingBlocks []map[string]any
			var contentThinkingParts []any
			var toolCalls []map[string]any

			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					textBuf.WriteString(p.Text)
					if carrier == ContinuityCarrierContentThinking && p.Text != "" {
						contentThinkingParts = append(contentThinkingParts, map[string]any{
							"type": "text",
							"text": p.Text,
						})
					}
				case TextContentPartKindReasoning:
					if p.Reasoning == nil {
						continue
					}
					if carrier == ContinuityCarrierContentThinking {
						if len(bytes.TrimSpace(p.Reasoning.RawJSON)) > 0 {
							var rawObj any
							if err := json.Unmarshal(p.Reasoning.RawJSON, &rawObj); err == nil && rawObj != nil {
								contentThinkingParts = append(contentThinkingParts, rawObj)
							}
						} else if p.Reasoning.Text != "" || p.Reasoning.Signature != "" {
							blk := map[string]any{
								"type":     "thinking",
								"thinking": []map[string]any{{"type": "text", "text": p.Reasoning.Text}},
							}
							if p.Reasoning.Signature != "" {
								blk["signature"] = p.Reasoning.Signature
							}
							contentThinkingParts = append(contentThinkingParts, blk)
						}
						continue
					}
					if p.Reasoning.Text != "" {
						reasoningBuf.WriteString(p.Reasoning.Text)
					}
					if p.Reasoning.RedactedData != "" {
						thinkingBlocks = append(thinkingBlocks, map[string]any{
							"type": "redacted_thinking",
							"data": p.Reasoning.RedactedData,
						})
					} else if p.Reasoning.Text != "" || p.Reasoning.Signature != "" {
						blk := map[string]any{
							"type":     "thinking",
							"thinking": p.Reasoning.Text,
						}
						if p.Reasoning.Signature != "" {
							blk["signature"] = p.Reasoning.Signature
						}
						thinkingBlocks = append(thinkingBlocks, blk)
					}
				case TextContentPartKindToolCall:
					if p.ToolCall == nil || strings.TrimSpace(p.ToolCall.ID) == "" || strings.TrimSpace(p.ToolCall.Name) == "" {
						return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call requires id and name", nil)
					}
					args := strings.TrimSpace(p.ToolCall.ArgumentsJSON)
					if args == "" {
						args = "{}"
					}
					var checkObj map[string]any
					if err := json.Unmarshal([]byte(args), &checkObj); err != nil || checkObj == nil {
						return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call arguments must be a JSON object", err)
					}
					tcWire := map[string]any{
						"id":   p.ToolCall.ID,
						"type": "function",
						"function": map[string]any{
							"name":      p.ToolCall.Name,
							"arguments": args,
						},
					}
					if sig := strings.TrimSpace(p.ToolCall.ThoughtSignature); sig != "" && carrier == ContinuityCarrierThoughtSignature {
						tcWire["extra_content"] = map[string]any{
							"google": map[string]any{
								"thought_signature": sig,
							},
						}
					}
					toolCalls = append(toolCalls, tcWire)
				default:
					return nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("assistant message does not support part kind %q", p.Kind))
				}
			}

			if carrier == ContinuityCarrierContentThinking && len(contentThinkingParts) > 0 {
				wireMsg["content"] = contentThinkingParts
			} else {
				wireMsg["content"] = textBuf.String()
			}
			if len(toolCalls) > 0 {
				wireMsg["tool_calls"] = toolCalls
			}
			if carrier != ContinuityCarrierContentThinking && (reasoningBuf.Len() > 0 || len(thinkingBlocks) > 0) {
				switch carrier {
				case ContinuityCarrierReasoning:
					if reasoningBuf.Len() > 0 {
						wireMsg["reasoning"] = reasoningBuf.String()
					}
				case ContinuityCarrierThinkingBlocks:
					if len(thinkingBlocks) > 0 {
						wireMsg["thinking_blocks"] = thinkingBlocks
					}
				default:
					if reasoningBuf.Len() > 0 {
						wireMsg["reasoning_content"] = reasoningBuf.String()
					}
				}
			}
			out = append(out, wireMsg)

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
			wireMsg := map[string]any{"role": string(role)}
			if name := strings.TrimSpace(msg.Name); name != "" {
				wireMsg["name"] = name
			}
			if !hasMedia {
				var textBuf strings.Builder
				for _, p := range msg.Parts {
					if p.Kind != TextContentPartKindText {
						return nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("role %q does not support part kind %q", role, p.Kind))
					}
					textBuf.WriteString(p.Text)
				}
				wireMsg["content"] = textBuf.String()
			} else {
				contentParts := make([]map[string]any, 0, len(msg.Parts))
				for _, p := range msg.Parts {
					switch p.Kind {
					case TextContentPartKindText:
						if p.Text != "" {
							contentParts = append(contentParts, map[string]any{
								"type": "text",
								"text": p.Text,
							})
						}
					case TextContentPartKindMediaRef:
						partWire, err := encodeOpenAIChatMediaPart(ctx, dialectID, media, p, quirks)
						if err != nil {
							return nil, err
						}
						contentParts = append(contentParts, partWire)
					default:
						return nil, dialectSurfaceError(dialectID, fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("user message does not support part kind %q", p.Kind))
					}
				}
				wireMsg["content"] = contentParts
			}
			out = append(out, wireMsg)

		default:
			return nil, dialectInputError(dialectID, fmt.Sprintf("messages[%d].role", msgIdx), fmt.Sprintf("unsupported message role %q", msg.Role), nil)
		}
	}
	return out, nil
}

func encodeOpenAIChatMediaPart(
	ctx context.Context,
	dialectID string,
	media mediacustody.ResolvedMedia,
	part TextContentPart,
	quirks *DialectQuirks,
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
		case strings.HasPrefix(mimeType, "video/"):
			kind = mediacustody.MediaKindVideo
		case mimeType == "application/pdf":
			kind = mediacustody.MediaKindDocument
		}
	}

	switch kind {
	case mediacustody.MediaKindImage:
		imgObj := map[string]any{}
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			// D-05: pure pass-through without ever fetching caller URL.
			imgObj["url"] = item.RemoteURL
		} else {
			raw, err := media.Bytes(ctx, item)
			if err != nil {
				if diagErr, ok := aidiagnostic.FromError(err); ok {
					return nil, diagErr
				}
				return nil, dialectInputError(dialectID, string(item.Role), "read managed image attachment", err)
			}
			imgObj["url"] = "data:" + FirstNonEmpty(mimeType, "image/png") + ";base64," + base64.StdEncoding.EncodeToString(raw)
		}
		if detail := strings.TrimSpace(item.Attributes["detail"]); detail != "" {
			imgObj["detail"] = detail
		}
		return map[string]any{
			"type":      "image_url",
			"image_url": imgObj,
		}, nil

	case mediacustody.MediaKindAudio:
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.chat_completions input_audio requires managed artifact bytes, not https_url")
		}
		audioFmt, ok := openAIAudioFormatFromMIME(mimeType)
		if !ok {
			return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.chat_completions input_audio does not support MIME %q", item.MIMEType))
		}
		raw, err := media.Bytes(ctx, item)
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(dialectID, string(item.Role), "read managed audio attachment", err)
		}
		audioData := base64.StdEncoding.EncodeToString(raw)
		switch dialectQuirkValue(quirks, QuirkValueInputAudioDataPrefix) {
		case "data:mime":
			audioData = "data:" + FirstNonEmpty(mimeType, "audio/wav") + ";base64," + audioData
		case "data:;":
			audioData = "data:;base64," + audioData
		}
		return map[string]any{
			"type": "input_audio",
			"input_audio": map[string]any{
				"data":   audioData,
				"format": audioFmt,
			},
		}, nil

	case mediacustody.MediaKindVideo:
		if !dialectQuirkFlag(quirks, QuirkFlagAllowVideoInput) {
			return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.chat_completions does not support video inputs for this provider")
		}
		vidObj := map[string]any{}
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			vidObj["url"] = item.RemoteURL
		} else {
			raw, err := media.Bytes(ctx, item)
			if err != nil {
				if diagErr, ok := aidiagnostic.FromError(err); ok {
					return nil, diagErr
				}
				return nil, dialectInputError(dialectID, string(item.Role), "read managed video attachment", err)
			}
			vidObj["url"] = "data:" + FirstNonEmpty(mimeType, "video/mp4") + ";base64," + base64.StdEncoding.EncodeToString(raw)
		}
		return map[string]any{
			"type":      "video_url",
			"video_url": vidObj,
		}, nil

	case mediacustody.MediaKindDocument:
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.chat_completions file attachment requires managed artifact bytes, not https_url")
		}
		raw, err := media.Bytes(ctx, item)
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(dialectID, string(item.Role), "read managed document attachment", err)
		}
		filename := FirstNonEmpty(strings.TrimSpace(item.Attributes["filename"]), "document.pdf")
		return map[string]any{
			"type": "file",
			"file": map[string]any{
				"filename":  filename,
				"file_data": "data:" + FirstNonEmpty(mimeType, "application/pdf") + ";base64," + base64.StdEncoding.EncodeToString(raw),
			},
		}, nil

	default:
		return nil, dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.chat_completions does not support media kind %q", item.MediaKind))
	}
}

func encodeOpenAIChatTools(dialectID string, body map[string]any, req *TextRequest) (map[string]TextToolDefinition, error) {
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
			fn := map[string]any{"name": name}
			if desc := strings.TrimSpace(tool.Description); desc != "" {
				fn["description"] = desc
			}
			if len(bytes.TrimSpace(tool.ParametersJSONSchema)) > 0 {
				schemaObj, err := parseSchemaObject(tool.ParametersJSONSchema)
				if err != nil {
					return nil, dialectInputError(dialectID, fmt.Sprintf("tools[%d].parameters", idx), "tool parameters schema must be a JSON object", err)
				}
				if _, err := textbehavior.CompileJSONSchema(schemaObj); err != nil {
					return nil, dialectInputError(dialectID, fmt.Sprintf("tools[%d].parameters", idx), "tool parameters JSON Schema is invalid", err)
				}
				fn["parameters"] = schemaObj
			}
			if tool.Strict {
				fn["strict"] = true
			}
			wireTools = append(wireTools, map[string]any{
				"type":     "function",
				"function": fn,
			})
		}
		body["tools"] = wireTools
		if req.ParallelToolCalls != nil {
			body["parallel_tool_calls"] = *req.ParallelToolCalls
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
				"type":     "function",
				"function": map[string]any{"name": toolName},
			}
		default:
			return nil, dialectSurfaceError(dialectID, "tool_choice.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported tool_choice mode %q", req.ToolChoice.Mode))
		}
	}
	return declared, nil
}

func encodeOpenAIChatResponseFormat(dialectID string, body map[string]any, so *TextStructuredOutput) error {
	if so == nil {
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(so.Mode))
	switch mode {
	case "", "text":
		return nil
	case "json_object":
		body["response_format"] = map[string]any{"type": "json_object"}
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
		js := map[string]any{
			"name":   name,
			"schema": schemaObj,
			"strict": so.Strict,
		}
		if desc := strings.TrimSpace(so.SchemaDescription); desc != "" {
			js["description"] = desc
		}
		body["response_format"] = map[string]any{
			"type":        "json_schema",
			"json_schema": js,
		}
		return nil
	default:
		return dialectSurfaceError(dialectID, "structured_output.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported structured_output mode %q", so.Mode))
	}
}

func encodeOpenAIChatReasoning(dialectID string, body map[string]any, opt *TextReasoningOptions, quirks *DialectQuirks) error {
	if opt == nil {
		if dialectQuirkFlag(quirks, QuirkFlagDefaultThinkingDisabled) {
			body["thinking"] = map[string]any{"type": "disabled"}
		}
		if rf := dialectQuirkValue(quirks, QuirkValueReasoningFormat); rf == "hidden" {
			body["reasoning_format"] = rf
		}
		if de := dialectQuirkValue(quirks, QuirkValueDefaultReasoningEffort); de != "" {
			body["reasoning_effort"] = de
		}
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(opt.Mode))
	effort := strings.ToLower(strings.TrimSpace(opt.Effort))
	if mode == "" && effort == "" && opt.BudgetTokens == nil && !opt.IncludeSummary {
		if dialectQuirkFlag(quirks, QuirkFlagDefaultThinkingDisabled) {
			body["thinking"] = map[string]any{"type": "disabled"}
		}
		if rf := dialectQuirkValue(quirks, QuirkValueReasoningFormat); rf == "hidden" {
			body["reasoning_format"] = rf
		}
		return nil
	}

	wireMode := ReasoningWireModeReasoningEffort
	if quirks != nil && quirks.ReasoningWireMode != ReasoningWireModeNone {
		wireMode = quirks.ReasoningWireMode
	}

	switch wireMode {
	case ReasoningWireModeReasoningEffort:
		if opt.BudgetTokens != nil {
			return dialectSurfaceError(dialectID, "reasoning.budget_tokens", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "reasoning_effort wire mode does not support budget_tokens")
		}
		if rf := dialectQuirkValue(quirks, QuirkValueReasoningFormat); rf != "" {
			body["reasoning_format"] = rf
		}
		if mode == "off" {
			body["reasoning_effort"] = "none"
			return nil
		}
		if effort != "" {
			body["reasoning_effort"] = effort
		} else if mode == "on" || mode == "hidden" {
			return dialectSurfaceError(dialectID, "reasoning.effort", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "this protocol needs an explicit reasoning effort")
		}
		return nil

	case ReasoningWireModeReasoningObject:
		if mode == "off" {
			body["reasoning"] = map[string]any{"enabled": false}
			return nil
		}
		r := map[string]any{}
		if effort != "" {
			r["effort"] = effort
		}
		if opt.BudgetTokens != nil {
			if *opt.BudgetTokens <= 0 {
				return dialectInputError(dialectID, "reasoning.budget_tokens", "reasoning budget_tokens must be positive", nil)
			}
			r["max_tokens"] = *opt.BudgetTokens
		}
		if mode == "hidden" && !opt.IncludeSummary {
			r["exclude"] = true
		}
		if effort == "" && opt.BudgetTokens == nil {
			r["enabled"] = true
		}
		body["reasoning"] = r
		return nil

	case ReasoningWireModeThinkingObject:
		if mode == "off" {
			body["thinking"] = map[string]any{"type": "disabled"}
			return nil
		}
		t := map[string]any{"type": "enabled"}
		if dialectQuirkFlag(quirks, QuirkFlagClearThinkingFalse) {
			t["clear_thinking"] = false
		}
		if opt.BudgetTokens != nil {
			if *opt.BudgetTokens <= 0 {
				return dialectInputError(dialectID, "reasoning.budget_tokens", "reasoning budget_tokens must be positive", nil)
			}
			t["budget_tokens"] = *opt.BudgetTokens
		}
		body["thinking"] = t
		if effort != "" {
			body["reasoning_effort"] = effort
		}
		return nil

	case ReasoningWireModeEnableThinking:
		if mode == "off" {
			body["enable_thinking"] = false
			return nil
		}
		if dialectQuirkFlag(quirks, QuirkFlagDashScopePreserveThinking) {
			body["preserve_thinking"] = true
			body["enable_search"] = false
			if effort != "" {
				body["reasoning_effort"] = effort
			}
		} else if effort != "" {
			return dialectSurfaceError(dialectID, "reasoning.effort", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "this protocol has no named thinking levels")
		} else {
			body["enable_thinking"] = true
		}
		if opt.BudgetTokens != nil {
			if *opt.BudgetTokens <= 0 {
				return dialectInputError(dialectID, "reasoning.budget_tokens", "reasoning budget_tokens must be positive", nil)
			}
			body["thinking_budget"] = *opt.BudgetTokens
		}
		return nil

	case ReasoningWireModeReasoningSplit:
		if effort != "" || opt.BudgetTokens != nil {
			return dialectSurfaceError(dialectID, "reasoning", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "reasoning_split only accepts an on/off switch")
		}
		body["reasoning_split"] = mode != "off"
		return nil

	case ReasoningWireModeThinkingConfig:
		if effort != "" {
			return dialectSurfaceError(dialectID, "reasoning.effort", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "thinking_config does not accept named levels")
		}
		if mode == "off" {
			body["thinking_config"] = map[string]any{"thinking_budget": 0}
			return nil
		}
		tc := map[string]any{}
		if opt.BudgetTokens != nil {
			if *opt.BudgetTokens <= 0 {
				return dialectInputError(dialectID, "reasoning.budget_tokens", "reasoning budget_tokens must be positive", nil)
			}
			tc["thinking_budget"] = *opt.BudgetTokens
		}
		if opt.IncludeSummary {
			tc["include_thoughts"] = true
		}
		body["thinking_config"] = tc
		return nil

	default:
		return dialectSurfaceError(dialectID, "reasoning", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported reasoning wire mode %q", wireMode))
	}
}

// ---------------------------------------------------------------------------
// Sync + Stream Decoding for openai.chat_completions
// ---------------------------------------------------------------------------

type openAIChatWireUsage struct {
	PromptTokens        *int64 `json:"prompt_tokens"`
	CompletionTokens    *int64 `json:"completion_tokens"`
	TotalTokens         *int64 `json:"total_tokens"`
	PromptTokensDetails *struct {
		CachedTokens *int64 `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
	CompletionTokensDetails *struct {
		ReasoningTokens *int64 `json:"reasoning_tokens"`
	} `json:"completion_tokens_details"`
}

type openAIChatWireToolCall struct {
	Index    *int   `json:"index"`
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function *struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
	ExtraContent *struct {
		Google *struct {
			ThoughtSignature string `json:"thought_signature"`
		} `json:"google"`
	} `json:"extra_content"`
}

type openAIChatWireMessage struct {
	Role             string                   `json:"role"`
	Content          json.RawMessage          `json:"content"`
	ReasoningContent string                   `json:"reasoning_content"`
	Reasoning        string                   `json:"reasoning"`
	Refusal          string                   `json:"refusal"`
	ToolCalls        []openAIChatWireToolCall `json:"tool_calls"`
	ThinkingBlocks   []struct {
		Type      string `json:"type"`
		Thinking  string `json:"thinking"`
		Signature string `json:"signature"`
		Data      string `json:"data"`
	} `json:"thinking_blocks"`
}

type openAIChatWireEnvelope struct {
	ID      string `json:"id"`
	Choices []struct {
		Index        *int                   `json:"index"`
		Message      *openAIChatWireMessage `json:"message"`
		Delta        *openAIChatWireMessage `json:"delta"`
		FinishReason *string                `json:"finish_reason"`
	} `json:"choices"`
	Usage *openAIChatWireUsage `json:"usage"`
	XGroq *struct {
		Usage *openAIChatWireUsage `json:"usage"`
	} `json:"x_groq"`
	Error json.RawMessage `json:"error"`
}

func (e openAIChatWireEnvelope) effectiveUsage() *openAIChatWireUsage {
	if e.Usage != nil {
		return e.Usage
	}
	if e.XGroq != nil && e.XGroq.Usage != nil {
		return e.XGroq.Usage
	}
	return nil
}

func (d *OpenAIChatCompletionsDialect) decodeSyncResponse(
	rawResp []byte,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
) (*TextResponse, error) {
	var env openAIChatWireEnvelope
	if err := json.Unmarshal(rawResp, &env); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "chat completion response is not valid JSON", err)
	}
	if len(bytes.TrimSpace(env.Error)) > 0 && string(bytes.TrimSpace(env.Error)) != "null" {
		return nil, d.embeddedError(env.Error, rawResp, nil)
	}
	usage, usageErr := decodeOpenAIChatUsage(d.ID(), env.effectiveUsage())
	rejected := rejectedTextResponse(usage)
	if len(env.Choices) == 0 || env.Choices[0].Message == nil {
		return rejected, dialectWireDecodeError(d.ID(), "choices", "chat completion response contained no choices", nil)
	}
	choice := env.Choices[0]
	msg := choice.Message
	if strings.TrimSpace(msg.Refusal) != "" {
		return rejected, dialectContentBlockedError(d.ID(), "refusal", msg.Refusal)
	}
	if choice.FinishReason != nil && strings.EqualFold(strings.TrimSpace(*choice.FinishReason), "content_filter") {
		return rejected, dialectContentBlockedError(d.ID(), "content_filter", "chat completion blocked by content filter")
	}

	text, contentThinking, err := decodeOpenAIChatContentParts(d.ID(), msg.Content)
	if err != nil {
		return rejected, err
	}

	reasoningText := msg.ReasoningContent
	if reasoningText == "" {
		reasoningText = msg.Reasoning
	}
	var reasoningBlocks []TextReasoningBlock
	if len(contentThinking) > 0 {
		reasoningBlocks = append(reasoningBlocks, contentThinking...)
	} else if len(msg.ThinkingBlocks) > 0 {
		for _, tb := range msg.ThinkingBlocks {
			blk := TextReasoningBlock{
				Text:         tb.Thinking,
				Signature:    tb.Signature,
				RedactedData: tb.Data,
			}
			reasoningBlocks = append(reasoningBlocks, blk)
			if reasoningText == "" && tb.Thinking != "" {
				reasoningText += tb.Thinking
			}
		}
	} else if reasoningText != "" {
		reasoningBlocks = []TextReasoningBlock{{Text: reasoningText}}
	}

	toolCalls := make([]TextToolCall, 0, len(msg.ToolCalls))
	seenCallIDs := make(map[string]struct{}, len(msg.ToolCalls))
	for i, tc := range msg.ToolCalls {
		if tc.Function == nil {
			return rejected, dialectWireDecodeError(d.ID(), fmt.Sprintf("tool_calls[%d]", i), "tool call missing function payload", nil)
		}
		callID := strings.TrimSpace(tc.ID)
		if callID == "" {
			return rejected, dialectWireDecodeError(d.ID(), fmt.Sprintf("tool_calls[%d].id", i), "tool call missing id", nil)
		}
		if _, dup := seenCallIDs[callID]; dup {
			return rejected, dialectWireDecodeError(d.ID(), fmt.Sprintf("tool_calls[%d].id", i), "duplicate tool call id", nil)
		}
		seenCallIDs[callID] = struct{}{}
		if err := validateStrictToolCallArguments(d.ID(), tc.Function.Name, tc.Function.Arguments, declaredTools); err != nil {
			return rejected, err
		}
		sig := ""
		if tc.ExtraContent != nil && tc.ExtraContent.Google != nil {
			sig = tc.ExtraContent.Google.ThoughtSignature
		}
		toolCalls = append(toolCalls, TextToolCall{
			ID:               callID,
			Name:             strings.TrimSpace(tc.Function.Name),
			ArgumentsJSON:    tc.Function.Arguments,
			ThoughtSignature: sig,
		})
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return rejected, err
	}

	finishReason := runtimev1.FinishReason_FINISH_REASON_STOP
	if choice.FinishReason != nil && strings.TrimSpace(*choice.FinishReason) != "" {
		finishReason = MapOpenAIFinishReason(*choice.FinishReason)
	} else if len(toolCalls) > 0 {
		finishReason = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
	}

	if text == "" && len(toolCalls) == 0 && reasoningText == "" && len(reasoningBlocks) == 0 {
		return rejected, dialectWireDecodeError(d.ID(), "choices[0].message", "chat completion returned empty content and no tool calls", nil)
	}

	if req.StructuredOutput != nil && len(toolCalls) == 0 {
		mode := strings.ToLower(strings.TrimSpace(req.StructuredOutput.Mode))
		if mode == "json_object" || mode == "json_schema" {
			if finishReason == runtimev1.FinishReason_FINISH_REASON_LENGTH {
				return rejected, dialectWireDecodeError(d.ID(), "structured_output", "structured output truncated at token limit", nil)
			}
			if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, text); err != nil {
				return rejected, err
			}
		}
	}

	if usageErr != nil {
		return nil, usageErr
	}

	var ordered []TextContentPart
	for i := range reasoningBlocks {
		blk := reasoningBlocks[i]
		ordered = append(ordered, TextContentPart{Kind: TextContentPartKindReasoning, Reasoning: &blk})
	}
	if text != "" {
		ordered = append(ordered, TextContentPart{Kind: TextContentPartKindText, Text: text})
	}
	for i := range toolCalls {
		tc := toolCalls[i]
		ordered = append(ordered, TextContentPart{Kind: TextContentPartKindToolCall, ToolCall: &tc})
	}

	return &TextResponse{
		Text:               text,
		ReasoningText:      reasoningText,
		ReasoningBlocks:    reasoningBlocks,
		ToolCalls:          toolCalls,
		OrderedParts:       ordered,
		FinishReason:       finishReason,
		Usage:              usage,
		ProviderResponseID: strings.TrimSpace(env.ID),
	}, nil
}

type chatStreamToolCallState struct {
	id   string
	name string
	args strings.Builder
	sig  string
}

func (d *OpenAIChatCompletionsDialect) decodeSSEStream(
	ctx context.Context,
	resp *http.Response,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
	emit TextStreamEmitter,
) error {
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), maxDialectSSEScanBytes)

	var (
		dataLines    []string
		respID       string
		fullText     strings.Builder
		toolCalls    []*chatStreamToolCallState
		finishReason = runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED
		sawFinish    bool
		sawDone      bool
		usage        *runtimev1.UsageStats
	)

	consumeEvent := func() error {
		if len(dataLines) == 0 {
			return nil
		}
		rawEvent := strings.TrimSpace(strings.Join(dataLines, "\n"))
		dataLines = dataLines[:0]
		if rawEvent == "" {
			return nil
		}
		if rawEvent == "[DONE]" {
			sawDone = true
			return nil
		}

		var env openAIChatWireEnvelope
		if err := json.Unmarshal([]byte(rawEvent), &env); err != nil {
			return dialectWireDecodeError(d.ID(), "sse", "chat completion SSE frame is not valid JSON", err)
		}
		if len(bytes.TrimSpace(env.Error)) > 0 && string(bytes.TrimSpace(env.Error)) != "null" {
			return d.embeddedError(env.Error, []byte(rawEvent), resp.Header)
		}
		if id := strings.TrimSpace(env.ID); id != "" {
			respID = id
		}
		if rawUsage := env.effectiveUsage(); rawUsage != nil {
			parsedUsage, err := decodeOpenAIChatUsage(d.ID(), rawUsage)
			if err != nil {
				return err
			}
			if parsedUsage != nil {
				usage = parsedUsage
				if err := emit.Emit(TextStreamDelta{
					Usage:              parsedUsage,
					ProviderResponseID: respID,
				}); err != nil {
					return err
				}
			}
		}
		if len(env.Choices) == 0 {
			return nil
		}

		choice := env.Choices[0]
		if choice.Delta != nil {
			delta := choice.Delta
			if strings.TrimSpace(delta.Refusal) != "" {
				return dialectContentBlockedError(d.ID(), "refusal", delta.Refusal)
			}

			reasoningDelta := delta.ReasoningContent
			if reasoningDelta == "" {
				reasoningDelta = delta.Reasoning
			}
			if reasoningDelta != "" {
				if err := emit.Emit(TextStreamDelta{
					ReasoningDelta:     reasoningDelta,
					ProviderResponseID: respID,
				}); err != nil {
					return err
				}
			}

			textDelta, deltaThinking, err := decodeOpenAIChatContentParts(d.ID(), delta.Content)
			if err != nil {
				return err
			}
			for i := range deltaThinking {
				blk := deltaThinking[i]
				if err := emit.Emit(TextStreamDelta{
					ReasoningBlock:     &blk,
					ProviderResponseID: respID,
				}); err != nil {
					return err
				}
			}
			if textDelta != "" {
				fullText.WriteString(textDelta)
				if err := emit.Emit(TextStreamDelta{
					TextDelta:          textDelta,
					ProviderResponseID: respID,
				}); err != nil {
					return err
				}
			}

			for _, tc := range delta.ToolCalls {
				if tc.Index == nil || *tc.Index < 0 || *tc.Index > len(toolCalls) {
					return dialectWireDecodeError(d.ID(), "delta.tool_calls", "streaming tool_calls index is missing or out of order", nil)
				}
				idx := *tc.Index
				if idx == len(toolCalls) {
					toolCalls = append(toolCalls, &chatStreamToolCallState{})
				}
				state := toolCalls[idx]
				if tc.ID != "" {
					if state.id != "" && state.id != tc.ID {
						return dialectWireDecodeError(d.ID(), "delta.tool_calls", "conflicting streaming tool_call id", nil)
					}
					state.id = tc.ID
				}
				var nameDelta, argsDelta, sigDelta string
				if tc.Function != nil {
					if tc.Function.Name != "" {
						if state.name != "" && state.name != tc.Function.Name {
							return dialectWireDecodeError(d.ID(), "delta.tool_calls", "conflicting streaming tool_call name", nil)
						}
						state.name = tc.Function.Name
						nameDelta = tc.Function.Name
					}
					if tc.Function.Arguments != "" {
						state.args.WriteString(tc.Function.Arguments)
						argsDelta = tc.Function.Arguments
					}
				}
				if tc.ExtraContent != nil && tc.ExtraContent.Google != nil && tc.ExtraContent.Google.ThoughtSignature != "" {
					state.sig = tc.ExtraContent.Google.ThoughtSignature
					sigDelta = state.sig
				}
				if tc.ID != "" || nameDelta != "" || argsDelta != "" || sigDelta != "" {
					if err := emit.Emit(TextStreamDelta{
						ToolCallIndex:          idx,
						ToolCallID:             tc.ID,
						ToolCallName:           nameDelta,
						ToolCallArgumentsDelta: argsDelta,
						ThoughtSignature:       sigDelta,
						ProviderResponseID:     respID,
					}); err != nil {
						return err
					}
				}
			}
		}

		if choice.FinishReason != nil && strings.TrimSpace(*choice.FinishReason) != "" {
			fr := strings.TrimSpace(*choice.FinishReason)
			if strings.EqualFold(fr, "content_filter") {
				return dialectContentBlockedError(d.ID(), "content_filter", "chat completion stream blocked by content filter")
			}
			finishReason = MapOpenAIFinishReason(fr)
			sawFinish = true
		}
		return nil
	}

	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			if err := consumeEvent(); err != nil {
				return err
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
		return dialectTransportError(ctx, d.ID(), err)
	}
	if err := consumeEvent(); err != nil {
		return err
	}
	if !sawFinish || !sawDone {
		return dialectWireDecodeError(d.ID(), "sse", "chat completion stream ended before completion", nil)
	}

	seenIDs := make(map[string]struct{}, len(toolCalls))
	assembledCalls := make([]TextToolCall, 0, len(toolCalls))
	for idx, tc := range toolCalls {
		callID := strings.TrimSpace(tc.id)
		if callID == "" {
			return dialectWireDecodeError(d.ID(), fmt.Sprintf("tool_calls[%d].id", idx), "assembled streaming tool call is missing id", nil)
		}
		if _, dup := seenIDs[callID]; dup {
			return dialectWireDecodeError(d.ID(), fmt.Sprintf("tool_calls[%d].id", idx), "duplicate assembled streaming tool call id", nil)
		}
		seenIDs[callID] = struct{}{}
		if err := validateStrictToolCallArguments(d.ID(), tc.name, tc.args.String(), declaredTools); err != nil {
			return err
		}
		assembledCalls = append(assembledCalls, TextToolCall{
			ID:               callID,
			Name:             strings.TrimSpace(tc.name),
			ArgumentsJSON:    tc.args.String(),
			ThoughtSignature: tc.sig,
		})
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, assembledCalls); err != nil {
		return err
	}

	if finishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		if len(toolCalls) > 0 {
			finishReason = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
		} else {
			finishReason = runtimev1.FinishReason_FINISH_REASON_STOP
		}
	}

	if req.StructuredOutput != nil && len(toolCalls) == 0 {
		mode := strings.ToLower(strings.TrimSpace(req.StructuredOutput.Mode))
		if mode == "json_object" || mode == "json_schema" {
			if finishReason == runtimev1.FinishReason_FINISH_REASON_LENGTH {
				return dialectWireDecodeError(d.ID(), "structured_output", "streaming structured output truncated at token limit", nil)
			}
			if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, fullText.String()); err != nil {
				return err
			}
		}
	}

	return emit.Emit(TextStreamDelta{
		FinishReason:       finishReason,
		Usage:              usage,
		ProviderResponseID: respID,
	})
}

func decodeOpenAIChatContentParts(dialectID string, raw json.RawMessage) (string, []TextReasoningBlock, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return "", nil, nil
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return "", nil, dialectWireDecodeError(dialectID, "content", "invalid JSON string in content", err)
		}
		return s, nil, nil
	}
	if trimmed[0] == '[' {
		var rawParts []json.RawMessage
		if err := json.Unmarshal(trimmed, &rawParts); err != nil {
			return "", nil, dialectWireDecodeError(dialectID, "content", "invalid content array in chat response", err)
		}
		var b strings.Builder
		var thinking []TextReasoningBlock
		for _, elem := range rawParts {
			var head struct {
				Type      string `json:"type"`
				Text      string `json:"text"`
				Signature string `json:"signature"`
			}
			if err := json.Unmarshal(elem, &head); err != nil {
				return "", nil, dialectWireDecodeError(dialectID, "content", "invalid content array element in chat response", err)
			}
			if head.Type == "thinking" {
				cp := append(json.RawMessage(nil), elem...)
				thinking = append(thinking, TextReasoningBlock{
					Signature: head.Signature,
					RawJSON:   cp,
				})
				continue
			}
			b.WriteString(head.Text)
		}
		return b.String(), thinking, nil
	}
	return "", nil, dialectWireDecodeError(dialectID, "content", "unexpected JSON type for chat content field", nil)
}

func decodeOpenAIChatUsage(dialectID string, u *openAIChatWireUsage) (*runtimev1.UsageStats, error) {
	if u == nil {
		return nil, nil
	}
	if (u.PromptTokens != nil && *u.PromptTokens < 0) ||
		(u.CompletionTokens != nil && *u.CompletionTokens < 0) ||
		(u.TotalTokens != nil && *u.TotalTokens < 0) {
		return nil, dialectWireDecodeError(dialectID, "usage", "negative token count in chat usage", nil)
	}
	if u.PromptTokens == nil && u.CompletionTokens == nil {
		return nil, nil
	}
	stats := &runtimev1.UsageStats{}
	if u.PromptTokens != nil {
		stats.InputTokens = *u.PromptTokens
	}
	if u.CompletionTokens != nil {
		stats.OutputTokens = *u.CompletionTokens
	} else if u.TotalTokens != nil && u.PromptTokens != nil && *u.TotalTokens >= *u.PromptTokens {
		stats.OutputTokens = *u.TotalTokens - *u.PromptTokens
	}
	if u.PromptTokensDetails != nil && u.PromptTokensDetails.CachedTokens != nil {
		if *u.PromptTokensDetails.CachedTokens < 0 {
			return nil, dialectWireDecodeError(dialectID, "usage", "negative cached_tokens in chat usage", nil)
		}
		stats.CachedInputTokens = *u.PromptTokensDetails.CachedTokens
	}
	if u.CompletionTokensDetails != nil && u.CompletionTokensDetails.ReasoningTokens != nil {
		if *u.CompletionTokensDetails.ReasoningTokens < 0 {
			return nil, dialectWireDecodeError(dialectID, "usage", "negative reasoning_tokens in chat usage", nil)
		}
		stats.ReasoningOutputTokens = *u.CompletionTokensDetails.ReasoningTokens
	}
	return stats, nil
}
