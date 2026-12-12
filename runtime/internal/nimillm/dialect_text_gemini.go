package nimillm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

var (
	_ TextDialect = (*GeminiGenerateContentDialect)(nil)
	_ TextDialect = (*GeminiInteractionsDialect)(nil)
)

const maxGeminiTextMediaBytes = 32 << 20

// GeminiGenerateContentDialect implements TextDialect for the canonical D-02
// wire dialect "gemini.generate_content" (native :generateContent and
// :streamGenerateContent?alt=sse with full functionDeclarations/toolConfig,
// responseMimeType/responseJsonSchema, thinkingConfig + thoughtSignature, and
// simultaneous multimodal + tools support).
type GeminiGenerateContentDialect struct{}

// NewGeminiGenerateContentDialect constructs a GeminiGenerateContentDialect.
func NewGeminiGenerateContentDialect() *GeminiGenerateContentDialect {
	return &GeminiGenerateContentDialect{}
}

func (d *GeminiGenerateContentDialect) ID() string         { return DialectGeminiGenerateContent }
func (d *GeminiGenerateContentDialect) Capability() string { return aicapabilities.TextGenerate }

func (d *GeminiGenerateContentDialect) Surface(quirks *DialectQuirks) WireSurface {
	allowHTTPS := dialectQuirkFlag(quirks, QuirkFlagAllowRemoteHTTPS)
	mediaKinds := []mediacustody.MediaKind{
		mediacustody.MediaKindImage,
		mediacustody.MediaKindAudio,
		mediacustody.MediaKindVideo,
		mediacustody.MediaKindDocument,
	}
	acceptedMIMEs := []string{
		"image/png", "image/jpeg", "image/webp", "image/gif",
		"audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3", "audio/flac", "audio/aac", "audio/ogg",
		"video/mp4", "video/webm", "video/quicktime",
		"application/pdf",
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
				MaxBytes:         maxGeminiTextMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: allowHTTPS,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       mediaKinds,
				MaxItems:         -1,
				MaxBytes:         maxGeminiTextMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: allowHTTPS,
			},
		},
		SupportedFields: map[string]bool{
			"system_prompt":     true,
			"messages":          true,
			"max_tokens":        true,
			"temperature":       true,
			"top_p":             true,
			"stop":              true,
			"seed":              true,
			"tools":             true,
			"tool_choice":       true,
			"structured_output": true,
			"reasoning":         true,
		},
		SupportsStreaming:         true,
		SupportsTools:             true,
		SupportsToolChoice:        true,
		SupportsParallelToolCalls: true,
		SupportsStructuredOutput:  true,
		SupportsJSONSchema:        true,
		Reasoning:                 geminiReasoningControls(true),
		SupportsThoughtSignature:  true,
		AllowRemoteHTTPS:          allowMap,
	}
}

func (d *GeminiGenerateContentDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GeminiGenerateContentDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiGenerateContent, status, body, hdr)
}

func (d *GeminiGenerateContentDialect) GenerateSync(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
) (*TextResponse, error) {
	payload, declaredTools, err := d.buildPayload(ctx, target, req, media)
	if err != nil {
		return nil, err
	}
	targetURL, err := resolveGeminiTextURL(d.ID(), target, false)
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "application/json", "x-goog-api-key", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectTextRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading Gemini generateContent response", err)
	}
	out, err := d.decodeSyncResponse(rawResp, req, declaredTools)
	if err != nil {
		return nil, err
	}
	out.TraceID = dialectTraceID(resp.Header)
	return out, nil
}

func (d *GeminiGenerateContentDialect) GenerateStream(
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
	targetURL, err := resolveGeminiTextURL(d.ID(), target, true)
	if err != nil {
		return err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "text/event-stream", "x-goog-api-key", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	return d.decodeSSEStream(ctx, resp, req, declaredTools, emit)
}

func resolveGeminiTextURL(dialectID string, target DialectTarget, stream bool) (string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	base = resolveGeminiNativeBaseURL(base)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "Gemini endpoint is required", ErrInvalidDialectTarget)
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Host == "" {
		return "", dialectConfigError(dialectID, "endpoint", "invalid Gemini endpoint URL", err)
	}
	if strings.TrimRight(parsed.Path, "/") == "" {
		parsed.Path = "/v1beta"
		parsed.RawPath = ""
		base = parsed.String()
	}
	model := url.PathEscape(wireModelID(target))
	action := ":generateContent"
	if stream {
		action = ":streamGenerateContent"
	}
	suffix := "/models/" + model + action
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		suffix = strings.ReplaceAll(strings.TrimSpace(target.Quirks.PathOverride), "{model}", model)
	}
	targetURL := JoinURL(base, suffix)
	if stream {
		targetURL, err = appendQueryParam(targetURL, "alt", "sse")
		if err != nil {
			return "", dialectConfigError(dialectID, "endpoint", "invalid alt=sse query", err)
		}
	}
	return targetURL, nil
}

