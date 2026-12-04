package nimillm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

const defaultHTTPTimeout = 5 * time.Minute
const maxInlineOpenAIMediaBytes = 32 << 20

// @nimi-authority: definition.nimi.runtime.ai-provider.nimillm-plane
// Backend is an OpenAI-compatible HTTP backend for AI inference.
type Backend struct {
	// Exact provider-native facts captured by CloudProvider, never App flags.
	azureOpenAI     bool
	groqOpenAI      bool
	modelDeployment string
	Name            string
	baseURL         string
	apiKey          string
	headers         map[string]string
	client          *http.Client

	// Security controls for outbound endpoint validation.
	enforceEndpointSecurity bool
	allowLoopbackEndpoint   bool
	// endpointResolve is how long resolving and pinning the endpoint took when
	// this backend was created; it is reported with each request's diagnostics.
	endpointResolve time.Duration
}

type openAIToolCallFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type openAIToolCall struct {
	ID       string                 `json:"id"`
	Type     string                 `json:"type"`
	Function openAIToolCallFunction `json:"function"`
}

type openAIMessage struct {
	Role       string           `json:"role"`
	Content    string           `json:"content"`
	Name       string           `json:"name,omitempty"`
	ToolCalls  []openAIToolCall `json:"tool_calls,omitempty"`
	ToolCallID string           `json:"tool_call_id,omitempty"`
}

type canonicalTextTurn struct {
	hasItems    bool
	text        string
	toolCalls   []*runtimev1.ToolCall
	toolResults []*runtimev1.ToolResult
}

func buildOpenAIMessages(systemPrompt string, input []*runtimev1.ChatMessage) ([]openAIMessage, error) {
	messages := make([]openAIMessage, 0, len(input)+1)
	if prompt := strings.TrimSpace(systemPrompt); prompt != "" {
		messages = append(messages, openAIMessage{Role: "system", Content: prompt})
	}
	for _, item := range input {
		if item == nil {
			continue
		}
		turn, err := canonicalTextTurnFromMessage(item)
		if err != nil {
			return nil, err
		}
		if turn.hasItems {
			role := strings.TrimSpace(item.GetRole())
			switch role {
			case "assistant":
				toolCalls, err := buildOpenAIToolCalls(turn.toolCalls)
				if err != nil {
					return nil, err
				}
				if turn.text == "" && len(toolCalls) == 0 {
					return nil, invalidCanonicalToolTurn("assistant turn contains no text or tool call")
				}
				messages = append(messages, openAIMessage{
					Role:      role,
					Content:   turn.text,
					Name:      strings.TrimSpace(item.GetName()),
					ToolCalls: toolCalls,
				})
			case "tool":
				if len(turn.toolResults) == 0 || turn.text != "" || len(turn.toolCalls) != 0 {
					return nil, invalidCanonicalToolTurn("tool turn must contain only tool results")
				}
				for _, result := range turn.toolResults {
					content, err := marshalToolResultContent(result)
					if err != nil {
						return nil, err
					}
					messages = append(messages, openAIMessage{
						Role:       role,
						Content:    content,
						Name:       strings.TrimSpace(result.GetToolName()),
						ToolCallID: strings.TrimSpace(result.GetToolCallId()),
					})
				}
			default:
				return nil, invalidCanonicalToolTurn("ordered turn items require assistant or tool role")
			}
			continue
		}
		content := strings.TrimSpace(item.GetContent())
		if content == "" {
			continue
		}
		role := strings.TrimSpace(item.GetRole())
		if role == "" {
			role = "user"
		}
		messages = append(messages, openAIMessage{
			Role:    role,
			Content: content,
			Name:    strings.TrimSpace(item.GetName()),
		})
	}
	return messages, nil
}

