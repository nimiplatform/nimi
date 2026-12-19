// Package endpointsec provides endpoint security validation and pooled
// proxy-aware HTTP/2 outbound transport for Cloud Connectors, enforcing HTTPS,
// cloud metadata / link-local protection, and layered proxy resolution.
package endpointsec

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"time"
)

type dialContextFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// ErrDNSResolution identifies a lookup failure, distinct from endpoint policy rejection.
var ErrDNSResolution = fmt.Errorf("endpointsec: DNS resolution failed")

var (
	prefixIPv4ThisNetwork = netip.MustParsePrefix("0.0.0.0/8")
	prefixIPv4LinkLocal   = netip.MustParsePrefix("169.254.0.0/16")
	prefixIPv6LinkLocal   = netip.MustParsePrefix("fe80::/10")
	addrAWSEC2MetadataV6  = netip.MustParseAddr("fd00:ec2::254")
)

// IsBlockedMetadataHost reports whether host names a well-known cloud instance
// metadata service that must never be contacted directly or through a proxy.
func IsBlockedMetadataHost(host string) bool {
	lower := strings.TrimRight(strings.ToLower(strings.TrimSpace(host)), ".")
	if lower == "" {
		return false
	}
	return lower == "metadata.google.internal" ||
		strings.HasSuffix(lower, ".metadata.google.internal") ||
		lower == "metadata.goog" ||
		strings.HasSuffix(lower, ".metadata.goog") ||
		lower == "instance-data.ec2.internal" ||
		strings.HasSuffix(lower, ".instance-data.ec2.internal")
}

// CheckMetadataOrLinkLocalAddr rejects invalid, unspecified, link-local, and
// cloud instance metadata addresses while admitting public, RFC 1918, IPv6 ULA
// (other than AWS EC2 IMDS fd00:ec2::254), RFC 6598 CGNAT/Tailscale, and
// Clash/Surge Fake-IP ranges.
func CheckMetadataOrLinkLocalAddr(addr netip.Addr) error {
	if !addr.IsValid() {
		return fmt.Errorf("invalid IP address")
	}
	unmapped := addr.Unmap()
	if unmapped.IsUnspecified() || (unmapped.Is4() && prefixIPv4ThisNetwork.Contains(unmapped)) {
		return fmt.Errorf("unspecified address")
	}
	if unmapped.Is4() {
		if prefixIPv4LinkLocal.Contains(unmapped) {
			return fmt.Errorf("link-local or cloud metadata IPv4 address")
		}
		return nil
	}
	if unmapped.IsLinkLocalUnicast() || unmapped.IsLinkLocalMulticast() || prefixIPv6LinkLocal.Contains(unmapped) {
		return fmt.Errorf("link-local IPv6 address")
	}
	if unmapped == addrAWSEC2MetadataV6 {
		return fmt.Errorf("cloud metadata IPv6 address (fd00:ec2::254)")
	}
	return nil
}

// ValidateEndpointURL validates URL syntax, scheme, userinfo, cloud metadata
// hostnames, and literal IP rules without performing a DNS lookup.
//
// @nimi-authority: definition.nimi.runtime.security-core.endpoint-security-plane
// @nimi-authority: rule.nimi.runtime.security-core.r032
// @nimi-authority: rule.nimi.runtime.security-core.r033
func ValidateEndpointURL(rawURL string, allowLoopback bool) (*url.URL, error) {
	parsed, err := parseAndNormalize(rawURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrEndpointPolicy, err)
	}
	host := parsed.Hostname()
	cleanHost, addr, isIP, hostErr := validateNormalizedHost(host)
	if hostErr != nil {
		return nil, fmt.Errorf("%w: %w", ErrEndpointPolicy, hostErr)
	}
	if IsBlockedMetadataHost(cleanHost) {
		return nil, fmt.Errorf("%w: cloud metadata host %q is blocked", ErrEndpointPolicy, host)
	}
	if parsed.Scheme != "https" {
		if parsed.Scheme != "http" || !allowLoopback {
			return nil, fmt.Errorf("%w: HTTPS required for endpoint %q", ErrEndpointPolicy, rawURL)
		}
		if !isLoopbackHost(cleanHost) {
			return nil, fmt.Errorf("%w: HTTP endpoint host %q is not loopback", ErrEndpointPolicy, host)
		}
	}
	if isIP {
		if addr.Zone() != "" {
			return nil, fmt.Errorf("%w: scoped IP address %q is blocked", ErrEndpointPolicy, host)
		}
		unmapped := addr.Unmap()
		if err := CheckMetadataOrLinkLocalAddr(unmapped); err != nil {
			return nil, fmt.Errorf("%w: IP %s is blocked: %w", ErrEndpointPolicy, host, err)
		}
		if parsed.Scheme == "http" && !unmapped.IsLoopback() {
			return nil, fmt.Errorf("%w: HTTP endpoint IP %s is not loopback", ErrEndpointPolicy, host)
		}
		if !allowLoopback && unmapped.IsLoopback() {
			return nil, fmt.Errorf("%w: loopback IP %s requires allow_loopback_provider_endpoint=true", ErrEndpointPolicy, host)
		}
	}
	return parsed, nil
}

