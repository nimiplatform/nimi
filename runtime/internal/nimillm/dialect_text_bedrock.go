package nimillm

import (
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

var _ TextDialect = (*BedrockConverseDialect)(nil)

const maxBedrockConverseMediaBytes = 20 << 20

// BedrockConverseDialect implements TextDialect for the canonical D-02 wire
// dialect "bedrock.converse" (/model/{id}/converse and /converse-stream) with
// Bearer API Key auth, control/inference endpoint separation via bedrocktarget,
// and zero model_id or region allowlists.
type BedrockConverseDialect struct{}

// NewBedrockConverseDialect constructs a BedrockConverseDialect.
func NewBedrockConverseDialect() *BedrockConverseDialect {
	return &BedrockConverseDialect{}
}

func (d *BedrockConverseDialect) ID() string         { return DialectBedrockConverse }
func (d *BedrockConverseDialect) Capability() string { return aicapabilities.TextGenerate }

func (d *BedrockConverseDialect) Surface(_ *DialectQuirks) WireSurface {
	mediaKinds := []mediacustody.MediaKind{
		mediacustody.MediaKindImage,
		mediacustody.MediaKindVideo,
		mediacustody.MediaKindDocument,
	}
	acceptedMIMEs := []string{
		"image/png", "image/jpeg", "image/webp", "image/gif",
		"video/mp4", "video/webm", "video/quicktime",
		"application/pdf",
	}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       mediaKinds,
				MaxItems:         -1,
				MaxBytes:         maxBedrockConverseMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: false,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       mediaKinds,
				MaxItems:         -1,
				MaxBytes:         maxBedrockConverseMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"system_prompt": true,
			"messages":      true,
			"max_tokens":    true,
			"temperature":   true,
			"top_p":         true,
			"stop":          true,
			"tools":         true,
			"tool_choice":   true,
			"reasoning":     true,
		},
		SupportsStreaming:  true,
		SupportsTools:      true,
		SupportsToolChoice: true,
		Reasoning: &runtimev1.ReasoningInputCapabilities{
			FollowsModelDefault: true, SupportsDisabled: true, SupportsRequired: true, SupportsBudget: true,
			Efforts: []string{"model-default", "low", "medium", "high"}, Presentations: []string{"hidden", "summary"},
		},
		SupportsThoughtSignature: false,
	}
}

func (d *BedrockConverseDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *BedrockConverseDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectBedrockConverse, status, body, hdr)
}

func (d *BedrockConverseDialect) GenerateSync(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
) (*TextResponse, error) {
	payload, declaredTools, err := d.buildPayload(ctx, target, req, media)
	if err != nil {
		return nil, err
	}
	targetURL, err := resolveBedrockConverseURL(d.ID(), target, false)
	if err != nil {
		return nil, err
	}
	effTarget := target
	effTarget.AuthKind = AuthKindBearer
	resp, err := doDialectHTTPRequest(ctx, d, effTarget, http.MethodPost, targetURL, "application/json", "application/json", "", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectTextRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading Bedrock converse response", err)
	}
	out, err := d.decodeSyncResponse(rawResp, req, declaredTools)
	if err != nil {
		return nil, err
	}
	out.TraceID = dialectTraceID(resp.Header)
	return out, nil
}

func (d *BedrockConverseDialect) GenerateStream(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	emit TextStreamEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emitter", "text stream emitter is required", nil)
	}
	payload, declaredTools, err := d.buildPayload(ctx, target, req, media)
	if err != nil {
		return err
	}
	targetURL, err := resolveBedrockConverseURL(d.ID(), target, true)
	if err != nil {
		return err
	}
	effTarget := target
	effTarget.AuthKind = AuthKindBearer
	resp, err := doDialectHTTPRequest(ctx, d, effTarget, http.MethodPost, targetURL, "application/json", "application/vnd.amazon.eventstream", "", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	return d.decodeEventStream(ctx, resp, req, declaredTools, emit)
}

func resolveBedrockConverseURL(dialectID string, target DialectTarget, stream bool) (string, error) {
	base, err := bedrocktarget.Endpoint(target.Endpoint)
	if err != nil {
		return "", dialectConfigError(dialectID, "endpoint", err.Error(), err)
	}
	invocation := wireModelID(target)
	if !bedrocktarget.ValidInvocation(target.ModelID, invocation) {
		return "", dialectConfigError(dialectID, "model_id", "invalid Bedrock invocation syntax", ErrInvalidDialectTarget)
	}
	suffix := "/model/" + url.PathEscape(invocation) + "/converse"
	if stream {
		suffix += "-stream"
	}
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		suffix = strings.ReplaceAll(strings.TrimSpace(target.Quirks.PathOverride), "{model}", url.PathEscape(invocation))
	}
	return JoinURL(base, suffix), nil
}

