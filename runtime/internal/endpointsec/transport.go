package endpointsec

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	xproxy "golang.org/x/net/proxy"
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
	resolver      HostResolver
	direct        *http.Transport
	proxied       *http.Transport
}

// NewOutboundTransport constructs a pooled HTTP/2 OutboundTransport.
func NewOutboundTransport(opts OutboundTransportOptions) *OutboundTransport {
	proxyResolver := opts.ProxyResolver
	if proxyResolver == nil {
		if opts.ProxyConfig == (ProxyConfig{}) {
			proxyResolver = defaultProxyResolver()
		} else {
			proxyResolver = NewProxyResolver(opts.ProxyConfig)
		}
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
		DialContext:           NewProxySafeDialContext(resolver, baseDial),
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
		resolver:      resolver,
		direct:        direct,
		proxied:       proxied,
	}
}

// ValidateEndpoint checks the endpoint with the same DNS and proxy resolvers
// as the transport. A nil transport uses the system defaults.
func (t *OutboundTransport) ValidateEndpoint(ctx context.Context, rawURL string, allowLoopback bool) error {
	if t == nil {
		return ValidateEndpoint(ctx, rawURL, allowLoopback)
	}
	return ValidateEndpointWithProxy(ctx, t.resolver, t.proxyResolver, rawURL, allowLoopback)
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
		cleanHost, parsedAddr, isIP, hostErr := validateNormalizedHost(host)
		if hostErr != nil {
			return nil, fmt.Errorf("%w: %w", ErrEndpointPolicy, hostErr)
		}
		if IsBlockedMetadataHost(cleanHost) {
			return nil, fmt.Errorf("%w: cloud metadata host %q is blocked", ErrEndpointPolicy, host)
		}
		scheme, _ := ctx.Value(requestSchemeCtxKey{}).(string)
		if scheme == "" {
			scheme = "https"
		}

		if isIP {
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

		ips, err := lookupHost(ctx, resolver, host)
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

var addrIPv4Broadcast = netip.AddrFrom4([4]byte{255, 255, 255, 255})

func checkProxySafeAddr(addr netip.Addr) error {
	unmapped := addr.Unmap()
	if err := CheckMetadataOrLinkLocalAddr(unmapped); err != nil {
		return err
	}
	if unmapped.IsMulticast() {
		return fmt.Errorf("multicast address")
	}
	if unmapped == addrIPv4Broadcast {
		return fmt.Errorf("broadcast address")
	}
	return nil
}

// ProxyTunnelOptions configures dialing a TCP tunnel through an HTTP, HTTPS,
// or SOCKS5 proxy server without performing local DNS lookups for the remote
// target hostname.
type ProxyTunnelOptions struct {
	Resolver       HostResolver
	DialFn         func(ctx context.Context, network, addr string) (net.Conn, error)
	ProxyTLSConfig *tls.Config
	DialTimeout    time.Duration
}

type contextDialerFunc func(ctx context.Context, network, addr string) (net.Conn, error)

func (f contextDialerFunc) Dial(network, addr string) (net.Conn, error) {
	return f(context.Background(), network, addr)
}

func (f contextDialerFunc) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return f(ctx, network, addr)
}

type bufferedPrefixConn struct {
	net.Conn
	r io.Reader
}

func (c *bufferedPrefixConn) Read(p []byte) (int, error) {
	return c.r.Read(p)
}

type proxyConnectStatusError struct{ status int }

func (e *proxyConnectStatusError) Error() string {
	return fmt.Sprintf("endpointsec: proxy CONNECT failed with HTTP %d", e.status)
}

// NewProxyTunnelDialContext builds a DialContext function that establishes a
// raw TCP tunnel to the requested target address through proxyURL (supporting
// http/https CONNECT and socks5/socks5h) without performing local DNS lookups
// on the remote target hostname.
//
// The proxy server itself is dialed through a proxy-safe dialer that blocks
// cloud metadata, link-local, unspecified, multicast, and broadcast addresses.
func NewProxyTunnelDialContext(
	proxyURL *url.URL,
	opts ProxyTunnelOptions,
) (func(ctx context.Context, network, addr string) (net.Conn, error), error) {
	if proxyURL == nil {
		return nil, fmt.Errorf("%w: proxy URL is required", ErrEndpointPolicy)
	}
	if err := validateProxyURL(proxyURL); err != nil {
		return nil, err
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
		baseDial = (&net.Dialer{Timeout: dialTimeout, KeepAlive: 30 * time.Second}).DialContext
	}
	proxySafeDial := NewProxySafeDialContext(resolver, baseDial)

	scheme := strings.ToLower(proxyURL.Scheme)
	switch scheme {
	case "socks5", "socks5h":
		var auth *xproxy.Auth
		if proxyURL.User != nil {
			pass, _ := proxyURL.User.Password()
			auth = &xproxy.Auth{
				User:     proxyURL.User.Username(),
				Password: pass,
			}
		}
		proxyPort := proxyURL.Port()
		if proxyPort == "" {
			proxyPort = "1080"
		}
		proxyAddr := net.JoinHostPort(proxyURL.Hostname(), proxyPort)
		socksDialer, err := xproxy.SOCKS5("tcp", proxyAddr, auth, contextDialerFunc(proxySafeDial))
		if err != nil {
			return nil, fmt.Errorf("endpointsec: initialize SOCKS5 proxy dialer: %w", err)
		}
		if cd, ok := socksDialer.(xproxy.ContextDialer); ok {
			return func(ctx context.Context, network, targetAddr string) (net.Conn, error) {
				if err := validateTunnelTargetAddr(targetAddr); err != nil {
					return nil, err
				}
				return cd.DialContext(ctx, network, targetAddr)
			}, nil
		}
		return func(_ context.Context, network, targetAddr string) (net.Conn, error) {
			if err := validateTunnelTargetAddr(targetAddr); err != nil {
				return nil, err
			}
			return socksDialer.Dial(network, targetAddr)
		}, nil

	case "http", "https":
		proxyHost := proxyURL.Hostname()
		proxyPort := proxyURL.Port()
		if proxyPort == "" {
			if scheme == "https" {
				proxyPort = "443"
			} else {
				proxyPort = "80"
			}
		}
		proxyAddr := net.JoinHostPort(proxyHost, proxyPort)
		var proxyAuthHeader string
		if proxyURL.User != nil {
			user := proxyURL.User.Username()
			pass, _ := proxyURL.User.Password()
			proxyAuthHeader = "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+pass))
		}
		var proxyTLS *tls.Config
		if scheme == "https" {
			if opts.ProxyTLSConfig != nil {
				proxyTLS = opts.ProxyTLSConfig.Clone()
				if proxyTLS.MinVersion < tls.VersionTLS12 {
					proxyTLS.MinVersion = tls.VersionTLS12
				}
			} else {
				proxyTLS = &tls.Config{MinVersion: tls.VersionTLS12}
			}
			proxyTLS.ServerName = proxyHost
		}
		return func(ctx context.Context, network, targetAddr string) (net.Conn, error) {
			if ctx == nil {
				ctx = context.Background()
			}
			targetHost, targetPort, splitErr := net.SplitHostPort(targetAddr)
			if splitErr != nil {
				return nil, fmt.Errorf("%w: invalid tunnel target address %q: %w", ErrEndpointPolicy, targetAddr, splitErr)
			}
			if err := validateTunnelTargetHost(targetHost); err != nil {
				return nil, err
			}
			authority := net.JoinHostPort(targetHost, targetPort)

			conn, dialErr := proxySafeDial(ctx, network, proxyAddr)
			if dialErr != nil {
				return nil, dialErr
			}

			if proxyTLS != nil {
				tlsConn := tls.Client(conn, proxyTLS.Clone())
				if hsErr := tlsConn.HandshakeContext(ctx); hsErr != nil {
					_ = conn.Close()
					return nil, hsErr
				}
				conn = tlsConn
			}

			if deadline, ok := ctx.Deadline(); ok {
				if err := conn.SetDeadline(deadline); err != nil {
					_ = conn.Close()
					return nil, err
				}
			}
			interrupted := make(chan struct{})
			stop := context.AfterFunc(ctx, func() {
				_ = conn.Close()
				close(interrupted)
			})
			cleanupCancel := func() bool {
				if !stop() {
					<-interrupted
					return true
				}
				return false
			}

			connectHeader := make(http.Header)
			if proxyAuthHeader != "" {
				connectHeader.Set("Proxy-Authorization", proxyAuthHeader)
			}
			connectReq := &http.Request{
				Method: http.MethodConnect,
				URL:    &url.URL{Opaque: authority},
				Host:   authority,
				Header: connectHeader,
			}
			if writeErr := connectReq.Write(conn); writeErr != nil {
				canceled := cleanupCancel()
				_ = conn.Close()
				if canceled || ctx.Err() != nil {
					return nil, ctx.Err()
				}
				return nil, fmt.Errorf("endpointsec: proxy CONNECT write failed: %w", writeErr)
			}

			br := bufio.NewReader(conn)
			resp, readErr := http.ReadResponse(br, connectReq)
			if readErr != nil {
				canceled := cleanupCancel()
				_ = conn.Close()
				if canceled || ctx.Err() != nil {
					return nil, ctx.Err()
				}
				return nil, fmt.Errorf("endpointsec: proxy CONNECT response failed: %w", readErr)
			}
			if resp.StatusCode != http.StatusOK {
				_ = resp.Body.Close()
				canceled := cleanupCancel()
				_ = conn.Close()
				if canceled || ctx.Err() != nil {
					return nil, ctx.Err()
				}
				return nil, &proxyConnectStatusError{status: resp.StatusCode}
			}
			if cleanupCancel() {
				_ = resp.Body.Close()
				return nil, ctx.Err()
			}
			if _, ok := ctx.Deadline(); ok {
				if err := conn.SetDeadline(time.Time{}); err != nil {
					_ = conn.Close()
					return nil, err
				}
			}
			if n := br.Buffered(); n > 0 {
				peeked, _ := br.Peek(n)
				bufferedCopy := append([]byte(nil), peeked...)
				br.Reset(bytes.NewReader(nil))
				_ = resp.Body.Close()
				return &bufferedPrefixConn{Conn: conn, r: io.MultiReader(bytes.NewReader(bufferedCopy), conn)}, nil
			}
			br.Reset(bytes.NewReader(nil))
			_ = resp.Body.Close()
			return conn, nil
		}, nil

	default:
		return nil, fmt.Errorf("%w: unsupported proxy scheme %q", ErrEndpointPolicy, proxyURL.Scheme)
	}
}

func validateTunnelTargetAddr(targetAddr string) error {
	targetHost, _, err := net.SplitHostPort(targetAddr)
	if err != nil {
		return fmt.Errorf("%w: invalid tunnel target address %q: %w", ErrEndpointPolicy, targetAddr, err)
	}
	return validateTunnelTargetHost(targetHost)
}

func validateTunnelTargetHost(targetHost string) error {
	cleanHost, addr, isIP, hostErr := validateNormalizedHost(targetHost)
	if hostErr != nil {
		return fmt.Errorf("%w: tunnel target host %q is invalid: %w", ErrEndpointPolicy, targetHost, hostErr)
	}
	if IsBlockedMetadataHost(cleanHost) {
		return fmt.Errorf("%w: tunnel target host %q is blocked", ErrEndpointPolicy, targetHost)
	}
	if isIP {
		if addr.Zone() != "" {
			return fmt.Errorf("%w: scoped tunnel target IP %q is blocked", ErrEndpointPolicy, targetHost)
		}
		if err := CheckMetadataOrLinkLocalAddr(addr.Unmap()); err != nil {
			return fmt.Errorf("%w: tunnel target IP %s is blocked: %w", ErrEndpointPolicy, targetHost, err)
		}
	}
	return nil
}

// NewProxySafeDialContext dials an outbound proxy server (loopback, LAN, Tailscale,
// ULA, or public) while still blocking cloud metadata / link-local proxy addresses.
func NewProxySafeDialContext(resolver HostResolver, dialFn dialContextFunc) dialContextFunc {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, fmt.Errorf("%w: invalid proxy dial address %q: %w", ErrEndpointPolicy, addr, err)
		}
		cleanHost, parsedAddr, isIP, hostErr := validateNormalizedHost(host)
		if hostErr != nil {
			return nil, fmt.Errorf("%w: proxy host %q is invalid: %w", ErrEndpointPolicy, host, hostErr)
		}
		if IsBlockedMetadataHost(cleanHost) {
			return nil, fmt.Errorf("%w: proxy host %q is blocked", ErrEndpointPolicy, host)
		}
		if isIP {
			if parsedAddr.Zone() != "" {
				return nil, fmt.Errorf("%w: scoped proxy IP %q is blocked", ErrEndpointPolicy, host)
			}
			unmapped := parsedAddr.Unmap()
			if err := checkProxySafeAddr(unmapped); err != nil {
				return nil, fmt.Errorf("%w: proxy IP %s is blocked: %w", ErrEndpointPolicy, host, err)
			}
			return dialFn(ctx, network, net.JoinHostPort(unmapped.String(), port))
		}

		ips, err := lookupHost(ctx, resolver, host)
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
			if checkProxySafeAddr(unmapped) != nil {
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
