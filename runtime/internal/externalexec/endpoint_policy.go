package externalexec

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const (
	defaultDialTimeout             = 10 * time.Second
	defaultTLSHandshakeWait        = 10 * time.Second
	maxDownloadRedirects           = 5
	defaultTransportPoolMaxEntries = 16
	defaultTransportPoolTTL        = 2 * time.Minute
)

var (
	// ErrEndpointPolicyRejected reports that an ExternalExecutor endpoint URL
	// violates its declared locality, scheme, or IP safety policy.
	ErrEndpointPolicyRejected = errors.New("externalexec: endpoint rejected by locality policy")
	// ErrEndpointDNSResolution reports that DNS resolution failed for an endpoint host.
	ErrEndpointDNSResolution = errors.New("externalexec: endpoint DNS resolution failed")
	// ErrRedirectPolicyRejected reports that an artifact download redirect violated
	// the HTTPS, hop-limit, status-code, or destination-address policy.
	ErrRedirectPolicyRejected = errors.New("externalexec: redirect rejected by download policy")
)

var (
	prefixIPv4ThisNetwork = netip.MustParsePrefix("0.0.0.0/8")
	prefixIPv4RFC1918A    = netip.MustParsePrefix("10.0.0.0/8")
	prefixIPv4RFC1918B    = netip.MustParsePrefix("172.16.0.0/12")
	prefixIPv4RFC1918C    = netip.MustParsePrefix("192.168.0.0/16")
	prefixIPv4CGNAT       = netip.MustParsePrefix("100.64.0.0/10")
	prefixIPv4LinkLocal   = netip.MustParsePrefix("169.254.0.0/16")
	prefixIPv4FakeIP      = netip.MustParsePrefix("198.18.0.0/15")
	prefixIPv4Reserved    = netip.MustParsePrefix("240.0.0.0/4")
	addrIPv4Broadcast     = netip.AddrFrom4([4]byte{255, 255, 255, 255})
	prefixIPv6ULA         = netip.MustParsePrefix("fc00::/7")
	prefixIPv6LinkLocal   = netip.MustParsePrefix("fe80::/10")
	addrAWSEC2MetadataV6  = netip.MustParseAddr("fd00:ec2::254")
)

var strippedRedirectHeaders = []string{
	"Authorization",
	"Cookie",
	"Proxy-Authorization",
	"X-Api-Key",
	"Api-Key",
}

// HostResolver resolves hostnames to IP strings before outbound requests.
type HostResolver interface {
	LookupHost(ctx context.Context, host string) ([]string, error)
}

// ClientOptions configures optional resolver, dialer, trust-root, or proxy
// overrides. Production callers leave it zero to inherit the layered
// endpointsec proxy resolver (configured -> env -> OS system proxy).
type ClientOptions struct {
	Resolver      HostResolver
	DialFn        func(ctx context.Context, network, addr string) (net.Conn, error)
	RootCAs       *x509.CertPool
	ProxyConfig   endpointsec.ProxyConfig
	ProxyResolver *endpointsec.ProxyResolver
}

var (
	defaultProxyResolverOnce     sync.Once
	defaultProxyResolver         *endpointsec.ProxyResolver
	defaultNoOSProxyResolverOnce sync.Once
	defaultNoOSProxyResolver     *endpointsec.ProxyResolver
)

func cachedDefaultProxyResolver(disableOSProxy bool) *endpointsec.ProxyResolver {
	if disableOSProxy {
		defaultNoOSProxyResolverOnce.Do(func() {
			defaultNoOSProxyResolver = endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{
				DisableOSProxy: true,
			})
		})
		return defaultNoOSProxyResolver
	}
	defaultProxyResolverOnce.Do(func() {
		defaultProxyResolver = endpointsec.NewProxyResolver(endpointsec.ProxyConfig{})
	})
	return defaultProxyResolver
}

func (opts ClientOptions) effectiveProxyResolver() *endpointsec.ProxyResolver {
	if opts.ProxyResolver != nil {
		return opts.ProxyResolver
	}
	if opts.ProxyConfig != (endpointsec.ProxyConfig{}) {
		return endpointsec.NewProxyResolver(opts.ProxyConfig)
	}
	if opts.Resolver != nil || opts.DialFn != nil {
		// Keep tests with custom resolver/dialer deterministic without pulling
		// host developer OS proxy settings, while still honoring process env vars.
		return cachedDefaultProxyResolver(true)
	}
	return cachedDefaultProxyResolver(false)
}

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-endpoint-policy
// ValidateBaseURLOffline validates and canonicalizes a registered ExternalExecutor
// base_url according to its declared locality WITHOUT performing a synchronous DNS
// probe, allowing users to save or update configurations offline.
//
// Syntax, scheme, userinfo, query/fragment, cloud metadata hostnames, same_host
// loopback hostname constraints, and literal IP locality rules are enforced
// immediately; DNS-backed hostnames are validated at test/dispatch time.
func ValidateBaseURLOffline(locality Locality, rawURL string) (string, error) {
	parsed, err := validateExternalURLOffline(locality, rawURL, false, false)
	if err != nil {
		return "", err
	}
	return canonicalBaseURL(parsed), nil
}

// ValidateBaseURLForDispatch validates and canonicalizes base_url for live test,
// discovery, or execution dispatch. When a layered proxy applies to a non-same_host
// DNS hostname, local DNS resolution is not forced because the proxy resolves it.
func ValidateBaseURLForDispatch(
	ctx context.Context,
	resolver HostResolver,
	proxyResolver *endpointsec.ProxyResolver,
	locality Locality,
	rawURL string,
) (string, error) {
	parsed, err := validateExternalURLOffline(locality, rawURL, false, false)
	if err != nil {
		return "", err
	}
	if _, parseErr := netip.ParseAddr(strings.TrimSpace(parsed.Hostname())); parseErr == nil {
		return canonicalBaseURL(parsed), nil
	}
	if locality != LocalitySameHost {
		pr := proxyResolver
		if pr == nil {
			pr = cachedDefaultProxyResolver(resolver != nil)
		}
		if proxyURL, proxyErr := pr.ProxyURLForTarget(ctx, parsed); proxyErr != nil {
			return "", wrapEndpointPolicyError(proxyErr)
		} else if proxyURL != nil {
			return canonicalBaseURL(parsed), nil
		}
	}
	return ValidateBaseURLWithResolver(ctx, resolver, locality, rawURL)
}

func canonicalBaseURL(parsed *url.URL) string {
	canonical := *parsed
	canonical.Path = strings.TrimRight(canonical.Path, "/")
	canonical.RawPath = ""
	return canonical.String()
}

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-endpoint-policy
// ValidateBaseURL validates and canonicalizes a registered ExternalExecutor base_url
// according to its declared locality, including live DNS resolution.
func ValidateBaseURL(ctx context.Context, locality Locality, rawURL string) (string, error) {
	return ValidateBaseURLWithResolver(ctx, nil, locality, rawURL)
}