func (d *GeminiGenerateContentDialect) buildPayload(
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
	if strings.TrimSpace(req.PreviousResponseID) != "" {
		return nil, nil, dialectSurfaceError(d.ID(), "previous_response_id", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "gemini.generate_content does not support previous_response_id")
	}

	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, nil, err
	}

	var systemParts []map[string]any
	if sys := strings.TrimSpace(req.SystemPrompt); sys != "" {
		systemParts = append(systemParts, map[string]any{"text": req.SystemPrompt})
	}
	contents := make([]map[string]any, 0, len(req.Messages))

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
					systemParts = append(systemParts, map[string]any{"text": p.Text})
				}
			}

		case TextMessageRoleTool:
			parts := make([]map[string]any, 0, len(msg.Parts))
			for _, p := range msg.Parts {
				if p.Kind != TextContentPartKindToolResult || p.ToolResult == nil {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d]", msgIdx), "tool message must contain only tool_result parts", nil)
				}
				fnName := FirstNonEmpty(strings.TrimSpace(p.ToolResult.Name), strings.TrimSpace(p.ToolResult.ToolCallID))
				if fnName == "" {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].tool_result", msgIdx), "tool result requires name or tool_call_id", nil)
				}
				var respObj map[string]any
				if err := json.Unmarshal([]byte(p.ToolResult.Content), &respObj); err != nil || respObj == nil {
					respObj = map[string]any{"result": p.ToolResult.Content}
				}
				if p.ToolResult.IsError {
					respObj["is_error"] = true
				}
				fr := map[string]any{
					"name":     fnName,
					"response": respObj,
				}
				if callID := strings.TrimSpace(p.ToolResult.ToolCallID); callID != "" {
					fr["id"] = callID
				}
				parts = append(parts, map[string]any{"functionResponse": fr})
			}
			if len(parts) == 0 {
				return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d]", msgIdx), "tool message contains no tool results", nil)
			}
			contents = append(contents, map[string]any{"role": "user", "parts": parts})

		case TextMessageRoleAssistant:
			parts := make([]map[string]any, 0, len(msg.Parts))
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					parts = append(parts, map[string]any{"text": p.Text})
				case TextContentPartKindReasoning:
					if p.Reasoning == nil {
						continue
					}
					tp := map[string]any{"thought": true}
					if p.Reasoning.Text != "" {
						tp["text"] = p.Reasoning.Text
					}
					if p.Reasoning.Signature != "" {
						tp["thoughtSignature"] = p.Reasoning.Signature
					}
					parts = append(parts, tp)
				case TextContentPartKindToolCall:
					if p.ToolCall == nil || strings.TrimSpace(p.ToolCall.Name) == "" {
						return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call requires name", nil)
					}
					args := strings.TrimSpace(p.ToolCall.ArgumentsJSON)
					if args == "" {
						args = "{}"
					}
					var argsObj map[string]any
					if err := json.Unmarshal([]byte(args), &argsObj); err != nil || argsObj == nil {
						return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call arguments must be a JSON object", err)
					}
					fc := map[string]any{
						"name": p.ToolCall.Name,
						"args": argsObj,
					}
					if id := strings.TrimSpace(p.ToolCall.ID); id != "" {
						fc["id"] = id
					}
					part := map[string]any{"functionCall": fc}
					if sig := strings.TrimSpace(p.ToolCall.ThoughtSignature); sig != "" {
						part["thoughtSignature"] = sig
					}
					parts = append(parts, part)
				default:
					return nil, nil, dialectSurfaceError(d.ID(), fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("assistant message does not support part kind %q", p.Kind))
				}
			}
			if len(parts) == 0 {
				return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d]", msgIdx), "assistant message contains no parts", nil)
			}
			contents = append(contents, map[string]any{"role": "model", "parts": parts})

		case TextMessageRoleUser:
			parts := make([]map[string]any, 0, len(msg.Parts))
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					parts = append(parts, map[string]any{"text": p.Text})
				case TextContentPartKindMediaRef:
					item, ok := findResolvedMediaInput(media, p.MediaRole, p.MediaOrdinal)
					if !ok {
						return nil, nil, dialectInputError(d.ID(), string(p.MediaRole), fmt.Sprintf("referenced media (%s, ordinal=%d) not found", p.MediaRole, p.MediaOrdinal), nil)
					}
					mp, err := buildGeminiMediaInputPart(ctx, d.ID(), surface, media, item)
					if err != nil {
						return nil, nil, err
					}
					parts = append(parts, mp)
				default:
					return nil, nil, dialectSurfaceError(d.ID(), fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("user message does not support part kind %q", p.Kind))
				}
			}
			if len(parts) == 0 {
				return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d]", msgIdx), "user message contains no parts", nil)
			}
			contents = append(contents, map[string]any{"role": "user", "parts": parts})

		default:
			return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].role", msgIdx), fmt.Sprintf("unsupported role %q", msg.Role), nil)
		}
	}
	if len(contents) == 0 {
		return nil, nil, dialectInputError(d.ID(), "messages", "at least one user or assistant message is required", nil)
	}

	genConfig := map[string]any{}
	if req.MaxTokens != nil {
		if *req.MaxTokens <= 0 {
			return nil, nil, dialectInputError(d.ID(), "max_tokens", "max_tokens must be positive", nil)
		}
		genConfig["maxOutputTokens"] = *req.MaxTokens
	}
	if req.Temperature != nil {
		genConfig["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		genConfig["topP"] = *req.TopP
	}
	if len(req.Stop) > 0 {
		genConfig["stopSequences"] = append([]string(nil), req.Stop...)
	}
	if req.Seed != nil {
		genConfig["seed"] = *req.Seed
	}
	if req.StructuredOutput != nil {
		mode := strings.ToLower(strings.TrimSpace(req.StructuredOutput.Mode))
		switch mode {
		case "", "text":
		case "json_object":
			genConfig["responseMimeType"] = "application/json"
		case "json_schema":
			schemaObj, err := parseSchemaObject(req.StructuredOutput.JSONSchema)
			if err != nil {
				return nil, nil, dialectInputError(d.ID(), "structured_output.json_schema", "structured_output json_schema must be a JSON object", err)
			}
			if _, err := textbehavior.CompileJSONSchema(schemaObj); err != nil {
				return nil, nil, dialectInputError(d.ID(), "structured_output.json_schema", "structured_output JSON Schema failed compilation", err)
			}
			genConfig["responseMimeType"] = "application/json"
			genConfig["responseJsonSchema"] = schemaObj
		default:
			return nil, nil, dialectSurfaceError(d.ID(), "structured_output.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported structured_output mode %q", req.StructuredOutput.Mode))
		}
	}
	if req.Reasoning != nil {
		rMode := strings.ToLower(strings.TrimSpace(req.Reasoning.Mode))
		rEffort := strings.ToLower(strings.TrimSpace(req.Reasoning.Effort))
		if rMode != "" || rEffort != "" || req.Reasoning.BudgetTokens != nil || req.Reasoning.IncludeSummary {
			tc := map[string]any{}
			if rMode == "off" {
				tc["thinkingBudget"] = 0
			} else {
				if req.Reasoning.BudgetTokens != nil {
					if *req.Reasoning.BudgetTokens < 0 {
						return nil, nil, dialectInputError(d.ID(), "reasoning.budget_tokens", "reasoning budget_tokens must be non-negative", nil)
					}
					tc["thinkingBudget"] = *req.Reasoning.BudgetTokens
				}
				if rEffort != "" {
					tc["thinkingLevel"] = strings.ToUpper(rEffort)
				}
				if req.Reasoning.IncludeSummary {
					tc["includeThoughts"] = true
				}
			}
			genConfig["thinkingConfig"] = tc
		}
	}

	body := map[string]any{
		"contents": contents,
	}
	if len(systemParts) > 0 {
		body["systemInstruction"] = map[string]any{"parts": systemParts}
	}
	if len(genConfig) > 0 {
		body["generationConfig"] = genConfig
	}

	// Tools + multimodal work simultaneously on native :generateContent.
	declaredTools := make(map[string]TextToolDefinition, len(req.Tools))
	if len(req.Tools) > 0 {
		decls := make([]map[string]any, 0, len(req.Tools))
		for idx, tool := range req.Tools {
			name := strings.TrimSpace(tool.Name)
			if name == "" {
				return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].name", idx), "tool name is required", nil)
			}
			if _, dup := declaredTools[name]; dup {
				return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].name", idx), fmt.Sprintf("duplicate tool name %q", name), nil)
			}
			declaredTools[name] = tool
			decl := map[string]any{"name": name}
			if desc := strings.TrimSpace(tool.Description); desc != "" {
				decl["description"] = desc
			}
			if len(bytes.TrimSpace(tool.ParametersJSONSchema)) > 0 {
				schemaObj, err := parseSchemaObject(tool.ParametersJSONSchema)
				if err != nil {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].parameters", idx), "tool parameters schema must be a JSON object", err)
				}
				if _, err := textbehavior.CompileJSONSchema(schemaObj); err != nil {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].parameters", idx), "tool parameters JSON Schema is invalid", err)
				}
				decl["parametersJsonSchema"] = schemaObj
			}
			decls = append(decls, decl)
		}
		body["tools"] = []map[string]any{{"functionDeclarations": decls}}
	}
	if req.ToolChoice != nil {
		mode := strings.ToLower(strings.TrimSpace(req.ToolChoice.Mode))
		if mode != "" {
			fcc := map[string]any{}
			switch mode {
			case "auto":
				if len(declaredTools) == 0 {
					return nil, nil, dialectSurfaceError(d.ID(), "tool_choice", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "tool_choice requires at least one tool definition")
				}
				fcc["mode"] = "AUTO"
			case "none":
				fcc["mode"] = "NONE"
			case "required":
				if len(declaredTools) == 0 {
					return nil, nil, dialectSurfaceError(d.ID(), "tool_choice", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "tool_choice requires at least one tool definition")
				}
				fcc["mode"] = "ANY"
			case "tool":
				name := strings.TrimSpace(req.ToolChoice.ToolName)
				if name == "" {
					return nil, nil, dialectInputError(d.ID(), "tool_choice.tool_name", "tool_choice mode \"tool\" requires tool_name", nil)
				}
				if _, ok := declaredTools[name]; !ok {
					return nil, nil, dialectInputError(d.ID(), "tool_choice.tool_name", fmt.Sprintf("tool_choice tool %q is not declared in tools", name), nil)
				}
				fcc["mode"] = "ANY"
				fcc["allowedFunctionNames"] = []string{name}
			default:
				return nil, nil, dialectSurfaceError(d.ID(), "tool_choice.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported tool_choice mode %q", req.ToolChoice.Mode))
			}
			body["toolConfig"] = map[string]any{"functionCallingConfig": fcc}
		}
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return nil, nil, dialectInputError(d.ID(), "request", "marshal gemini.generate_content request", err)
	}
	return raw, declaredTools, nil
}