func buildOpenAIToolCalls(toolCalls []*runtimev1.ToolCall) ([]openAIToolCall, error) {
	if len(toolCalls) == 0 {
		return nil, nil
	}
	out := make([]openAIToolCall, 0, len(toolCalls))
	for _, toolCall := range toolCalls {
		if toolCall == nil || strings.TrimSpace(toolCall.GetId()) == "" || strings.TrimSpace(toolCall.GetName()) == "" {
			return nil, invalidCanonicalToolTurn("tool call id and name are required")
		}
		if toolCall.GetDynamic() || toolCall.GetProviderMetadata() != nil {
			return nil, unsupportedCanonicalToolTurn("dynamic or provider-metadata tool calls are unsupported")
		}
		arguments := strings.TrimSpace(toolCall.GetArgumentsJson())
		if arguments == "" {
			arguments = "{}"
		}
		var argumentsObject map[string]any
		if err := json.Unmarshal([]byte(arguments), &argumentsObject); err != nil || argumentsObject == nil {
			return nil, invalidCanonicalToolTurn("tool call arguments_json must be one JSON object")
		}
		out = append(out, openAIToolCall{
			ID:       toolCall.GetId(),
			Type:     "function",
			Function: openAIToolCallFunction{Name: toolCall.GetName(), Arguments: arguments},
		})
	}
	return out, nil
}

func canonicalTextTurnFromMessage(message *runtimev1.ChatMessage) (canonicalTextTurn, error) {
	if message == nil || len(message.GetTurnItems()) == 0 {
		return canonicalTextTurn{}, nil
	}
	if strings.TrimSpace(message.GetContent()) != "" || len(message.GetParts()) != 0 {
		return canonicalTextTurn{}, invalidCanonicalToolTurn("ordered turn items conflict with content or parts")
	}
	turn := canonicalTextTurn{hasItems: true}
	var textBuilder strings.Builder
	for _, item := range message.GetTurnItems() {
		if item == nil {
			return canonicalTextTurn{}, invalidCanonicalToolTurn("ordered turn item is missing")
		}
		if output := item.GetOutput(); output != nil {
			switch value := output.GetItem().(type) {
			case *runtimev1.TextOutputItem_Text:
				if value.Text != nil {
					textBuilder.WriteString(value.Text.GetText())
				}
			case *runtimev1.TextOutputItem_ToolCall:
				if value.ToolCall == nil {
					return canonicalTextTurn{}, invalidCanonicalToolTurn("tool call output item is missing")
				}
				turn.toolCalls = append(turn.toolCalls, value.ToolCall)
			case *runtimev1.TextOutputItem_ReasoningSummary,
				*runtimev1.TextOutputItem_ReasoningContinuity:
				return canonicalTextTurn{}, unsupportedCanonicalToolTurn("reasoning round-trip requires an admitted behavior adapter")
			default:
				return canonicalTextTurn{}, invalidCanonicalToolTurn("output item kind is unspecified")
			}
			continue
		}
		if result := item.GetToolResult(); result != nil {
			turn.toolResults = append(turn.toolResults, result)
			continue
		}
		return canonicalTextTurn{}, invalidCanonicalToolTurn("turn item kind is unspecified")
	}
	turn.text = strings.TrimSpace(textBuilder.String())
	return turn, nil
}

func marshalToolResultContent(result *runtimev1.ToolResult) (string, error) {
	if result == nil || strings.TrimSpace(result.GetToolCallId()) == "" || strings.TrimSpace(result.GetToolName()) == "" {
		return "", invalidCanonicalToolTurn("tool result call id and name are required")
	}
	if result.GetPreliminary() || result.GetDynamic() || result.GetProviderMetadata() != nil {
		return "", unsupportedCanonicalToolTurn("preliminary, dynamic, or provider-metadata tool results are unsupported")
	}
	value := any(nil)
	if result.GetResult() != nil {
		value = result.GetResult().AsInterface()
	}
	payload, err := json.Marshal(value)
	if err != nil {
		return "", invalidCanonicalToolTurn("tool result is not JSON serializable")
	}
	return string(payload), nil
}

func invalidCanonicalToolTurn(message string) error {
	return grpcerr.WrapWithReasonCode(
		codes.InvalidArgument,
		runtimev1.ReasonCode_AI_TOOL_CALL_INVALID,
		errors.New(message),
		grpcerr.ReasonOptions{Message: message},
	)
}

func unsupportedCanonicalToolTurn(message string) error {
	return grpcerr.WrapWithReasonCode(
		codes.InvalidArgument,
		runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED,
		errors.New(message),
		grpcerr.ReasonOptions{Message: message},
	)
}