// ValidateBaseURLWithResolver validates and canonicalizes a registered base_url using resolver.
func ValidateBaseURLWithResolver(ctx context.Context, resolver HostResolver, locality Locality, rawURL string) (string, error) {
	parsed, _, err := resolveValidatedURL(ctx, resolver, locality, rawURL, false, false)
	if err != nil {
		return "", err
	}
	return canonicalBaseURL(parsed), nil
}

// ValidateEndpoint validates an outbound HTTP(S) target URL under locality.
func ValidateEndpoint(ctx context.Context, locality Locality, rawURL string) error {
	_, _, err := ResolveValidatedEndpoint(ctx, nil, locality, rawURL)
	return err
}

// ValidateWebSocketURL validates an origin-derived WebSocket URL under locality.
// same_host and lan admit ws or wss; cloud admits wss only.
func ValidateWebSocketURL(ctx context.Context, locality Locality, rawURL string) error {
	_, _, err := resolveValidatedURL(ctx, nil, locality, rawURL, true, true)
	return err
}

// ResolveValidatedEndpoint validates rawURL under locality and returns the
// normalized URL plus all validated peer IP addresses.
func ResolveValidatedEndpoint(ctx context.Context, resolver HostResolver, locality Locality, rawURL string) (*url.URL, []string, error) {
	return resolveValidatedURL(ctx, resolver, locality, rawURL, true, false)
}

// NewPinnedTransport constructs a pooled, HTTP/2-capable, proxy-aware *http.Transport
// for rawURL under locality.
func NewPinnedTransport(ctx context.Context, locality Locality, rawURL string) (*http.Transport, error) {
	return NewPinnedTransportWithOptions(ctx, locality, rawURL, ClientOptions{})
}

// NewPinnedTransportWithOptions constructs a pooled, HTTP/2-capable *http.Transport
// with custom options (routing through layered proxy when applicable for lan/cloud,
// or dialing validated locality-checked IPs directly).
func NewPinnedTransportWithOptions(ctx context.Context, locality Locality, rawURL string, opts ClientOptions) (*http.Transport, error) {
	parsed, err := validateExternalURLOffline(locality, rawURL, true, false)
	if err != nil {
		return nil, err
	}
	if locality != LocalitySameHost {
		pr := opts.effectiveProxyResolver()
		if proxyURL, proxyErr := pr.ProxyURLForTarget(ctx, parsed); proxyErr != nil {
			return nil, wrapEndpointPolicyError(proxyErr)
		} else if proxyURL != nil {
			return buildProxiedTransport(parsed, proxyURL, opts), nil
		}
	}
	parsed, safeIPs, err := ResolveValidatedEndpoint(ctx, opts.Resolver, locality, rawURL)
	if err != nil {
		return nil, err
	}
	return buildPinnedTransport(parsed, safeIPs, opts), nil
}

// NewPinnedDialContext validates rawURL (HTTP/HTTPS or WS/WSS) under locality
// and returns a validated DialContext plus TLSConfig suitable for WebSocket dialers.
func NewPinnedDialContext(ctx context.Context, locality Locality, rawURL string, isWebSocket bool) (func(ctx context.Context, network, addr string) (net.Conn, error), *tls.Config, error) {
	return NewPinnedDialContextWithOptions(ctx, locality, rawURL, isWebSocket, ClientOptions{})
}

// NewPinnedDialContextWithOptions validates rawURL and returns a validated DialContext plus TLSConfig.
// For non-same_host localities, it resolves outbound proxies through the exact same
// ProxyResolver as NewPinnedTransportWithOptions and tunnels through HTTP/HTTPS CONNECT
// or SOCKS5 without local DNS queries for remote target hostnames.
func NewPinnedDialContextWithOptions(ctx context.Context, locality Locality, rawURL string, isWebSocket bool, opts ClientOptions) (func(ctx context.Context, network, addr string) (net.Conn, error), *tls.Config, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	parsed, err := validateExternalURLOffline(locality, rawURL, true, isWebSocket)
	if err != nil {
		return nil, nil, err
	}
	var tlsCfg *tls.Config
	if parsed.Scheme == "https" || parsed.Scheme == "wss" {
		tlsCfg = &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: parsed.Hostname(),
			RootCAs:    opts.RootCAs,
		}
	}
	if locality != LocalitySameHost {
		pr := opts.effectiveProxyResolver()
		if proxyURL, proxyErr := pr.ProxyURLForTarget(ctx, parsed); proxyErr != nil {
			return nil, nil, wrapEndpointPolicyError(proxyErr)
		} else if proxyURL != nil {
			dialFn, tunnelErr := buildProxiedDialFunc(parsed, proxyURL, opts)
			if tunnelErr != nil {
				return nil, nil, wrapEndpointPolicyError(tunnelErr)
			}
			return dialFn, tlsCfg, nil
		}
	}
	parsed, safeIPs, err := resolveValidatedURL(ctx, opts.Resolver, locality, rawURL, true, isWebSocket)
	if err != nil {
		return nil, nil, err
	}
	return buildPinnedDialFunc(parsed, safeIPs, opts.DialFn), tlsCfg, nil
}

// NewPinnedClient builds a pooled, HTTP/2-capable, proxy-aware *http.Client for API
// calls to an ExternalExecutor origin. Redirects are unconditionally refused, and
// requests are confined to the validated origin.
func NewPinnedClient(ctx context.Context, locality Locality, rawURL string, timeout time.Duration) (*http.Client, error) {
	return NewPinnedClientWithOptions(ctx, locality, rawURL, timeout, ClientOptions{})
}

func refuseAPIRedirect(*http.Request, []*http.Request) error {
	return wrapRedirectPolicyError(errors.New("redirects are not permitted on API control requests"))
}

// NewPinnedClientWithOptions builds an origin-confined *http.Client with custom options.
func NewPinnedClientWithOptions(ctx context.Context, locality Locality, rawURL string, timeout time.Duration, opts ClientOptions) (*http.Client, error) {
	parsed, err := validateExternalURLOffline(locality, rawURL, true, false)
	if err != nil {
		return nil, err
	}
	transport, err := NewPinnedTransportWithOptions(ctx, locality, rawURL, opts)
	if err != nil {
		return nil, err
	}
	return &http.Client{
		Timeout: timeout,
		Transport: &originConfinedTransport{
			origin:    parsed,
			transport: guardTransportAttempts(transport),
		},
		CheckRedirect: refuseAPIRedirect,
	}, nil
}

type transportPoolKey struct {
	locality Locality
	origin   string
}