func (d *BedrockConverseDialect) buildPayload(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
) ([]byte, map[string]TextToolDefinition, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, nil, err
	}
	if req == nil {
		return nil, nil, dialectInputError(d.ID(), "request", "text request is required", nil)
	}
	if req.Seed != nil {
		return nil, nil, dialectSurfaceError(d.ID(), "seed", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "bedrock.converse does not support seed")
	}
	if strings.TrimSpace(req.PreviousResponseID) != "" {
		return nil, nil, dialectSurfaceError(d.ID(), "previous_response_id", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "bedrock.converse does not support previous_response_id")
	}
	if req.StructuredOutput != nil {
		mode := strings.ToLower(strings.TrimSpace(req.StructuredOutput.Mode))
		if mode != "" && mode != "text" {
			return nil, nil, dialectSurfaceError(d.ID(), "structured_output", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "bedrock.converse does not support structured_output response format")
		}
	}

	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, nil, err
	}

	var system []map[string]string
	if sys := strings.TrimSpace(req.SystemPrompt); sys != "" {
		system = append(system, map[string]string{"text": req.SystemPrompt})
	}
	messages := make([]map[string]any, 0, len(req.Messages))
	appendBlock := func(role string, blk map[string]any) {
		if len(messages) == 0 || messages[len(messages)-1]["role"] != role {
			messages = append(messages, map[string]any{"role": role, "content": []map[string]any{}})
		}
		last := messages[len(messages)-1]
		last["content"] = append(last["content"].([]map[string]any), blk)
	}

	for msgIdx, msg := range req.Messages {
		role := msg.Role
		if role == "" {
			role = TextMessageRoleUser
		}
		switch role {
		case TextMessageRoleSystem, TextMessageRoleDeveloper:
			for _, p := range msg.Parts {
				if p.Kind != TextContentPartKindText {
					return nil, nil, dialectSurfaceError(d.ID(), fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "system message only supports text parts")
				}
				if p.Text != "" {
					system = append(system, map[string]string{"text": p.Text})
				}
			}

		case TextMessageRoleTool:
			for _, p := range msg.Parts {
				if p.Kind != TextContentPartKindToolResult || p.ToolResult == nil {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d]", msgIdx), "tool message must contain only tool_result parts", nil)
				}
				status := "success"
				if p.ToolResult.IsError {
					status = "error"
				}
				var parsed any
				var trContent []map[string]any
				if err := json.Unmarshal([]byte(p.ToolResult.Content), &parsed); err == nil && parsed != nil {
					trContent = []map[string]any{{"json": parsed}}
				} else {
					trContent = []map[string]any{{"text": p.ToolResult.Content}}
				}
				appendBlock("user", map[string]any{
					"toolResult": map[string]any{
						"toolUseId": strings.TrimSpace(p.ToolResult.ToolCallID),
						"status":    status,
						"content":   trContent,
					},
				})
			}

		case TextMessageRoleAssistant:
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					appendBlock("assistant", map[string]any{"text": p.Text})
				case TextContentPartKindReasoning:
					if p.Reasoning != nil {
						if p.Reasoning.Text != "" {
							rc := map[string]any{"reasoningText": map[string]any{"text": p.Reasoning.Text}}
							if p.Reasoning.Signature != "" {
								rc["reasoningText"].(map[string]any)["signature"] = p.Reasoning.Signature
							}
							appendBlock("assistant", map[string]any{"reasoningContent": rc})
						} else if redacted := strings.TrimSpace(p.Reasoning.RedactedData); redacted != "" {
							// Bedrock Converse redactedContent is a base64-encoded binary blob;
							// reject/ignore non-base64 foreign encrypted strings (e.g. OpenAI encrypted_content).
							if decoded, err := base64.StdEncoding.DecodeString(redacted); err == nil && len(decoded) > 0 {
								appendBlock("assistant", map[string]any{
									"reasoningContent": map[string]any{
										"redactedContent": redacted,
									},
								})
							}
						}
					}
				case TextContentPartKindToolCall:
					if p.ToolCall == nil || strings.TrimSpace(p.ToolCall.ID) == "" || strings.TrimSpace(p.ToolCall.Name) == "" {
						return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call requires id and name", nil)
					}
					args := strings.TrimSpace(p.ToolCall.ArgumentsJSON)
					if args == "" {
						args = "{}"
					}
					var argsObj map[string]any
					if err := json.Unmarshal([]byte(args), &argsObj); err != nil || argsObj == nil {
						return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call arguments must be a JSON object", err)
					}
					appendBlock("assistant", map[string]any{
						"toolUse": map[string]any{
							"toolUseId": p.ToolCall.ID,
							"name":      p.ToolCall.Name,
							"input":     argsObj,
						},
					})
				default:
					return nil, nil, dialectSurfaceError(d.ID(), fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("assistant message does not support part kind %q", p.Kind))
				}
			}

		case TextMessageRoleUser:
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					appendBlock("user", map[string]any{"text": p.Text})
				case TextContentPartKindMediaRef:
					item, ok := findResolvedMediaInput(media, p.MediaRole, p.MediaOrdinal)
					if !ok {
						return nil, nil, dialectInputError(d.ID(), string(p.MediaRole), "referenced media not found", nil)
					}
					raw, mimeType, err := readDialectMediaBytes(ctx, d.ID(), media, item)
					if err != nil {
						return nil, nil, err
					}
					blk, err := encodeBedrockConverseMediaBlock(d.ID(), item.MediaKind, mimeType, raw)
					if err != nil {
						return nil, nil, err
					}
					appendBlock("user", blk)
				default:
					return nil, nil, dialectSurfaceError(d.ID(), fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("user message does not support part kind %q", p.Kind))
				}
			}
		default:
			return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].role", msgIdx), fmt.Sprintf("unsupported role %q", msg.Role), nil)
		}
	}
	if len(messages) == 0 {
		return nil, nil, dialectInputError(d.ID(), "messages", "at least one message is required", nil)
	}

	body := map[string]any{"messages": messages}
	if len(system) > 0 {
		body["system"] = system
	}
	infCfg := map[string]any{}
	if req.MaxTokens != nil {
		if *req.MaxTokens <= 0 {
			return nil, nil, dialectInputError(d.ID(), "max_tokens", "max_tokens must be positive", nil)
		}
		infCfg["maxTokens"] = *req.MaxTokens
	}
	if req.Temperature != nil {
		infCfg["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		infCfg["topP"] = *req.TopP
	}
	if len(req.Stop) > 0 {
		infCfg["stopSequences"] = append([]string(nil), req.Stop...)
	}
	if len(infCfg) > 0 {
		body["inferenceConfig"] = infCfg
	}

	if req.Reasoning != nil {
		rMode := strings.ToLower(strings.TrimSpace(req.Reasoning.Mode))
		rEffort := strings.ToLower(strings.TrimSpace(req.Reasoning.Effort))
		if rMode != "" || rEffort != "" || req.Reasoning.BudgetTokens != nil {
			rc := map[string]any{}
			if rMode == "off" {
				rc["type"] = "disabled"
			} else {
				rc["type"] = "enabled"
				if rEffort != "" {
					rc["maxReasoningEffort"] = rEffort
				}
				if req.Reasoning.BudgetTokens != nil {
					if *req.Reasoning.BudgetTokens <= 0 {
						return nil, nil, dialectInputError(d.ID(), "reasoning.budget_tokens", "reasoning budget_tokens must be positive", nil)
					}
					rc["budget_tokens"] = *req.Reasoning.BudgetTokens
				}
			}
			body["additionalModelRequestFields"] = map[string]any{"reasoningConfig": rc}
		}
	}

	declaredTools := make(map[string]TextToolDefinition, len(req.Tools))
	if len(req.Tools) > 0 {
		wireTools := make([]map[string]any, 0, len(req.Tools))
		for idx, tool := range req.Tools {
			name := strings.TrimSpace(tool.Name)
			if name == "" {
				return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].name", idx), "tool name is required", nil)
			}
			declaredTools[name] = tool
			schemaObj := map[string]any{"type": "object"}
			if len(bytes.TrimSpace(tool.ParametersJSONSchema)) > 0 {
				parsed, err := parseSchemaObject(tool.ParametersJSONSchema)
				if err != nil {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].parameters", idx), "tool parameters schema invalid", err)
				}
				if _, err := textbehavior.CompileJSONSchema(parsed); err != nil {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].parameters", idx), "tool parameters JSON Schema invalid", err)
				}
				schemaObj = parsed
			}
			spec := map[string]any{
				"name":        name,
				"inputSchema": map[string]any{"json": schemaObj},
			}
			if desc := strings.TrimSpace(tool.Description); desc != "" {
				spec["description"] = desc
			}
			wireTools = append(wireTools, map[string]any{"toolSpec": spec})
		}
		tc := map[string]any{"tools": wireTools}
		choice := map[string]any{"auto": map[string]any{}}
		if req.ToolChoice != nil {
			switch strings.ToLower(strings.TrimSpace(req.ToolChoice.Mode)) {
			case "", "auto":
			case "required":
				choice = map[string]any{"any": map[string]any{}}
			case "tool":
				name := strings.TrimSpace(req.ToolChoice.ToolName)
				if _, ok := declaredTools[name]; !ok {
					return nil, nil, dialectInputError(d.ID(), "tool_choice.tool_name", fmt.Sprintf("tool_choice tool %q is not declared in tools", name), nil)
				}
				choice = map[string]any{"tool": map[string]string{"name": name}}
			case "none":
				return nil, nil, dialectSurfaceError(d.ID(), "tool_choice.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "bedrock.converse does not support tool_choice=\"none\" when tools are attached")
			default:
				return nil, nil, dialectSurfaceError(d.ID(), "tool_choice.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported tool_choice mode %q", req.ToolChoice.Mode))
			}
		}
		tc["toolChoice"] = choice
		body["toolConfig"] = tc
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return nil, nil, dialectInputError(d.ID(), "request", "marshal bedrock.converse request", err)
	}
	return raw, declaredTools, nil
}

