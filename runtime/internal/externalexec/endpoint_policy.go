package externalexec

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const (
	defaultDialTimeout      = 10 * time.Second
	defaultTLSHandshakeWait = 10 * time.Second
	maxDownloadRedirects    = 5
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
	prefixIPv4Reserved    = netip.MustParsePrefix("240.0.0.0/4")
	addrIPv4Broadcast     = netip.AddrFrom4([4]byte{255, 255, 255, 255})
	prefixIPv6ULA         = netip.MustParsePrefix("fc00::/7")
	prefixIPv6LinkLocal   = netip.MustParsePrefix("fe80::/10")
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

// ClientOptions configures optional resolver, dialer, or trust-root overrides
// (primarily for deterministic unit testing). Production callers leave it zero.
type ClientOptions struct {
	Resolver HostResolver
	DialFn   func(ctx context.Context, network, addr string) (net.Conn, error)
	RootCAs  *x509.CertPool
}

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-endpoint-policy
// ValidateBaseURL validates and canonicalizes a registered ExternalExecutor base_url
// according to its declared locality. Query strings, fragments, and userinfo are rejected.
func ValidateBaseURL(ctx context.Context, locality Locality, rawURL string) (string, error) {
	return ValidateBaseURLWithResolver(ctx, nil, locality, rawURL)
}

// ValidateBaseURLWithResolver validates and canonicalizes a registered base_url using resolver.
func ValidateBaseURLWithResolver(ctx context.Context, resolver HostResolver, locality Locality, rawURL string) (string, error) {
	parsed, _, err := resolveValidatedURL(ctx, resolver, locality, rawURL, false, false)
	if err != nil {
		return "", err
	}
	canonical := *parsed
	canonical.Path = strings.TrimRight(canonical.Path, "/")
	canonical.RawPath = ""
	return canonical.String(), nil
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
// normalized URL plus all validated peer IP addresses for DNS pinning.
func ResolveValidatedEndpoint(ctx context.Context, resolver HostResolver, locality Locality, rawURL string) (*url.URL, []string, error) {
	return resolveValidatedURL(ctx, resolver, locality, rawURL, true, false)
}

// NewPinnedTransport constructs an *http.Transport pinned to the DNS-resolved,
// locality-validated IP addresses of rawURL while preserving Host and TLS SNI.
func NewPinnedTransport(ctx context.Context, locality Locality, rawURL string) (*http.Transport, error) {
	return NewPinnedTransportWithOptions(ctx, locality, rawURL, ClientOptions{})
}

// NewPinnedTransportWithOptions constructs a DNS-pinned *http.Transport with custom options.
func NewPinnedTransportWithOptions(ctx context.Context, locality Locality, rawURL string, opts ClientOptions) (*http.Transport, error) {
	parsed, safeIPs, err := ResolveValidatedEndpoint(ctx, opts.Resolver, locality, rawURL)
	if err != nil {
		return nil, err
	}
	return buildPinnedTransport(parsed, safeIPs, opts), nil
}

// NewPinnedDialContext validates rawURL (HTTP/HTTPS or WS/WSS) under locality
// and returns a DNS-pinned DialContext plus TLSConfig suitable for WebSocket dialers.
func NewPinnedDialContext(ctx context.Context, locality Locality, rawURL string, isWebSocket bool) (func(ctx context.Context, network, addr string) (net.Conn, error), *tls.Config, error) {
	return NewPinnedDialContextWithOptions(ctx, locality, rawURL, isWebSocket, ClientOptions{})
}

// NewPinnedDialContextWithOptions validates rawURL and returns a DNS-pinned DialContext plus TLSConfig.
func NewPinnedDialContextWithOptions(ctx context.Context, locality Locality, rawURL string, isWebSocket bool, opts ClientOptions) (func(ctx context.Context, network, addr string) (net.Conn, error), *tls.Config, error) {
	parsed, safeIPs, err := resolveValidatedURL(ctx, opts.Resolver, locality, rawURL, true, isWebSocket)
	if err != nil {
		return nil, nil, err
	}
	dialFn := buildPinnedDialFunc(parsed, safeIPs, opts.DialFn)
	var tlsCfg *tls.Config
	if parsed.Scheme == "https" || parsed.Scheme == "wss" {
		tlsCfg = &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: parsed.Hostname(),
			RootCAs:    opts.RootCAs,
		}
	}
	return dialFn, tlsCfg, nil
}

// NewPinnedClient builds a DNS-pinned *http.Client for API calls to an
// ExternalExecutor origin. Redirects are unconditionally refused, and requests
// are confined to the validated origin.
func NewPinnedClient(ctx context.Context, locality Locality, rawURL string, timeout time.Duration) (*http.Client, error) {
	return NewPinnedClientWithOptions(ctx, locality, rawURL, timeout, ClientOptions{})
}

// NewPinnedClientWithOptions builds a DNS-pinned *http.Client with custom options.
func NewPinnedClientWithOptions(ctx context.Context, locality Locality, rawURL string, timeout time.Duration, opts ClientOptions) (*http.Client, error) {
	parsed, safeIPs, err := ResolveValidatedEndpoint(ctx, opts.Resolver, locality, rawURL)
	if err != nil {
		return nil, err
	}
	transport := buildPinnedTransport(parsed, safeIPs, opts)
	return &http.Client{
		Timeout: timeout,
		Transport: &originConfinedTransport{
			origin:    parsed,
			transport: transport,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return wrapRedirectPolicyError(errors.New("redirects are not permitted on API control requests"))
		},
	}, nil
}

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-endpoint-policy
// NewRedirectSafeDownloadClient builds an *http.Client for external media
// artifact downloads (such as Comfy API v2 signed object storage redirects).
//
// Security guarantees:
//   - Initial request destination is validated under the executor's locality and DNS-pinned.
//   - Permits only HTTP 302, 303, 307, and 308 redirects (up to 5 hops).
//   - Every redirect target MUST use HTTPS (non-HTTPS redirects are rejected).
//   - Every redirect target is freshly validated and DNS-pinned before dialing;
//     link-local/metadata, multicast, unspecified, and disallowed private/loopback
//     jumps (including any private/loopback jump from cloud locality) are rejected.
//   - Authorization, Cookie, Proxy-Authorization, and API-key headers are ALWAYS
//     stripped on every redirect before transmitting the redirected request.
func NewRedirectSafeDownloadClient(ctx context.Context, locality Locality, initialURL string, timeout time.Duration) (*http.Client, error) {
	return NewRedirectSafeDownloadClientWithOptions(ctx, locality, initialURL, timeout, ClientOptions{})
}

// NewRedirectSafeDownloadClientWithOptions builds a redirect-safe download client with custom options.
func NewRedirectSafeDownloadClientWithOptions(ctx context.Context, locality Locality, initialURL string, timeout time.Duration, opts ClientOptions) (*http.Client, error) {
	origin, _, err := ResolveValidatedEndpoint(ctx, opts.Resolver, locality, initialURL)
	if err != nil {
		return nil, err
	}
	rt := &redirectSafeTransport{
		initialLocality: locality,
		initialOrigin:   origin,
		opts:            opts,
	}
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
			if _, _, err := resolveValidatedRedirectURL(req.Context(), opts.Resolver, locality, req.URL.String()); err != nil {
				return err
			}
			// Mark this request as redirected so RoundTrip re-validates under
			// strict HTTPS redirect policy even if redirected back to initialOrigin.
			*req = *req.WithContext(context.WithValue(req.Context(), redirectedDownloadContextKey{}, true))
			return nil
		},
	}, nil
}