type geminiGenerateWirePart struct {
	Text             string `json:"text"`
	Thought          bool   `json:"thought"`
	ThoughtSignature string `json:"thoughtSignature"`
	FunctionCall     *struct {
		ID   string          `json:"id"`
		Name string          `json:"name"`
		Args json.RawMessage `json:"args"`
	} `json:"functionCall"`
}

type geminiGenerateWireChunk struct {
	ResponseID     string `json:"responseId"`
	PromptFeedback *struct {
		BlockReason string `json:"blockReason"`
	} `json:"promptFeedback"`
	Candidates []struct {
		FinishReason string `json:"finishReason"`
		Content      struct {
			Role  string                   `json:"role"`
			Parts []geminiGenerateWirePart `json:"parts"`
		} `json:"content"`
	} `json:"candidates"`
	UsageMetadata *struct {
		PromptTokenCount     *int64 `json:"promptTokenCount"`
		CandidatesTokenCount *int64 `json:"candidatesTokenCount"`
		ThoughtsTokenCount   *int64 `json:"thoughtsTokenCount"`
		TotalTokenCount      *int64 `json:"totalTokenCount"`
	} `json:"usageMetadata"`
}

func (d *GeminiGenerateContentDialect) decodeSyncResponse(
	rawResp []byte,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
) (*TextResponse, error) {
	var chunk geminiGenerateWireChunk
	if err := json.Unmarshal(rawResp, &chunk); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "Gemini response is not valid JSON", err)
	}
	if chunk.PromptFeedback != nil && chunk.PromptFeedback.BlockReason != "" && chunk.PromptFeedback.BlockReason != "BLOCK_REASON_UNSPECIFIED" {
		return nil, dialectContentBlockedError(d.ID(), chunk.PromptFeedback.BlockReason, "Gemini blocked prompt: "+chunk.PromptFeedback.BlockReason)
	}
	if len(chunk.Candidates) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "candidates", "Gemini response contained no candidates", nil)
	}
	cand := chunk.Candidates[0]
	finish, blocked := mapGeminiTextFinishReason(cand.FinishReason)
	if blocked {
		return nil, dialectContentBlockedError(d.ID(), cand.FinishReason, "Gemini blocked candidate: "+cand.FinishReason)
	}

	var textBuf strings.Builder
	var reasoningBuf strings.Builder
	var reasoningBlocks []TextReasoningBlock
	var toolCalls []TextToolCall

	for idx, p := range cand.Content.Parts {
		if p.Thought {
			if p.Text != "" {
				reasoningBuf.WriteString(p.Text)
			}
			reasoningBlocks = append(reasoningBlocks, TextReasoningBlock{
				Text:      p.Text,
				Signature: p.ThoughtSignature,
			})
			continue
		}
		if p.FunctionCall != nil {
			name := strings.TrimSpace(p.FunctionCall.Name)
			id := strings.TrimSpace(p.FunctionCall.ID)
			if id == "" {
				id = fmt.Sprintf("call_%d", idx)
			}
			args := "{}"
			if trimmed := bytes.TrimSpace(p.FunctionCall.Args); len(trimmed) > 0 {
				args = string(trimmed)
			}
			if err := validateStrictToolCallArguments(d.ID(), name, args, declaredTools); err != nil {
				return nil, err
			}
			toolCalls = append(toolCalls, TextToolCall{
				ID:               id,
				Name:             name,
				ArgumentsJSON:    args,
				ThoughtSignature: p.ThoughtSignature,
			})
			continue
		}
		if p.Text != "" {
			textBuf.WriteString(p.Text)
		}
		if p.ThoughtSignature != "" && len(reasoningBlocks) == 0 {
			reasoningBlocks = append(reasoningBlocks, TextReasoningBlock{Signature: p.ThoughtSignature})
		}
	}
	if len(toolCalls) > 0 && finish == runtimev1.FinishReason_FINISH_REASON_STOP {
		finish = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return nil, err
	}
	if len(toolCalls) == 0 && req.StructuredOutput != nil {
		if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, textBuf.String()); err != nil {
			return nil, err
		}
	}
	usage, err := decodeGeminiTextUsage(d.ID(), chunk.UsageMetadata)
	if err != nil {
		return nil, err
	}
	return &TextResponse{
		Text:               textBuf.String(),
		ReasoningText:      reasoningBuf.String(),
		ReasoningBlocks:    reasoningBlocks,
		ToolCalls:          toolCalls,
		FinishReason:       finish,
		Usage:              usage,
		ProviderResponseID: strings.TrimSpace(chunk.ResponseID),
	}, nil
}