func encodeBedrockConverseMediaBlock(dialectID string, kind mediacustody.MediaKind, mimeType string, raw []byte) (map[string]any, error) {
	b64 := base64.StdEncoding.EncodeToString(raw)
	switch kind {
	case mediacustody.MediaKindImage:
		fmtToken := "png"
		switch strings.ToLower(mimeType) {
		case "image/jpeg", "image/jpg":
			fmtToken = "jpeg"
		case "image/webp":
			fmtToken = "webp"
		case "image/gif":
			fmtToken = "gif"
		}
		return map[string]any{
			"image": map[string]any{
				"format": fmtToken,
				"source": map[string]string{"bytes": b64},
			},
		}, nil
	case mediacustody.MediaKindVideo:
		fmtToken := "mp4"
		switch strings.ToLower(mimeType) {
		case "video/webm":
			fmtToken = "webm"
		case "video/quicktime":
			fmtToken = "mov"
		}
		return map[string]any{
			"video": map[string]any{
				"format": fmtToken,
				"source": map[string]string{"bytes": b64},
			},
		}, nil
	case mediacustody.MediaKindDocument:
		return map[string]any{
			"document": map[string]any{
				"format": "pdf",
				"name":   "document",
				"source": map[string]string{"bytes": b64},
			},
		}, nil
	default:
		return nil, dialectSurfaceError(dialectID, "media", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("bedrock.converse does not support media kind %q", kind))
	}
}

