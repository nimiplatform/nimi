package endpointsec

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

const (
	defaultMaxIdleConns        = 100
	defaultMaxIdleConnsPerHost = 16
	defaultMaxConnsPerHost     = 32
	defaultIdleConnTimeout     = 90 * time.Second
	defaultTLSHandshakeTimeout = 10 * time.Second
	defaultDialTimeout         = 10 * time.Second
)

// OutboundTransportOptions configures a pooled, HTTP/2-capable, proxy-aware
// OutboundTransport.
type OutboundTransportOptions struct {
	AllowLoopback       bool
	ProxyConfig         ProxyConfig
	ProxyResolver       *ProxyResolver
	Resolver            HostResolver
	DialFn              func(ctx context.Context, network, addr string) (net.Conn, error)
	TLSClientConfig     *tls.Config
	MaxIdleConns        int
	MaxIdleConnsPerHost int
	MaxConnsPerHost     int
	IdleConnTimeout     time.Duration
	TLSHandshakeTimeout time.Duration
	DialTimeout         time.Duration
}

type resolvedProxyCtxKey struct{}
type requestSchemeCtxKey struct{}

// OutboundTransport provides standard pooled HTTP/2 outbound HTTP transport
// with HTTPS enforcement, cloud metadata / link-local blocking, and layered
// proxy resolution (explicit Runtime config -> env -> OS system proxy).
//
// Direct and proxied connections use separate underlying *http.Transport pools
// so localhost proxies (e.g. 127.0.0.1:7890) remain reachable when cloud
// targets have allowLoopback=false, while direct target dials continue to
// reject cloud metadata and unauthorized loopback addresses.
//
// @nimi-authority: definition.nimi.runtime.security-core.endpoint-security-plane
// @nimi-authority: rule.nimi.runtime.security-core.r032
// @nimi-authority: rule.nimi.runtime.security-core.r033
// @nimi-authority: rule.nimi.runtime.security-core.r034
// @nimi-authority: rule.nimi.runtime.security-core.r035
type OutboundTransport struct {
	allowLoopback bool
	proxyResolver *ProxyResolver
	direct        *http.Transport
	proxied       *http.Transport
}

// NewOutboundTransport constructs a pooled HTTP/2 OutboundTransport.
func NewOutboundTransport(opts OutboundTransportOptions) *OutboundTransport {
	proxyResolver := opts.ProxyResolver
	if proxyResolver == nil {
		proxyResolver = NewProxyResolver(opts.ProxyConfig)
	}
	resolver := opts.Resolver
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	dialTimeout := opts.DialTimeout
	if dialTimeout <= 0 {
		dialTimeout = defaultDialTimeout
	}
	baseDial := opts.DialFn
	if baseDial == nil {
		dialer := &net.Dialer{
			Timeout:   dialTimeout,
			KeepAlive: 30 * time.Second,
		}
		baseDial = dialer.DialContext
	}
	maxIdle := opts.MaxIdleConns
	if maxIdle == 0 {
		maxIdle = defaultMaxIdleConns
	}
	maxIdlePerHost := opts.MaxIdleConnsPerHost
	if maxIdlePerHost == 0 {
		maxIdlePerHost = defaultMaxIdleConnsPerHost
	}
	maxConnsPerHost := opts.MaxConnsPerHost
	if maxConnsPerHost == 0 {
		maxConnsPerHost = defaultMaxConnsPerHost
	}
	idleTimeout := opts.IdleConnTimeout
	if idleTimeout <= 0 {
		idleTimeout = defaultIdleConnTimeout
	}
	tlsTimeout := opts.TLSHandshakeTimeout
	if tlsTimeout <= 0 {
		tlsTimeout = defaultTLSHandshakeTimeout
	}

	makeTLS := func() *tls.Config {
		if opts.TLSClientConfig != nil {
			cloned := opts.TLSClientConfig.Clone()
			if cloned.MinVersion < tls.VersionTLS12 {
				cloned.MinVersion = tls.VersionTLS12
			}
			return cloned
		}
		return &tls.Config{MinVersion: tls.VersionTLS12}
	}

	direct := &http.Transport{
		Proxy:                 nil,
		DialContext:           newTargetSafeDialContext(resolver, baseDial, opts.AllowLoopback),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          maxIdle,
		MaxIdleConnsPerHost:   maxIdlePerHost,
		MaxConnsPerHost:       maxConnsPerHost,
		IdleConnTimeout:       idleTimeout,
		TLSHandshakeTimeout:   tlsTimeout,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig:       makeTLS(),
	}

	proxied := &http.Transport{
		Proxy: func(req *http.Request) (*url.URL, error) {
			if req != nil {
				if cached, ok := req.Context().Value(resolvedProxyCtxKey{}).(*url.URL); ok {
					return cached, nil
				}
			}
			return proxyResolver.ProxyURL(req)
		},
		DialContext:           newProxySafeDialContext(resolver, baseDial),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          maxIdle,
		MaxIdleConnsPerHost:   maxIdlePerHost,
		MaxConnsPerHost:       maxConnsPerHost,
		IdleConnTimeout:       idleTimeout,
		TLSHandshakeTimeout:   tlsTimeout,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig:       makeTLS(),
	}

	return &OutboundTransport{
		allowLoopback: opts.AllowLoopback,
		proxyResolver: proxyResolver,
		direct:        direct,
		proxied:       proxied,
	}
}

