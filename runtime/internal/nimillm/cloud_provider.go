package nimillm

import (
	"context"
	"net/url"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/bedrocktarget"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textwire"
)

// ValidateAPIKeyEncoding checks documented compound-secret syntax before a
// managed connection is written. Actual credential validity remains provider
// owned. Dispatch still parses restored and inline credentials at its boundary.
func ValidateAPIKeyEncoding(provider, apiKey string) error {
	if provider == "mubert" && mubertHeaders(MediaAdapterConfig{APIKey: apiKey}) == nil {
		return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONNECTOR_INVALID, grpcerr.ReasonOptions{Message: mubertCredentialFormatMessage, ActionHint: "provide_mubert_customer_id_and_access_token", Metadata: map[string]string{"input_format": "mubert-customer-pair-v1"}})
	}
	return nil
}

// CloudProvider executes only an exact caller-owned connector target. The
// backend map remains probe/configuration substrate; it is never ranked or
// selected from model text.
type CloudProvider struct {
	backends    map[string]*Backend
	httpTimeout time.Duration

	allowLoopbackEndpoint bool
	chatGPTPlanInventory  *chatGPTPlanInventoryCache
	proxyResolver         *endpointsec.ProxyResolver
	outboundTransport     *endpointsec.OutboundTransport
	loopbackTransport     *endpointsec.OutboundTransport
}

// NewCloudProvider creates a CloudProvider from the given config.
func NewCloudProvider(cfg CloudConfig) *CloudProvider {
	proxyResolver := endpointsec.NewProxyResolver(cfg.ProxyConfig)
	outboundTransport := endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
		AllowLoopback: false,
		ProxyResolver: proxyResolver,
	})
	loopbackTransport := endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
		AllowLoopback: true,
		ProxyResolver: proxyResolver,
	})
	probeTransport := outboundTransport
	if cfg.AllowLoopbackEndpoint {
		probeTransport = loopbackTransport
	}

	backends := make(map[string]*Backend, len(cfg.Providers))
	for providerID, creds := range cfg.Providers {
		canonical := ResolveProviderAlias(providerID)
		if canonical == "" {
			continue
		}
		backendName := "cloud-" + canonical
		baseURL := creds.BaseURL
		if canonical == "azure" {
			var err error
			baseURL, err = AzureOpenAIEndpoint(baseURL)
			if err != nil {
				continue
			}
		}
		if canonical == "bedrock" {
			var err error
			baseURL, err = bedrocktarget.Endpoint(baseURL)
			if err != nil {
				continue
			}
		}
		b := newSecuredBackendWithOutbound(backendName, baseURL, creds.APIKey, creds.Headers, cfg.HTTPTimeout, cfg.AllowLoopbackEndpoint, probeTransport)
		if b != nil {
			b.azureOpenAI = canonical == "azure"
			b.groqOpenAI = canonical == "groq"
			backends[canonical] = b
		}
	}
	return &CloudProvider{
		backends:              backends,
		httpTimeout:           cfg.HTTPTimeout,
		allowLoopbackEndpoint: cfg.AllowLoopbackEndpoint,
		chatGPTPlanInventory:  newChatGPTPlanInventoryCache(),
		proxyResolver:         proxyResolver,
		outboundTransport:     outboundTransport,
		loopbackTransport:     loopbackTransport,
	}
}

func (p *CloudProvider) outboundTransportFor(allowLoopback bool) *endpointsec.OutboundTransport {
	if p == nil {
		return nil
	}
	if allowLoopback {
		return p.loopbackTransport
	}
	return p.outboundTransport
}

// CloseIdleConnections closes all idle outbound HTTP connections held by this
// CloudProvider's pooled outbound transports and probe backends.
func (p *CloudProvider) CloseIdleConnections() {
	if p == nil {
		return
	}
	if p.outboundTransport != nil {
		p.outboundTransport.CloseIdleConnections()
	}
	if p.loopbackTransport != nil {
		p.loopbackTransport.CloseIdleConnections()
	}
	for _, b := range p.backends {
		if b != nil && b.client != nil {
			b.client.CloseIdleConnections()
		}
	}
}

// Route returns the route policy for cloud.
func (p *CloudProvider) Route() runtimev1.RoutePolicy {
	return runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD
}