// NewBackend creates a new OpenAI-compatible backend.
// Returns nil if baseURL is empty.
func NewBackend(name string, baseURL string, apiKey string, timeout time.Duration) *Backend {
	return newBackend(name, baseURL, apiKey, nil, timeout, nil, false, false)
}

// NewBackendWithHeaders creates a backend with provider-native request headers.
func NewBackendWithHeaders(name string, baseURL string, apiKey string, headers map[string]string, timeout time.Duration) *Backend {
	return newBackend(name, baseURL, apiKey, headers, timeout, nil, false, false)
}

// NewBackendWithTransport creates a backend with an optional custom transport.
// When transport is non-nil it is used for all HTTP requests (e.g. a pinned
// transport from endpointsec). Returns nil if baseURL is empty.
func NewBackendWithTransport(name string, baseURL string, apiKey string, timeout time.Duration, transport http.RoundTripper) *Backend {
	return newBackend(name, baseURL, apiKey, nil, timeout, transport, false, false)
}

// NewSecuredBackend creates a backend that validates the endpoint before each
// outbound request and uses a DNS-pinned transport (K-SEC-003/K-SEC-004).
func NewSecuredBackend(name string, baseURL string, apiKey string, timeout time.Duration, allowLoopback bool) *Backend {
	return NewSecuredBackendWithHeaders(name, baseURL, apiKey, nil, timeout, allowLoopback)
}

// NewSecuredBackendWithHeaders creates a secured backend with provider-native
// request headers. It fails fast if the configured endpoint is forbidden and
// dispatches requests over a pooled, HTTP/2-capable, proxy-aware transport.
// @nimi-authority: rule.nimi.runtime.security-core.r034
// @nimi-authority: rule.nimi.runtime.security-core.r035
func NewSecuredBackendWithHeaders(name string, baseURL string, apiKey string, headers map[string]string, timeout time.Duration, allowLoopback bool) *Backend {
	return newSecuredBackendWithOutbound(name, baseURL, apiKey, headers, timeout, allowLoopback, nil)
}

func newSecuredBackendWithOutbound(
	name string,
	baseURL string,
	apiKey string,
	headers map[string]string,
	timeout time.Duration,
	allowLoopback bool,
	sharedOutbound *endpointsec.OutboundTransport,
) *Backend {
	normalized := normalizeBackendBaseURL(baseURL)
	if normalized == "" {
		return nil
	}
	started := time.Now()
	var proxyResolver *endpointsec.ProxyResolver
	if sharedOutbound != nil {
		proxyResolver = sharedOutbound.ProxyResolver()
	}
	if err := endpointsec.ValidateEndpointWithProxy(context.Background(), nil, proxyResolver, normalized, allowLoopback); err != nil {
		// Callers report this as an unavailable provider; the class and time
		// tell a DNS failure or timeout apart from an endpoint the policy refused.
		slog.Warn("provider endpoint resolution failed", "backend", name,
			"failure_class", endpointResolutionFailureClass(err), "elapsed_ms", time.Since(started).Milliseconds())
		return nil
	}
	origin, err := url.Parse(normalized)
	if err != nil {
		slog.Warn("provider endpoint resolution failed", "backend", name,
			"failure_class", endpointResolutionFailureClass(err), "elapsed_ms", time.Since(started).Milliseconds())
		return nil
	}
	outbound := sharedOutbound
	owned := false
	if outbound == nil {
		outbound = endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
			AllowLoopback: allowLoopback,
		})
		owned = true
	}
	transport := &securedHTTPTransport{
		origin:        origin,
		allowLoopback: allowLoopback,
		outbound:      outbound,
		ownedOutbound: owned,
	}
	backend := newBackend(name, normalized, apiKey, headers, timeout, transport, true, allowLoopback)
	if backend != nil {
		backend.endpointResolve = time.Since(started)
	}
	return backend
}

func newBackend(name string, baseURL string, apiKey string, headers map[string]string, timeout time.Duration, transport http.RoundTripper, secure bool, allowLoopback bool) *Backend {
	normalized := normalizeBackendBaseURL(baseURL)
	if normalized == "" {
		return nil
	}
	if timeout <= 0 {
		timeout = defaultHTTPTimeout
	}
	client := &http.Client{
		Timeout:   timeout,
		Transport: transport,
	}
	return &Backend{
		Name:                    name,
		baseURL:                 normalized,
		apiKey:                  strings.TrimSpace(apiKey),
		headers:                 cloneProviderHeaders(headers),
		client:                  client,
		enforceEndpointSecurity: secure,
		allowLoopbackEndpoint:   allowLoopback,
	}
}

