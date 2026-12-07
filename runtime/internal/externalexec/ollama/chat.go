package ollama

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	jsonschema "github.com/santhosh-tekuri/jsonschema/v6"
	"google.golang.org/grpc/codes"
)

const (
	initialStreamBufferBytes = 64 * 1024
	maxStreamFrameBytes      = 16 * 1024 * 1024
)

type ollamaTool struct {
	Type     string             `json:"type"`
	Function ollamaToolFunction `json:"function"`
}

type ollamaToolFunction struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Parameters  json.RawMessage `json:"parameters,omitempty"`
}

type ollamaWireToolCall struct {
	ID       string                 `json:"id,omitempty"`
	Type     string                 `json:"type,omitempty"`
	Function ollamaWireToolCallFunc `json:"function"`
}

type ollamaWireToolCallFunc struct {
	Index     *int            `json:"index,omitempty"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
}

type ollamaChatMessage struct {
	Role       string               `json:"role"`
	Content    string               `json:"content"`
	Thinking   string               `json:"thinking,omitempty"`
	Images     []string             `json:"images,omitempty"`
	ToolCalls  []ollamaWireToolCall `json:"tool_calls,omitempty"`
	ToolCallID string               `json:"tool_call_id,omitempty"`
	ToolName   string               `json:"tool_name,omitempty"`
}

type ollamaChatRequest struct {
	Model    string              `json:"model"`
	Messages []ollamaChatMessage `json:"messages"`
	Tools    []ollamaTool        `json:"tools,omitempty"`
	Stream   bool                `json:"stream"`
	Think    any                 `json:"think,omitempty"`
	Format   any                 `json:"format,omitempty"`
	Options  map[string]any      `json:"options,omitempty"`
}

type preparedChatRequest struct {
	wire               ollamaChatRequest
	turnIndex          int
	priorToolCallIDs   map[string]struct{}
	declaredToolNames  map[string]struct{}
	toolsActive        bool
	exposeReasoning    bool
	responseFormatKind string // "", "json_object", "json_schema"
	compiledSchema     *jsonschema.Schema
}

type ollamaChatResponse struct {
	Model           string             `json:"model"`
	Digest          string             `json:"digest"`
	CreatedAt       string             `json:"created_at"`
	Message         *ollamaChatMessage `json:"message"`
	Done            bool               `json:"done"`
	DoneReason      string             `json:"done_reason"`
	TotalDuration   *int64             `json:"total_duration"`
	PromptEvalCount *int64             `json:"prompt_eval_count"`
	EvalCount       *int64             `json:"eval_count"`
	Error           string             `json:"error"`
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-ollama-execution
// ExecuteTextSync executes one synchronous text generation turn via POST /api/chat
// with stream=false, supporting tools/tool_calls (with per-turn synthesized
// call_<turn>_<index> IDs when omitted), role="tool" replay, think control &
// hidden/visible reasoning, base64 images, and strict terminal JSON/Schema
// validation on format.
func (a *Adapter) ExecuteTextSync(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.TextCapture,
) (externalexec.TextOutcome, error) {
	if err := validateEndpointMeta(ep); err != nil {
		return externalexec.TextOutcome{}, err
	}
	prep, err := buildChatRequest(cap, false)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	payload, err := json.Marshal(prep.wire)
	if err != nil {
		return externalexec.TextOutcome{}, invalidInputError("failed to encode ollama chat request")
	}

	reqCtx, cancel := withDefaultTimeout(ctx, a.requestTimeout)
	defer cancel()

	client, err := a.newPinnedClient(reqCtx, ep, a.requestTimeout)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}

	statusCode, body, err := a.doRequest(reqCtx, client, ep, http.MethodPost, "/api/chat", payload, "application/json", maxChatResponseBytes)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	if statusCode != http.StatusOK {
		return externalexec.TextOutcome{}, mapHTTPError("execute_text_sync.chat", statusCode, body, ep)
	}

	var parsed ollamaChatResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return externalexec.TextOutcome{}, invalidOutputError("execute_text_sync.decode", "ollama chat response is malformed JSON", err)
	}
	if strings.TrimSpace(parsed.Error) != "" {
		return externalexec.TextOutcome{}, mapOllamaErrorMessage("execute_text_sync.error", http.StatusOK, parsed.Error, ep)
	}
	if !parsed.Done {
		return externalexec.TextOutcome{}, invalidOutputError("execute_text_sync.incomplete", "ollama sync chat response missing done=true", nil)
	}
	if parsed.Message == nil {
		return externalexec.TextOutcome{}, invalidOutputError("execute_text_sync.message", "ollama chat response missing assistant message", nil)
	}

	usedIDs := cloneStringSet(prep.priorToolCallIDs)
	turnSeenUpstreamIDs := make(map[string]struct{})
	nextToolIdx := 0
	toolCalls, err := decodeWireToolCalls(parsed.Message.ToolCalls, prep, &nextToolIdx, usedIDs, turnSeenUpstreamIDs)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}

	finishReason, rawDoneReason, err := mapDoneReason(parsed.DoneReason, false)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	finishReason, err = reconcileToolCallFinishReason(finishReason, len(toolCalls))
	if err != nil {
		return externalexec.TextOutcome{}, err
	}

	if len(toolCalls) == 0 {
		if err := validateStructuredOutput(prep, parsed.Message.Content); err != nil {
			return externalexec.TextOutcome{}, err
		}
	}
	usage, err := buildChatUsageStats(parsed.PromptEvalCount, parsed.EvalCount, parsed.TotalDuration)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}

	modelResolved := strings.TrimSpace(parsed.Model)
	if modelResolved == "" {
		modelResolved = prep.wire.Model
	}
	modelDigest := strings.TrimSpace(parsed.Digest)
	if modelDigest == "" {
		modelDigest = strings.TrimSpace(cap.ModelDigest)
	}

	reasoningText := ""
	if prep.exposeReasoning {
		reasoningText = parsed.Message.Thinking
	}

	return externalexec.TextOutcome{
		Text:          parsed.Message.Content,
		ReasoningText: reasoningText,
		ToolCalls:     toolCalls,
		FinishReason:  finishReason,
		RawDoneReason: rawDoneReason,
		Usage:         usage,
		ModelResolved: modelResolved,
		ModelDigest:   modelDigest,
	}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-ollama-execution
// ExecuteTextStream executes streaming text generation via POST /api/chat with
// stream=true (NDJSON), emitting incremental text, reasoning (only when
// visible; never leaking raw thinking in hidden mode), and validated tool_calls
// as frames arrive, and enforcing strict terminal JSON/Schema verification on
// format after done=true. If the stream disconnects or hits EOF before
// receiving done=true, it returns AI_STREAM_BROKEN and never marks partial text
// complete.
func (a *Adapter) ExecuteTextStream(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.TextCapture,
	emit externalexec.TextDeltaFunc,
) (externalexec.TextOutcome, error) {
	if err := validateEndpointMeta(ep); err != nil {
		return externalexec.TextOutcome{}, err
	}
	prep, err := buildChatRequest(cap, true)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	payload, err := json.Marshal(prep.wire)
	if err != nil {
		return externalexec.TextOutcome{}, invalidInputError("failed to encode ollama streaming chat request")
	}

	streamCtx, cancel := withDefaultTimeout(ctx, a.streamTimeout)
	defer cancel()

	// Streaming requests use Timeout=0 on http.Client so long generations are
	// governed by streamCtx rather than prematurely truncated by a fixed client timeout.
	client, err := a.newPinnedClient(streamCtx, ep, 0)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}

	req, err := newHTTPRequest(streamCtx, ep, http.MethodPost, "/api/chat", payload, "application/x-ndjson, application/json")
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return externalexec.TextOutcome{}, mapTransportError(streamCtx, "execute_text_stream.chat", err, ep)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		errBody, readErr := readBoundedBody(resp.Body, maxErrorBodyBytes)
		if readErr != nil && !errors.Is(readErr, errBodyTooLarge) {
			return externalexec.TextOutcome{}, mapTransportError(streamCtx, "execute_text_stream.error_body", readErr, ep)
		}
		return externalexec.TextOutcome{}, mapHTTPError("execute_text_stream.chat", resp.StatusCode, errBody, ep)
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, initialStreamBufferBytes), maxStreamFrameBytes)

	var (
		fullText            strings.Builder
		fullReasoning       strings.Builder
		allToolCalls        []externalexec.TextToolCall
		usedIDs             = cloneStringSet(prep.priorToolCallIDs)
		turnSeenUpstreamIDs = make(map[string]struct{})
		nextToolIdx         = 0
		doneReceived        bool
		rawDoneReason       string
		usage               *runtimev1.UsageStats
		modelResolved       = prep.wire.Model
		modelDigest         = strings.TrimSpace(cap.ModelDigest)
	)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var frame ollamaChatResponse
		if unmarshalErr := json.Unmarshal([]byte(line), &frame); unmarshalErr != nil {
			return externalexec.TextOutcome{}, invalidOutputError("execute_text_stream.frame", "ollama stream frame is malformed JSON", unmarshalErr)
		}
		if strings.TrimSpace(frame.Error) != "" {
			return externalexec.TextOutcome{}, mapOllamaErrorMessage("execute_text_stream.error", http.StatusOK, frame.Error, ep)
		}
		if m := strings.TrimSpace(frame.Model); m != "" {
			modelResolved = m
		}
		if d := strings.TrimSpace(frame.Digest); d != "" {
			modelDigest = d
		}

		if frame.Message != nil {
			frameToolCalls, tcErr := decodeWireToolCalls(frame.Message.ToolCalls, prep, &nextToolIdx, usedIDs, turnSeenUpstreamIDs)
			if tcErr != nil {
				return externalexec.TextOutcome{}, tcErr
			}
			if len(frameToolCalls) > 0 {
				allToolCalls = append(allToolCalls, frameToolCalls...)
			}

			deltaText := frame.Message.Content
			deltaReasoning := frame.Message.Thinking
			emittedReasoning := ""
			privateActivity := false
			if deltaReasoning != "" {
				if prep.exposeReasoning {
					fullReasoning.WriteString(deltaReasoning)
					emittedReasoning = deltaReasoning
				} else {
					privateActivity = true
				}
			}

			if deltaText != "" || emittedReasoning != "" || len(frameToolCalls) > 0 || privateActivity {
				fullText.WriteString(deltaText)
				if emit != nil {
					if emitErr := emit(externalexec.TextDelta{
						Text:            deltaText,
						ReasoningText:   emittedReasoning,
						ToolCalls:       frameToolCalls,
						PrivateActivity: privateActivity,
					}); emitErr != nil {
						return externalexec.TextOutcome{}, emitErr
					}
				}
			}
		}

		if frame.Done {
			doneReceived = true
			rawDoneReason = frame.DoneReason
			var usageErr error
			usage, usageErr = buildChatUsageStats(frame.PromptEvalCount, frame.EvalCount, frame.TotalDuration)
			if usageErr != nil {
				return externalexec.TextOutcome{}, usageErr
			}
			// Drain bounded trailing bytes/newlines so HTTP/1.1 keep-alive connections return cleanly to the pool.
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			break
		}
	}

	if scanErr := scanner.Err(); scanErr != nil {
		if streamCtx.Err() != nil {
			return externalexec.TextOutcome{}, mapTransportError(streamCtx, "execute_text_stream.read", streamCtx.Err(), ep)
		}
		if errors.Is(scanErr, bufio.ErrTooLong) {
			return externalexec.TextOutcome{}, invalidOutputError("execute_text_stream.frame_size", "ollama stream frame exceeded maximum size limit", scanErr)
		}
		if errors.Is(scanErr, io.EOF) || errors.Is(scanErr, io.ErrUnexpectedEOF) {
			return externalexec.TextOutcome{}, streamBrokenError("ollama stream disconnected before terminal done frame", scanErr)
		}
		return externalexec.TextOutcome{}, streamBrokenError("ollama stream interrupted before completion", scanErr)
	}

	if !doneReceived {
		if streamCtx.Err() != nil {
			return externalexec.TextOutcome{}, mapTransportError(streamCtx, "execute_text_stream.eof", streamCtx.Err(), ep)
		}
		return externalexec.TextOutcome{}, streamBrokenError("ollama stream ended without terminal done frame", nil)
	}

	finishReason, normalizedDoneReason, err := mapDoneReason(rawDoneReason, true)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	finishReason, err = reconcileToolCallFinishReason(finishReason, len(allToolCalls))
	if err != nil {
		return externalexec.TextOutcome{}, err
	}

	finalText := fullText.String()
	if len(allToolCalls) == 0 {
		if err := validateStructuredOutput(prep, finalText); err != nil {
			return externalexec.TextOutcome{}, err
		}
	}

	return externalexec.TextOutcome{
		Text:          finalText,
		ReasoningText: fullReasoning.String(),
		ToolCalls:     allToolCalls,
		FinishReason:  finishReason,
		RawDoneReason: normalizedDoneReason,
		Usage:         usage,
		ModelResolved: modelResolved,
		ModelDigest:   modelDigest,
	}, nil
}

func buildChatRequest(cap *externalexec.TextCapture, stream bool) (*preparedChatRequest, error) {
	if cap == nil {
		return nil, invalidInputError("text capture is required")
	}
	modelName := strings.TrimSpace(cap.ModelName)
	if modelName == "" || strings.ContainsAny(modelName, "\r\n\t") {
		return nil, invalidInputError("valid ollama model_name is required")
	}
	if cap.TurnIndex != nil && *cap.TurnIndex < 0 {
		return nil, invalidInputError("turn_index must be non-negative")
	}

	// Validate tool_choice and tool definitions.
	toolsActive := len(cap.Tools) > 0
	if cap.ToolChoice != nil {
		mode := strings.ToLower(strings.TrimSpace(cap.ToolChoice.Mode))
		switch mode {
		case "", "auto":
		case "none":
			toolsActive = false
		case "required", "tool":
			return nil, dialectSurfaceError(ollamaChatWireDialect, "tool_choice", "ollama /api/chat does not support forced tool_choice mode")
		default:
			return nil, invalidInputError("unsupported tool_choice mode for ollama adapter")
		}
	}

	declaredToolNames := make(map[string]struct{}, len(cap.Tools))
	var wireTools []ollamaTool
	for _, tool := range cap.Tools {
		name := strings.TrimSpace(tool.Name)
		if !isValidToolName(name) {
			return nil, invalidInputError("ollama tool definition requires a valid non-empty function name")
		}
		if _, dup := declaredToolNames[name]; dup {
			return nil, invalidInputError("ollama tool definitions contain duplicate function name")
		}
		declaredToolNames[name] = struct{}{}

		paramsJSON, paramErr := normalizeToolParametersSchema(tool.ParametersJSONSchema)
		if paramErr != nil {
			return nil, invalidInputError("ollama tool parameters schema is invalid")
		}
		if toolsActive {
			wireTools = append(wireTools, ollamaTool{
				Type: "function",
				Function: ollamaToolFunction{
					Name:        name,
					Description: strings.TrimSpace(tool.Description),
					Parameters:  paramsJSON,
				},
			})
		}
	}

	// Validate reasoning/think control and presentation visibility.
	thinkValue, exposeReasoning, err := resolveOllamaThinkOptions(cap.Reasoning)
	if err != nil {
		return nil, err
	}

	messages := make([]ollamaChatMessage, 0, len(cap.Messages)+1)
	if strings.TrimSpace(cap.SystemPrompt) != "" {
		messages = append(messages, ollamaChatMessage{
			Role:    "system",
			Content: cap.SystemPrompt,
		})
	}

	assistantTurnCount := 0
	priorToolCallIDs := make(map[string]struct{})
	priorToolNameByID := make(map[string]string)

	for _, msg := range cap.Messages {
		role := strings.ToLower(strings.TrimSpace(msg.Role))
		switch role {
		case "system":
			if len(msg.Images) > 0 || len(msg.ToolCalls) > 0 || strings.TrimSpace(msg.ToolCallID) != "" || strings.TrimSpace(msg.ToolName) != "" {
				return nil, invalidInputError("ollama system message cannot carry images or tool fields")
			}
			messages = append(messages, ollamaChatMessage{
				Role:    role,
				Content: msg.Content,
			})

		case "user":
			if len(msg.ToolCalls) > 0 || strings.TrimSpace(msg.ToolCallID) != "" || strings.TrimSpace(msg.ToolName) != "" {
				return nil, invalidInputError("ollama user message cannot carry tool_calls or tool result fields")
			}
			encodedImages, imgErr := encodeBase64Images(msg.Images)
			if imgErr != nil {
				return nil, imgErr
			}
			messages = append(messages, ollamaChatMessage{
				Role:    role,
				Content: msg.Content,
				Images:  encodedImages,
			})

		case "assistant":
			assistantTurnCount++
			if len(msg.Images) > 0 || strings.TrimSpace(msg.ToolCallID) != "" || strings.TrimSpace(msg.ToolName) != "" {
				return nil, invalidInputError("ollama assistant message cannot carry images or tool result fields")
			}
			var replayedCalls []ollamaWireToolCall
			if len(msg.ToolCalls) > 0 {
				replayedCalls = make([]ollamaWireToolCall, 0, len(msg.ToolCalls))
				for idx, tc := range msg.ToolCalls {
					name := strings.TrimSpace(tc.Name)
					if !isValidToolName(name) {
						return nil, invalidInputError("replayed assistant tool_call requires a valid function name")
					}
					argsObjRaw, argsErr := canonicalizeJSONObjectBytes(tc.ArgumentsJSON)
					if argsErr != nil {
						return nil, invalidInputError("replayed assistant tool_call arguments_json must be a valid JSON object")
					}
					callID := strings.TrimSpace(tc.ID)
					if callID != "" {
						priorToolCallIDs[callID] = struct{}{}
						priorToolNameByID[callID] = name
					}
					callIdx := idx
					replayedCalls = append(replayedCalls, ollamaWireToolCall{
						ID:   callID,
						Type: "function",
						Function: ollamaWireToolCallFunc{
							Index:     &callIdx,
							Name:      name,
							Arguments: argsObjRaw,
						},
					})
				}
			}
			messages = append(messages, ollamaChatMessage{
				Role:      role,
				Content:   msg.Content,
				Thinking:  msg.Thinking,
				ToolCalls: replayedCalls,
			})

		case "tool":
			if len(msg.ToolCalls) > 0 {
				return nil, invalidInputError("ollama tool message cannot carry tool_calls")
			}
			toolCallID := strings.TrimSpace(msg.ToolCallID)
			toolName := strings.TrimSpace(msg.ToolName)
			if toolName == "" {
				toolName = strings.TrimSpace(msg.Name)
			}
			if toolName == "" && toolCallID != "" {
				toolName = priorToolNameByID[toolCallID]
			}
			if toolCallID == "" && toolName == "" {
				return nil, invalidInputError("ollama tool message requires tool_call_id or tool_name")
			}
			if toolCallID != "" {
				priorToolCallIDs[toolCallID] = struct{}{}
			}
			encodedImages, imgErr := encodeBase64Images(msg.Images)
			if imgErr != nil {
				return nil, imgErr
			}
			messages = append(messages, ollamaChatMessage{
				Role:       role,
				Content:    msg.Content,
				Images:     encodedImages,
				ToolCallID: toolCallID,
				ToolName:   toolName,
			})

		default:
			return nil, invalidInputError("ollama chat message role must be system, user, assistant, or tool")
		}
	}
	if len(messages) == 0 {
		return nil, invalidInputError("at least one chat message is required")
	}

	turnIndex := assistantTurnCount
	if cap.TurnIndex != nil {
		turnIndex = *cap.TurnIndex
	}

	options := make(map[string]any)
	if cap.Temperature != nil {
		if math.IsNaN(*cap.Temperature) || math.IsInf(*cap.Temperature, 0) || *cap.Temperature < 0 {
			return nil, invalidInputError("temperature must be a non-negative finite number")
		}
		options["temperature"] = *cap.Temperature
	}
	if cap.TopP != nil {
		if math.IsNaN(*cap.TopP) || math.IsInf(*cap.TopP, 0) || *cap.TopP <= 0 || *cap.TopP > 1 {
			return nil, invalidInputError("top_p must be a finite number in (0, 1]")
		}
		options["top_p"] = *cap.TopP
	}
	if cap.TopK != nil {
		if *cap.TopK < 0 {
			return nil, invalidInputError("top_k must be non-negative")
		}
		options["top_k"] = *cap.TopK
	}
	if cap.MaxTokens != nil {
		if *cap.MaxTokens <= 0 {
			return nil, invalidInputError("max_tokens must be positive")
		}
		options["num_predict"] = *cap.MaxTokens
	}
	if cap.PresencePenalty != nil {
		if math.IsNaN(*cap.PresencePenalty) || math.IsInf(*cap.PresencePenalty, 0) {
			return nil, invalidInputError("presence_penalty must be finite")
		}
		options["presence_penalty"] = *cap.PresencePenalty
	}
	if cap.FrequencyPenalty != nil {
		if math.IsNaN(*cap.FrequencyPenalty) || math.IsInf(*cap.FrequencyPenalty, 0) {
			return nil, invalidInputError("frequency_penalty must be finite")
		}
		options["frequency_penalty"] = *cap.FrequencyPenalty
	}
	if cap.Seed != nil {
		options["seed"] = *cap.Seed
	}
	if len(cap.Stop) > 0 {
		stops := make([]string, 0, len(cap.Stop))
		for _, s := range cap.Stop {
			if s != "" {
				stops = append(stops, s)
			}
		}
		if len(stops) > 0 {
			options["stop"] = stops
		}
	}

	var (
		format             any
		responseFormatKind string
		compiledSchema     *jsonschema.Schema
	)
	switch strings.ToLower(strings.TrimSpace(cap.ResponseFormat)) {
	case "", "text":
	case "json_object":
		format = "json"
		responseFormatKind = "json_object"
	case "json_schema":
		trimmedSchema := strings.TrimSpace(cap.JSONSchema)
		if trimmedSchema == "" {
			return nil, invalidInputError("json_schema is required when response_format is json_schema")
		}
		schemaObj, decodeErr := decodeSingleJSONObject(trimmedSchema)
		if decodeErr != nil || len(schemaObj) == 0 {
			return nil, invalidInputError("json_schema must be a valid non-empty JSON object")
		}
		compiled, compileErr := textbehavior.CompileJSONSchema(schemaObj)
		if compileErr != nil {
			return nil, invalidInputError("json_schema failed compilation")
		}
		format = json.RawMessage(trimmedSchema)
		responseFormatKind = "json_schema"
		compiledSchema = compiled
	default:
		return nil, invalidInputError("unsupported response_format for ollama adapter")
	}

	req := ollamaChatRequest{
		Model:    modelName,
		Messages: messages,
		Tools:    wireTools,
		Stream:   stream,
		Think:    thinkValue,
		Format:   format,
	}
	if len(options) > 0 {
		req.Options = options
	}
	return &preparedChatRequest{
		wire:               req,
		turnIndex:          turnIndex,
		priorToolCallIDs:   priorToolCallIDs,
		declaredToolNames:  declaredToolNames,
		toolsActive:        toolsActive,
		exposeReasoning:    exposeReasoning,
		responseFormatKind: responseFormatKind,
		compiledSchema:     compiledSchema,
	}, nil
}

func resolveOllamaThinkOptions(opts *externalexec.TextReasoningOptions) (think any, expose bool, err error) {
	if opts == nil {
		return nil, false, nil
	}
	mode := strings.ToLower(strings.TrimSpace(opts.Mode))
	effort := strings.ToLower(strings.TrimSpace(opts.Effort))
	pres := strings.ToLower(strings.TrimSpace(opts.Presentation))

	switch pres {
	case "", "hidden":
		expose = false
	case "summary", "visible":
		expose = true
	default:
		return nil, false, invalidInputError("unsupported reasoning presentation for ollama adapter")
	}

	if effort != "" {
		switch effort {
		case "low", "medium", "high":
		default:
			return nil, false, invalidInputError("unsupported reasoning effort for ollama adapter (expected low, medium, or high)")
		}
	}

	switch mode {
	case "", "default":
		if effort != "" {
			return effort, expose, nil
		}
		return nil, expose, nil
	case "off", "disabled":
		if effort != "" {
			return nil, false, invalidInputError("reasoning effort cannot be set when reasoning mode is disabled")
		}
		return false, expose, nil
	case "on", "enabled", "required", "adaptive":
		if effort != "" {
			return effort, expose, nil
		}
		return true, expose, nil
	default:
		return nil, false, invalidInputError("unsupported reasoning mode for ollama adapter")
	}
}

func encodeBase64Images(rawImages [][]byte) ([]string, error) {
	if len(rawImages) == 0 {
		return nil, nil
	}
	encoded := make([]string, 0, len(rawImages))
	for _, img := range rawImages {
		if len(img) == 0 {
			return nil, invalidInputError("ollama image input payload must not be empty")
		}
		encoded = append(encoded, base64.StdEncoding.EncodeToString(img))
	}
	return encoded, nil
}

func isValidToolName(name string) bool {
	if name == "" || len(name) > 128 {
		return false
	}
	for _, r := range name {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func normalizeToolParametersSchema(raw json.RawMessage) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return json.RawMessage(`{"type":"object","properties":{}}`), nil
	}
	obj, err := decodeSingleJSONObject(string(trimmed))
	if err != nil {
		return nil, err
	}
	if _, err := textbehavior.CompileJSONSchema(obj); err != nil {
		return nil, err
	}
	return append(json.RawMessage(nil), trimmed...), nil
}

func decodeWireToolCalls(
	rawCalls []ollamaWireToolCall,
	prep *preparedChatRequest,
	nextIdx *int,
	usedIDs map[string]struct{},
	turnSeenUpstreamIDs map[string]struct{},
) ([]externalexec.TextToolCall, error) {
	if len(rawCalls) == 0 {
		return nil, nil
	}
	if !prep.toolsActive {
		return nil, wireDecodeError(ollamaChatWireDialect, "tool_calls", "ollama emitted unexpected tool_calls when no tools were active", nil)
	}

	out := make([]externalexec.TextToolCall, 0, len(rawCalls))
	if usedIDs == nil {
		usedIDs = make(map[string]struct{}, len(rawCalls))
	}
	if turnSeenUpstreamIDs == nil {
		turnSeenUpstreamIDs = make(map[string]struct{}, len(rawCalls))
	}

	for _, rc := range rawCalls {
		name := strings.TrimSpace(rc.Function.Name)
		if !isValidToolName(name) {
			return nil, wireDecodeError(ollamaChatWireDialect, "tool_calls", "ollama tool call is missing a valid function name", nil)
		}
		if len(prep.declaredToolNames) > 0 {
			if _, declared := prep.declaredToolNames[name]; !declared {
				return nil, wireDecodeError(ollamaChatWireDialect, "tool_calls", fmt.Sprintf("ollama emitted undeclared tool call %q", name), nil)
			}
		}
		argsJSON, argsErr := canonicalizeWireToolCallArguments(rc.Function.Arguments)
		if argsErr != nil {
			return nil, wireDecodeError(ollamaChatWireDialect, "tool_calls", "ollama tool call arguments must be a complete JSON object", argsErr)
		}

		callID := strings.TrimSpace(rc.ID)
		if callID != "" {
			if _, dup := turnSeenUpstreamIDs[callID]; dup {
				return nil, wireDecodeError(ollamaChatWireDialect, "tool_calls", "ollama emitted duplicate tool call id in same turn", nil)
			}
			if _, dup := usedIDs[callID]; dup {
				return nil, wireDecodeError(ollamaChatWireDialect, "tool_calls", "ollama emitted tool call id colliding with prior or synthesized tool call id", nil)
			}
			turnSeenUpstreamIDs[callID] = struct{}{}
		} else {
			callID = synthesizeUniqueToolCallID(prep.turnIndex, *nextIdx, usedIDs)
		}
		usedIDs[callID] = struct{}{}
		*nextIdx++

		out = append(out, externalexec.TextToolCall{
			ID:            callID,
			Name:          name,
			ArgumentsJSON: argsJSON,
		})
	}
	return out, nil
}

func synthesizeUniqueToolCallID(turn int, index int, used map[string]struct{}) string {
	for candidateTurn := turn; ; candidateTurn++ {
		id := fmt.Sprintf("call_%d_%d", candidateTurn, index)
		if _, exists := used[id]; !exists {
			return id
		}
	}
}

func canonicalizeWireToolCallArguments(raw json.RawMessage) (string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return "", errors.New("tool arguments missing or null")
	}
	switch trimmed[0] {
	case '{':
		objBytes, err := canonicalizeJSONObjectBytes(string(trimmed))
		if err != nil {
			return "", err
		}
		return string(objBytes), nil
	case '"':
		var inner string
		if err := json.Unmarshal(trimmed, &inner); err != nil {
			return "", fmt.Errorf("decode stringified tool arguments: %w", err)
		}
		objBytes, err := canonicalizeJSONObjectBytes(inner)
		if err != nil {
			return "", err
		}
		return string(objBytes), nil
	default:
		return "", errors.New("tool arguments must be a JSON object")
	}
}

func canonicalizeJSONObjectBytes(raw string) (json.RawMessage, error) {
	compact, err := validateAndCompactJSONObject([]byte(raw))
	if err != nil {
		return nil, err
	}
	return json.RawMessage(compact), nil
}

func decodeSingleJSONObject(raw string) (map[string]any, error) {
	val, err := decodeSingleJSONValue(raw)
	if err != nil {
		return nil, err
	}
	obj, ok := val.(map[string]any)
	if !ok || obj == nil {
		return nil, errors.New("expected JSON object")
	}
	return obj, nil
}

func decodeSingleJSONValue(raw string) (any, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("empty JSON payload")
	}
	dec := json.NewDecoder(strings.NewReader(trimmed))
	dec.UseNumber()
	var instance any
	if err := dec.Decode(&instance); err != nil {
		return nil, err
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return nil, errors.New("trailing data after JSON value")
	}
	return instance, nil
}

func validateStructuredOutput(prep *preparedChatRequest, content string) error {
	if prep == nil || prep.responseFormatKind == "" {
		return nil
	}
	instance, err := decodeSingleJSONValue(content)
	if err != nil {
		return wireDecodeError(ollamaChatWireDialect, "format", "ollama output is not valid JSON for requested response format", err)
	}
	switch prep.responseFormatKind {
	case "json_object":
		if _, ok := instance.(map[string]any); !ok {
			return wireDecodeError(ollamaChatWireDialect, "format", "ollama output must be a JSON object for json_object format", nil)
		}
		return nil
	case "json_schema":
		if prep.compiledSchema == nil {
			return wireDecodeError(ollamaChatWireDialect, "format", "missing compiled JSON schema validator", nil)
		}
		if err := prep.compiledSchema.Validate(instance); err != nil {
			return wireDecodeError(ollamaChatWireDialect, "format", "ollama output violated requested JSON schema", err)
		}
		return nil
	default:
		return nil
	}
}

func cloneStringSet(src map[string]struct{}) map[string]struct{} {
	out := make(map[string]struct{}, len(src))
	for k := range src {
		out[k] = struct{}{}
	}
	return out
}

func validateAndCompactJSONObject(raw []byte) (string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return "", errors.New("JSON value must be an object")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var obj map[string]any
	if err := dec.Decode(&obj); err != nil {
		return "", err
	}
	if obj == nil {
		return "", errors.New("JSON value must be a non-null object")
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		if err == nil {
			return "", errors.New("JSON object contains trailing tokens")
		}
		return "", err
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, trimmed); err != nil {
		return "", err
	}
	return buf.String(), nil
}

func reconcileToolCallFinishReason(finishReason runtimev1.FinishReason, toolCallCount int) (runtimev1.FinishReason, error) {
	if toolCallCount > 0 {
		if finishReason == runtimev1.FinishReason_FINISH_REASON_STOP ||
			finishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
			return runtimev1.FinishReason_FINISH_REASON_TOOL_CALL, nil
		}
		return finishReason, nil
	}
	if finishReason == runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		return runtimev1.FinishReason_FINISH_REASON_ERROR, invalidOutputError("chat.tool_call.missing", "ollama returned tool_call finish reason without tool calls", nil)
	}
	return finishReason, nil
}

func mapDoneReason(raw string, streaming bool) (runtimev1.FinishReason, string, error) {
	trimmed := strings.TrimSpace(raw)
	switch strings.ToLower(trimmed) {
	case "", "stop", "stop_sequence", "eos", "end_turn":
		return runtimev1.FinishReason_FINISH_REASON_STOP, trimmed, nil
	case "length":
		return runtimev1.FinishReason_FINISH_REASON_LENGTH, trimmed, nil
	case "content_filter":
		return runtimev1.FinishReason_FINISH_REASON_CONTENT_FILTER, trimmed, nil
	case "tool_calls", "tool_call":
		return runtimev1.FinishReason_FINISH_REASON_TOOL_CALL, trimmed, nil
	case "unload", "error":
		if streaming {
			return runtimev1.FinishReason_FINISH_REASON_ERROR, trimmed, streamBrokenError("ollama stream terminated abnormally before completion", nil)
		}
		return runtimev1.FinishReason_FINISH_REASON_ERROR, trimmed, grpcerr.WithReasonCodeOptions(
			codes.Unavailable,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			grpcerr.ReasonOptions{
				ActionHint: "retry_request",
				Message:    "ollama generation aborted abnormally",
			},
		)
	default:
		return runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED, trimmed, nil
	}
}

func buildChatUsageStats(promptEvalCount, evalCount, totalDurationNs *int64) (*runtimev1.UsageStats, error) {
	if promptEvalCount != nil && *promptEvalCount < 0 {
		return nil, invalidOutputError("chat.usage", "ollama returned negative prompt_eval_count", nil)
	}
	if evalCount != nil && *evalCount < 0 {
		return nil, invalidOutputError("chat.usage", "ollama returned negative eval_count", nil)
	}
	if totalDurationNs != nil && *totalDurationNs < 0 {
		return nil, invalidOutputError("chat.usage", "ollama returned negative total_duration", nil)
	}
	// Never fabricate token usage when Ollama omits both token counts.
	if promptEvalCount == nil && evalCount == nil {
		return nil, nil
	}
	stats := &runtimev1.UsageStats{}
	if promptEvalCount != nil {
		stats.InputTokens = *promptEvalCount
	}
	if evalCount != nil {
		stats.OutputTokens = *evalCount
	}
	if totalDurationNs != nil && *totalDurationNs > 0 {
		stats.ComputeMs = *totalDurationNs / int64(time.Millisecond)
	}
	return stats, nil
}