type pooledTransportEntry struct {
	rt        *originConfinedTransport
	createdAt time.Time
	lastUsed  time.Time
}

// PinnedClientPool caches bounded origin-confined http.RoundTripper instances
// keyed by (locality, canonical origin) so repeated API requests reuse keep-alive
// connections without recreating Transports or redoing DNS lookups per call.
// Every request still enforces outbound admission, Host-header matching, origin
// confinement, and redirect refusal.
type PinnedClientPool struct {
	mu         sync.Mutex
	opts       ClientOptions
	maxEntries int
	ttl        time.Duration
	now        func() time.Time
	entries    map[transportPoolKey]*pooledTransportEntry
}

// NewPinnedClientPool constructs a bounded pool of origin-confined API transports.
func NewPinnedClientPool(opts ClientOptions, maxEntries int, ttl time.Duration, now func() time.Time) *PinnedClientPool {
	if maxEntries <= 0 {
		maxEntries = defaultTransportPoolMaxEntries
	}
	if ttl <= 0 {
		ttl = defaultTransportPoolTTL
	}
	if now == nil {
		now = time.Now
	}
	if opts.ProxyResolver == nil {
		opts.ProxyResolver = opts.effectiveProxyResolver()
	}
	return &PinnedClientPool{
		opts:       opts,
		maxEntries: maxEntries,
		ttl:        ttl,
		now:        now,
		entries:    make(map[transportPoolKey]*pooledTransportEntry),
	}
}

func canonicalOriginKey(parsed *url.URL) string {
	return strings.ToLower(strings.TrimSpace(parsed.Scheme)) + "://" +
		net.JoinHostPort(strings.ToLower(strings.TrimSpace(parsed.Hostname())), defaultPortForURL(parsed))
}

// Client returns an origin-confined *http.Client backed by a pooled RoundTripper
// for (locality, rawURL). Callers must NOT call CloseIdleConnections per request.
func (p *PinnedClientPool) Client(ctx context.Context, locality Locality, rawURL string, timeout time.Duration) (*http.Client, error) {
	parsed, err := validateExternalURLOffline(locality, rawURL, true, false)
	if err != nil {
		return nil, err
	}
	key := transportPoolKey{
		locality: locality,
		origin:   canonicalOriginKey(parsed),
	}
	now := p.now()

	var expired *originConfinedTransport
	p.mu.Lock()
	if entry, ok := p.entries[key]; ok {
		if now.Sub(entry.createdAt) < p.ttl {
			entry.lastUsed = now
			rt := entry.rt
			p.mu.Unlock()
			return &http.Client{
				Timeout:       timeout,
				Transport:     rt,
				CheckRedirect: refuseAPIRedirect,
			}, nil
		}
		expired = entry.rt
		delete(p.entries, key)
	}
	p.mu.Unlock()
	if expired != nil {
		expired.CloseIdleConnections()
	}

	transport, err := NewPinnedTransportWithOptions(ctx, locality, rawURL, p.opts)
	if err != nil {
		return nil, err
	}
	rt := &originConfinedTransport{
		origin:    parsed,
		transport: guardTransportAttempts(transport),
	}

	var toClose []*originConfinedTransport
	now = p.now()
	p.mu.Lock()
	if existing, ok := p.entries[key]; ok && now.Sub(existing.createdAt) < p.ttl {
		existing.lastUsed = now
		toClose = append(toClose, rt)
		rt = existing.rt
	} else {
		if existing != nil {
			toClose = append(toClose, existing.rt)
			delete(p.entries, key)
		}
		for len(p.entries) >= p.maxEntries {
			var oldestKey transportPoolKey
			var oldest *pooledTransportEntry
			for k, candidate := range p.entries {
				if oldest == nil || candidate.lastUsed.Before(oldest.lastUsed) {
					oldestKey = k
					oldest = candidate
				}
			}
			if oldest == nil {
				break
			}
			toClose = append(toClose, oldest.rt)
			delete(p.entries, oldestKey)
		}
		p.entries[key] = &pooledTransportEntry{
			rt:        rt,
			createdAt: now,
			lastUsed:  now,
		}
	}
	p.mu.Unlock()

	for _, stale := range toClose {
		stale.CloseIdleConnections()
	}
	return &http.Client{
		Timeout:       timeout,
		Transport:     rt,
		CheckRedirect: refuseAPIRedirect,
	}, nil
}

// CloseIdleConnections closes all idle connections held by pooled transports and clears the pool.
func (p *PinnedClientPool) CloseIdleConnections() {
	if p == nil {
		return
	}
	p.mu.Lock()
	transports := make([]*originConfinedTransport, 0, len(p.entries))
	for k, entry := range p.entries {
		transports = append(transports, entry.rt)
		delete(p.entries, k)
	}
	p.mu.Unlock()
	for _, rt := range transports {
		rt.CloseIdleConnections()
	}
}

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-endpoint-policy
// NewRedirectSafeDownloadClient builds an *http.Client for external media
// artifact downloads (such as Comfy API v2 signed object storage redirects).
//
// Security guarantees:
//   - Initial request destination is validated under the executor's locality.
//   - Permits only HTTP 302, 303, 307, and 308 redirects (up to 5 hops).
//   - Every redirect target MUST use HTTPS (non-HTTPS redirects are rejected).
//   - Every redirect target is validated against link-local/metadata, multicast,
//     unspecified, and disallowed private/loopback jumps before dialing.
//   - Authorization, Cookie, Proxy-Authorization, and API-key headers are ALWAYS
//     stripped on every redirect before transmitting the redirected request.
//   - Reuses owned pooled HTTP/2 transports and implements CloseIdleConnections
//     so downloads do not leak per-hop transports or sockets.
func NewRedirectSafeDownloadClient(ctx context.Context, locality Locality, initialURL string, timeout time.Duration) (*http.Client, error) {
	return NewRedirectSafeDownloadClientWithOptions(ctx, locality, initialURL, timeout, ClientOptions{})
}