// GenerateTextScenarioWithTarget executes one exact connector target.
func (p *CloudProvider) GenerateTextScenarioWithTarget(
	ctx context.Context,
	modelID string,
	spec *runtimev1.TextGenerateScenarioSpec,
	_ string,
	target *RemoteTarget,
	directives textwire.Directives,
) (string, []*runtimev1.ToolCall, *runtimev1.UsageStats, runtimev1.FinishReason, error) {
	if spec == nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if target == nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if target.ProviderType == "bedrock" {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	backend, resolvedModelID := p.resolveBackendForTarget(modelID, target)
	if backend == nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	params := BuildTextGenParams(spec)
	wireFields, err := resolveTextWireFields(target.ProviderType, directives)
	if err != nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	params.wireFields = wireFields
	text, toolCalls, usage, finish, err := backend.GenerateText(ctx, resolvedModelID, spec.GetInput(), spec.GetSystemPrompt(), spec.GetTemperature(), spec.GetTopP(), spec.GetMaxTokens(), params)
	if err != nil {
		return "", nil, nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	return text, toolCalls, usage, finish, nil
}

// EmbedWithTarget executes one exact connector target.
func (p *CloudProvider) EmbedWithTarget(ctx context.Context, modelID string, inputs []string, dimensions *uint32, protocol capabilitydriver.CloudEmbedProtocol, purpose runtimev1.TextEmbedPurpose, target *RemoteTarget) ([]*structpb.ListValue, *runtimev1.UsageStats, error) {
	if target == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	backend, resolvedModelID := p.resolveBackendForTarget(modelID, target)
	if backend == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	switch protocol {
	case capabilitydriver.CloudEmbedProtocolVolcengineV1:
		if target.ProviderType != "volcengine" || !capabilitydriver.IsVolcengineEmbeddingModel(resolvedModelID) {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		return backend.EmbedVolcengine(ctx, resolvedModelID, inputs, dimensions, purpose)
	case capabilitydriver.CloudEmbedProtocolQianfanV2:
		if target.ProviderType != "qianfan" || resolvedModelID != "embedding-v1" || dimensions != nil {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		return backend.EmbedQianfan(ctx, resolvedModelID, inputs)
	case capabilitydriver.CloudEmbedProtocolSiliconFlowV1:
		if target.ProviderType != "siliconflow" || capabilitydriver.SiliconFlowEmbedDimensions(resolvedModelID) == 0 {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		return backend.EmbedSiliconFlow(ctx, resolvedModelID, inputs, dimensions)
	case capabilitydriver.CloudEmbedProtocolOpenRouterV1:
		if target.ProviderType != "openrouter" || capabilitydriver.OpenRouterEmbedDimensions(resolvedModelID) == 0 {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		return backend.EmbedOpenRouter(ctx, resolvedModelID, inputs, dimensions, purpose)
	case capabilitydriver.CloudEmbedProtocolCohereV2:
		if target.ProviderType != "cohere" || (resolvedModelID != "embed-v5.0-pro" && resolvedModelID != "embed-v5.0-fast") {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		return backend.EmbedCohereV2(ctx, resolvedModelID, inputs, dimensions, purpose)
	case capabilitydriver.CloudEmbedProtocolGeminiV1:
		if target.ProviderType != "gemini" || resolvedModelID != capabilitydriver.GeminiEmbedding2ModelID {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		return backend.EmbedGeminiNative(ctx, resolvedModelID, inputs, dimensions)
	case capabilitydriver.CloudEmbedProtocolCompatibleV1:
		if target.ProviderType == "volcengine" && capabilitydriver.IsVolcengineEmbeddingModel(resolvedModelID) {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		if target.ProviderType == "qianfan" && resolvedModelID == "embedding-v1" || target.ProviderType == "gemini" && resolvedModelID == capabilitydriver.GeminiEmbedding2ModelID || target.ProviderType == "cohere" && (resolvedModelID == "embed-v5.0-pro" || resolvedModelID == "embed-v5.0-fast") {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		return backend.Embed(ctx, resolvedModelID, inputs, dimensions)
	default:
		return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
}

// StreamGenerateTextScenarioWithTarget executes one exact connector target.
func (p *CloudProvider) StreamGenerateTextScenarioWithTarget(
	ctx context.Context,
	modelID string,
	spec *runtimev1.TextGenerateScenarioSpec,
	onDelta func(string) error,
	target *RemoteTarget,
	directives textwire.Directives,
) (*runtimev1.UsageStats, runtimev1.FinishReason, error) {
	if spec == nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if target == nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if target.ProviderType == "bedrock" {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	backend, resolvedModelID := p.resolveBackendForTarget(modelID, target)
	if backend == nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	params := BuildTextGenParams(spec)
	wireFields, err := resolveTextWireFields(target.ProviderType, directives)
	if err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_ERROR, err
	}
	params.wireFields = wireFields
	return backend.StreamGenerateText(ctx, resolvedModelID, spec.GetInput(), spec.GetSystemPrompt(), spec.GetTemperature(), spec.GetTopP(), spec.GetMaxTokens(), params, onDelta)
}

// ResolveMediaBackendWithTarget resolves one exact connector target.
func (p *CloudProvider) ResolveMediaBackendWithTarget(modelID string, target *RemoteTarget) (*Backend, string) {
	return p.resolveBackendForTarget(modelID, target)
}

// resolveBackendForTarget composes one exact provider/model target. It never
// parses model prefixes, consults registry hints, or chooses a configured
// backend by order.
func (p *CloudProvider) resolveBackendForTarget(modelID string, target *RemoteTarget) (*Backend, string) {
	if target == nil {
		return nil, ""
	}
	canonical := ResolveProviderAlias(target.ProviderType)
	if canonical == "" || canonical != target.ProviderType {
		return nil, ""
	}
	resolvedModelID, ok := resolveRemoteTargetModelID(modelID, target.ProviderModelID)
	if !ok {
		return nil, resolvedModelID
	}
	return p.backendFromTarget(target), resolvedModelID
}

func resolveRemoteTargetModelID(modelID string, boundProviderModelID string) (string, bool) {
	bound := strings.TrimSpace(boundProviderModelID)
	requested := strings.TrimSpace(modelID)
	if bound == "" || bound != boundProviderModelID || requested == "" || requested != modelID || requested != bound {
		return bound, false
	}
	return bound, true
}

// backendFromTarget creates an execution backend only from the exact target.
// Configured backends are probe substrate and can never contribute an endpoint,
// credential, or header to execution.
func (p *CloudProvider) backendFromTarget(target *RemoteTarget) *Backend {
	if target == nil || target.Endpoint == "" || target.Endpoint != strings.TrimSpace(target.Endpoint) {
		return nil
	}
	allowLoopback := p.allowLoopbackEndpoint || target.AllowLoopback
	endpoint := target.Endpoint
	if target.ProviderType == "bedrock" {
		if !bedrocktarget.ValidInvocation(target.ProviderModelID, target.BedrockInvocationModelID) {
			return nil
		}
		var err error
		endpoint, err = bedrocktarget.Endpoint(endpoint)
		if err != nil {
			return nil
		}
		if !bedrocktarget.InvocationRegionAllowed(endpoint, target.ProviderModelID, target.BedrockInvocationModelID) {
			return nil
		}
	}
	if target.ProviderType == "azure" {
		if target.AzureDeploymentName == "" {
			return nil
		}
		var err error
		endpoint, err = AzureOpenAIEndpoint(endpoint)
		if err != nil {
			return nil
		}
	}
	if target.ProviderType == chatGPTPlanProvider && !chatGPTPlanTargetEndpointAllowed(target, p.allowLoopbackEndpoint) {
		return nil
	}
	backend := p.newTargetBackend(
		"cloud-"+target.ProviderType,
		endpoint,
		target,
		p.probeTimeout(),
		allowLoopback,
	)
	if backend != nil && target.ProviderType == "azure" {
		backend.azureOpenAI = true
		backend.modelDeployment = target.AzureDeploymentName
	}
	if backend != nil && target.ProviderType == "groq" {
		backend.groqOpenAI = true
	}
	if backend != nil && target.ProviderType == "bedrock" {
		backend.modelDeployment = target.BedrockInvocationModelID
	}
	if target.ProviderType == chatGPTPlanProvider {
		// SIWC tokens reach only the fixed public resource, never a redirect.
		return backend.withoutRedirects()
	}
	return backend
}

func (p *CloudProvider) newTargetBackend(name string, baseURL string, target *RemoteTarget, timeout time.Duration, allowLoopback bool) *Backend {
	normalized := normalizeBackendBaseURL(baseURL)
	if normalized == "" {
		return nil
	}
	// The transport validates the actual URL using the request context before
	// every send. Constructing the backend does not resolve its origin.
	origin, err := url.Parse(normalized)
	if err != nil {
		return nil
	}
	transport := &securedHTTPTransport{
		origin:        origin,
		allowLoopback: allowLoopback,
		outbound:      p.outboundTransportFor(allowLoopback),
	}
	return newBackend(name, normalized, target.APIKey, target.Headers, timeout, transport, true, allowLoopback)
}