func (d *GeminiGenerateContentDialect) decodeSSEStream(
	ctx context.Context,
	resp *http.Response,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
	emit TextStreamEmitter,
) error {
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64<<10), maxDialectSSEScanBytes)

	var (
		responseID  string
		finish      = runtimev1.FinishReason_FINISH_REASON_STOP
		usage       *runtimev1.UsageStats
		textAccum   strings.Builder
		toolCalls   []TextToolCall
		toolCallIdx int
	)

	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") || !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var chunk geminiGenerateWireChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			return dialectWireDecodeError(d.ID(), "stream", "Gemini SSE chunk is not valid JSON", err)
		}
		if chunk.ResponseID != "" {
			responseID = strings.TrimSpace(chunk.ResponseID)
		}
		if chunk.PromptFeedback != nil && chunk.PromptFeedback.BlockReason != "" && chunk.PromptFeedback.BlockReason != "BLOCK_REASON_UNSPECIFIED" {
			return dialectContentBlockedError(d.ID(), chunk.PromptFeedback.BlockReason, "Gemini blocked stream prompt: "+chunk.PromptFeedback.BlockReason)
		}
		if chunk.UsageMetadata != nil {
			u, err := decodeGeminiTextUsage(d.ID(), chunk.UsageMetadata)
			if err != nil {
				return err
			}
			usage = u
		}
		if len(chunk.Candidates) == 0 {
			continue
		}
		cand := chunk.Candidates[0]
		if cand.FinishReason != "" {
			fr, blocked := mapGeminiTextFinishReason(cand.FinishReason)
			if blocked {
				return dialectContentBlockedError(d.ID(), cand.FinishReason, "Gemini blocked stream candidate: "+cand.FinishReason)
			}
			finish = fr
		}
		for _, p := range cand.Content.Parts {
			if p.Thought {
				delta := TextStreamDelta{
					ReasoningDelta:          p.Text,
					ReasoningSignatureDelta: p.ThoughtSignature,
					ThoughtSignature:        p.ThoughtSignature,
					ProviderResponseID:      responseID,
				}
				if delta.ReasoningDelta != "" || delta.ReasoningSignatureDelta != "" {
					if err := emit.Emit(delta); err != nil {
						return err
					}
				}
				continue
			}
			if p.FunctionCall != nil {
				name := strings.TrimSpace(p.FunctionCall.Name)
				id := strings.TrimSpace(p.FunctionCall.ID)
				if id == "" {
					id = fmt.Sprintf("call_%d", toolCallIdx)
				}
				args := "{}"
				if trimmed := bytes.TrimSpace(p.FunctionCall.Args); len(trimmed) > 0 {
					args = string(trimmed)
				}
				if err := validateStrictToolCallArguments(d.ID(), name, args, declaredTools); err != nil {
					return err
				}
				if err := emit.Emit(TextStreamDelta{
					ToolCallIndex:          toolCallIdx,
					ToolCallID:             id,
					ToolCallName:           name,
					ToolCallArgumentsDelta: args,
					ThoughtSignature:       p.ThoughtSignature,
					ProviderResponseID:     responseID,
				}); err != nil {
					return err
				}
				toolCalls = append(toolCalls, TextToolCall{
					ID:               id,
					Name:             name,
					ArgumentsJSON:    args,
					ThoughtSignature: p.ThoughtSignature,
				})
				toolCallIdx++
				continue
			}
			if p.Text != "" || p.ThoughtSignature != "" {
				textAccum.WriteString(p.Text)
				if err := emit.Emit(TextStreamDelta{
					TextDelta:          p.Text,
					ThoughtSignature:   p.ThoughtSignature,
					ProviderResponseID: responseID,
				}); err != nil {
					return err
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return dialectTransportError(ctx, d.ID(), err)
	}
	if len(toolCalls) > 0 && finish == runtimev1.FinishReason_FINISH_REASON_STOP {
		finish = runtimev1.FinishReason_FINISH_REASON_TOOL_CALL
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return err
	}
	if len(toolCalls) == 0 && req.StructuredOutput != nil {
		if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, textAccum.String()); err != nil {
			return err
		}
	}
	return emit.Emit(TextStreamDelta{
		FinishReason:       finish,
		Usage:              usage,
		ProviderResponseID: responseID,
	})
}

func mapGeminiTextFinishReason(reason string) (runtimev1.FinishReason, bool) {
	switch strings.TrimSpace(reason) {
	case "", "STOP":
		return runtimev1.FinishReason_FINISH_REASON_STOP, false
	case "MAX_TOKENS":
		return runtimev1.FinishReason_FINISH_REASON_LENGTH, false
	case "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "MODEL_ARMOR":
		return runtimev1.FinishReason_FINISH_REASON_CONTENT_FILTER, true
	default:
		return runtimev1.FinishReason_FINISH_REASON_STOP, false
	}
}

func decodeGeminiTextUsage(dialectID string, u *struct {
	PromptTokenCount     *int64 `json:"promptTokenCount"`
	CandidatesTokenCount *int64 `json:"candidatesTokenCount"`
	ThoughtsTokenCount   *int64 `json:"thoughtsTokenCount"`
	TotalTokenCount      *int64 `json:"totalTokenCount"`
}) (*runtimev1.UsageStats, error) {
	if u == nil {
		return nil, nil
	}
	for _, ptr := range []*int64{u.PromptTokenCount, u.CandidatesTokenCount, u.ThoughtsTokenCount, u.TotalTokenCount} {
		if ptr != nil && *ptr < 0 {
			return nil, dialectWireDecodeError(dialectID, "usageMetadata", "negative token count", nil)
		}
	}
	var inTok, outTok int64
	if u.PromptTokenCount != nil {
		inTok = *u.PromptTokenCount
	}
	if u.CandidatesTokenCount != nil {
		outTok = *u.CandidatesTokenCount
		if u.ThoughtsTokenCount != nil {
			outTok += *u.ThoughtsTokenCount
		}
	} else if u.TotalTokenCount != nil && u.PromptTokenCount != nil && *u.TotalTokenCount >= *u.PromptTokenCount {
		outTok = *u.TotalTokenCount - *u.PromptTokenCount
	}
	if u.PromptTokenCount == nil && u.CandidatesTokenCount == nil && u.TotalTokenCount == nil {
		return nil, nil
	}
	return &runtimev1.UsageStats{InputTokens: inTok, OutputTokens: outTok}, nil
}