func (d *BedrockConverseDialect) decodeSyncResponse(
	rawResp []byte,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
) (*TextResponse, error) {
	var env struct {
		Output struct {
			Message struct {
				Role    string `json:"role"`
				Content []struct {
					Text    *string `json:"text"`
					ToolUse *struct {
						ID    string          `json:"toolUseId"`
						Name  string          `json:"name"`
						Input json.RawMessage `json:"input"`
					} `json:"toolUse"`
					ReasoningContent *struct {
						ReasoningText *struct {
							Text      string `json:"text"`
							Signature string `json:"signature"`
						} `json:"reasoningText"`
						RedactedContent string `json:"redactedContent"`
					} `json:"reasoningContent"`
				} `json:"content"`
			} `json:"message"`
		} `json:"output"`
		StopReason string `json:"stopReason"`
		Usage      *struct {
			InputTokens  *int64 `json:"inputTokens"`
			OutputTokens *int64 `json:"outputTokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(rawResp, &env); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "Bedrock converse response is not valid JSON", err)
	}
	finish, blocked := mapBedrockStopReason(env.StopReason)
	if blocked {
		return nil, dialectContentBlockedError(d.ID(), env.StopReason, "Bedrock blocked response: "+env.StopReason)
	}

	var textBuf, reasoningBuf strings.Builder
	var reasoningBlocks []TextReasoningBlock
	var toolCalls []TextToolCall

	for _, c := range env.Output.Message.Content {
		if c.Text != nil {
			textBuf.WriteString(*c.Text)
		}
		if c.ReasoningContent != nil {
			if c.ReasoningContent.ReasoningText != nil {
				reasoningBuf.WriteString(c.ReasoningContent.ReasoningText.Text)
				reasoningBlocks = append(reasoningBlocks, TextReasoningBlock{
					Text:      c.ReasoningContent.ReasoningText.Text,
					Signature: c.ReasoningContent.ReasoningText.Signature,
				})
			} else if c.ReasoningContent.RedactedContent != "" {
				reasoningBlocks = append(reasoningBlocks, TextReasoningBlock{
					RedactedData: c.ReasoningContent.RedactedContent,
				})
			}
		}
		if c.ToolUse != nil {
			args := "{}"
			if trimmed := bytes.TrimSpace(c.ToolUse.Input); len(trimmed) > 0 {
				args = string(trimmed)
			}
			if err := validateStrictToolCallArguments(d.ID(), c.ToolUse.Name, args, declaredTools); err != nil {
				return nil, err
			}
			toolCalls = append(toolCalls, TextToolCall{
				ID:            strings.TrimSpace(c.ToolUse.ID),
				Name:          strings.TrimSpace(c.ToolUse.Name),
				ArgumentsJSON: args,
			})
		}
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return nil, err
	}

	var usage *runtimev1.UsageStats
	if env.Usage != nil && (env.Usage.InputTokens != nil || env.Usage.OutputTokens != nil) {
		usage = &runtimev1.UsageStats{}
		if env.Usage.InputTokens != nil {
			if *env.Usage.InputTokens < 0 {
				return nil, dialectWireDecodeError(d.ID(), "usage", "negative inputTokens", nil)
			}
			usage.InputTokens = *env.Usage.InputTokens
		}
		if env.Usage.OutputTokens != nil {
			if *env.Usage.OutputTokens < 0 {
				return nil, dialectWireDecodeError(d.ID(), "usage", "negative outputTokens", nil)
			}
			usage.OutputTokens = *env.Usage.OutputTokens
		}
	}
	return &TextResponse{
		Text:            textBuf.String(),
		ReasoningText:   reasoningBuf.String(),
		ReasoningBlocks: reasoningBlocks,
		ToolCalls:       toolCalls,
		FinishReason:    finish,
		Usage:           usage,
	}, nil
}

func (d *BedrockConverseDialect) decodeEventStream(
	ctx context.Context,
	resp *http.Response,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
	emit TextStreamEmitter,
) error {
	decoder := eventstream.NewDecoder()
	type streamTool struct {
		callIdx int
		id      string
		name    string
		args    strings.Builder
	}
	blocks := make(map[int]*streamTool)
	var (
		nextCallIdx int
		finish      = runtimev1.FinishReason_FINISH_REASON_STOP
		usage       *runtimev1.UsageStats
		toolCalls   []TextToolCall
	)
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
		msgType, _ := msg.Headers.Get(":message-type").(eventstream.StringValue)
		if msgType == "exception" {
			excType, _ := msg.Headers.Get(":exception-type").(eventstream.StringValue)
			return NormalizeDialectHTTPError(d.ID(), bedrockExceptionHTTPStatus(string(excType)), msg.Payload, nil)
		}
		evType, _ := msg.Headers.Get(":event-type").(eventstream.StringValue)
		switch string(evType) {
		case "messageStart":
		case "contentBlockStart":
			var ev struct {
				Index int `json:"contentBlockIndex"`
				Start struct {
					ToolUse *struct {
						ID   string `json:"toolUseId"`
						Name string `json:"name"`
					} `json:"toolUse"`
				} `json:"start"`
			}
			if err := json.Unmarshal(msg.Payload, &ev); err != nil {
				return dialectWireDecodeError(d.ID(), "stream", "invalid contentBlockStart JSON", err)
			}
			if ev.Start.ToolUse != nil {
				st := &streamTool{callIdx: nextCallIdx, id: strings.TrimSpace(ev.Start.ToolUse.ID), name: strings.TrimSpace(ev.Start.ToolUse.Name)}
				nextCallIdx++
				blocks[ev.Index] = st
				if err := emit.Emit(TextStreamDelta{
					ToolCallIndex: st.callIdx,
					ToolCallID:    st.id,
					ToolCallName:  st.name,
				}); err != nil {
					return err
				}
			}
		case "contentBlockDelta":
			var ev struct {
				Index int `json:"contentBlockIndex"`
				Delta struct {
					Text    *string `json:"text"`
					ToolUse *struct {
						Input string `json:"input"`
					} `json:"toolUse"`
					ReasoningContent *struct {
						Text      string `json:"text"`
						Signature string `json:"signature"`
					} `json:"reasoningContent"`
				} `json:"delta"`
			}
			if err := json.Unmarshal(msg.Payload, &ev); err != nil {
				return dialectWireDecodeError(d.ID(), "stream", "invalid contentBlockDelta JSON", err)
			}
			if ev.Delta.Text != nil && *ev.Delta.Text != "" {
				if err := emit.Emit(TextStreamDelta{TextDelta: *ev.Delta.Text}); err != nil {
					return err
				}
			}
			if ev.Delta.ToolUse != nil {
				if st := blocks[ev.Index]; st != nil && ev.Delta.ToolUse.Input != "" {
					st.args.WriteString(ev.Delta.ToolUse.Input)
					if err := emit.Emit(TextStreamDelta{
						ToolCallIndex:          st.callIdx,
						ToolCallID:             st.id,
						ToolCallName:           st.name,
						ToolCallArgumentsDelta: ev.Delta.ToolUse.Input,
					}); err != nil {
						return err
					}
				}
			}
			if ev.Delta.ReasoningContent != nil && (ev.Delta.ReasoningContent.Text != "" || ev.Delta.ReasoningContent.Signature != "") {
				if err := emit.Emit(TextStreamDelta{
					ReasoningDelta:          ev.Delta.ReasoningContent.Text,
					ReasoningSignatureDelta: ev.Delta.ReasoningContent.Signature,
				}); err != nil {
					return err
				}
			}
		case "contentBlockStop":
			var ev struct {
				Index int `json:"contentBlockIndex"`
			}
			if err := json.Unmarshal(msg.Payload, &ev); err != nil {
				return dialectWireDecodeError(d.ID(), "stream", "invalid contentBlockStop JSON", err)
			}
			if st := blocks[ev.Index]; st != nil {
				args := strings.TrimSpace(st.args.String())
				if args == "" {
					args = "{}"
				}
				if err := validateStrictToolCallArguments(d.ID(), st.name, args, declaredTools); err != nil {
					return err
				}
				toolCalls = append(toolCalls, TextToolCall{ID: st.id, Name: st.name, ArgumentsJSON: args})
			}
		case "messageStop":
			var ev struct {
				StopReason string `json:"stopReason"`
			}
			if err := json.Unmarshal(msg.Payload, &ev); err != nil {
				return dialectWireDecodeError(d.ID(), "stream", "invalid messageStop JSON", err)
			}
			fr, blocked := mapBedrockStopReason(ev.StopReason)
			if blocked {
				return dialectContentBlockedError(d.ID(), ev.StopReason, "Bedrock blocked stream: "+ev.StopReason)
			}
			finish = fr
		case "metadata":
			var ev struct {
				Usage *struct {
					InputTokens  *int64 `json:"inputTokens"`
					OutputTokens *int64 `json:"outputTokens"`
				} `json:"usage"`
			}
			if err := json.Unmarshal(msg.Payload, &ev); err != nil {
				return dialectWireDecodeError(d.ID(), "stream", "invalid metadata JSON", err)
			}
			if ev.Usage != nil && (ev.Usage.InputTokens != nil || ev.Usage.OutputTokens != nil) {
				u := &runtimev1.UsageStats{}
				if ev.Usage.InputTokens != nil {
					u.InputTokens = *ev.Usage.InputTokens
				}
				if ev.Usage.OutputTokens != nil {
					u.OutputTokens = *ev.Usage.OutputTokens
				}
				usage = u
			}
		}
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return err
	}
	return emit.Emit(TextStreamDelta{
		FinishReason: finish,
		Usage:        usage,
	})
}

func mapBedrockStopReason(stop string) (runtimev1.FinishReason, bool) {
	switch strings.TrimSpace(stop) {
	case "", "end_turn", "stop_sequence":
		return runtimev1.FinishReason_FINISH_REASON_STOP, false
	case "tool_use":
		return runtimev1.FinishReason_FINISH_REASON_TOOL_CALL, false
	case "max_tokens", "model_context_window_exceeded":
		return runtimev1.FinishReason_FINISH_REASON_LENGTH, false
	case "content_filtered", "guardrail_intervened":
		return runtimev1.FinishReason_FINISH_REASON_CONTENT_FILTER, true
	default:
		return runtimev1.FinishReason_FINISH_REASON_STOP, false
	}
}
