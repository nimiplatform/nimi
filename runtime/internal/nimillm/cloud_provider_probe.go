package nimillm

import (
	"context"
	"strings"
	"sync"
	"time"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/providerregistry"
)

var admittedTokenProbeProviderSet = sync.OnceValues(loadAdmittedTokenProbeProviders)

func loadAdmittedTokenProbeProviders() (map[string]struct{}, error) {
	out := make(map[string]struct{})
	for _, rawProviderID := range providerregistry.TokenProbeProviders {
		providerID := strings.TrimSpace(rawProviderID)
		if providerID == "" {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID)
		}
		record, ok := providerregistry.Lookup(providerID)
		if !ok || record.RuntimePlane != "remote" {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID)
		}
		out[providerID] = struct{}{}
	}
	if _, ok := out["nimillm"]; !ok || len(out) == 0 {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID)
	}
	return out, nil
}

// NormalizeTokenProviderID canonicalizes public token provider identifiers.
func NormalizeTokenProviderID(raw string) (string, error) {
	token := normalizeProbeProviderToken(raw)
	admitted, err := admittedTokenProbeProviderSet()
	if err != nil {
		return "", err
	}
	if token == "" {
		return "nimillm", nil
	}
	if _, ok := admitted[token]; ok {
		return token, nil
	}
	return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
}

// ProbeConnector resolves the provider's exact read-only credential check.
// Native media providers do not inherit the OpenAI-compatible token probe.
func (p *CloudProvider) ProbeConnector(ctx context.Context, providerID string, endpoint string, apiKey string, headers map[string]string) error {
	if p == nil {
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	ctx = WithOutboundTransportProvider(ctx, p)
	if strings.TrimSpace(providerID) == "vidu" {
		return p.probeViduConnector(ctx, endpoint, apiKey)
	}
	if strings.TrimSpace(providerID) == "spaitial" {
		return p.probeSpaitialConnector(ctx, endpoint, apiKey)
	}
	if strings.TrimSpace(providerID) == "worldlabs" {
		return p.probeWorldLabsConnector(ctx, endpoint, apiKey, headers)
	}
	if strings.TrimSpace(providerID) == "azure" {
		return p.probeAzureConnector(ctx, endpoint, apiKey, headers)
	}
	if strings.TrimSpace(providerID) == "bedrock" {
		return p.probeBedrockConnector(ctx, endpoint, apiKey)
	}
	if strings.TrimSpace(providerID) == "loudly" {
		return p.probeLoudlyConnector(ctx, endpoint, apiKey, headers)
	}
	if strings.TrimSpace(providerID) == "mubert" {
		return p.probeMubertConnector(ctx, endpoint, apiKey, headers)
	}
	if strings.TrimSpace(providerID) == "soundverse" {
		return p.probeSoundverseConnector(ctx, endpoint, apiKey, headers)
	}
	if strings.TrimSpace(providerID) == "minimax" {
		return p.probeMiniMaxConnector(ctx, endpoint, apiKey, headers)
	}
	if id := strings.TrimSpace(providerID); id == "kling" || id == "pika" || id == "runway" {
		effectiveEndpoint := strings.TrimSpace(endpoint)
		if effectiveEndpoint == "" {
			if rec, ok := providerregistry.Lookup(id); ok {
				effectiveEndpoint = strings.TrimSpace(rec.DefaultEndpoint)
			}
		}
		sharedOutbound := p.outboundTransportFor(p.allowLoopbackEndpoint)
		backend := probeBackendFromTemplate("cloud-"+id, p.backends[id], effectiveEndpoint, apiKey, headers, p.probeTimeout(), p.allowLoopbackEndpoint, sharedOutbound)
		if backend == nil {
			return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
		}
		return backend.ProbeConnector(ctx)
	}
	if strings.TrimSpace(providerID) == "volcengine_openspeech" {
		return grpcerr.WithReasonCodeOptions(codes.Unimplemented, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED, grpcerr.ReasonOptions{Message: "OpenSpeech does not document a read-only connection check for its speech API Key. Verify the key with an explicitly requested speech task; IAM control APIs use separate credentials", ActionHint: "verify_openspeech_with_explicit_speech_task"})
	}
	backend, _, err := p.ResolveProbeBackend(providerID, endpoint, apiKey, headers)
	if err != nil {
		return err
	}
	return backend.ProbeConnector(ctx)
}

// DiscoverConnectorModels performs explicit Live Discovery (`ListConnectorModels`
// LIVE mode) against the connector's configured endpoint using the secured
// pooled proxy-aware endpointsec OutboundTransport with cross-host redirect
// protection, strictly honoring the Catalog-declared DiscoverySpec.
func (p *CloudProvider) DiscoverConnectorModels(ctx context.Context, providerID string, endpoint string, apiKey string, headers map[string]string, spec DiscoverySpec) ([]ProbeModel, error) {
	if p == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	canonicalProviderID := normalizeProbeProviderToken(providerID)
	if canonicalProviderID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	record, ok := providerregistry.Lookup(canonicalProviderID)
	if !ok || record.RuntimePlane != "remote" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	discoveryTransport := strings.ToLower(strings.TrimSpace(spec.Transport))
	discoveryPath := strings.TrimSpace(spec.Path)
	if record.DiscoveryCacheTTLSeconds <= 0 || discoveryTransport == "" || discoveryTransport == "none" || discoveryPath == "" {
		return nil, grpcerr.WithReasonCodeOptions(
			codes.Unimplemented,
			runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
			grpcerr.ReasonOptions{
				Message:    "provider does not support live model discovery",
				ActionHint: "use_snapshot_catalog_or_direct_model_id",
			},
		)
	}
	effectiveEndpoint := strings.TrimSpace(endpoint)
	if effectiveEndpoint == "" {
		effectiveEndpoint = strings.TrimSpace(record.DefaultEndpoint)
	}
	if effectiveEndpoint == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	}
	if canonicalProviderID == "azure" {
		normalized, err := AzureOpenAIEndpoint(effectiveEndpoint)
		if err != nil {
			return nil, err
		}
		effectiveEndpoint = normalized
	}
	sharedOutbound := p.outboundTransportFor(p.allowLoopbackEndpoint)
	if err := validateProviderEndpointWithOutbound(ctx, effectiveEndpoint, p.allowLoopbackEndpoint, sharedOutbound); err != nil {
		return nil, err
	}
	template := p.backends[canonicalProviderID]
	backend := probeBackendFromTemplate("cloud-"+canonicalProviderID, template, effectiveEndpoint, apiKey, headers, p.probeTimeout(), p.allowLoopbackEndpoint, sharedOutbound)
	if backend == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	backend = backend.WithDiscoverySpec(DiscoverySpec{
		Transport: discoveryTransport,
		Path:      discoveryPath,
	})
	if canonicalProviderID == "azure" {
		backend.azureOpenAI = true
	}
	if canonicalProviderID == "groq" {
		backend.groqOpenAI = true
	}
	return backend.ListModels(ctx)
}