func normalizeBackendBaseURL(baseURL string) string {
	trimmed := strings.TrimSuffix(strings.TrimSpace(baseURL), "/")
	// Strip trailing /v1 to prevent double-versioned paths: the backend
	// hardcodes /v1/... in request paths (e.g. /v1/chat/completions).
	trimmed = strings.TrimSuffix(trimmed, "/v1")
	return trimmed
}

func resolveOpenAICompatiblePath(baseURL string, resource string) string {
	normalizedBase := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(baseURL), "/"))
	normalizedResource := strings.TrimSpace(resource)
	if normalizedResource == "" {
		return ""
	}
	if !strings.HasPrefix(normalizedResource, "/") {
		normalizedResource = "/" + normalizedResource
	}
	// Gemini's OpenAI-compatible endpoint already ends at `/openai`, so
	// appending `/v1/...` produces an invalid `/openai/v1/...` path.
	if strings.HasSuffix(normalizedBase, "/openai") {
		return normalizedResource
	}
	if strings.HasSuffix(normalizedBase, "/api/v3") {
		return normalizedResource
	}
	return "/v1" + normalizedResource
}

// Reviewed native v2 APIs retain the captured proxy prefix and version.
func resolveNativeV2Path(base, resource string) string {
	if strings.HasSuffix(base, "/v2") {
		return resource
	}
	return "/v2" + resource
}

func cloneProviderHeaders(headers map[string]string) map[string]string {
	if len(headers) == 0 {
		return nil
	}
	cloned := make(map[string]string, len(headers))
	for key, value := range headers {
		cloned[key] = value
	}
	return cloned
}

func providerHeadersEqual(left map[string]string, right map[string]string) bool {
	if len(left) != len(right) {
		return false
	}
	for key, leftValue := range left {
		if rightValue, ok := right[key]; !ok || rightValue != leftValue {
			return false
		}
	}
	return true
}

// WithRequestOverrides returns a shallow clone with overridden endpoint and API key.
func (b *Backend) WithRequestOverrides(endpoint string, apiKey string) *Backend {
	return b.WithRequestOverridesAndHeadersWithPolicy(endpoint, apiKey, nil, b.allowLoopbackEndpoint)
}

// WithRequestOverridesWithPolicy returns a clone with overridden request
// endpoint/API key and an explicit loopback policy.
func (b *Backend) WithRequestOverridesWithPolicy(endpoint string, apiKey string, allowLoopback bool) *Backend {
	return b.WithRequestOverridesAndHeadersWithPolicy(endpoint, apiKey, nil, allowLoopback)
}

// WithRequestOverridesAndHeadersWithPolicy returns a clone with overridden
// request endpoint/API key, provider-native headers, and an explicit loopback policy.
func (b *Backend) WithRequestOverridesAndHeadersWithPolicy(endpoint string, apiKey string, headers map[string]string, allowLoopback bool) *Backend {
	if b == nil {
		return nil
	}
	normalizedEndpoint := normalizeBackendBaseURL(endpoint)
	if normalizedEndpoint == "" {
		normalizedEndpoint = b.baseURL
	}
	normalizedAPIKey := strings.TrimSpace(apiKey)
	resolvedHeaders := cloneProviderHeaders(headers)
	if headers == nil {
		resolvedHeaders = cloneProviderHeaders(b.headers)
	}
	if normalizedEndpoint == b.baseURL &&
		normalizedAPIKey == b.apiKey &&
		allowLoopback == b.allowLoopbackEndpoint &&
		providerHeadersEqual(resolvedHeaders, b.headers) {
		return b
	}
	if b.enforceEndpointSecurity {
		var sharedOutbound *endpointsec.OutboundTransport
		if allowLoopback == b.allowLoopbackEndpoint && b.client != nil {
			if secured, ok := b.client.Transport.(*securedHTTPTransport); ok && secured.outbound != nil {
				sharedOutbound = secured.outbound
			}
		}
		clone := newSecuredBackendWithOutbound(b.Name, normalizedEndpoint, normalizedAPIKey, resolvedHeaders, b.timeout(), allowLoopback, sharedOutbound)
		if clone != nil {
			clone.azureOpenAI = b.azureOpenAI
			clone.groqOpenAI = b.groqOpenAI
			clone.modelDeployment = b.modelDeployment
		}
		return clone
	}
	clone := *b
	clone.baseURL = normalizedEndpoint
	clone.apiKey = normalizedAPIKey
	clone.headers = resolvedHeaders
	clone.allowLoopbackEndpoint = allowLoopback
	return &clone
}