type outboundCheckKey struct{}

// WithOutboundCheck carries the current owner's admission check across polling,
// keep-alive requests and download redirects without holding locks during IO.
func WithOutboundCheck(ctx context.Context, check func() error) context.Context {
	return context.WithValue(ctx, outboundCheckKey{}, check)
}

func CheckOutbound(ctx context.Context) error {
	check, _ := ctx.Value(outboundCheckKey{}).(func() error)
	if check != nil {
		return check()
	}
	return nil
}

type redirectedDownloadContextKey struct{}

type originConfinedTransport struct {
	origin    *url.URL
	transport *http.Transport
}

func (t *originConfinedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req == nil || req.URL == nil {
		return nil, wrapEndpointPolicyError(errors.New("request URL is required"))
	}
	if err := CheckOutbound(req.Context()); err != nil {
		return nil, err
	}
	if req.Host != "" && !strings.EqualFold(req.Host, req.URL.Host) {
		return nil, wrapEndpointPolicyError(errors.New("request Host header differs from validated destination"))
	}
	if !sameHTTPOrigin(req.URL, t.origin) {
		return nil, wrapEndpointPolicyError(errors.New("request destination differs from pinned executor origin"))
	}
	return t.transport.RoundTrip(req)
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
}

func (t *redirectSafeTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req == nil || req.URL == nil {
		return nil, wrapEndpointPolicyError(errors.New("download request URL is required"))
	}
	if err := CheckOutbound(req.Context()); err != nil {
		return nil, err
	}
	if req.Host != "" && !strings.EqualFold(req.Host, req.URL.Host) {
		return nil, wrapEndpointPolicyError(errors.New("download request Host header differs from destination"))
	}
	redirected, _ := req.Context().Value(redirectedDownloadContextKey{}).(bool)
	if !redirected && sameHTTPOrigin(req.URL, t.initialOrigin) {
		parsed, safeIPs, err := ResolveValidatedEndpoint(req.Context(), t.opts.Resolver, t.initialLocality, req.URL.String())
		if err != nil {
			return nil, err
		}
		tr := buildPinnedTransport(parsed, safeIPs, t.opts)
		tr.MaxIdleConnsPerHost = -1
		return tr.RoundTrip(req)
	}
	if !strings.EqualFold(req.URL.Scheme, "https") {
		return nil, wrapRedirectPolicyError(errors.New("non-HTTPS download redirect is forbidden"))
	}
	parsed, safeIPs, err := resolveValidatedRedirectURL(req.Context(), t.opts.Resolver, t.initialLocality, req.URL.String())
	if err != nil {
		return nil, err
	}
	next := req.Clone(req.Context())
	stripSensitiveRedirectHeaders(next.Header)
	tr := buildPinnedTransport(parsed, safeIPs, t.opts)
	tr.MaxIdleConnsPerHost = -1
	return tr.RoundTrip(next)
}