func normalizeProbeProviderToken(raw string) string {
	value := strings.TrimSpace(strings.ToLower(raw))
	value = strings.TrimPrefix(value, "cloud-")
	value = strings.TrimPrefix(value, "cloud_")
	value = strings.ReplaceAll(value, "-", "_")
	if value == "" {
		return ""
	}
	return value
}

// ResolveProbeBackend resolves a cloud backend for token provider probing.
func (p *CloudProvider) ResolveProbeBackend(providerID string, endpoint string, apiKey string, headers map[string]string) (*Backend, string, error) {
	canonicalProviderID, err := NormalizeTokenProviderID(providerID)
	if err != nil {
		return nil, "", err
	}

	template := p.backends[canonicalProviderID]
	backendName := "cloud-" + canonicalProviderID
	sharedOutbound := p.outboundTransportFor(p.allowLoopbackEndpoint)
	backend := probeBackendFromTemplate(backendName, template, endpoint, apiKey, headers, p.probeTimeout(), p.allowLoopbackEndpoint, sharedOutbound)
	if backend == nil {
		return nil, "", grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if canonicalProviderID == "azure" {
		backend.azureOpenAI = true
	}
	if canonicalProviderID == "groq" {
		backend.groqOpenAI = true
	}
	return backend, canonicalProviderID, nil
}

func (p *CloudProvider) probeTimeout() time.Duration {
	if p != nil && p.httpTimeout > 0 {
		return p.httpTimeout
	}
	return defaultHTTPTimeout
}

func probeBackendFromTemplate(name string, template *Backend, endpoint string, apiKey string, headers map[string]string, timeout time.Duration, allowLoopback bool, sharedOutbound *endpointsec.OutboundTransport) *Backend {
	normalizedEndpoint := strings.TrimSpace(endpoint)
	normalizedAPIKey := strings.TrimSpace(apiKey)
	if template != nil {
		if normalizedEndpoint == "" && normalizedAPIKey == "" && headers == nil {
			return template
		}
		return template.WithRequestOverridesAndHeadersWithPolicy(normalizedEndpoint, normalizedAPIKey, headers, allowLoopback)
	}
	if normalizedEndpoint == "" {
		return nil
	}
	return newSecuredBackendWithOutbound(name, normalizedEndpoint, normalizedAPIKey, headers, timeout, allowLoopback, sharedOutbound)
}