// NewRedirectSafeDownloadClientWithOptions builds a redirect-safe download client with custom options.
func NewRedirectSafeDownloadClientWithOptions(ctx context.Context, locality Locality, initialURL string, timeout time.Duration, opts ClientOptions) (*http.Client, error) {
	origin, err := validateExternalURLOffline(locality, initialURL, true, false)
	if err != nil {
		return nil, err
	}
	proxyResolver := opts.effectiveProxyResolver()
	var initialProxy *url.URL
	if locality != LocalitySameHost {
		initialProxy, err = proxyResolver.ProxyURLForTarget(ctx, origin)
		if err != nil {
			return nil, wrapEndpointPolicyError(err)
		}
	}
	if initialProxy == nil {
		if _, _, err = ResolveValidatedEndpoint(ctx, opts.Resolver, locality, initialURL); err != nil {
			return nil, err
		}
	}

	rt := newRedirectSafeTransport(locality, origin, opts, proxyResolver)
	return &http.Client{
		Timeout:   timeout,
		Transport: rt,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > maxDownloadRedirects {
				return wrapRedirectPolicyError(fmt.Errorf("exceeded maximum redirect hops (%d)", maxDownloadRedirects))
			}
			if req.Response == nil || !isAllowedDownloadRedirectStatus(req.Response.StatusCode) {
				statusCode := 0
				if req.Response != nil {
					statusCode = req.Response.StatusCode
				}
				return wrapRedirectPolicyError(fmt.Errorf("redirect status %d is not permitted", statusCode))
			}
			if req.URL == nil || !strings.EqualFold(req.URL.Scheme, "https") {
				return wrapRedirectPolicyError(errors.New("non-HTTPS download redirect is forbidden"))
			}
			stripSensitiveRedirectHeaders(req.Header)
			parsedRedir, redirErr := validateRedirectURLOffline(locality, req.URL.String())
			if redirErr != nil {
				return redirErr
			}
			redirProxy, proxyErr := rt.downloadProxy(req.Context(), parsedRedir)
			if proxyErr != nil {
				return wrapRedirectPolicyError(proxyErr)
			}
			if redirProxy == nil {
				if _, _, err := resolveValidatedRedirectURL(req.Context(), opts.Resolver, locality, req.URL.String()); err != nil {
					return err
				}
			}
			// Mark this request as redirected so RoundTrip re-validates under
			// strict HTTPS redirect policy even if redirected back to initialOrigin.
			*req = *req.WithContext(context.WithValue(req.Context(), redirectedDownloadContextKey{}, true))
			return nil
		},
	}, nil
}

type outboundGateKey struct{}
type requestAttemptKey struct{}
type OutboundGate func(context.Context, func() error) error

// WithOutboundGate binds each transport invocation to the original owner's
// admission guard. The gate either rejects the request or runs handoff once.
func WithOutboundGate(ctx context.Context, gate OutboundGate) context.Context {
	return context.WithValue(ctx, outboundGateKey{}, gate)
}

// WithDispatchIntent records possible dispatch only for the create request,
// after the owner admitted it and immediately before the transport handoff.
func WithDispatchIntent(req *http.Request, mark func() error) *http.Request {
	if mark == nil {
		return req
	}
	gate, _ := req.Context().Value(outboundGateKey{}).(OutboundGate)
	return req.WithContext(WithOutboundGate(req.Context(), func(ctx context.Context, handoff func() error) error {
		begin := func() error {
			if err := mark(); err != nil {
				return err
			}
			return handoff()
		}
		if gate == nil {
			return begin()
		}
		return gate(ctx, begin)
	}))
}

// DispatchOutbound enters the actual transport under the guard. The transport
// signals handoff before dial or connection reuse and waits for guard release.
// Early transport errors also release the guard. No network IO holds it.
func DispatchOutbound(ctx context.Context, send func(handoff func())) error {
	gate, _ := ctx.Value(outboundGateKey{}).(OutboundGate)
	if gate == nil {
		send(func() {})
		return nil
	}
	handed, released, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	err := gate(ctx, func() error {
		var once sync.Once
		go func() {
			defer close(done)
			send(func() {
				once.Do(func() { close(handed) })
				<-released
			})
		}()
		select {
		case <-handed:
		case <-done:
		}
		return nil
	})
	close(released)
	if err != nil {
		return err
	}
	<-done
	return nil
}

type outboundDenial struct{ error }

func (e *outboundDenial) Unwrap() error { return e.error }

// OutboundDenial distinguishes local refusal before transport handoff from a
// lost response after a possible dispatch. Never expose http.Client's URL.
func OutboundDenial(err error) error {
	var denied *outboundDenial
	if errors.As(err, &denied) {
		return denied.error
	}
	return nil
}

// net/http consults Proxy on HTTP/1 retries and on a fresh dial after a
// cached HTTP/2 connection fails. No such retry inherits the first admission.
func guardTransportAttempts(transport *http.Transport) *http.Transport {
	proxy := transport.Proxy
	transport.Proxy = func(req *http.Request) (*url.URL, error) {
		if attempts, ok := req.Context().Value(requestAttemptKey{}).(*atomic.Int32); ok && attempts.Load() > 0 {
			return nil, errors.New("external executor request requires new admission")
		}
		if proxy != nil {
			return proxy(req)
		}
		return nil, nil
	}
	return transport
}

type guardedResponseBody struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (body *guardedResponseBody) Close() error {
	defer body.cancel()
	return body.ReadCloser.Close()
}

func dispatchHTTP(transport *http.Transport, req *http.Request) (*http.Response, error) {
	if _, guarded := req.Context().Value(outboundGateKey{}).(OutboundGate); !guarded {
		return transport.RoundTrip(req)
	}
	var attempts atomic.Int32
	ctx, cancel := context.WithCancel(context.WithValue(req.Context(), requestAttemptKey{}, &attempts))
	var resp *http.Response
	var sendErr error
	err := DispatchOutbound(ctx, func(handoff func()) {
		trace := &httptrace.ClientTrace{GetConn: func(string) {
			// HTTP/2 can retry a refused stream entirely inside its pool,
			// bypassing Proxy. Cancel only this request before new headers
			// are written, keeping the shared connection available.
			if attempts.Add(1) != 1 {
				cancel()
				return
			}
			handoff()
		}}
		resp, sendErr = transport.RoundTrip(req.WithContext(httptrace.WithClientTrace(ctx, trace)))
	})
	if err != nil {
		cancel()
		if req.Body != nil {
			_ = req.Body.Close()
		}
		return nil, &outboundDenial{err}
	}
	if attempts.Load() > 1 {
		cancel()
		if resp != nil {
			_ = resp.Body.Close()
		}
		// The first attempt may have reached the server. This is neither
		// caller cancellation nor a definitive pre-dispatch rejection.
		return nil, errors.New("external executor request requires new admission")
	}
	if resp == nil || resp.Body == http.NoBody {
		cancel()
	} else {
		resp.Body = &guardedResponseBody{ReadCloser: resp.Body, cancel: cancel}
	}
	return resp, sendErr
}

type redirectedDownloadContextKey struct{}
type resolvedDownloadProxyCtxKey struct{}

type originConfinedTransport struct {
	origin    *url.URL
	transport *http.Transport
}

