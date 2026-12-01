package nimillm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
)

type textBehaviorDispatchObserverKey struct{}

type textBehaviorDispatchObserver struct {
	start       func()
	mayDispatch func()
}

// WithTextBehaviorDispatchObserver observes preparation and possible dispatch
// of the text POST. Account-model inventory reads are outside this observation.
func WithTextBehaviorDispatchObserver(ctx context.Context, start, mayDispatch func()) context.Context {
	return context.WithValue(ctx, textBehaviorDispatchObserverKey{}, textBehaviorDispatchObserver{start, mayDispatch})
}

func observeTextBehaviorDispatch(request *http.Request) *http.Request {
	ctx := request.Context()
	if observer, ok := ctx.Value(textBehaviorDispatchObserverKey{}).(textBehaviorDispatchObserver); ok {
		if observer.start != nil {
			observer.start()
		}
		if observer.mayDispatch != nil {
			return request.WithContext(WithProviderDispatchObserver(ctx, observer.mayDispatch))
		}
	}
	return request
}

// @nimi-authority: rule.nimi.runtime.ai-provider.anthropic-messages-text-behaviors
// @nimi-authority: rule.nimi.runtime.ai-provider.chatgpt-plan-text-behaviors
// @nimi-authority: rule.nimi.runtime.ai-provider.deepseek-v4-json-output
// @nimi-authority: rule.nimi.runtime.ai-provider.openai-responses-text-behaviors
// @nimi-authority: rule.nimi.runtime.ai-provider.mimo-v26-tool-text
// @nimi-authority: rule.nimi.runtime.ai-provider.glm53-native-text
// @nimi-authority: rule.nimi.runtime.ai-provider.minimax-m3-messages
// @nimi-authority: rule.nimi.runtime.ai-provider.mistral-native-text
// @nimi-authority: rule.nimi.runtime.ai-provider.stepfun-current-text
// @nimi-authority: rule.nimi.runtime.ai-provider.azure-current-responses
// The Host supplies the exact credential-bearing target only for this call.
// Hooks were selected and their request serialized before Job publication.
func (p *CloudProvider) ExecuteTextBehaviorWithTarget(
	ctx context.Context, modelID string, target *RemoteTarget,
	invocation *textbehavior.Invocation, serialized textbehavior.SerializedRequest,
	onDelta func(textbehavior.OrderedDelta) error,
) (textbehavior.NormalizedResult, error) {
	if target == nil || invocation == nil {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	if target.ProviderType == "bedrock" {
		return p.executeBedrockTextBehavior(ctx, modelID, target, invocation, serialized, onDelta)
	}
	path := "/v1/messages"
	wireStream := onDelta != nil
	switch target.ProviderType {
	case "anthropic":
	case "deepseek":
	case "dashscope":
	case "gemini":
	case "mimo":
	case "mistral":
	case "kimi":
	case "groq":
	case "fireworks":
	case "together":
	case "siliconflow":
	case "qianfan":
	case "volcengine":
	case "spark", "spark_reasoning":
	case "spark_maas":
	case "stepfun":
	case "glm":
	case "minimax":
	case chatGPTPlanProvider:
		// The public ChatGPT-plan route admits only streaming Responses.
		path, wireStream = chatGPTPlanResponsesPath, true
	case "openai":
		// Standard Responses steps collect the same SSE stream in both modes.
		wireStream = true
	case "azure":
		wireStream = true
	case "xai":
		wireStream = true
	case "perplexity":
		wireStream = true
	case "openrouter":
		wireStream = true
	default:
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	backend, resolvedModelID := p.resolveBackendForTarget(modelID, target)
	if backend == nil {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	nativeGemini := serialized.Protocol == capabilitydriver.GeminiNativeBaseProtocol
	argonGemini := serialized.Protocol == capabilitydriver.GeminiArgonInteractionsProtocol
	miniMaxMessages := serialized.Protocol == capabilitydriver.MiniMaxMessagesProtocol
	sparkMaaSResponses := serialized.Protocol == capabilitydriver.SparkMaaSResponsesProtocol
	if serialized.Protocol != "" && !nativeGemini && !argonGemini && !miniMaxMessages && !sparkMaaSResponses {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	if nativeGemini && (target.ProviderType != "gemini" || resolvedModelID != "gemini-3.8-flash") {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	if argonGemini && (target.ProviderType != "gemini" || resolvedModelID != "gemini-4-argon") {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	if miniMaxMessages && (target.ProviderType != "minimax" || resolvedModelID != "MiniMax-M3.1-Flash" && resolvedModelID != "MiniMax-M3") || target.ProviderType == "minimax" && !miniMaxMessages {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	if sparkMaaSResponses && target.ProviderType != "spark_maas" {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	if target.ProviderType == "deepseek" || target.ProviderType == "dashscope" || target.ProviderType == "gemini" || target.ProviderType == "mimo" || target.ProviderType == "mistral" || target.ProviderType == "stepfun" || target.ProviderType == "kimi" || target.ProviderType == "fireworks" || target.ProviderType == "together" || target.ProviderType == "volcengine" {
		path = resolveOpenAICompatiblePath(backend.baseURL, "/chat/completions")
	}
	if target.ProviderType == "groq" {
		// Backend normalization removes only the terminal /v1. Groq's /openai
		// prefix still needs /v1; Gemini's superficially similar prefix does not.
		path = backend.compatiblePath("/chat/completions")
	}
	if target.ProviderType == "openai" || target.ProviderType == "xai" || target.ProviderType == "openrouter" {
		path = resolveOpenAICompatiblePath(backend.baseURL, "/responses")
	}
	// These native protocols retain /v1 even behind a configured proxy whose
	// path happens to end in /openai or /api/v3. A path name is not a provider.
	if target.ProviderType == "together" || target.ProviderType == "siliconflow" {
		path = "/v1/chat/completions"
	}
	if target.ProviderType == "openrouter" {
		path = "/v1/responses"
	}
	if target.ProviderType == "perplexity" {
		path = resolveOpenAICompatiblePath(backend.baseURL, "/agent")
	}
	if target.ProviderType == "azure" {
		path = backend.compatiblePath("/responses")
	}
	if target.ProviderType == "glm" {
		path = resolveGLMAPIPath(backend.baseURL, "chat/completions")
	}
	if target.ProviderType == "qianfan" {
		path = resolveNativeV2Path(backend.baseURL, "/chat/completions")
	}
	if target.ProviderType == "spark_maas" {
		path = resolveNativeV2Path(backend.baseURL, "/chat/completions")
	}
	if target.ProviderType == "spark" || target.ProviderType == "spark_reasoning" {
		var err error
		path, err = sparkAPIPath(target.ProviderType, backend.baseURL, "/chat/completions")
		if err != nil {
			return textbehavior.NormalizedResult{}, err
		}
	}
	if target.ProviderType == chatGPTPlanProvider {
		// The usable set is the reviewed target intersected with the current
		// account's list-visible inventory; a registered row alone never runs.
		if err := p.requireChatGPTPlanAccountModel(ctx, target, resolvedModelID); err != nil {
			return textbehavior.NormalizedResult{}, err
		}
	}
	var body map[string]json.RawMessage
	if json.Unmarshal(serialized.Payload, &body) != nil || body == nil {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	// The adapter owns protocol shape, while the exact composed model remains
	// transport-owned and cannot be supplied in the App's text specification.
	if !nativeGemini {
		body["model"], _ = json.Marshal(backend.requestModelID(resolvedModelID))
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return textbehavior.NormalizedResult{}, MapProviderRequestError(err)
	}
	if target.ProviderType == "anthropic" && resolvedModelID == capabilitydriver.AnthropicSonnet55Model && len(payload) > capabilitydriver.AnthropicMessagesMaxRequestBytes {
		return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	endpoint := backend.baseURL + path
	if sparkMaaSResponses {
		path = "/v1/responses"
		endpoint = strings.TrimSuffix(backend.baseURL, "/v2") + path
	}
	if miniMaxMessages {
		if len(payload) > capabilitydriver.MiniMaxMessagesMaxRequestBytes {
			return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		parsed, parseErr := url.Parse(backend.baseURL)
		if parseErr != nil {
			return textbehavior.NormalizedResult{}, MapProviderRequestError(parseErr)
		}
		prefix := strings.TrimRight(parsed.Path, "/")
		for _, suffix := range []string{"/anthropic/v1", "/anthropic", "/v1"} {
			if strings.HasSuffix(prefix, suffix) {
				prefix = strings.TrimSuffix(prefix, suffix)
				break
			}
		}
		parsed.Path, parsed.RawPath = prefix+"/anthropic/v1/messages", ""
		endpoint, path = parsed.String(), parsed.Path
	}
	if argonGemini {
		if len(payload) > capabilitydriver.GeminiNativeMaxRequestBytes {
			return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		path = "/interactions"
		endpoint = resolveGeminiNativeBaseURL(backend.baseURL) + path
	}
	if nativeGemini {
		if len(payload) > capabilitydriver.GeminiNativeMaxRequestBytes {
			return textbehavior.NormalizedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		path = "/models/" + resolvedModelID + ":generateContent"
		if wireStream {
			path = "/models/" + resolvedModelID + ":streamGenerateContent?alt=sse"
		}
		endpoint = resolveGeminiNativeBaseURL(backend.baseURL) + path
	}
	request, err := backend.newRequest(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	request.Header.Set("Content-Type", serialized.ContentType)
	if nativeGemini || argonGemini {
		request.Header.Del("Authorization")
		request.Header.Set("x-goog-api-key", backend.apiKey)
	}
	if miniMaxMessages || target.ProviderType == "mistral" || target.ProviderType == "stepfun" || target.ProviderType == "fireworks" || target.ProviderType == "openrouter" || target.ProviderType == "together" || target.ProviderType == "siliconflow" || target.ProviderType == "qianfan" || target.ProviderType == "spark" || target.ProviderType == "spark_reasoning" || target.ProviderType == "spark_maas" {
		// These exact protocols use Bearer even when a gateway path contains
		// /anthropic; generic URL heuristics cannot select credential semantics.
		request.Header.Del("x-api-key")
		request.Header.Set("Authorization", "Bearer "+backend.apiKey)
	}
	if wireStream {
		request.Header.Set("Accept", "text/event-stream")
	}
	if err := ctx.Err(); err != nil {
		return textbehavior.NormalizedResult{}, MapProviderRequestError(err)
	}
	started := time.Now()
	response, err := backend.do(observeTextBehaviorDispatch(request))
	if err != nil {
		return textbehavior.NormalizedResult{}, MapProviderRequestError(err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if target.ProviderType == chatGPTPlanProvider {
			body, _ := io.ReadAll(io.LimitReader(response.Body, chatGPTPlanErrorBodyLimit))
			return textbehavior.NormalizedResult{}, chatGPTPlanHTTPError(response.StatusCode, body)
		}
		var providerError map[string]any
		_ = json.NewDecoder(response.Body).Decode(&providerError)
		return textbehavior.NormalizedResult{}, MapProviderHTTPError(response.StatusCode, providerError)
	}
	if !wireStream {
		var body []byte
		var err error
		if nativeGemini || argonGemini || miniMaxMessages {
			body, err = readLimitedResponseBody(response.Body, anthropicMessageStreamLimit)
		} else {
			body, err = io.ReadAll(response.Body)
		}
		if err != nil {
			logProviderStreamFailure(backend.Name, path, started, err)
			return textbehavior.NormalizedResult{}, MapProviderRequestError(err)
		}
		return invocation.ParseNonStream(body)
	}
	return readTextBehaviorSSE(ctx, response.Body, invocation, onDelta, backend.Name, path, started)
}

func readTextBehaviorSSE(ctx context.Context, body io.Reader, invocation *textbehavior.Invocation, onDelta func(textbehavior.OrderedDelta) error, backendName, path string, started time.Time) (textbehavior.NormalizedResult, error) {
	assembler, err := invocation.NewStreamAssembler()
	if err != nil {
		return textbehavior.NormalizedResult{}, err
	}
	failed := func(cause error) (textbehavior.NormalizedResult, error) {
		observed, _ := assembler.Finish()
		return textbehavior.NormalizedResult{Usage: observed.Usage}, cause
	}
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 64*1024), anthropicMessageStreamLimit)
	var data []string
	consume := func() error {
		if len(data) == 0 {
			return nil
		}
		fragment := strings.Join(data, "\n")
		data = nil
		deltas, err := assembler.Append([]byte(fragment))
		if err != nil {
			return err
		}
		activityObserver := textbehavior.ToolCallActivityObserverFromContext(ctx)
		for _, delta := range deltas {
			if onDelta != nil && delta.HasPublicPayload() {
				if err := onDelta(delta); err != nil {
					return err
				}
			} else if delta.HasToolCallActivity() && activityObserver != nil {
				if err := activityObserver(*delta.ToolCallActivity); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for scanner.Scan() {
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			if err := consume(); err != nil {
				return failed(err)
			}
		} else if strings.HasPrefix(line, "data:") {
			data = append(data, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
	if err := scanner.Err(); err != nil {
		logProviderStreamFailure(backendName, path, started, err)
		return failed(MapProviderRequestError(err))
	}
	if err := consume(); err != nil {
		return failed(err)
	}
	if err := ctx.Err(); err != nil {
		return failed(err)
	}
	return assembler.Finish()
}