// @nimi-authority: definition.nimi.runtime.security-core.endpoint-security-plane
// @nimi-authority: rule.nimi.runtime.security-core.r033
// @nimi-authority: rule.nimi.runtime.security-core.r035
// ValidateEndpoint checks that rawURL is a safe outbound endpoint.
//
// Rules:
//   - HTTPS is required unless allowLoopback is true and the host resolves to
//     a loopback address (127.0.0.0/8, ::1, or "localhost").
//   - Cloud metadata hostnames (metadata.google.internal, metadata.goog),
//     link-local ranges (169.254.0.0/16, fe80::/10), AWS IPv6 IMDS
//     (fd00:ec2::254), and unspecified addresses are always blocked.
//   - IPv6 ULA (other than fd00:ec2::254), RFC 1918, RFC 6598 CGNAT/Tailscale
//     (100.64.0.0/10), and Clash/Surge Fake-IP (198.18.0.0/15) are allowed.
//   - When a layered proxy applies to an HTTPS DNS hostname, local DNS lookup
//     is not forced because the proxy owns remote name resolution.
func ValidateEndpoint(ctx context.Context, rawURL string, allowLoopback bool) error {
	return ValidateEndpointWithProxy(ctx, nil, nil, rawURL, allowLoopback)
}

// ValidateEndpointWithProxy validates rawURL using optional resolver and proxyResolver.
func ValidateEndpointWithProxy(
	ctx context.Context,
	resolver HostResolver,
	proxyResolver *ProxyResolver,
	rawURL string,
	allowLoopback bool,
) error {
	if ctx == nil {
		ctx = context.Background()
	}
	parsed, err := ValidateEndpointURL(rawURL, allowLoopback)
	if err != nil {
		return err
	}
	host := parsed.Hostname()
	if _, parseErr := netip.ParseAddr(host); parseErr == nil {
		// Literal IP already validated by ValidateEndpointURL.
		return nil
	}
	if parsed.Scheme == "https" && !isLoopbackHost(host) {
		pr := proxyResolver
		if pr == nil {
			pr = defaultProxyResolver()
		}
		if proxyURL, proxyErr := pr.ProxyURLForTarget(ctx, parsed); proxyErr != nil {
			return proxyErr
		} else if proxyURL != nil {
			return nil
		}
	}
	_, _, err = ResolveValidatedEndpoint(ctx, resolver, rawURL, allowLoopback)
	return err
}

// ValidateWebSocketEndpoint applies the same host, DNS and IP policy as an
// HTTPS provider endpoint while admitting only encrypted WebSocket transport.
// It does not widen the ordinary HTTP endpoint vocabulary.
func ValidateWebSocketEndpoint(ctx context.Context, rawURL string, allowLoopback bool) error {
	trimmed := strings.TrimSpace(rawURL)
	parsed, err := url.Parse(trimmed)
	if err != nil || strings.ToLower(parsed.Scheme) != "wss" || parsed.Host == "" || parsed.User != nil {
		return fmt.Errorf("%w: invalid encrypted WebSocket URL %q", ErrEndpointPolicy, trimmed)
	}
	validated := *parsed
	validated.Scheme = "https"
	return ValidateEndpoint(ctx, validated.String(), allowLoopback)
}

// @nimi-authority: rule.nimi.runtime.security-core.r034
// NewPinnedTransport creates a pooled, HTTP/2-capable *http.Transport for rawURL.
// When a layered proxy applies to rawURL, it returns a proxy-backed transport;
// otherwise it pins the validated resolved IP set while preserving Host and TLS SNI.
func NewPinnedTransport(ctx context.Context, rawURL string, allowLoopback bool) (*http.Transport, error) {
	return NewPinnedTransportWithProxy(ctx, rawURL, allowLoopback, nil)
}