func (b *Backend) timeout() time.Duration {
	if b == nil || b.client == nil || b.client.Timeout <= 0 {
		return defaultHTTPTimeout
	}
	return b.client.Timeout
}

func (b *Backend) httpClientForContext(ctx context.Context) *http.Client {
	if b == nil || b.client == nil {
		return &http.Client{Timeout: defaultHTTPTimeout}
	}
	if ctx != nil {
		if _, ok := ctx.Deadline(); ok && b.client.Timeout > 0 {
			clone := *b.client
			clone.Timeout = 0
			return &clone
		}
	}
	return b.client
}

func (b *Backend) do(request *http.Request) (*http.Response, error) {
	if request == nil {
		return nil, errors.New("request is required")
	}
	observed, observation := observeProviderHTTP(b.Name, b.endpointResolve, request)
	response, err := httpClientWithOutboundGate(request.Context(), b.httpClientForContext(request.Context())).Do(observed)
	observation.finish(response, err)
	return response, err
}

// Endpoint returns the backend base URL.
func (b *Backend) Endpoint() string {
	if b == nil {
		return ""
	}
	return b.baseURL
}

func (b *Backend) usesSecuredTransport() bool {
	if b == nil || b.client == nil {
		return false
	}
	_, ok := b.client.Transport.(*securedHTTPTransport)
	return ok
}

func (b *Backend) newRequest(ctx context.Context, method string, endpoint string, body io.Reader) (*http.Request, error) {
	if b.enforceEndpointSecurity && !b.usesSecuredTransport() {
		if err := ValidateProviderEndpoint(ctx, endpoint, b.allowLoopbackEndpoint); err != nil {
			return nil, err
		}
	}
	request, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return nil, MapProviderRequestError(err)
	}
	applyTrustedProviderHeaders(request, b.headers)
	b.applyAuthenticationHeaders(request)
	return request, nil
}

func (b *Backend) applyAuthenticationHeaders(request *http.Request) {
	if b == nil || request == nil {
		return
	}
	apiKey := strings.TrimSpace(b.apiKey)
	if apiKey == "" {
		return
	}
	if b.azureOpenAI {
		request.Header.Del("Authorization")
		request.Header.Del("x-api-key")
		request.Header.Set("api-key", apiKey)
		return
	}
	if b.supportsAnthropicMessages() {
		if isAnthropicOAuthToken(apiKey) {
			request.Header.Set("Authorization", "Bearer "+apiKey)
			return
		}
		request.Header.Set("x-api-key", apiKey)
		return
	}
	request.Header.Set("Authorization", "Bearer "+apiKey)
}

