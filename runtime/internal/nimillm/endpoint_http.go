package nimillm

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

type originalControlRequestKey struct{}
type outboundTransportKey struct{}
type outboundTransportProviderKey struct{}

// OutboundTransportProvider supplies pooled, proxy-aware endpointsec.OutboundTransport
// instances keyed by allowLoopback policy.
type OutboundTransportProvider interface {
	OutboundTransport(allowLoopback bool) *endpointsec.OutboundTransport
}

var (
	defaultOutboundOnce         sync.Once
	defaultOutboundTransport    *endpointsec.OutboundTransport
	defaultLoopbackOutboundOnce sync.Once
	defaultLoopbackTransport    *endpointsec.OutboundTransport
)

func defaultPooledOutboundTransport(allowLoopback bool) *endpointsec.OutboundTransport {
	if allowLoopback {
		defaultLoopbackOutboundOnce.Do(func() {
			defaultLoopbackTransport = endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
				AllowLoopback: true,
			})
		})
		return defaultLoopbackTransport
	}
	defaultOutboundOnce.Do(func() {
		defaultOutboundTransport = endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
			AllowLoopback: false,
		})
	})
	return defaultOutboundTransport
}

// WithOutboundTransport attaches a pooled proxy-aware endpointsec.OutboundTransport
// to ctx for outbound provider HTTP calls.
func WithOutboundTransport(ctx context.Context, transport *endpointsec.OutboundTransport) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if transport == nil {
		return ctx
	}
	return context.WithValue(ctx, outboundTransportKey{}, transport)
}

// WithOutboundTransportProvider attaches a provider of pooled proxy-aware
// endpointsec.OutboundTransport instances (such as *CloudProvider) to ctx.
func WithOutboundTransportProvider(ctx context.Context, provider OutboundTransportProvider) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if provider == nil {
		return ctx
	}
	return context.WithValue(ctx, outboundTransportProviderKey{}, provider)
}

func resolvePooledOutboundTransport(ctx context.Context, allowLoopback bool) *endpointsec.OutboundTransport {
	if ctx != nil {
		if provider, ok := ctx.Value(outboundTransportProviderKey{}).(OutboundTransportProvider); ok && provider != nil {
			if transport := provider.OutboundTransport(allowLoopback); transport != nil {
				return transport
			}
		}
		if transport, ok := ctx.Value(outboundTransportKey{}).(*endpointsec.OutboundTransport); ok && transport != nil {
			return transport
		}
	}
	return defaultPooledOutboundTransport(allowLoopback)
}

func originalControlRequest(ctx context.Context) context.Context {
	return context.WithValue(ctx, originalControlRequestKey{}, true)
}

func newSecuredHTTPRequest(ctx context.Context, method string, targetURL string, body io.Reader) (*http.Client, *http.Request, error) {
	client, err := newSecuredHTTPClient(ctx, targetURL, allowLoopbackProviderEndpointFromContext(ctx))
	if err != nil {
		return nil, nil, err
	}
	if exact, _ := ctx.Value(originalControlRequestKey{}).(bool); exact {
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}
	request, err := http.NewRequestWithContext(ctx, method, targetURL, body)
	if err != nil {
		return nil, nil, MapProviderRequestError(err)
	}
	return client, request, nil
}

func newSecuredHTTPClient(ctx context.Context, targetURL string, allowLoopback bool) (*http.Client, error) {
	outbound := resolvePooledOutboundTransport(ctx, allowLoopback)
	if err := validateProviderEndpointWithOutbound(ctx, targetURL, allowLoopback, outbound); err != nil {
		return nil, err
	}
	client := httpClientWithOutboundGate(ctx, &http.Client{Timeout: defaultHTTPTimeout})
	origin, _ := url.Parse(strings.TrimSpace(targetURL)) // validated by endpointsec
	client.Transport = &securedHTTPTransport{
		origin:        origin,
		allowLoopback: allowLoopback,
		outbound:      outbound,
		ownedOutbound: false,
	}
	return client, nil
}

func validateProviderEndpointForContext(ctx context.Context, targetURL string, allowLoopback bool) error {
	return validateProviderEndpointWithOutbound(ctx, targetURL, allowLoopback, resolvePooledOutboundTransport(ctx, allowLoopback))
}

func validateProviderEndpointWithOutbound(ctx context.Context, targetURL string, allowLoopback bool, outbound *endpointsec.OutboundTransport) error {
	var proxyResolver *endpointsec.ProxyResolver
	if outbound != nil {
		proxyResolver = outbound.ProxyResolver()
	}
	if err := endpointsec.ValidateEndpointWithProxy(ctx, nil, proxyResolver, targetURL, allowLoopback); err != nil {
		return mapSecuredEndpointValidationError(err)
	}
	return nil
}

func wrapSecuredEndpointForbidden(err error) error {
	return grpcerr.WrapWithReasonCode(
		codes.FailedPrecondition,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
		err,
		grpcerr.ReasonOptions{Message: "provider endpoint is not permitted"},
	)
}

func mapSecuredEndpointValidationError(err error) error {
	if errors.Is(err, endpointsec.ErrDNSResolution) {
		return MapProviderRequestError(err)
	}
	return wrapSecuredEndpointForbidden(err)
}

func mapSecuredTransportError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctx != nil && ctx.Err() != nil && errors.Is(err, ctx.Err()) {
		return ctx.Err()
	}
	if errors.Is(err, endpointsec.ErrEndpointPolicy) {
		return wrapSecuredEndpointForbidden(err)
	}
	if errors.Is(err, endpointsec.ErrDNSResolution) {
		return MapProviderRequestError(err)
	}
	return err
}