// NewPinnedTransportWithProxy creates a pooled, HTTP/2-capable *http.Transport
// using proxyResolver when non-nil (or the default layered ProxyResolver).
func NewPinnedTransportWithProxy(ctx context.Context, rawURL string, allowLoopback bool, proxyResolver *ProxyResolver) (*http.Transport, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	parsed, err := ValidateEndpointURL(rawURL, allowLoopback)
	if err != nil {
		return nil, err
	}
	pr := proxyResolver
	if pr == nil {
		pr = defaultProxyResolver()
	}
	if proxyURL, proxyErr := pr.ProxyURLForTarget(ctx, parsed); proxyErr != nil {
		return nil, proxyErr
	} else if proxyURL != nil {
		return newProxiedSingleTransport(parsed, proxyURL, nil), nil
	}
	parsed, safeIPs, err := ResolveValidatedEndpoint(ctx, net.DefaultResolver, rawURL, allowLoopback)
	if err != nil {
		return nil, err
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	return newPinnedTransport(parsed, safeIPs, dialer.DialContext), nil
}

func newProxiedSingleTransport(parsed *url.URL, proxyURL *url.URL, dialFn dialContextFunc) *http.Transport {
	if dialFn == nil {
		dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
		dialFn = dialer.DialContext
	}
	transport := &http.Transport{
		Proxy:                 http.ProxyURL(proxyURL),
		DialContext:           NewProxySafeDialContext(net.DefaultResolver, dialFn),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          10,
		MaxIdleConnsPerHost:   5,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
	if parsed.Scheme == "https" {
		transport.TLSClientConfig = &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: parsed.Hostname(),
		}
	}
	return transport
}

func newPinnedTransport(parsed *url.URL, safeIPs []string, dialFn dialContextFunc) *http.Transport {
	host := parsed.Hostname()
	port := parsed.Port()
	if port == "" {
		if parsed.Scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}

	var nextIP uint32

	transport := &http.Transport{
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          10,
		MaxIdleConnsPerHost:   5,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			var lastErr error
			for attempt := 0; attempt < len(safeIPs); attempt++ {
				index := int(atomic.AddUint32(&nextIP, 1)-1) % len(safeIPs)
				pinnedAddr := net.JoinHostPort(safeIPs[index], port)
				conn, err := dialFn(ctx, network, pinnedAddr)
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
	}

	// Preserve original hostname for TLS verification when using HTTPS.
	if parsed.Scheme == "https" {
		transport.TLSClientConfig = &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: host,
		}
	}

	return transport
}

// HostResolver resolves the actual destination before an outbound request.
type HostResolver interface {
	LookupHost(ctx context.Context, host string) ([]string, error)
}

// LookupHost happens before net/http dials the validated IP. Signal the
// lookup on the same request trace without forwarding targets or answers.
func lookupHost(ctx context.Context, resolver HostResolver, host string) ([]string, error) {
	trace := httptrace.ContextClientTrace(ctx)
	if trace != nil && trace.DNSStart != nil {
		trace.DNSStart(httptrace.DNSStartInfo{})
	}
	ips, err := resolver.LookupHost(ctx, host)
	if trace != nil && trace.DNSDone != nil {
		info := httptrace.DNSDoneInfo{}
		if err != nil {
			info.Err = ErrDNSResolution
		}
		trace.DNSDone(info)
	}
	return ips, err
}

// ResolveValidatedEndpoint returns the destination and its canonical, validated
// peer addresses. A nil resolver uses the system resolver.
func ResolveValidatedEndpoint(ctx context.Context, resolver HostResolver, rawURL string, allowLoopback bool) (*url.URL, []string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	parsed, err := ValidateEndpointURL(rawURL, allowLoopback)
	if err != nil {
		return nil, nil, err
	}

	host := parsed.Hostname()
	if addr, parseErr := netip.ParseAddr(host); parseErr == nil {
		return parsed, []string{addr.Unmap().String()}, nil
	}

	ips, err := lookupHost(ctx, resolver, host)
	if err != nil {
		return nil, nil, fmt.Errorf("%w for %q: %w", ErrDNSResolution, host, err)
	}

	safeIPs, err := filterValidatedIPs(ips, host, parsed.Scheme, allowLoopback)
	if err != nil {
		return nil, nil, err
	}
	return parsed, safeIPs, nil
}

func filterValidatedIPs(ips []string, host string, scheme string, allowLoopback bool) ([]string, error) {
	safeIPs := make([]string, 0, len(ips))
	seen := make(map[string]struct{}, len(ips))
	for _, ipStr := range ips {
		ip := net.ParseIP(strings.TrimSpace(ipStr))
		if ip == nil {
			continue
		}
		if scheme == "http" && !ip.IsLoopback() {
			return nil, fmt.Errorf("%w: resolved IP %s for %q is not loopback", ErrEndpointPolicy, ipStr, host)
		}
		if !allowLoopback && ip.IsLoopback() {
			if scheme == "http" {
				return nil, fmt.Errorf("%w: resolved IP %s for %q is loopback and allow_loopback_provider_endpoint=false", ErrEndpointPolicy, ipStr, host)
			}
			continue
		}
		if err := checkIP(ip); err != nil {
			if scheme == "http" {
				return nil, fmt.Errorf("%w: resolved IP %s for %q is blocked: %w", ErrEndpointPolicy, ipStr, host, err)
			}
			continue
		}
		canonical := ip.String()
		if _, exists := seen[canonical]; !exists {
			seen[canonical] = struct{}{}
			safeIPs = append(safeIPs, canonical)
		}
	}
	if len(safeIPs) == 0 {
		return nil, fmt.Errorf("%w: no safe IP found for %q", ErrEndpointPolicy, host)
	}
	return safeIPs, nil
}

func parseAndNormalize(rawURL string) (*url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, fmt.Errorf("endpointsec: empty URL")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("endpointsec: invalid URL %q: %w", trimmed, err)
	}
	if parsed.Host == "" {
		return nil, fmt.Errorf("endpointsec: URL %q has no host", trimmed)
	}
	if parsed.User != nil {
		return nil, fmt.Errorf("endpointsec: URL %q must not contain userinfo", trimmed)
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, fmt.Errorf("endpointsec: unsupported scheme %q in URL %q", scheme, trimmed)
	}
	parsed.Scheme = scheme
	return parsed, nil
}