func (t *originConfinedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req == nil || req.URL == nil {
		return nil, wrapEndpointPolicyError(errors.New("request URL is required"))
	}
	if req.Host != "" && !strings.EqualFold(req.Host, req.URL.Host) {
		return nil, wrapEndpointPolicyError(errors.New("request Host header differs from validated destination"))
	}
	if !sameHTTPOrigin(req.URL, t.origin) {
		return nil, wrapEndpointPolicyError(errors.New("request destination differs from executor origin"))
	}
	return dispatchHTTP(t.transport, req)
}

func (t *originConfinedTransport) CloseIdleConnections() {
	if t.transport != nil {
		t.transport.CloseIdleConnections()
	}
}

type redirectSafeTransport struct {
	initialLocality Locality
	initialOrigin   *url.URL
	opts            ClientOptions
	proxyResolver   *endpointsec.ProxyResolver

	directInitial  *http.Transport
	directRedirect *http.Transport
	proxied        *http.Transport
}

func newRedirectSafeTransport(
	initialLocality Locality,
	initialOrigin *url.URL,
	opts ClientOptions,
	proxyResolver *endpointsec.ProxyResolver,
) *redirectSafeTransport {
	resolver := opts.Resolver
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	baseDial := opts.DialFn
	if baseDial == nil {
		dialer := &net.Dialer{Timeout: defaultDialTimeout, KeepAlive: 30 * time.Second}
		baseDial = dialer.DialContext
	}
	makeTLS := func() *tls.Config {
		return &tls.Config{
			MinVersion: tls.VersionTLS12,
			RootCAs:    opts.RootCAs,
		}
	}

	directInitial := &http.Transport{
		Proxy:                 nil,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   defaultTLSHandshakeWait,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig:       makeTLS(),
		DialContext: buildPolicyDialContext(resolver, baseDial, func(addr netip.Addr) error {
			return checkIPForLocality(initialLocality, addr)
		}, wrapEndpointPolicyError),
	}

	directRedirect := &http.Transport{
		Proxy:                 nil,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   defaultTLSHandshakeWait,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig:       makeTLS(),
		DialContext: buildPolicyDialContext(resolver, baseDial, func(addr netip.Addr) error {
			return checkIPForDownloadRedirect(initialLocality, addr)
		}, wrapRedirectPolicyError),
	}

	proxied := &http.Transport{
		Proxy: func(req *http.Request) (*url.URL, error) {
			if req != nil {
				if cached, ok := req.Context().Value(resolvedDownloadProxyCtxKey{}).(*url.URL); ok {
					return cached, nil
				}
			}
			return proxyResolver.ProxyURL(req)
		},
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   defaultTLSHandshakeWait,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig:       makeTLS(),
		DialContext:           buildProxySafeDialContext(resolver, baseDial),
	}

	return &redirectSafeTransport{
		initialLocality: initialLocality,
		initialOrigin:   initialOrigin,
		opts:            opts,
		proxyResolver:   proxyResolver,
		directInitial:   guardTransportAttempts(directInitial),
		directRedirect:  guardTransportAttempts(directRedirect),
		proxied:         guardTransportAttempts(proxied),
	}
}

func (t *redirectSafeTransport) downloadProxy(ctx context.Context, target *url.URL) (*url.URL, error) {
	if t.initialLocality == LocalitySameHost {
		return nil, nil
	}
	return t.proxyResolver.ProxyURLForTarget(ctx, target)
}

func (t *redirectSafeTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req == nil || req.URL == nil {
		return nil, wrapEndpointPolicyError(errors.New("download request URL is required"))
	}
	if req.Host != "" && !strings.EqualFold(req.Host, req.URL.Host) {
		return nil, wrapEndpointPolicyError(errors.New("download request Host header differs from destination"))
	}
	redirected, _ := req.Context().Value(redirectedDownloadContextKey{}).(bool)
	if !redirected && sameHTTPOrigin(req.URL, t.initialOrigin) {
		parsed, err := validateExternalURLOffline(t.initialLocality, req.URL.String(), true, false)
		if err != nil {
			return nil, err
		}
		proxyURL, proxyErr := t.downloadProxy(req.Context(), parsed)
		if proxyErr != nil {
			return nil, wrapEndpointPolicyError(proxyErr)
		}
		if proxyURL != nil {
			ctx := context.WithValue(req.Context(), resolvedDownloadProxyCtxKey{}, proxyURL)
			return dispatchHTTP(t.proxied, req.WithContext(ctx))
		}
		return dispatchHTTP(t.directInitial, req)
	}

	if !strings.EqualFold(req.URL.Scheme, "https") {
		return nil, wrapRedirectPolicyError(errors.New("non-HTTPS download redirect is forbidden"))
	}
	parsedRedir, err := validateRedirectURLOffline(t.initialLocality, req.URL.String())
	if err != nil {
		return nil, err
	}
	next := req.Clone(req.Context())
	stripSensitiveRedirectHeaders(next.Header)
	proxyURL, proxyErr := t.downloadProxy(next.Context(), parsedRedir)
	if proxyErr != nil {
		return nil, wrapRedirectPolicyError(proxyErr)
	}
	if proxyURL != nil {
		ctx := context.WithValue(next.Context(), resolvedDownloadProxyCtxKey{}, proxyURL)
		return dispatchHTTP(t.proxied, next.WithContext(ctx))
	}
	return dispatchHTTP(t.directRedirect, next)
}

func (t *redirectSafeTransport) CloseIdleConnections() {
	if t == nil {
		return
	}
	if t.directInitial != nil {
		t.directInitial.CloseIdleConnections()
	}
	if t.directRedirect != nil {
		t.directRedirect.CloseIdleConnections()
	}
	if t.proxied != nil {
		t.proxied.CloseIdleConnections()
	}
}

func buildPolicyDialContext(
	resolver HostResolver,
	dialFn func(ctx context.Context, network, addr string) (net.Conn, error),
	checkAddr func(netip.Addr) error,
	wrapPolicyErr func(error) error,
) func(ctx context.Context, network, addr string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, wrapPolicyErr(fmt.Errorf("invalid dial address %q: %w", addr, err))
		}
		if endpointsec.IsBlockedMetadataHost(host) {
			return nil, wrapPolicyErr(fmt.Errorf("cloud metadata host %q is forbidden", host))
		}
		rawIPs, err := lookupHostAddresses(ctx, resolver, host)
		if err != nil {
			return nil, wrapDNSResolutionError(host, err)
		}
		safeIPs, err := validateResolvedIPs(rawIPs, checkAddr)
		if err != nil {
			return nil, wrapPolicyErr(err)
		}
		var lastErr error
		for _, ip := range safeIPs {
			conn, dialErr := dialFn(ctx, network, net.JoinHostPort(ip, port))
			if dialErr == nil {
				return conn, nil
			}
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			lastErr = dialErr
		}
		return nil, lastErr
	}
}