func buildPinnedTransport(parsed *url.URL, safeIPs []string, opts ClientOptions) *http.Transport {
	transport := &http.Transport{
		MaxIdleConns:        10,
		MaxIdleConnsPerHost: 5,
		IdleConnTimeout:     90 * time.Second,
		TLSHandshakeTimeout: defaultTLSHandshakeWait,
		DialContext:         buildPinnedDialFunc(parsed, safeIPs, opts.DialFn),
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

func buildPinnedDialFunc(parsed *url.URL, safeIPs []string, customDial func(ctx context.Context, network, addr string) (net.Conn, error)) func(ctx context.Context, network, addr string) (net.Conn, error) {
	port := defaultPortForURL(parsed)
	dialFn := customDial
	if dialFn == nil {
		dialer := &net.Dialer{Timeout: defaultDialTimeout}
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

func resolveValidatedURL(
	ctx context.Context,
	resolver HostResolver,
	locality Locality,
	rawURL string,
	allowQuery bool,
	isWebSocket bool,
) (*url.URL, []string, error) {
	if !locality.Valid() {
		return nil, nil, wrapEndpointPolicyError(fmt.Errorf("unsupported locality %q", locality))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if resolver == nil {
		resolver = net.DefaultResolver
	}

	allowedSchemes := allowedSchemesForLocality(locality, isWebSocket)
	parsed, err := parseExternalURL(rawURL, allowedSchemes, allowQuery)
	if err != nil {
		return nil, nil, wrapEndpointPolicyError(err)
	}

	host := parsed.Hostname()
	if locality == LocalitySameHost && !isSameHostAllowedHostname(host) {
		return nil, nil, wrapEndpointPolicyError(fmt.Errorf("same_host locality requires loopback host, got %q", host))
	}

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
	if !initialLocality.Valid() {
		return nil, nil, wrapRedirectPolicyError(fmt.Errorf("unsupported locality %q", initialLocality))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	parsed, err := parseExternalURL(rawURL, []string{"https"}, true)
	if err != nil {
		return nil, nil, wrapRedirectPolicyError(err)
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

func isSameHostAllowedHostname(host string) bool {
	if strings.EqualFold(strings.TrimSpace(host), "localhost") {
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
	if addr.IsUnspecified() || (addr.Is4() && prefixIPv4ThisNetwork.Contains(addr)) {
		return errors.New("unspecified address is forbidden")
	}
	if addr.IsMulticast() {
		return errors.New("multicast address is forbidden")
	}
	if addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() {
		return errors.New("link-local or cloud metadata address is forbidden")
	}
	if addr.Is4() && prefixIPv4LinkLocal.Contains(addr) {
		return errors.New("link-local or cloud metadata IPv4 address is forbidden")
	}
	if addr.Is6() && prefixIPv6LinkLocal.Contains(addr) {
		return errors.New("link-local IPv6 address is forbidden")
	}
	if addr == addrIPv4Broadcast {
		return errors.New("broadcast address is forbidden")
	}
	return nil
}

func isPrivateLANAddr(addr netip.Addr) bool {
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

func isPublicCloudAddr(addr netip.Addr) bool {
	if checkAlwaysForbiddenIP(addr) != nil {
		return false
	}
	if addr.IsLoopback() || isPrivateLANAddr(addr) {
		return false
	}
	if addr.Is4() {
		if prefixIPv4CGNAT.Contains(addr) || prefixIPv4Reserved.Contains(addr) {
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
		if !isPrivateLANAddr(addr) {
			return fmt.Errorf("address is not RFC 1918 or IPv6 ULA private LAN for lan locality")
		}
		return nil
	case LocalityCloud:
		if !isPublicCloudAddr(addr) {
			return fmt.Errorf("address is not a public cloud unicast IP for cloud locality")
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
			return errors.New("cloud download redirect must resolve to a public IP")
		}
		return nil
	case LocalityLAN:
		if isPublicCloudAddr(addr) || isPrivateLANAddr(addr) {
			return nil
		}
		return errors.New("lan download redirect destination address is forbidden")
	case LocalitySameHost:
		if isPublicCloudAddr(addr) || addr.IsLoopback() {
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