// GenerateText sends one primitive non-streaming text request. Optional text
// behaviors execute through the captured adapter transport.
func (b *Backend) GenerateText(ctx context.Context, modelID string, input []*runtimev1.ChatMessage, systemPrompt string, temperature float32, topP float32, maxTokens int32, params textGenParams) (string, []*runtimev1.ToolCall, *runtimev1.UsageStats, runtimev1.FinishReason, error) {
	if err := unsupportedTextBehaviorSurface(params, input); err != nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	if b.supportsAnthropicMessages() {
		return b.generateTextAnthropicMessages(ctx, modelID, input, systemPrompt, temperature, topP, maxTokens, params)
	}
	if b.isChatGPTPlanBackend() {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, chatGPTPlanPrimitiveTextUnsupported()
	}
	type chatRequest struct {
		Model               string           `json:"model"`
		Messages            any              `json:"messages"`
		Temperature         *float32         `json:"temperature,omitempty"`
		TopP                *float32         `json:"top_p,omitempty"`
		MaxTokens           *int32           `json:"max_tokens,omitempty"`
		MaxCompletionTokens *int32           `json:"max_completion_tokens,omitempty"`
		Stream              bool             `json:"stream"`
		Tools               []map[string]any `json:"tools,omitempty"`
		ToolChoice          any              `json:"tool_choice,omitempty"`
		ResponseFormat      map[string]any   `json:"response_format,omitempty"`
		PresencePenalty     *float32         `json:"presence_penalty,omitempty"`
		FrequencyPenalty    *float32         `json:"frequency_penalty,omitempty"`
		Stop                []string         `json:"stop,omitempty"`
		Seed                *int64           `json:"seed,omitempty"`
		TopK                *int32           `json:"top_k,omitempty"`
	}

	messages, err := buildTextChatMessages(ctx, systemPrompt, input, b)
	if err != nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}

	reqBody := chatRequest{
		Model:    b.requestModelID(modelID),
		Messages: messages,
		Stream:   false,
	}
	if temperature > 0 {
		t := temperature
		reqBody.Temperature = &t
	}
	if topP > 0 {
		p := topP
		reqBody.TopP = &p
	}
	if maxTokens > 0 {
		max := maxTokens
		if b.supportsMimoChatCompletions() || isMimoModelID(modelID) {
			reqBody.MaxCompletionTokens = &max
		} else {
			reqBody.MaxTokens = &max
		}
	}
	if tools := openAIToolsPayload(params.tools); len(tools) > 0 {
		reqBody.Tools = tools
		if choice := openAIToolChoicePayload(params.toolChoice, params.toolChoiceName); choice != nil {
			reqBody.ToolChoice = choice
		}
	}
	if responseFormat := openAIResponseFormatPayload(params.responseFormat); responseFormat != nil {
		reqBody.ResponseFormat = responseFormat
	}
	if params.presencePenalty != 0 {
		pp := params.presencePenalty
		reqBody.PresencePenalty = &pp
	}
	if params.frequencyPenalty != 0 {
		fp := params.frequencyPenalty
		reqBody.FrequencyPenalty = &fp
	}
	if len(params.stop) > 0 {
		reqBody.Stop = params.stop
	}
	if params.seed != 0 {
		seed := params.seed
		reqBody.Seed = &seed
	}
	if params.topK > 0 && b.supportsOpenAICompatibleTopK() {
		topK := params.topK
		reqBody.TopK = &topK
	}

	wirePayload, err := mergeTextWireFields(reqBody, params.wireFields)
	if err != nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	respBody := map[string]any{}
	if err := b.postJSON(ctx, b.compatiblePath("/chat/completions"), wirePayload, &respBody); err != nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	choices, ok := respBody["choices"].([]any)
	if !ok || len(choices) == 0 {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	toolCalls, err := parseOpenAIToolCalls(respBody)
	if err != nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	if err := validateReturnedToolCalls(toolCalls, params.tools); err != nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	text := strings.TrimSpace(extractChatCompletionMessageText(respBody))
	if text == "" && len(toolCalls) == 0 {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	usage := reportedChatCompletionUsage(respBody)
	finish := runtimev1.FinishReason_FINISH_REASON_STOP
	if rawFinish := extractChatCompletionFinishReason(respBody); rawFinish != "" {
		finish = MapOpenAIFinishReason(rawFinish)
	}
	return text, toolCalls, usage, finish, nil
}

func extractChatCompletionFinishReason(payload map[string]any) string {
	choices, ok := payload["choices"].([]any)
	if !ok || len(choices) == 0 {
		return ""
	}
	firstChoice, ok := choices[0].(map[string]any)
	if !ok {
		return ""
	}
	return strings.TrimSpace(ValueAsString(firstChoice["finish_reason"]))
}

// StreamGenerateText sends a streaming chat completion request.
func (b *Backend) StreamGenerateText(ctx context.Context, modelID string, input []*runtimev1.ChatMessage, systemPrompt string, temperature float32, topP float32, maxTokens int32, params textGenParams, onDelta func(string) error) (*runtimev1.UsageStats, runtimev1.FinishReason, error) {
	return b.StreamGenerateTextRich(ctx, modelID, input, systemPrompt, temperature, topP, maxTokens, params, TextStreamEventHandler{
		OnText: onDelta,
	})
}

// StreamGenerateTextRich sends a streaming chat completion request while
// preserving provider reasoning deltas as a separate typed channel.
func (b *Backend) StreamGenerateTextRich(ctx context.Context, modelID string, input []*runtimev1.ChatMessage, systemPrompt string, temperature float32, topP float32, maxTokens int32, params textGenParams, handler TextStreamEventHandler) (*runtimev1.UsageStats, runtimev1.FinishReason, error) {
	if err := unsupportedTextBehaviorSurface(params, input); err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	if b.supportsAnthropicMessages() {
		return b.streamGenerateTextAnthropicMessages(ctx, modelID, input, systemPrompt, temperature, topP, maxTokens, params, handler.OnText)
	}
	if b.isChatGPTPlanBackend() {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, chatGPTPlanPrimitiveTextUnsupported()
	}
	type streamOptions struct {
		IncludeUsage bool `json:"include_usage"`
	}
	type chatRequest struct {
		Model               string         `json:"model"`
		Messages            any            `json:"messages"`
		Temperature         *float32       `json:"temperature,omitempty"`
		TopP                *float32       `json:"top_p,omitempty"`
		MaxTokens           *int32         `json:"max_tokens,omitempty"`
		MaxCompletionTokens *int32         `json:"max_completion_tokens,omitempty"`
		Stream              bool           `json:"stream"`
		StreamOptions       *streamOptions `json:"stream_options,omitempty"`
		PresencePenalty     *float32       `json:"presence_penalty,omitempty"`
		FrequencyPenalty    *float32       `json:"frequency_penalty,omitempty"`
		Stop                []string       `json:"stop,omitempty"`
		Seed                *int64         `json:"seed,omitempty"`
		TopK                *int32         `json:"top_k,omitempty"`
	}
	type streamResponse struct {
		Choices []struct {
			Delta struct {
				Content          string `json:"content"`
				Reasoning        string `json:"reasoning"`
				ReasoningContent string `json:"reasoning_content"`
			} `json:"delta"`
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
		Usage map[string]any `json:"usage"`
	}

	messages, err := buildTextChatMessages(ctx, systemPrompt, input, b)
	if err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}

	reqBody := chatRequest{
		Model:    b.requestModelID(modelID),
		Messages: messages,
		Stream:   true,
	}
	if b.supportsOpenAICompatibleStreamOptions() {
		reqBody.StreamOptions = &streamOptions{
			IncludeUsage: true,
		}
	}
	if temperature > 0 {
		t := temperature
		reqBody.Temperature = &t
	}
	if topP > 0 {
		p := topP
		reqBody.TopP = &p
	}
	if maxTokens > 0 {
		max := maxTokens
		if b.supportsMimoChatCompletions() || isMimoModelID(modelID) {
			reqBody.MaxCompletionTokens = &max
		} else {
			reqBody.MaxTokens = &max
		}
	}
	if params.presencePenalty != 0 {
		penalty := params.presencePenalty
		reqBody.PresencePenalty = &penalty
	}
	if params.frequencyPenalty != 0 {
		penalty := params.frequencyPenalty
		reqBody.FrequencyPenalty = &penalty
	}
	if len(params.stop) > 0 {
		reqBody.Stop = params.stop
	}
	if params.seed != 0 {
		seed := params.seed
		reqBody.Seed = &seed
	}
	if params.topK > 0 && b.supportsOpenAICompatibleTopK() {
		topK := params.topK
		reqBody.TopK = &topK
	}

	wirePayload, err := mergeTextWireFields(reqBody, params.wireFields)
	if err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	payload, err := json.Marshal(wirePayload)
	if err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, MapProviderRequestError(err)
	}
	endpoint := b.baseURL + b.compatiblePath("/chat/completions")
	request, err := b.newRequest(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "text/event-stream")
	if b.apiKey != "" {
		request.Header.Set("Authorization", "Bearer "+b.apiKey)
	}

	response, err := b.do(request)
	if err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, MapProviderRequestError(err)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		errPayload, mappedErr := providerHTTPErrorFromResponse(response, endpoint)
		_ = response.Body.Close()
		if IsStreamUnsupported(response.StatusCode, errPayload) {
			return b.fallbackStreamToNonStream(ctx, modelID, input, systemPrompt, temperature, topP, maxTokens, params, handler.OnText)
		}
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, mappedErr
	}

	contentType := strings.ToLower(strings.TrimSpace(response.Header.Get("Content-Type")))
	if !strings.HasPrefix(contentType, "text/event-stream") {
		_ = response.Body.Close()
		return b.fallbackStreamToNonStream(ctx, modelID, input, systemPrompt, temperature, topP, maxTokens, params, handler.OnText)
	}
	defer func() { _ = response.Body.Close() }()

	var usage *runtimev1.UsageStats
	finish := runtimev1.FinishReason_FINISH_REASON_ERROR
	terminalSeen, doneSeen := false, false
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		if data == "[DONE]" {
			doneSeen = true
			break
		}

		var chunk streamResponse
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			return usage, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WrapWithReasonCode(
				codes.Internal,
				runtimev1.ReasonCode_AI_STREAM_BROKEN,
				err,
				grpcerr.ReasonOptions{Message: "provider stream event could not be decoded"},
			)
		}
		if reported := reportedChatCompletionUsage(map[string]any{"usage": chunk.Usage}); reported != nil {
			usage = reported
		}
		if len(chunk.Choices) > 0 {
			if handler.OnText != nil {
				// Count any valid provider SSE chunk as streaming activity even when
				// the chunk carries role/tool-call metadata instead of text content.
				if err := handler.OnText(""); err != nil {
					return usage, runtimev1.FinishReason_FINISH_REASON_ERROR, err
				}
			}
			reasoningDelta := chunk.Choices[0].Delta.ReasoningContent
			if reasoningDelta == "" {
				reasoningDelta = chunk.Choices[0].Delta.Reasoning
			}
			if reasoningDelta != "" && handler.OnReasoning != nil {
				if err := handler.OnReasoning(reasoningDelta); err != nil {
					return usage, runtimev1.FinishReason_FINISH_REASON_ERROR, err
				}
			}
			delta := chunk.Choices[0].Delta.Content
			if delta != "" {
				if handler.OnText != nil {
					if err := handler.OnText(delta); err != nil {
						return usage, runtimev1.FinishReason_FINISH_REASON_ERROR, err
					}
				}
			}
			if rawFinish := strings.TrimSpace(chunk.Choices[0].FinishReason); rawFinish != "" {
				switch strings.ToLower(rawFinish) {
				case "stop", "length", "tool_calls", "tool_call", "content_filter", "error":
				default:
					return usage, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_STREAM_BROKEN)
				}
				finish = MapOpenAIFinishReason(rawFinish)
				terminalSeen = true
			}
		}
	}
	if err := scanner.Err(); err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return usage, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WrapWithReasonCode(
				codes.DeadlineExceeded,
				runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
				err,
				grpcerr.ReasonOptions{Message: "provider stream timed out"},
			)
		}
		return usage, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_STREAM_BROKEN,
			err,
			grpcerr.ReasonOptions{Message: "provider stream could not be read"},
		)
	}

	if !terminalSeen || !doneSeen {
		return usage, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_STREAM_BROKEN)
	}
	// Drain any trailing SSE newline/chunked terminator after [DONE] so HTTP/1.1
	// keep-alive connections can be recycled cleanly when the body closes.
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))

	return usage, finish, nil
}

func (b *Backend) fallbackStreamToNonStream(
	ctx context.Context,
	modelID string,
	input []*runtimev1.ChatMessage,
	systemPrompt string,
	temperature float32,
	topP float32,
	maxTokens int32,
	params textGenParams,
	onDelta func(string) error,
) (*runtimev1.UsageStats, runtimev1.FinishReason, error) {
	MarkStreamSimulated(ctx)
	// Streaming fall-back carries no tool surface: stream requests that request
	// tools fail closed upstream before reaching this path.
	text, _, usage, finish, err := b.GenerateText(ctx, modelID, input, systemPrompt, temperature, topP, maxTokens, params)
	if err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	for _, part := range SplitText(text, 24) {
		if onDelta != nil {
			if sendErr := onDelta(part); sendErr != nil {
				return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, sendErr
			}
		}
	}
	return usage, finish, nil
}