// ---------------------------------------------------------------------------
// GeminiInteractionsDialect ("gemini.interactions")
// ---------------------------------------------------------------------------

// GeminiInteractionsDialect implements TextDialect for the canonical D-02 wire
// dialect "gemini.interactions" (/v1beta/interactions) with zero single-model
// locks (replaces the retired gemini-4-argon single-model lock).
type GeminiInteractionsDialect struct{}

// NewGeminiInteractionsDialect constructs a GeminiInteractionsDialect.
func NewGeminiInteractionsDialect() *GeminiInteractionsDialect {
	return &GeminiInteractionsDialect{}
}

func (d *GeminiInteractionsDialect) ID() string         { return DialectGeminiInteractions }
func (d *GeminiInteractionsDialect) Capability() string { return aicapabilities.TextGenerate }

func (d *GeminiInteractionsDialect) Surface(quirks *DialectQuirks) WireSurface {
	allowHTTPS := dialectQuirkFlag(quirks, QuirkFlagAllowRemoteHTTPS)
	mediaKinds := []mediacustody.MediaKind{
		mediacustody.MediaKindImage,
		mediacustody.MediaKindAudio,
		mediacustody.MediaKindVideo,
	}
	acceptedMIMEs := []string{
		"image/png", "image/jpeg", "image/webp", "image/gif",
		"audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3",
		"video/mp4",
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
				MaxBytes:         maxGeminiTextMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: allowHTTPS,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       mediaKinds,
				MaxItems:         -1,
				MaxBytes:         maxGeminiTextMediaBytes,
				AcceptedMIMEs:    acceptedMIMEs,
				AllowRemoteHTTPS: allowHTTPS,
			},
		},
		SupportedFields: map[string]bool{
			"system_prompt":        true,
			"messages":             true,
			"max_tokens":           true,
			"stop":                 true,
			"tools":                true,
			"tool_choice":          true,
			"structured_output":    true,
			"reasoning":            true,
			"previous_response_id": true,
		},
		SupportsStreaming:         true,
		SupportsTools:             true,
		SupportsToolChoice:        true,
		SupportsParallelToolCalls: true,
		SupportsStructuredOutput:  true,
		SupportsJSONSchema:        true,
		Reasoning:                 geminiReasoningControls(false),
		SupportsThoughtSignature:  true,
		AllowRemoteHTTPS:          allowMap,
	}
}

func (d *GeminiInteractionsDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GeminiInteractionsDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiInteractions, status, body, hdr)
}

func resolveGeminiResourceURL(dialectID string, target DialectTarget, suffix string) (string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	base = resolveGeminiNativeBaseURL(base)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "Gemini endpoint is required", ErrInvalidDialectTarget)
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Host == "" {
		return "", dialectConfigError(dialectID, "endpoint", "invalid Gemini endpoint URL", err)
	}
	if strings.TrimRight(parsed.Path, "/") == "" {
		parsed.Path = "/v1beta"
		parsed.RawPath = ""
		base = parsed.String()
	}
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		suffix = strings.TrimSpace(target.Quirks.PathOverride)
	}
	return JoinURL(base, suffix), nil
}

func (d *GeminiInteractionsDialect) GenerateSync(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
) (*TextResponse, error) {
	payload, declaredTools, err := d.buildPayload(ctx, target, req, media, false)
	if err != nil {
		return nil, err
	}
	targetURL, err := resolveGeminiResourceURL(d.ID(), target, "/interactions")
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "application/json", "x-goog-api-key", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectTextRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading Gemini interactions response", err)
	}
	out, err := d.decodeSyncResponse(rawResp, req, declaredTools)
	if err != nil {
		return nil, err
	}
	out.TraceID = dialectTraceID(resp.Header)
	return out, nil
}

func (d *GeminiInteractionsDialect) GenerateStream(
	ctx context.Context,
	target DialectTarget,
	req *TextRequest,
	media mediacustody.ResolvedMedia,
	emit TextStreamEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emitter", "text stream emitter is required", nil)
	}
	payload, declaredTools, err := d.buildPayload(ctx, target, req, media, true)
	if err != nil {
		return err
	}
	targetURL, err := resolveGeminiResourceURL(d.ID(), target, "/interactions")
	if err != nil {
		return err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "text/event-stream", "x-goog-api-key", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	return d.decodeSSEStream(ctx, resp, req, declaredTools, emit)
}