func buildProxySafeDialContext(resolver HostResolver, dialFn func(context.Context, string, string) (net.Conn, error)) func(context.Context, string, string) (net.Conn, error) {
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	dialProxy := endpointsec.NewProxySafeDialContext(resolver, dialFn)
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		conn, err := dialProxy(ctx, network, address)
		if errors.Is(err, endpointsec.ErrEndpointPolicy) {
			return nil, wrapEndpointPolicyError(err)
		}
		if errors.Is(err, endpointsec.ErrDNSResolution) {
			return nil, wrapDNSResolutionError(address, err)
		}
		return conn, err
	}
}

func buildProxiedTransport(parsed *url.URL, proxyURL *url.URL, opts ClientOptions) *http.Transport {
	resolver := opts.Resolver
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	baseDial := opts.DialFn
	if baseDial == nil {
		dialer := &net.Dialer{Timeout: defaultDialTimeout, KeepAlive: 30 * time.Second}
		baseDial = dialer.DialContext
	}
	transport := &http.Transport{
		Proxy:                 http.ProxyURL(proxyURL),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   defaultTLSHandshakeWait,
		ExpectContinueTimeout: 1 * time.Second,
		DialContext:           buildProxySafeDialContext(resolver, baseDial),
	}
	if parsed.Scheme == "https" {
		transport.TLSClientConfig = &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: parsed.Hostname(),
			RootCAs:    opts.RootCAs,
		}
	}
	return transport
}

func buildPinnedTransport(parsed *url.URL, safeIPs []string, opts ClientOptions) *http.Transport {
	transport := &http.Transport{
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   defaultTLSHandshakeWait,
		ExpectContinueTimeout: 1 * time.Second,
		DialContext:           buildPinnedDialFunc(parsed, safeIPs, opts.DialFn),
	}
	if parsed.Scheme == "https" {
		transport.TLSClientConfig = &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: parsed.Hostname(),
			RootCAs:    opts.RootCAs,
		}
	}
	return transport
}

func buildProxiedDialFunc(
	parsed *url.URL,
	proxyURL *url.URL,
	opts ClientOptions,
) (func(ctx context.Context, network, addr string) (net.Conn, error), error) {
	resolver := opts.Resolver
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	baseDial := opts.DialFn
	if baseDial == nil {
		dialer := &net.Dialer{Timeout: defaultDialTimeout, KeepAlive: 30 * time.Second}
		baseDial = dialer.DialContext
	}
	var proxyTLS *tls.Config
	if opts.RootCAs != nil {
		proxyTLS = &tls.Config{
			MinVersion: tls.VersionTLS12,
			RootCAs:    opts.RootCAs,
		}
	}
	tunnelDial, err := endpointsec.NewProxyTunnelDialContext(proxyURL, endpointsec.ProxyTunnelOptions{
		Resolver:       resolver,
		DialFn:         baseDial,
		ProxyTLSConfig: proxyTLS,
		DialTimeout:    defaultDialTimeout,
	})
	if err != nil {
		return nil, err
	}
	targetAuthority := net.JoinHostPort(parsed.Hostname(), defaultPortForURL(parsed))
	return func(ctx context.Context, network, _ string) (net.Conn, error) {
		conn, dialErr := tunnelDial(ctx, network, targetAuthority)
		if dialErr != nil {
			if errors.Is(dialErr, endpointsec.ErrEndpointPolicy) {
				return nil, wrapEndpointPolicyError(dialErr)
			}
			if errors.Is(dialErr, endpointsec.ErrDNSResolution) {
				return nil, wrapDNSResolutionError(proxyURL.Hostname(), dialErr)
			}
			return nil, dialErr
		}
		return conn, nil
	}, nil
}