// ValidateProviderEndpoint applies the endpoint policy and reports lookup
// failures as provider connection errors.
func ValidateProviderEndpoint(ctx context.Context, targetURL string, allowLoopback bool) error {
	if err := endpointsec.ValidateEndpoint(ctx, targetURL, allowLoopback); err != nil {
		return mapSecuredEndpointValidationError(err)
	}
	return nil
}

func securedProviderTransport(ctx context.Context, targetURL string, allowLoopback bool) (*http.Transport, error) {
	transport, err := endpointsec.NewPinnedTransport(ctx, targetURL, allowLoopback)
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		return nil, mapSecuredEndpointValidationError(err)
	}
	return transport, nil
}

// securedHTTPTransport dispatches outbound provider HTTP requests over a pooled,
// HTTP/2-capable, proxy-aware endpointsec.OutboundTransport while enforcing
// Host header integrity, HTTPS/metadata protections, cross-origin redirect
// credential stripping, and optional Job outbound gates.
// @nimi-authority: rule.nimi.runtime.security-core.r032
// @nimi-authority: rule.nimi.runtime.security-core.r033
// @nimi-authority: rule.nimi.runtime.security-core.r034
// @nimi-authority: rule.nimi.runtime.security-core.r035
type securedHTTPTransport struct {
	origin          *url.URL
	initial         http.RoundTripper
	allowLoopback   bool
	outboundMu      sync.Mutex
	outbound        *endpointsec.OutboundTransport
	ownedOutbound   bool
	initialConsumed atomic.Bool
}

func (t *securedHTTPTransport) ensureOutbound() *endpointsec.OutboundTransport {
	t.outboundMu.Lock()
	defer t.outboundMu.Unlock()
	if t.outbound == nil {
		t.outbound = defaultPooledOutboundTransport(t.allowLoopback)
		t.ownedOutbound = false
	}
	return t.outbound
}

func (t *securedHTTPTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if request == nil || request.URL == nil {
		return nil, wrapSecuredEndpointForbidden(fmt.Errorf("provider request URL is required"))
	}
	if request.Host != "" && !strings.EqualFold(request.Host, request.URL.Host) {
		return nil, fmt.Errorf("provider request Host differs from its validated destination")
	}

	sameOrigin := t.origin != nil && sameProviderHTTPOrigin(request.URL, t.origin)
	if sameOrigin && t.initial != nil && !t.initialConsumed.Swap(true) {
		initialReq := request
		if initialReq.Method != http.MethodGet && initialReq.Method != http.MethodHead && initialReq.Body != nil && initialReq.Body != http.NoBody {
			cloned := initialReq.Clone(initialReq.Context())
			cloned.GetBody = nil
			initialReq = cloned
		}
		return httpClientWithOutboundGate(initialReq.Context(), &http.Client{Transport: t.initial}).Transport.RoundTrip(initialReq)
	}

	dispatchReq := request
	if !sameOrigin {
		next := request.Clone(request.Context())
		next.Header = make(http.Header)
		// Connection credentials and provider-specific headers belong to the
		// original authority. Artifact redirects may carry their own signed URL.
		for _, name := range []string{"Accept", "Accept-Encoding", "Range", "If-Range"} {
			if values := request.Header.Values(name); len(values) > 0 {
				next.Header[name] = append([]string(nil), values...)
			}
		}
		dispatchReq = next
	}

	outbound := t.ensureOutbound()
	baseTransport, preparedReq, err := outbound.TransportForRequest(dispatchReq)
	if err != nil {
		return nil, mapSecuredTransportError(dispatchReq.Context(), err)
	}

	// Clearing GetBody on body-bearing non-GET/HEAD requests ensures http.Transport
	// never silently replays a non-idempotent POST if a peer closes an idle socket,
	// including when an OutboundGate wraps the transport.
	if preparedReq.Method != http.MethodGet && preparedReq.Method != http.MethodHead && preparedReq.Body != nil && preparedReq.Body != http.NoBody {
		cloned := preparedReq.Clone(preparedReq.Context())
		cloned.GetBody = nil
		preparedReq = cloned
	}

	if gate, ok := preparedReq.Context().Value(outboundGateKey{}).(OutboundGate); ok && gate != nil {
		resp, rtErr := httpClientWithOutboundGate(preparedReq.Context(), &http.Client{Transport: baseTransport}).Transport.RoundTrip(preparedReq)
		if rtErr != nil {
			return nil, mapSecuredTransportError(preparedReq.Context(), rtErr)
		}
		return resp, nil
	}

	resp, rtErr := baseTransport.RoundTrip(preparedReq)
	if rtErr != nil {
		return nil, mapSecuredTransportError(preparedReq.Context(), rtErr)
	}
	return resp, nil
}

func sameProviderHTTPOrigin(a, b *url.URL) bool {
	port := func(value *url.URL) string {
		if explicit := value.Port(); explicit != "" {
			return explicit
		}
		if strings.EqualFold(value.Scheme, "https") {
			return "443"
		}
		return "80"
	}
	return strings.EqualFold(a.Scheme, b.Scheme) && strings.EqualFold(a.Hostname(), b.Hostname()) && port(a) == port(b)
}

func (t *securedHTTPTransport) CloseIdleConnections() {
	if closer, ok := t.initial.(interface{ CloseIdleConnections() }); ok {
		closer.CloseIdleConnections()
	}
	t.outboundMu.Lock()
	outbound := t.outbound
	owned := t.ownedOutbound
	t.outboundMu.Unlock()
	if owned && outbound != nil {
		outbound.CloseIdleConnections()
	}
}