func (d *GeminiInteractionsDialect) buildPayload(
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
	if req.Temperature != nil || req.TopP != nil || req.Seed != nil {
		field := "temperature"
		if req.Temperature == nil && req.TopP != nil {
			field = "top_p"
		} else if req.Temperature == nil && req.TopP == nil {
			field = "seed"
		}
		return nil, nil, dialectSurfaceError(d.ID(), field, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("gemini.interactions does not support %s", field))
	}

	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, nil, err
	}

	system := req.SystemPrompt
	inputItems := make([]any, 0, len(req.Messages))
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
					if system != "" {
						system += "\n\n"
					}
					system += p.Text
				}
			}
		case TextMessageRoleTool:
			for _, p := range msg.Parts {
				if p.Kind != TextContentPartKindToolResult || p.ToolResult == nil {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d]", msgIdx), "tool message must contain only tool_result parts", nil)
				}
				resultVal := p.ToolResult.Content
				if !json.Valid([]byte(resultVal)) {
					if quoted, err := json.Marshal(resultVal); err == nil {
						resultVal = string(quoted)
					}
				}
				inputItems = append(inputItems, map[string]any{
					"type":     "function_result",
					"call_id":  strings.TrimSpace(p.ToolResult.ToolCallID),
					"name":     strings.TrimSpace(p.ToolResult.Name),
					"result":   resultVal,
					"is_error": p.ToolResult.IsError,
				})
			}
		case TextMessageRoleAssistant:
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					inputItems = append(inputItems, map[string]any{
						"type":    "model_output",
						"content": []map[string]any{{"type": "text", "text": p.Text}},
					})
				case TextContentPartKindReasoning:
					if p.Reasoning == nil {
						continue
					}
					if len(bytes.TrimSpace(p.Reasoning.RawJSON)) > 0 {
						var rawObj map[string]any
						if err := json.Unmarshal(p.Reasoning.RawJSON, &rawObj); err == nil && rawObj != nil {
							inputItems = append(inputItems, rawObj)
							continue
						}
					}
					if p.Reasoning.Signature == "" && len(p.Reasoning.SummaryParts) == 0 {
						continue
					}
					th := map[string]any{"type": "thought", "signature": p.Reasoning.Signature}
					if len(p.Reasoning.SummaryParts) > 0 {
						summaries := make([]map[string]any, 0, len(p.Reasoning.SummaryParts))
						for _, sp := range p.Reasoning.SummaryParts {
							summaries = append(summaries, map[string]any{"type": "text", "text": sp})
						}
						th["summary"] = summaries
					} else if p.Reasoning.Text != "" {
						th["summary"] = []map[string]any{{"type": "text", "text": p.Reasoning.Text}}
					}
					inputItems = append(inputItems, th)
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
						return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].tool_calls", msgIdx), "replayed tool call arguments must be JSON object", err)
					}
					inputItems = append(inputItems, map[string]any{
						"type":      "function_call",
						"id":        p.ToolCall.ID,
						"name":      p.ToolCall.Name,
						"arguments": argsObj,
					})
				default:
					return nil, nil, dialectSurfaceError(d.ID(), fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("assistant message does not support part kind %q", p.Kind))
				}
			}
		case TextMessageRoleUser:
			content := make([]map[string]any, 0, len(msg.Parts))
			for _, p := range msg.Parts {
				switch p.Kind {
				case TextContentPartKindText:
					content = append(content, map[string]any{"type": "text", "text": p.Text})
				case TextContentPartKindMediaRef:
					item, ok := findResolvedMediaInput(media, p.MediaRole, p.MediaOrdinal)
					if !ok {
						return nil, nil, dialectInputError(d.ID(), string(p.MediaRole), "referenced media not found", nil)
					}
					mKind := "image"
					switch item.MediaKind {
					case mediacustody.MediaKindAudio:
						mKind = "audio"
					case mediacustody.MediaKindVideo:
						mKind = "video"
					}
					if item.SourceKind == mediacustody.SourceKindHTTPSURL {
						content = append(content, map[string]any{"type": mKind, "uri": item.RemoteURL})
					} else {
						raw, err := media.Bytes(ctx, item)
						if err != nil {
							return nil, nil, dialectInputError(d.ID(), string(item.Role), "read managed media input", err)
						}
						content = append(content, map[string]any{
							"type":      mKind,
							"mime_type": FirstNonEmpty(strings.TrimSpace(item.MIMEType), "image/png"),
							"data":      base64.StdEncoding.EncodeToString(raw),
						})
					}
				default:
					return nil, nil, dialectSurfaceError(d.ID(), fmt.Sprintf("messages[%d].parts", msgIdx), runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("user message does not support part kind %q", p.Kind))
				}
			}
			inputItems = append(inputItems, map[string]any{"type": "user_input", "content": content})
		default:
			return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("messages[%d].role", msgIdx), fmt.Sprintf("unsupported role %q", msg.Role), nil)
		}
	}
	if len(inputItems) == 0 {
		return nil, nil, dialectInputError(d.ID(), "messages", "at least one input message is required", nil)
	}

	genCfg := map[string]any{"thinking_summaries": "none"}
	if req.MaxTokens != nil {
		if *req.MaxTokens <= 0 {
			return nil, nil, dialectInputError(d.ID(), "max_tokens", "max_tokens must be positive", nil)
		}
		genCfg["max_output_tokens"] = *req.MaxTokens
	}
	if len(req.Stop) > 0 {
		genCfg["stop_sequences"] = append([]string(nil), req.Stop...)
	}
	if req.Reasoning != nil {
		if req.Reasoning.Mode == "off" || req.Reasoning.BudgetTokens != nil {
			return nil, nil, dialectSurfaceError(d.ID(), "reasoning", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "Gemini Interactions cannot disable thinking or set an exact token budget")
		}
		if req.Reasoning.IncludeSummary {
			genCfg["thinking_summaries"] = "auto"
		}
		if effort := strings.ToLower(strings.TrimSpace(req.Reasoning.Effort)); effort != "" {
			genCfg["thinking_level"] = effort
		}
	}

	body := map[string]any{
		"model":             wireModelID(target),
		"input":             inputItems,
		"store":             false,
		"background":        false,
		"stream":            stream,
		"generation_config": genCfg,
		"response_format":   map[string]any{"type": "text", "mime_type": "text/plain"},
	}
	if strings.TrimSpace(system) != "" {
		body["system_instruction"] = system
	}
	if prev := strings.TrimSpace(req.PreviousResponseID); prev != "" {
		body["previous_interaction_id"] = prev
	}

	declaredTools := make(map[string]TextToolDefinition, len(req.Tools))
	if len(req.Tools) > 0 {
		tools := make([]map[string]any, 0, len(req.Tools))
		for idx, tool := range req.Tools {
			name := strings.TrimSpace(tool.Name)
			if name == "" {
				return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].name", idx), "tool name is required", nil)
			}
			declaredTools[name] = tool
			entry := map[string]any{"type": "function", "name": name}
			if desc := strings.TrimSpace(tool.Description); desc != "" {
				entry["description"] = desc
			}
			if len(bytes.TrimSpace(tool.ParametersJSONSchema)) > 0 {
				schemaObj, err := parseSchemaObject(tool.ParametersJSONSchema)
				if err != nil {
					return nil, nil, dialectInputError(d.ID(), fmt.Sprintf("tools[%d].parameters", idx), "tool parameters schema invalid", err)
				}
				entry["parameters"] = schemaObj
			}
			tools = append(tools, entry)
		}
		body["tools"] = tools
	}
	if req.ToolChoice != nil {
		switch strings.ToLower(strings.TrimSpace(req.ToolChoice.Mode)) {
		case "", "auto":
			if len(declaredTools) > 0 {
				genCfg["tool_choice"] = "auto"
			}
		case "none":
			genCfg["tool_choice"] = "none"
		case "required":
			genCfg["tool_choice"] = "any"
		case "tool":
			genCfg["tool_choice"] = map[string]any{
				"allowed_tools": map[string]any{"mode": "any", "tools": []string{strings.TrimSpace(req.ToolChoice.ToolName)}},
			}
		default:
			return nil, nil, dialectSurfaceError(d.ID(), "tool_choice.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported tool_choice mode %q", req.ToolChoice.Mode))
		}
	}
	if req.StructuredOutput != nil {
		switch strings.ToLower(strings.TrimSpace(req.StructuredOutput.Mode)) {
		case "", "text":
		case "json_object":
			body["response_format"] = map[string]any{"type": "text", "mime_type": "application/json"}
		case "json_schema":
			schemaObj, err := parseSchemaObject(req.StructuredOutput.JSONSchema)
			if err != nil {
				return nil, nil, dialectInputError(d.ID(), "structured_output.json_schema", "structured_output json_schema must be JSON object", err)
			}
			if _, err := textbehavior.CompileJSONSchema(schemaObj); err != nil {
				return nil, nil, dialectInputError(d.ID(), "structured_output.json_schema", "structured_output JSON Schema failed compilation", err)
			}
			body["response_format"] = map[string]any{"type": "text", "mime_type": "application/json", "schema": schemaObj}
		default:
			return nil, nil, dialectSurfaceError(d.ID(), "structured_output.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported structured_output mode %q", req.StructuredOutput.Mode))
		}
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return nil, nil, dialectInputError(d.ID(), "request", "marshal gemini.interactions request", err)
	}
	return raw, declaredTools, nil
}