func buildPinnedDialFunc(parsed *url.URL, safeIPs []string, customDial func(ctx context.Context, network, addr string) (net.Conn, error)) func(ctx context.Context, network, addr string) (net.Conn, error) {
	port := defaultPortForURL(parsed)
	dialFn := customDial
	if dialFn == nil {
		dialer := &net.Dialer{Timeout: defaultDialTimeout, KeepAlive: 30 * time.Second}
		dialFn = dialer.DialContext
	}
	pinnedIPs := append([]string(nil), safeIPs...)
	var nextIP uint32
	return func(ctx context.Context, network, _ string) (net.Conn, error) {
		var lastErr error
		for attempt := 0; attempt < len(pinnedIPs); attempt++ {
			idx := int(atomic.AddUint32(&nextIP, 1)-1) % len(pinnedIPs)
			pinnedAddr := net.JoinHostPort(pinnedIPs[idx], port)
			conn, err := dialFn(ctx, network, pinnedAddr)
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		if lastErr == nil {
			return nil, wrapEndpointPolicyError(errors.New("no pinned destination address available"))
		}
		return nil, lastErr
	}
}

func validateExternalURLOffline(
	locality Locality,
	rawURL string,
	allowQuery bool,
	isWebSocket bool,
) (*url.URL, error) {
	if !locality.Valid() {
		return nil, wrapEndpointPolicyError(fmt.Errorf("unsupported locality %q", locality))
	}
	allowedSchemes := allowedSchemesForLocality(locality, isWebSocket)
	parsed, err := parseExternalURL(rawURL, allowedSchemes, allowQuery)
	if err != nil {
		return nil, wrapEndpointPolicyError(err)
	}
	host := parsed.Hostname()
	if endpointsec.IsBlockedMetadataHost(host) {
		return nil, wrapEndpointPolicyError(fmt.Errorf("cloud metadata host %q is forbidden", host))
	}
	if locality == LocalitySameHost {
		if !isSameHostAllowedHostname(host) {
			return nil, wrapEndpointPolicyError(fmt.Errorf("same_host locality requires loopback host, got %q", host))
		}
	} else if isLocalhostName(host) {
		return nil, wrapEndpointPolicyError(fmt.Errorf("localhost host %q is forbidden for %s locality", host, locality))
	}
	if addr, parseErr := netip.ParseAddr(strings.TrimSpace(host)); parseErr == nil {
		if addr.Zone() != "" {
			return nil, wrapEndpointPolicyError(errors.New("scoped IP address with zone is forbidden"))
		}
		if err := checkIPForLocality(locality, addr.Unmap()); err != nil {
			return nil, wrapEndpointPolicyError(err)
		}
	}
	return parsed, nil
}

func validateRedirectURLOffline(initialLocality Locality, rawURL string) (*url.URL, error) {
	if !initialLocality.Valid() {
		return nil, wrapRedirectPolicyError(fmt.Errorf("unsupported locality %q", initialLocality))
	}
	parsed, err := parseExternalURL(rawURL, []string{"https"}, true)
	if err != nil {
		return nil, wrapRedirectPolicyError(err)
	}
	host := parsed.Hostname()
	if endpointsec.IsBlockedMetadataHost(host) {
		return nil, wrapRedirectPolicyError(fmt.Errorf("cloud metadata host %q is forbidden", host))
	}
	if initialLocality == LocalitySameHost && !isSameHostAllowedHostname(host) {
		return nil, wrapRedirectPolicyError(errors.New("same_host download redirects require a loopback host"))
	}
	if initialLocality != LocalitySameHost && isLocalhostName(host) {
		return nil, wrapRedirectPolicyError(fmt.Errorf("redirect to localhost %q is forbidden for %s locality", host, initialLocality))
	}
	if addr, parseErr := netip.ParseAddr(strings.TrimSpace(host)); parseErr == nil {
		if addr.Zone() != "" {
			return nil, wrapRedirectPolicyError(errors.New("scoped IP address with zone is forbidden"))
		}
		if err := checkIPForDownloadRedirect(initialLocality, addr.Unmap()); err != nil {
			return nil, wrapRedirectPolicyError(err)
		}
	}
	return parsed, nil
}

func resolveValidatedURL(
	ctx context.Context,
	resolver HostResolver,
	locality Locality,
	rawURL string,
	allowQuery bool,
	isWebSocket bool,
) (*url.URL, []string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if resolver == nil {
		resolver = net.DefaultResolver
	}

	parsed, err := validateExternalURLOffline(locality, rawURL, allowQuery, isWebSocket)
	if err != nil {
		return nil, nil, err
	}

	host := parsed.Hostname()
	rawIPs, err := lookupHostAddresses(ctx, resolver, host)
	if err != nil {
		return nil, nil, wrapDNSResolutionError(host, err)
	}

	safeIPs, err := validateResolvedIPs(rawIPs, func(addr netip.Addr) error {
		return checkIPForLocality(locality, addr)
	})
	if err != nil {
		return nil, nil, wrapEndpointPolicyError(err)
	}
	return parsed, safeIPs, nil
}

func resolveValidatedRedirectURL(
	ctx context.Context,
	resolver HostResolver,
	initialLocality Locality,
	rawURL string,
) (*url.URL, []string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	parsed, err := validateRedirectURLOffline(initialLocality, rawURL)
	if err != nil {
		return nil, nil, err
	}
	rawIPs, err := lookupHostAddresses(ctx, resolver, parsed.Hostname())
	if err != nil {
		return nil, nil, wrapDNSResolutionError(parsed.Hostname(), err)
	}
	safeIPs, err := validateResolvedIPs(rawIPs, func(addr netip.Addr) error {
		return checkIPForDownloadRedirect(initialLocality, addr)
	})
	if err != nil {
		return nil, nil, wrapRedirectPolicyError(err)
	}
	return parsed, safeIPs, nil
}

func allowedSchemesForLocality(locality Locality, isWebSocket bool) []string {
	if isWebSocket {
		if locality == LocalityCloud {
			return []string{"wss"}
		}
		return []string{"ws", "wss"}
	}
	if locality == LocalityCloud {
		return []string{"https"}
	}
	return []string{"http", "https"}
}

func parseExternalURL(rawURL string, allowedSchemes []string, allowQuery bool) (*url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, errors.New("empty endpoint URL")
	}
	if strings.ContainsAny(trimmed, "\r\n\t") {
		return nil, errors.New("endpoint URL contains control characters")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("invalid URL: %w", err)
	}
	if parsed.Host == "" || strings.TrimSpace(parsed.Hostname()) == "" {
		return nil, errors.New("endpoint URL has no host")
	}
	if parsed.User != nil {
		return nil, errors.New("endpoint URL must not contain userinfo")
	}
	if parsed.Fragment != "" || strings.Contains(trimmed, "#") {
		return nil, errors.New("endpoint URL must not contain fragment")
	}
	if !allowQuery && (parsed.RawQuery != "" || parsed.ForceQuery || strings.Contains(trimmed, "?")) {
		return nil, errors.New("registered base_url must not contain query parameters")
	}
	if portStr := parsed.Port(); portStr != "" {
		portNum, convErr := strconv.Atoi(portStr)
		if convErr != nil || portNum < 1 || portNum > 65535 {
			return nil, fmt.Errorf("invalid port %q", portStr)
		}
	}
	scheme := strings.ToLower(parsed.Scheme)
	schemeAllowed := false
	for _, allowed := range allowedSchemes {
		if scheme == allowed {
			schemeAllowed = true
			break
		}
	}
	if !schemeAllowed {
		return nil, fmt.Errorf("scheme %q is not permitted (allowed: %s)", scheme, strings.Join(allowedSchemes, ","))
	}
	parsed.Scheme = scheme
	return parsed, nil
}

func isLocalhostName(host string) bool {
	lower := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	return lower == "localhost" || strings.HasSuffix(lower, ".localhost")
}

func isSameHostAllowedHostname(host string) bool {
	if isLocalhostName(host) {
		return true
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(host))
	if err != nil || addr.Zone() != "" {
		return false
	}
	return addr.Unmap().IsLoopback()
}

func lookupHostAddresses(ctx context.Context, resolver HostResolver, host string) ([]string, error) {
	trimmed := strings.TrimSpace(host)
	if addr, err := netip.ParseAddr(trimmed); err == nil {
		if addr.Zone() != "" {
			return nil, fmt.Errorf("scoped IP address with zone is forbidden")
		}
		return []string{addr.String()}, nil
	}
	ips, err := resolver.LookupHost(ctx, trimmed)
	if err != nil {
		return nil, err
	}
	if len(ips) == 0 {
		return nil, errors.New("DNS lookup returned no addresses")
	}
	return ips, nil
}

func validateResolvedIPs(rawIPs []string, check func(netip.Addr) error) ([]string, error) {
	if len(rawIPs) == 0 {
		return nil, errors.New("no resolved addresses")
	}
	safeIPs := make([]string, 0, len(rawIPs))
	seen := make(map[string]struct{}, len(rawIPs))
	for _, raw := range rawIPs {
		addr, err := netip.ParseAddr(strings.TrimSpace(raw))
		if err != nil {
			return nil, fmt.Errorf("unparseable resolved IP %q", raw)
		}
		if addr.Zone() != "" {
			return nil, fmt.Errorf("scoped IP address with zone is forbidden")
		}
		unmapped := addr.Unmap()
		if err := check(unmapped); err != nil {
			return nil, err
		}
		canonical := unmapped.String()
		if _, exists := seen[canonical]; !exists {
			seen[canonical] = struct{}{}
			safeIPs = append(safeIPs, canonical)
		}
	}
	if len(safeIPs) == 0 {
		return nil, errors.New("no safe resolved IP found")
	}
	return safeIPs, nil
}