// checkIP rejects unspecified, link-local, and cloud metadata addresses while
// admitting RFC 1918, IPv6 ULA (except AWS EC2 metadata fd00:ec2::254),
// RFC 6598 CGNAT/Tailscale (100.64.0.0/10), and Clash/Surge Fake-IP (198.18.0.0/15).
func checkIP(ip net.IP) error {
	if ip == nil {
		return fmt.Errorf("invalid IP address")
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return fmt.Errorf("invalid IP address")
	}
	return CheckMetadataOrLinkLocalAddr(addr)
}

func validateNormalizedHost(rawHost string) (string, netip.Addr, bool, error) {
	trimmed := strings.TrimSpace(rawHost)
	if trimmed == "" {
		return "", netip.Addr{}, false, fmt.Errorf("empty host")
	}
	hasTrailingDot := strings.HasSuffix(trimmed, ".")
	clean := strings.TrimRight(trimmed, ".")
	if clean == "" {
		return "", netip.Addr{}, false, fmt.Errorf("invalid host %q", rawHost)
	}
	if addr, err := netip.ParseAddr(clean); err == nil {
		if hasTrailingDot {
			return "", netip.Addr{}, false, fmt.Errorf("non-canonical trailing-dot IP address %q is blocked", rawHost)
		}
		return clean, addr, true, nil
	}
	if isObfuscatedNumericIPv4(clean) {
		return "", netip.Addr{}, false, fmt.Errorf("non-canonical numeric IPv4 host %q is blocked", rawHost)
	}
	return clean, netip.Addr{}, false, nil
}

func isObfuscatedNumericIPv4(host string) bool {
	if host == "" || strings.Contains(host, ":") {
		return false
	}
	parts := strings.Split(host, ".")
	if len(parts) == 0 {
		return false
	}
	for _, part := range parts {
		if !isNumericIPv4Part(part) {
			return false
		}
	}
	return true
}

func isNumericIPv4Part(part string) bool {
	if part == "" {
		return false
	}
	if len(part) >= 2 && part[0] == '0' && (part[1] == 'x' || part[1] == 'X') {
		if len(part) == 2 {
			return false
		}
		for i := 2; i < len(part); i++ {
			c := part[i]
			if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
				return false
			}
		}
		return true
	}
	for i := 0; i < len(part); i++ {
		if part[i] < '0' || part[i] > '9' {
			return false
		}
	}
	return true
}

func isLoopbackHost(host string) bool {
	lower := strings.TrimRight(strings.ToLower(strings.TrimSpace(host)), ".")
	if lower == "localhost" || strings.HasSuffix(lower, ".localhost") {
		return true
	}
	ip := net.ParseIP(lower)
	if ip == nil {
		return false
	}
	return ip.IsLoopback()
}
