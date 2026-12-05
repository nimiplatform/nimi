package ollama

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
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
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Parameters  map[string]any `json:"parameters,omitempty"`
}

type ollamaToolCall struct {
	ID       string                 `json:"id,omitempty"`
	Type     string                 `json:"type,omitempty"`
	Function ollamaToolCallFunction `json:"function"`
}

type ollamaToolCallFunction struct {
	Index     int             `json:"index,omitempty"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
}

type ollamaChatMessage struct {
	Role       string           `json:"role"`
	Content    string           `json:"content"`
	Images     []string         `json:"images,omitempty"`
	Thinking   string           `json:"thinking,omitempty"`
	ToolCalls  []ollamaToolCall `json:"tool_calls,omitempty"`
	ToolName   string           `json:"tool_name,omitempty"`
	ToolCallID string           `json:"tool_call_id,omitempty"`
}

type ollamaChatRequest struct {
	Model    string              `json:"model"`
	Messages []ollamaChatMessage `json:"messages"`
	Tools    []ollamaTool        `json:"tools,omitempty"`
	Stream   bool                `json:"stream"`
	Format   any                 `json:"format,omitempty"`
	Options  map[string]any      `json:"options,omitempty"`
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
// with stream=false, preserving exact message ordering, done_reason, available
// token usage (without fabricating missing counts), and observed model identity.
func (a *Adapter) ExecuteTextSync(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.TextCapture,
) (externalexec.TextOutcome, error) {
	if err := validateEndpointMeta(ep); err != nil {
		return externalexec.TextOutcome{}, err
	}
	toolCallPrefix, err := newOllamaToolCallPrefix()
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	chatReq, err := buildChatRequest(cap, false)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	payload, err := json.Marshal(chatReq)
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

	toolCallSeq := 0
	seenToolIDs := make(map[string]struct{}, len(parsed.Message.ToolCalls))
	toolCalls, err := decodeOllamaToolCalls(parsed.Message.ToolCalls, toolCallPrefix, &toolCallSeq, seenToolIDs)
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
	usage, err := buildChatUsageStats(parsed.PromptEvalCount, parsed.EvalCount, parsed.TotalDuration)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}

	modelResolved := strings.TrimSpace(parsed.Model)
	if modelResolved == "" {
		modelResolved = chatReq.Model
	}
	modelDigest := strings.TrimSpace(parsed.Digest)
	if modelDigest == "" {
		modelDigest = strings.TrimSpace(cap.ModelDigest)
	}

	return externalexec.TextOutcome{
		Text:          parsed.Message.Content,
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
// stream=true (NDJSON), emitting incremental deltas as frames arrive. If the
// stream disconnects or hits EOF before receiving a frame with done=true, it
// returns a non-nil AI_STREAM_BROKEN error and never marks partial text complete.
func (a *Adapter) ExecuteTextStream(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.TextCapture,
	emit externalexec.TextDeltaFunc,
) (externalexec.TextOutcome, error) {
	if err := validateEndpointMeta(ep); err != nil {
		return externalexec.TextOutcome{}, err
	}
	toolCallPrefix, err := newOllamaToolCallPrefix()
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	chatReq, err := buildChatRequest(cap, true)
	if err != nil {
		return externalexec.TextOutcome{}, err
	}
	payload, err := json.Marshal(chatReq)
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
		fullText      strings.Builder
		allToolCalls  []externalexec.TextToolCall
		toolCallSeq   int
		seenToolIDs   = make(map[string]struct{})
		doneReceived  bool
		rawDoneReason string
		usage         *runtimev1.UsageStats
		modelResolved = chatReq.Model
		modelDigest   = strings.TrimSpace(cap.ModelDigest)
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
			deltaText := frame.Message.Content
			deltaReasoning := frame.Message.Thinking
			if deltaText != "" || deltaReasoning != "" {
				fullText.WriteString(deltaText)
				if emit != nil {
					if emitErr := emit(externalexec.TextDelta{
						Text:            deltaText,
						PrivateActivity: deltaReasoning != "",
					}); emitErr != nil {
						return externalexec.TextOutcome{}, emitErr
					}
				}
			}
			if len(frame.Message.ToolCalls) > 0 {
				decoded, decodeErr := decodeOllamaToolCalls(frame.Message.ToolCalls, toolCallPrefix, &toolCallSeq, seenToolIDs)
				if decodeErr != nil {
					return externalexec.TextOutcome{}, decodeErr
				}
				for _, tc := range decoded {
					allToolCalls = append(allToolCalls, tc)
					if emit != nil {
						callCopy := tc
						if emitErr := emit(externalexec.TextDelta{
							ToolCall: &callCopy,
						}); emitErr != nil {
							return externalexec.TextOutcome{}, emitErr
						}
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

	return externalexec.TextOutcome{
		Text:          fullText.String(),
		ToolCalls:     allToolCalls,
		FinishReason:  finishReason,
		RawDoneReason: normalizedDoneReason,
		Usage:         usage,
		ModelResolved: modelResolved,
		ModelDigest:   modelDigest,
	}, nil
}

func buildChatRequest(cap *externalexec.TextCapture, stream bool) (ollamaChatRequest, error) {
	if cap == nil {
		return ollamaChatRequest{}, invalidInputError("text capture is required")
	}
	modelName := strings.TrimSpace(cap.ModelName)
	if modelName == "" || strings.ContainsAny(modelName, "\r\n\t") {
		return ollamaChatRequest{}, invalidInputError("valid ollama model_name is required")
	}

	messages := make([]ollamaChatMessage, 0, len(cap.Messages)+1)
	if strings.TrimSpace(cap.SystemPrompt) != "" {
		messages = append(messages, ollamaChatMessage{
			Role:    "system",
			Content: cap.SystemPrompt,
		})
	}
	for _, msg := range cap.Messages {
		role := strings.ToLower(strings.TrimSpace(msg.Role))
		switch role {
		case "system", "user", "assistant", "tool":
		default:
			return ollamaChatRequest{}, invalidInputError("ollama chat message role must be system, user, assistant, or tool")
		}
		wireMsg := ollamaChatMessage{
			Role:    role,
			Content: msg.Content,
		}
		if len(msg.Images) > 0 {
			if role != "user" {
				return ollamaChatRequest{}, invalidInputError("ollama chat images are supported on user messages only")
			}
			encoded := make([]string, 0, len(msg.Images))
			for _, rawImg := range msg.Images {
				if len(rawImg) == 0 {
					return ollamaChatRequest{}, invalidInputError("ollama chat image payload must not be empty")
				}
				encoded = append(encoded, base64.StdEncoding.EncodeToString(rawImg))
			}
			wireMsg.Images = encoded
		}
		if len(msg.ToolCalls) > 0 {
			if role != "assistant" {
				return ollamaChatRequest{}, invalidInputError("ollama tool_calls are supported on assistant messages only")
			}
			wireCalls := make([]ollamaToolCall, 0, len(msg.ToolCalls))
			for idx, tc := range msg.ToolCalls {
				name := strings.TrimSpace(tc.Name)
				if name == "" {
					return ollamaChatRequest{}, invalidInputError("ollama assistant tool_call name is required")
				}
				argsJSON := strings.TrimSpace(tc.ArgumentsJSON)
				if argsJSON == "" {
					argsJSON = "{}"
				}
				canonicalArgs, err := validateAndCompactJSONObject([]byte(argsJSON))
				if err != nil {
					return ollamaChatRequest{}, invalidInputError("ollama assistant tool_call arguments must be a valid JSON object")
				}
				wireCalls = append(wireCalls, ollamaToolCall{
					ID:   strings.TrimSpace(tc.ID),
					Type: "function",
					Function: ollamaToolCallFunction{
						Index:     idx,
						Name:      name,
						Arguments: json.RawMessage(canonicalArgs),
					},
				})
			}
			wireMsg.ToolCalls = wireCalls
		}
		if role == "tool" {
			toolName := strings.TrimSpace(msg.Name)
			if toolName == "" {
				return ollamaChatRequest{}, invalidInputError("ollama tool message requires tool name")
			}
			wireMsg.ToolName = toolName
			wireMsg.ToolCallID = strings.TrimSpace(msg.ToolCallID)
		}
		messages = append(messages, wireMsg)
	}
	if len(messages) == 0 {
		return ollamaChatRequest{}, invalidInputError("at least one chat message is required")
	}

	var wireTools []ollamaTool
	switch strings.ToLower(strings.TrimSpace(cap.ToolChoice)) {
	case "", "auto":
		if len(cap.Tools) > 0 {
			wireTools = make([]ollamaTool, 0, len(cap.Tools))
			for _, tool := range cap.Tools {
				name := strings.TrimSpace(tool.Name)
				if name == "" {
					return ollamaChatRequest{}, invalidInputError("ollama tool name is required")
				}
				params := tool.Parameters
				if params == nil {
					params = map[string]any{
						"type":       "object",
						"properties": map[string]any{},
					}
				}
				wireTools = append(wireTools, ollamaTool{
					Type: "function",
					Function: ollamaToolFunction{
						Name:        name,
						Description: strings.TrimSpace(tool.Description),
						Parameters:  params,
					},
				})
			}
		}
	case "none":
		// Explicitly omit tools from /api/chat payload.
	case "required", "tool":
		return ollamaChatRequest{}, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			grpcerr.ReasonOptions{Message: "ollama adapter does not support forced tool_choice"},
		)
	default:
		return ollamaChatRequest{}, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			grpcerr.ReasonOptions{Message: "unsupported tool_choice mode for ollama adapter"},
		)
	}

	options := make(map[string]any)
	if cap.Temperature != nil {
		if math.IsNaN(*cap.Temperature) || math.IsInf(*cap.Temperature, 0) || *cap.Temperature < 0 {
			return ollamaChatRequest{}, invalidInputError("temperature must be a non-negative finite number")
		}
		options["temperature"] = *cap.Temperature
	}
	if cap.TopP != nil {
		if math.IsNaN(*cap.TopP) || math.IsInf(*cap.TopP, 0) || *cap.TopP <= 0 || *cap.TopP > 1 {
			return ollamaChatRequest{}, invalidInputError("top_p must be a finite number in (0, 1]")
		}
		options["top_p"] = *cap.TopP
	}
	if cap.TopK != nil {
		if *cap.TopK < 0 {
			return ollamaChatRequest{}, invalidInputError("top_k must be non-negative")
		}
		options["top_k"] = *cap.TopK
	}
	if cap.MaxTokens != nil {
		if *cap.MaxTokens <= 0 {
			return ollamaChatRequest{}, invalidInputError("max_tokens must be positive")
		}
		options["num_predict"] = *cap.MaxTokens
	}
	if cap.PresencePenalty != nil {
		if math.IsNaN(*cap.PresencePenalty) || math.IsInf(*cap.PresencePenalty, 0) {
			return ollamaChatRequest{}, invalidInputError("presence_penalty must be finite")
		}
		options["presence_penalty"] = *cap.PresencePenalty
	}
	if cap.FrequencyPenalty != nil {
		if math.IsNaN(*cap.FrequencyPenalty) || math.IsInf(*cap.FrequencyPenalty, 0) {
			return ollamaChatRequest{}, invalidInputError("frequency_penalty must be finite")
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

	var format any
	switch strings.ToLower(strings.TrimSpace(cap.ResponseFormat)) {
	case "", "text":
	case "json", "json_object":
		format = "json"
	case "json_schema":
		trimmedSchema := strings.TrimSpace(cap.JSONSchema)
		if trimmedSchema == "" {
			return ollamaChatRequest{}, invalidInputError("json_schema is required when response_format is json_schema")
		}
		var schemaObj map[string]any
		if err := json.Unmarshal([]byte(trimmedSchema), &schemaObj); err != nil || len(schemaObj) == 0 {
			return ollamaChatRequest{}, invalidInputError("json_schema must be a valid non-empty JSON object")
		}
		format = json.RawMessage(trimmedSchema)
	default:
		return ollamaChatRequest{}, invalidInputError("unsupported response_format for ollama adapter")
	}

	req := ollamaChatRequest{
		Model:    modelName,
		Messages: messages,
		Tools:    wireTools,
		Stream:   stream,
		Format:   format,
	}
	if len(options) > 0 {
		req.Options = options
	}
	return req, nil
}

func newOllamaToolCallPrefix() (string, error) {
	var raw [8]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			fmt.Errorf("generate ollama tool call prefix: %w", err),
			grpcerr.ReasonOptions{Message: "failed to generate tool call identifier"},
		)
	}
	return hex.EncodeToString(raw[:]), nil
}

func decodeOllamaToolCalls(
	rawCalls []ollamaToolCall,
	reqPrefix string,
	nextIndex *int,
	seenIDs map[string]struct{},
) ([]externalexec.TextToolCall, error) {
	if len(rawCalls) == 0 {
		return nil, nil
	}
	out := make([]externalexec.TextToolCall, 0, len(rawCalls))
	for _, raw := range rawCalls {
		name := strings.TrimSpace(raw.Function.Name)
		if name == "" {
			return nil, invalidOutputError("chat.tool_call.name", "ollama tool call missing function name", nil)
		}
		argsJSON, err := normalizeOllamaToolCallArguments(raw.Function.Arguments)
		if err != nil {
			return nil, err
		}
		id := strings.TrimSpace(raw.ID)
		if id == "" {
			for {
				candidate := fmt.Sprintf("ollama_call_%s_%d", reqPrefix, *nextIndex)
				*nextIndex++
				if _, exists := seenIDs[candidate]; !exists {
					id = candidate
					break
				}
			}
		} else {
			*nextIndex++
			if _, dup := seenIDs[id]; dup {
				return nil, invalidOutputError("chat.tool_call.duplicate_id", "ollama returned duplicate tool call id", nil)
			}
		}
		seenIDs[id] = struct{}{}
		out = append(out, externalexec.TextToolCall{
			ID:            id,
			Name:          name,
			ArgumentsJSON: argsJSON,
		})
	}
	return out, nil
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

func normalizeOllamaToolCallArguments(raw json.RawMessage) (string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return "{}", nil
	}
	switch trimmed[0] {
	case '{':
		compact, err := validateAndCompactJSONObject(trimmed)
		if err != nil {
			return "", invalidOutputError("chat.tool_call.arguments", "ollama tool call arguments are invalid JSON object", err)
		}
		return compact, nil
	case '"':
		var encoded string
		if err := json.Unmarshal(trimmed, &encoded); err != nil {
			return "", invalidOutputError("chat.tool_call.arguments", "ollama tool call arguments string is invalid JSON", err)
		}
		inner := strings.TrimSpace(encoded)
		if inner == "" {
			return "{}", nil
		}
		compact, err := validateAndCompactJSONObject([]byte(inner))
		if err != nil {
			return "", invalidOutputError("chat.tool_call.arguments", "ollama tool call arguments string is not a JSON object", err)
		}
		return compact, nil
	default:
		return "", invalidOutputError("chat.tool_call.arguments", "ollama tool call arguments must be a JSON object", nil)
	}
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