type geminiInteractionWireStep struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
	Signature string          `json:"signature"`
	Content   []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
	Summary []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"summary"`
}

type geminiInteractionWireUsage struct {
	Input *int64 `json:"total_input_tokens"`
	Total *int64 `json:"total_tokens"`
}

func (d *GeminiInteractionsDialect) decodeSyncResponse(
	rawResp []byte,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
) (*TextResponse, error) {
	var env struct {
		ID     string                      `json:"id"`
		Object string                      `json:"object"`
		Status string                      `json:"status"`
		Steps  []geminiInteractionWireStep `json:"steps"`
		Usage  *geminiInteractionWireUsage `json:"usage"`
	}
	if err := json.Unmarshal(rawResp, &env); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "Gemini interactions response is not valid JSON", err)
	}
	if env.Object != "" && env.Object != "interaction" {
		return nil, dialectWireDecodeError(d.ID(), "object", fmt.Sprintf("unexpected interaction object %q", env.Object), nil)
	}

	var textBuf, reasoningBuf strings.Builder
	var reasoningBlocks []TextReasoningBlock
	var toolCalls []TextToolCall
	var orderedParts []TextContentPart

	for _, step := range env.Steps {
		switch step.Type {
		case "model_output":
			var stepText strings.Builder
			for _, c := range step.Content {
				if c.Type == "text" {
					stepText.WriteString(c.Text)
					textBuf.WriteString(c.Text)
				}
			}
			if stepText.Len() > 0 {
				orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindText, Text: stepText.String()})
			}
		case "thought":
			var sum strings.Builder
			var summaryParts []string
			for _, s := range step.Summary {
				if s.Text != "" {
					sum.WriteString(s.Text)
					summaryParts = append(summaryParts, s.Text)
				}
			}
			if sum.Len() > 0 {
				reasoningBuf.WriteString(sum.String())
			}
			rb := TextReasoningBlock{
				Text:         sum.String(),
				SummaryParts: summaryParts,
				Signature:    step.Signature,
			}
			reasoningBlocks = append(reasoningBlocks, rb)
			orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindReasoning, Reasoning: &rb})
		case "function_call":
			args := "{}"
			if trimmed := bytes.TrimSpace(step.Arguments); len(trimmed) > 0 {
				args = string(trimmed)
			}
			if err := validateStrictToolCallArguments(d.ID(), step.Name, args, declaredTools); err != nil {
				return nil, err
			}
			tc := TextToolCall{
				ID:            strings.TrimSpace(step.ID),
				Name:          strings.TrimSpace(step.Name),
				ArgumentsJSON: args,
			}
			toolCalls = append(toolCalls, tc)
			orderedParts = append(orderedParts, TextContentPart{Kind: TextContentPartKindToolCall, ToolCall: &tc})
		}
	}

	finish, err := mapGeminiInteractionStatus(d.ID(), env.Status, len(toolCalls) > 0)
	if err != nil {
		return nil, err
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return nil, err
	}
	if len(toolCalls) == 0 && req.StructuredOutput != nil {
		if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, textBuf.String()); err != nil {
			return nil, err
		}
	}
	usage, err := decodeGeminiInteractionUsage(d.ID(), env.Usage)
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
		ProviderResponseID: strings.TrimSpace(env.ID),
	}, nil
}

func (d *GeminiInteractionsDialect) decodeSSEStream(
	ctx context.Context,
	resp *http.Response,
	req *TextRequest,
	declaredTools map[string]TextToolDefinition,
	emit TextStreamEmitter,
) error {
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64<<10), maxDialectSSEScanBytes)

	var (
		interactionID        string
		status               string
		usage                *runtimev1.UsageStats
		textAccum            strings.Builder
		toolCalls            []TextToolCall
		activeKind           string
		activeCallID         string
		activeCallName       string
		activeCallIdx        int
		activeArgs           strings.Builder
		activeThoughtSig     string
		activeThoughtSummary []string
		nextCallIdx          int
	)

	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") || !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var ev struct {
			EventType   string                     `json:"event_type"`
			Step        *geminiInteractionWireStep `json:"step"`
			Interaction struct {
				ID     string                      `json:"id"`
				Status string                      `json:"status"`
				Usage  *geminiInteractionWireUsage `json:"usage"`
			} `json:"interaction"`
			Usage *geminiInteractionWireUsage `json:"usage"`
			Delta struct {
				Type      string  `json:"type"`
				Text      *string `json:"text"`
				Arguments *string `json:"arguments"`
				Signature *string `json:"signature"`
				Content   *struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"delta"`
		}
		if err := json.Unmarshal([]byte(data), &ev); err != nil {
			return dialectWireDecodeError(d.ID(), "stream", "Gemini interactions SSE event is not valid JSON", err)
		}
		switch ev.EventType {
		case "interaction.created":
			interactionID = strings.TrimSpace(ev.Interaction.ID)
		case "step.start":
			if ev.Step != nil {
				activeKind = ev.Step.Type
				if activeKind == "thought" {
					activeThoughtSig = ev.Step.Signature
					activeThoughtSummary = nil
				}
				if activeKind == "function_call" {
					activeCallID = strings.TrimSpace(ev.Step.ID)
					activeCallName = strings.TrimSpace(ev.Step.Name)
					activeCallIdx = nextCallIdx
					nextCallIdx++
					activeArgs.Reset()
					if trimmed := bytes.TrimSpace(ev.Step.Arguments); len(trimmed) > 0 && string(trimmed) != "{}" {
						activeArgs.Write(trimmed)
					}
					if err := emit.Emit(TextStreamDelta{
						ToolCallIndex:      activeCallIdx,
						ToolCallID:         activeCallID,
						ToolCallName:       activeCallName,
						ProviderResponseID: interactionID,
					}); err != nil {
						return err
					}
				}
			}
		case "step.delta":
			switch ev.Delta.Type {
			case "text":
				if ev.Delta.Text != nil && *ev.Delta.Text != "" {
					textAccum.WriteString(*ev.Delta.Text)
					if err := emit.Emit(TextStreamDelta{TextDelta: *ev.Delta.Text, ProviderResponseID: interactionID}); err != nil {
						return err
					}
				}
			case "arguments_delta":
				if ev.Delta.Arguments != nil && *ev.Delta.Arguments != "" {
					activeArgs.WriteString(*ev.Delta.Arguments)
					if err := emit.Emit(TextStreamDelta{
						ToolCallIndex:          activeCallIdx,
						ToolCallID:             activeCallID,
						ToolCallName:           activeCallName,
						ToolCallArgumentsDelta: *ev.Delta.Arguments,
						ProviderResponseID:     interactionID,
					}); err != nil {
						return err
					}
				}
			case "thought_signature":
				if ev.Delta.Signature != nil && *ev.Delta.Signature != "" {
					activeThoughtSig += *ev.Delta.Signature
					if err := emit.Emit(TextStreamDelta{ReasoningSignatureDelta: *ev.Delta.Signature, ThoughtSignature: *ev.Delta.Signature, ProviderResponseID: interactionID}); err != nil {
						return err
					}
				}
			case "thought_summary":
				if ev.Delta.Content != nil && ev.Delta.Content.Text != "" {
					activeThoughtSummary = append(activeThoughtSummary, ev.Delta.Content.Text)
					if err := emit.Emit(TextStreamDelta{ReasoningSummaryPart: ev.Delta.Content.Text, ProviderResponseID: interactionID}); err != nil {
						return err
					}
				}
			}
		case "step.stop":
			if activeKind == "thought" && (activeThoughtSig != "" || len(activeThoughtSummary) > 0) {
				rb := &TextReasoningBlock{
					Text:         strings.Join(activeThoughtSummary, ""),
					SummaryParts: append([]string(nil), activeThoughtSummary...),
					Signature:    activeThoughtSig,
				}
				if err := emit.Emit(TextStreamDelta{
					ReasoningBlock:     rb,
					ProviderResponseID: interactionID,
				}); err != nil {
					return err
				}
				activeThoughtSig = ""
				activeThoughtSummary = nil
			}
			if activeKind == "function_call" {
				args := strings.TrimSpace(activeArgs.String())
				if args == "" {
					args = "{}"
				}
				if err := validateStrictToolCallArguments(d.ID(), activeCallName, args, declaredTools); err != nil {
					return err
				}
				toolCalls = append(toolCalls, TextToolCall{
					ID:            activeCallID,
					Name:          activeCallName,
					ArgumentsJSON: args,
				})
			}
			activeKind = ""
			if ev.Usage != nil {
				u, err := decodeGeminiInteractionUsage(d.ID(), ev.Usage)
				if err != nil {
					return err
				}
				usage = u
			}
		case "interaction.completed":
			status = ev.Interaction.Status
			if ev.Interaction.Usage != nil {
				u, err := decodeGeminiInteractionUsage(d.ID(), ev.Interaction.Usage)
				if err != nil {
					return err
				}
				usage = u
			}
		case "error":
			return NormalizeDialectHTTPError(d.ID(), http.StatusBadGateway, []byte(data), nil)
		}
	}
	if err := scanner.Err(); err != nil {
		return dialectTransportError(ctx, d.ID(), err)
	}
	finish, err := mapGeminiInteractionStatus(d.ID(), status, len(toolCalls) > 0)
	if err != nil {
		return err
	}
	if err := validateReturnedToolChoice(d.ID(), req.ToolChoice, toolCalls); err != nil {
		return err
	}
	if len(toolCalls) == 0 && req.StructuredOutput != nil {
		if err := validateStrictStructuredOutput(d.ID(), req.StructuredOutput, textAccum.String()); err != nil {
			return err
		}
	}
	return emit.Emit(TextStreamDelta{
		FinishReason:       finish,
		Usage:              usage,
		ProviderResponseID: interactionID,
	})
}