func checkAlwaysForbiddenIP(addr netip.Addr) error {
	if !addr.IsValid() {
		return errors.New("invalid IP address")
	}
	unmapped := addr.Unmap()
	if unmapped.IsUnspecified() || (unmapped.Is4() && prefixIPv4ThisNetwork.Contains(unmapped)) {
		return errors.New("unspecified address is forbidden")
	}
	if unmapped.IsMulticast() {
		return errors.New("multicast address is forbidden")
	}
	if unmapped.IsLinkLocalUnicast() || unmapped.IsLinkLocalMulticast() {
		return errors.New("link-local or cloud metadata address is forbidden")
	}
	if unmapped.Is4() && prefixIPv4LinkLocal.Contains(unmapped) {
		return errors.New("link-local or cloud metadata IPv4 address is forbidden")
	}
	if unmapped.Is6() && prefixIPv6LinkLocal.Contains(unmapped) {
		return errors.New("link-local IPv6 address is forbidden")
	}
	if unmapped == addrAWSEC2MetadataV6 {
		return errors.New("cloud metadata IPv6 address (fd00:ec2::254) is forbidden")
	}
	if unmapped == addrIPv4Broadcast {
		return errors.New("broadcast address is forbidden")
	}
	return nil
}

func isStrictPrivateLANAddr(addr netip.Addr) bool {
	if addr.Is4() {
		return prefixIPv4RFC1918A.Contains(addr) ||
			prefixIPv4RFC1918B.Contains(addr) ||
			prefixIPv4RFC1918C.Contains(addr)
	}
	if addr.Is6() {
		return prefixIPv6ULA.Contains(addr)
	}
	return false
}

// isLANAllowedAddr admits RFC 1918, IPv6 ULA (except AWS EC2 metadata),
// RFC 6598 CGNAT/Tailscale (100.64.0.0/10), and Clash/Surge Fake-IP (198.18.0.0/15).
func isLANAllowedAddr(addr netip.Addr) bool {
	if isStrictPrivateLANAddr(addr) {
		return true
	}
	if addr.Is4() {
		return prefixIPv4CGNAT.Contains(addr) || prefixIPv4FakeIP.Contains(addr)
	}
	return false
}

// isPublicCloudAddr admits global unicast public IPs, RFC 6598 CGNAT/Tailscale
// (100.64.0.0/10), and Clash/Surge Fake-IP (198.18.0.0/15), while rejecting
// loopback, RFC 1918 LAN, IPv6 ULA, reserved, and always-forbidden addresses.
func isPublicCloudAddr(addr netip.Addr) bool {
	if checkAlwaysForbiddenIP(addr) != nil {
		return false
	}
	if addr.IsLoopback() || isStrictPrivateLANAddr(addr) {
		return false
	}
	if addr.Is4() {
		if prefixIPv4CGNAT.Contains(addr) || prefixIPv4FakeIP.Contains(addr) {
			return true
		}
		if prefixIPv4Reserved.Contains(addr) {
			return false
		}
	}
	return addr.IsGlobalUnicast()
}

func checkIPForLocality(locality Locality, addr netip.Addr) error {
	if err := checkAlwaysForbiddenIP(addr); err != nil {
		return err
	}
	switch locality {
	case LocalitySameHost:
		if !addr.IsLoopback() {
			return fmt.Errorf("address is not loopback for same_host locality")
		}
		return nil
	case LocalityLAN:
		if !isLANAllowedAddr(addr) {
			return fmt.Errorf("address is not RFC 1918, IPv6 ULA, CGNAT/Tailscale, or Fake-IP for lan locality")
		}
		return nil
	case LocalityCloud:
		if !isPublicCloudAddr(addr) {
			return fmt.Errorf("address is not a public cloud, CGNAT/Tailscale, or Fake-IP unicast address for cloud locality")
		}
		return nil
	default:
		return fmt.Errorf("unsupported locality %q", locality)
	}
}

func checkIPForDownloadRedirect(initialLocality Locality, addr netip.Addr) error {
	if err := checkAlwaysForbiddenIP(addr); err != nil {
		return err
	}
	switch initialLocality {
	case LocalityCloud:
		if !isPublicCloudAddr(addr) {
			return errors.New("cloud download redirect must resolve to a public, CGNAT/Tailscale, or Fake-IP address")
		}
		return nil
	case LocalityLAN:
		if isPublicCloudAddr(addr) || isLANAllowedAddr(addr) {
			return nil
		}
		return errors.New("lan download redirect destination address is forbidden")
	case LocalitySameHost:
		if addr.IsLoopback() {
			return nil
		}
		return errors.New("same_host download redirect destination address is forbidden")
	default:
		return fmt.Errorf("unsupported locality %q", initialLocality)
	}
}

func isAllowedDownloadRedirectStatus(code int) bool {
	switch code {
	case http.StatusFound, // 302
		http.StatusSeeOther,          // 303
		http.StatusTemporaryRedirect, // 307
		http.StatusPermanentRedirect: // 308
		return true
	default:
		return false
	}
}

func stripSensitiveRedirectHeaders(header http.Header) {
	if header == nil {
		return
	}
	for _, key := range strippedRedirectHeaders {
		header.Del(key)
	}
}

func defaultPortForURL(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	switch strings.ToLower(u.Scheme) {
	case "https", "wss":
		return "443"
	default:
		return "80"
	}
}

func sameHTTPOrigin(a, b *url.URL) bool {
	if a == nil || b == nil {
		return false
	}
	return strings.EqualFold(a.Scheme, b.Scheme) &&
		strings.EqualFold(a.Hostname(), b.Hostname()) &&
		defaultPortForURL(a) == defaultPortForURL(b)
}

func wrapEndpointPolicyError(cause error) error {
	wrapped := fmt.Errorf("%w: %w", ErrEndpointPolicyRejected, cause)
	return grpcerr.WrapWithReasonCode(
		codes.FailedPrecondition,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
		wrapped,
		grpcerr.ReasonOptions{Message: "external executor endpoint is not permitted by locality policy"},
	)
}

func wrapRedirectPolicyError(cause error) error {
	wrapped := fmt.Errorf("%w: %w", ErrRedirectPolicyRejected, cause)
	return grpcerr.WrapWithReasonCode(
		codes.FailedPrecondition,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
		wrapped,
		grpcerr.ReasonOptions{Message: "external executor download redirect is not permitted"},
	)
}

func wrapDNSResolutionError(host string, cause error) error {
	wrapped := fmt.Errorf("%w for %q: %w", ErrEndpointDNSResolution, host, cause)
	return grpcerr.WrapWithReasonCode(
		codes.Unavailable,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		wrapped,
		grpcerr.ReasonOptions{Message: "external executor host DNS resolution failed"},
	)
}