// TransportForRequest validates req against the outbound endpoint policy and
// returns the underlying pooled *http.Transport (direct or proxied) along with
// a context-annotated request ready for RoundTrip.
func (t *OutboundTransport) TransportForRequest(req *http.Request) (*http.Transport, *http.Request, error) {
	if t == nil || req == nil || req.URL == nil {
		return nil, nil, fmt.Errorf("%w: request URL is required", ErrEndpointPolicy)
	}
	if req.Host != "" && !strings.EqualFold(req.Host, req.URL.Host) {
		return nil, nil, fmt.Errorf("%w: request Host %q differs from validated destination %q", ErrEndpointPolicy, req.Host, req.URL.Host)
	}
	parsed, err := ValidateEndpointURL(req.URL.String(), t.allowLoopback)
	if err != nil {
		return nil, nil, err
	}
	proxyURL, err := t.proxyResolver.ProxyURL(req)
	if err != nil {
		return nil, nil, err
	}
	if proxyURL != nil {
		if err := validateProxyURL(proxyURL); err != nil {
			return nil, nil, err
		}
		ctx := context.WithValue(req.Context(), resolvedProxyCtxKey{}, proxyURL)
		return t.proxied, req.WithContext(ctx), nil
	}
	ctx := context.WithValue(req.Context(), requestSchemeCtxKey{}, parsed.Scheme)
	return t.direct, req.WithContext(ctx), nil
}

// RoundTrip executes req over the pooled HTTP/2 direct or proxied transport.
func (t *OutboundTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	tr, prepared, err := t.TransportForRequest(req)
	if err != nil {
		return nil, err
	}
	return tr.RoundTrip(prepared)
}

// CloseIdleConnections closes all idle connections held by both direct and
// proxied transport pools.
func (t *OutboundTransport) CloseIdleConnections() {
	if t == nil {
		return
	}
	if t.direct != nil {
		t.direct.CloseIdleConnections()
	}
	if t.proxied != nil {
		t.proxied.CloseIdleConnections()
	}
}

// ProxyResolver returns the resolver backing this transport.
func (t *OutboundTransport) ProxyResolver() *ProxyResolver {
	if t == nil {
		return nil
	}
	return t.proxyResolver
}

func newTargetSafeDialContext(resolver HostResolver, dialFn dialContextFunc, allowLoopback bool) dialContextFunc {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, fmt.Errorf("%w: invalid dial address %q: %w", ErrEndpointPolicy, addr, err)
		}
		if IsBlockedMetadataHost(host) {
			return nil, fmt.Errorf("%w: cloud metadata host %q is blocked", ErrEndpointPolicy, host)
		}
		scheme, _ := ctx.Value(requestSchemeCtxKey{}).(string)
		if scheme == "" {
			scheme = "https"
		}

		if parsedAddr, parseErr := netip.ParseAddr(host); parseErr == nil {
			if parsedAddr.Zone() != "" {
				return nil, fmt.Errorf("%w: scoped IP address %q is blocked", ErrEndpointPolicy, host)
			}
			unmapped := parsedAddr.Unmap()
			if err := CheckMetadataOrLinkLocalAddr(unmapped); err != nil {
				return nil, fmt.Errorf("%w: dial IP %s is blocked: %w", ErrEndpointPolicy, host, err)
			}
			if scheme == "http" && !unmapped.IsLoopback() {
				return nil, fmt.Errorf("%w: HTTP dial IP %s is not loopback", ErrEndpointPolicy, host)
			}
			if !allowLoopback && unmapped.IsLoopback() {
				return nil, fmt.Errorf("%w: loopback IP %s requires allow_loopback_provider_endpoint=true", ErrEndpointPolicy, host)
			}
			return dialFn(ctx, network, net.JoinHostPort(unmapped.String(), port))
		}

		ips, err := resolver.LookupHost(ctx, host)
		if err != nil {
			return nil, fmt.Errorf("%w for %q: %w", ErrDNSResolution, host, err)
		}
		safeIPs, err := filterValidatedIPs(ips, host, scheme, allowLoopback)
		if err != nil {
			return nil, err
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

// newProxySafeDialContext dials an outbound proxy server (loopback, LAN, Tailscale,
// ULA, or public) while still blocking cloud metadata / link-local proxy addresses.
func newProxySafeDialContext(resolver HostResolver, dialFn dialContextFunc) dialContextFunc {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, fmt.Errorf("%w: invalid proxy dial address %q: %w", ErrEndpointPolicy, addr, err)
		}
		if IsBlockedMetadataHost(host) {
			return nil, fmt.Errorf("%w: proxy host %q is blocked", ErrEndpointPolicy, host)
		}
		if parsedAddr, parseErr := netip.ParseAddr(host); parseErr == nil {
			if parsedAddr.Zone() != "" {
				return nil, fmt.Errorf("%w: scoped proxy IP %q is blocked", ErrEndpointPolicy, host)
			}
			unmapped := parsedAddr.Unmap()
			if err := CheckMetadataOrLinkLocalAddr(unmapped); err != nil {
				return nil, fmt.Errorf("%w: proxy IP %s is blocked: %w", ErrEndpointPolicy, host, err)
			}
			return dialFn(ctx, network, net.JoinHostPort(unmapped.String(), port))
		}

		ips, err := resolver.LookupHost(ctx, host)
		if err != nil {
			return nil, fmt.Errorf("%w for proxy %q: %w", ErrDNSResolution, host, err)
		}
		safeIPs := make([]string, 0, len(ips))
		for _, ipStr := range ips {
			parsedAddr, parseErr := netip.ParseAddr(strings.TrimSpace(ipStr))
			if parseErr != nil || parsedAddr.Zone() != "" {
				continue
			}
			unmapped := parsedAddr.Unmap()
			if CheckMetadataOrLinkLocalAddr(unmapped) != nil {
				continue
			}
			safeIPs = append(safeIPs, unmapped.String())
		}
		if len(safeIPs) == 0 {
			return nil, fmt.Errorf("%w: no safe IP found for proxy %q", ErrEndpointPolicy, host)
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