func mapGeminiInteractionStatus(dialectID, status string, hasToolCalls bool) (runtimev1.FinishReason, error) {
	switch strings.TrimSpace(status) {
	case "", "completed":
		if hasToolCalls {
			return runtimev1.FinishReason_FINISH_REASON_TOOL_CALL, nil
		}
		return runtimev1.FinishReason_FINISH_REASON_STOP, nil
	case "requires_action":
		if !hasToolCalls {
			return runtimev1.FinishReason_FINISH_REASON_ERROR, dialectWireDecodeError(dialectID, "status", "interaction requires_action without function calls", nil)
		}
		return runtimev1.FinishReason_FINISH_REASON_TOOL_CALL, nil
	case "incomplete", "requires_continuation":
		return runtimev1.FinishReason_FINISH_REASON_LENGTH, nil
	default:
		return runtimev1.FinishReason_FINISH_REASON_ERROR, dialectWireDecodeError(dialectID, "status", fmt.Sprintf("unexpected interaction status %q", status), nil)
	}
}

func decodeGeminiInteractionUsage(dialectID string, u *geminiInteractionWireUsage) (*runtimev1.UsageStats, error) {
	if u == nil {
		return nil, nil
	}
	if (u.Input != nil && *u.Input < 0) || (u.Total != nil && *u.Total < 0) {
		return nil, dialectWireDecodeError(dialectID, "usage", "negative token count", nil)
	}
	if u.Input == nil || u.Total == nil {
		return nil, nil
	}
	if *u.Total < *u.Input {
		return nil, dialectWireDecodeError(dialectID, "usage", "total_tokens < total_input_tokens", nil)
	}
	return &runtimev1.UsageStats{
		InputTokens:  *u.Input,
		OutputTokens: *u.Total - *u.Input,
	}, nil
}
