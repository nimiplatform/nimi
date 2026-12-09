package nimillm

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
)

const defaultHTTPTimeout = 5 * time.Minute

// @nimi-authority: definition.nimi.runtime.ai-provider.nimillm-plane
// Backend is a secured HTTP substrate used by probe/discovery flows and the
// local SpeechExecutionHost. Cloud AI inference runs exclusively through
// canonical L2 dialects.
type Backend struct {
	// Exact provider-native facts captured by CloudProvider, never App flags.
	azureOpenAI        bool
	groqOpenAI         bool
	modelDeployment    string
	discoveryTransport string
	discoveryPath      string
	Name               string
	baseURL            string
	rawBaseURL         string
	apiKey             string
	headers            map[string]string
	client             *http.Client

	// Security controls for outbound endpoint validation.
	enforceEndpointSecurity bool
	allowLoopbackEndpoint   bool
	// endpointResolve is how long resolving and pinning the endpoint took when
	// this backend was created; it is reported with each request's diagnostics.
	endpointResolve time.Duration
}

// NewBackend creates a new HTTP backend. Returns nil if baseURL is empty.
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
	rawBase := strings.TrimRight(strings.TrimSpace(baseURL), "/")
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
	backend := newBackend(name, rawBase, apiKey, headers, timeout, transport, true, allowLoopback)
	if backend != nil {
		backend.endpointResolve = time.Since(started)
	}
	return backend
}

func newBackend(name string, baseURL string, apiKey string, headers map[string]string, timeout time.Duration, transport http.RoundTripper, secure bool, allowLoopback bool) *Backend {
	rawBase := strings.TrimRight(strings.TrimSpace(baseURL), "/")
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
		rawBaseURL:              rawBase,
		apiKey:                  strings.TrimSpace(apiKey),
		headers:                 cloneProviderHeaders(headers),
		client:                  client,
		enforceEndpointSecurity: secure,
		allowLoopbackEndpoint:   allowLoopback,
	}
}

func normalizeBackendBaseURL(baseURL string) string {
	trimmed := strings.TrimSuffix(strings.TrimSpace(baseURL), "/")
	// Strip trailing /v1 to prevent double-versioned paths.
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
	rawEndpoint := strings.TrimRight(strings.TrimSpace(endpoint), "/")
	normalizedEndpoint := normalizeBackendBaseURL(endpoint)
	if normalizedEndpoint == "" {
		normalizedEndpoint = b.baseURL
		rawEndpoint = b.rawBaseURL
		if rawEndpoint == "" {
			rawEndpoint = b.baseURL
		}
	}
	normalizedAPIKey := strings.TrimSpace(apiKey)
	resolvedHeaders := cloneProviderHeaders(headers)
	if headers == nil {
		resolvedHeaders = cloneProviderHeaders(b.headers)
	}
	currentRawBase := b.rawBaseURL
	if currentRawBase == "" {
		currentRawBase = b.baseURL
	}
	if normalizedEndpoint == b.baseURL &&
		rawEndpoint == currentRawBase &&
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
		clone := newSecuredBackendWithOutbound(b.Name, rawEndpoint, normalizedAPIKey, resolvedHeaders, b.timeout(), allowLoopback, sharedOutbound)
		if clone != nil {
			clone.azureOpenAI = b.azureOpenAI
			clone.groqOpenAI = b.groqOpenAI
			clone.modelDeployment = b.modelDeployment
			clone.discoveryTransport = b.discoveryTransport
			clone.discoveryPath = b.discoveryPath
		}
		return clone
	}
	clone := *b
	clone.baseURL = normalizedEndpoint
	clone.rawBaseURL = rawEndpoint
	clone.apiKey = normalizedAPIKey
	clone.headers = resolvedHeaders
	clone.allowLoopbackEndpoint = allowLoopback
	return &clone
}

func (b *Backend) discoveryBaseURL() string {
	if b == nil {
		return ""
	}
	if strings.TrimSpace(b.rawBaseURL) != "" {
		return strings.TrimRight(strings.TrimSpace(b.rawBaseURL), "/")
	}
	return strings.TrimRight(strings.TrimSpace(b.baseURL), "/")
}

// WithDiscoverySpec returns a shallow clone pinned to the Catalog-declared
// discovery transport and path.
func (b *Backend) WithDiscoverySpec(spec DiscoverySpec) *Backend {
	if b == nil {
		return nil
	}
	clone := *b
	clone.discoveryTransport = strings.ToLower(strings.TrimSpace(spec.Transport))
	clone.discoveryPath = strings.TrimSpace(spec.Path)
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
		if err := validateProviderEndpointForContext(ctx, endpoint, b.allowLoopbackEndpoint); err != nil {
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
		request.Header.Del("Authorization")
		request.Header.Set("anthropic-version", anthropicVersionHeaderValue)
		request.Header.Set("x-api-key", apiKey)
		return
	}
	request.Header.Set("Authorization", "Bearer "+apiKey)
}
