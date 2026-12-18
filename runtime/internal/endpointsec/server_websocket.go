package endpointsec

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

type WebSocketHandshakeError struct {
	StatusCode int
	ViaProxy   bool
}

func (e *WebSocketHandshakeError) Error() string {
	return fmt.Sprintf("provider WebSocket handshake returned HTTP %d", e.StatusCode)
}

// Only disclose the stage of a failed connection, never its URL or peer text.
type webSocketDialError struct {
	phase string
	cause error
}

func (e *webSocketDialError) Error() string { return "provider WebSocket failed during " + e.phase }
func (e *webSocketDialError) Unwrap() error { return e.cause }

func WebSocketFailurePhase(err error) string {
	var rejected *proxyConnectStatusError
	var failed *webSocketDialError
	switch {
	case errors.As(err, &rejected):
		return fmt.Sprintf("proxy-connect-http-%d", rejected.status)
	case errors.As(err, &failed):
		return failed.phase
	}
	return ""
}

// @nimi-authority: rule.nimi.runtime.security-core.r034
// DialServerWebSocket uses the same validated, pinned destination and original
// TLS name as HTTP. Server API-key clients do not invent a browser Origin.
func DialServerWebSocket(ctx context.Context, endpoint string, headers http.Header, allowLoopback bool) (*websocket.Conn, net.Conn, error) {
	return dialServerWebSocketWithProxy(ctx, endpoint, headers, allowLoopback, net.DefaultResolver, nil, nil, nil)
}

// @nimi-authority: rule.nimi.runtime.security-core.r034
// DialServerWebSocketWithProxy dials a validated server WebSocket endpoint using
// an explicit ProxyResolver when provided, falling back to the cached default
// proxy resolver.
func DialServerWebSocketWithProxy(ctx context.Context, endpoint string, headers http.Header, allowLoopback bool, proxyResolver *ProxyResolver) (*websocket.Conn, net.Conn, error) {
	return dialServerWebSocketWithProxy(ctx, endpoint, headers, allowLoopback, net.DefaultResolver, nil, nil, proxyResolver)
}

func dialServerWebSocket(ctx context.Context, endpoint string, headers http.Header, allowLoopback bool, resolver HostResolver, dial dialContextFunc, security *tls.Config) (*websocket.Conn, net.Conn, error) {
	return dialServerWebSocketWithProxy(ctx, endpoint, headers, allowLoopback, resolver, dial, security, nil)
}

func dialServerWebSocketWithProxy(ctx context.Context, endpoint string, headers http.Header, allowLoopback bool, resolver HostResolver, dial dialContextFunc, security *tls.Config, proxyResolver *ProxyResolver) (*websocket.Conn, net.Conn, error) {
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Scheme != "wss" && parsed.Scheme != "ws" {
		return nil, nil, fmt.Errorf("%w: invalid server WebSocket URL", ErrWebSocketEndpoint)
	}
	for key := range headers {
		if strings.EqualFold(key, "Host") || strings.EqualFold(key, "Origin") {
			return nil, nil, fmt.Errorf("%w: server WebSocket Host or Origin override", ErrWebSocketEndpoint)
		}
	}
	validated := *parsed
	if parsed.Scheme == "wss" {
		validated.Scheme = "https"
	} else {
		validated.Scheme = "http"
	}
	bounded, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	validatedURL, err := ValidateEndpointURL(validated.String(), allowLoopback)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: %w", ErrWebSocketEndpoint, err)
	}
	var proxyURL *url.URL
	pr := proxyResolver
	if pr == nil && dial == nil && resolver == net.DefaultResolver {
		pr = defaultProxyResolver()
	}
	if pr != nil && validated.Scheme == "https" {
		pURL, proxyErr := pr.ProxyURLForTarget(bounded, validatedURL)
		if proxyErr != nil {
			return nil, nil, fmt.Errorf("%w: %w", ErrWebSocketEndpoint, proxyErr)
		}
		proxyURL = pURL
	}
	var dialFn dialContextFunc
	var tlsCfg *tls.Config
	if proxyURL != nil {
		if dial == nil {
			dial = (&net.Dialer{Timeout: 10 * time.Second}).DialContext
		}
		tunnelDial, tunnelErr := NewProxyTunnelDialContext(proxyURL, ProxyTunnelOptions{
			Resolver:       resolver,
			DialFn:         dial,
			ProxyTLSConfig: security,
			DialTimeout:    10 * time.Second,
		})
		if tunnelErr != nil {
			return nil, nil, fmt.Errorf("%w: %w", ErrWebSocketEndpoint, tunnelErr)
		}
		dialFn = tunnelDial
		tlsCfg = &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: validatedURL.Hostname(),
		}
	} else {
		var addresses []string
		validatedURL, addresses, err = ResolveValidatedEndpoint(bounded, resolver, validated.String(), allowLoopback)
		if err != nil {
			if errors.Is(err, ErrDNSResolution) {
				return nil, nil, err
			}
			return nil, nil, fmt.Errorf("%w: %w", ErrWebSocketEndpoint, err)
		}
		if dial == nil {
			dial = (&net.Dialer{Timeout: 10 * time.Second}).DialContext
		}
		pinned := newPinnedTransport(validatedURL, addresses, dial)
		dialFn = pinned.DialContext
		tlsCfg = pinned.TLSClientConfig
	}
	if security != nil {
		tlsCfg = security.Clone()
		tlsCfg.ServerName = validatedURL.Hostname()
		if tlsCfg.MinVersion < tls.VersionTLS12 {
			tlsCfg.MinVersion = tls.VersionTLS12
		}
	}
	var raw net.Conn
	var stop func() bool
	interrupted := make(chan struct{})
	// The transport callback completes the CONNECT/SOCKS tunnel before the
	// WebSocket dialer starts TLS to the target. TLS completion separates a
	// failed handshake from an upgrade request with no HTTP response.
	tlsReady := parsed.Scheme == "ws"
	traced := httptrace.WithClientTrace(bounded, &httptrace.ClientTrace{
		TLSHandshakeDone: func(_ tls.ConnectionState, err error) { tlsReady = err == nil },
	})
	classify := func(cause error) error {
		if raw == nil {
			if proxyURL == nil {
				return cause
			}
			return &webSocketDialError{phase: "proxy-tunnel", cause: cause}
		}
		phase := "tls"
		if tlsReady {
			phase = "websocket-upgrade"
		}
		if proxyURL != nil {
			phase = "proxied-" + phase
		}
		return &webSocketDialError{phase: phase, cause: cause}
	}
	wsDialer := websocket.Dialer{
		NetDialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			socket, dialErr := dialFn(ctx, network, address)
			if dialErr == nil {
				raw = socket
				stop = context.AfterFunc(bounded, func() { _ = socket.Close(); close(interrupted) })
			}
			return socket, dialErr
		},
		TLSClientConfig:  tlsCfg,
		HandshakeTimeout: 10 * time.Second,
	}
	conn, response, err := wsDialer.DialContext(traced, endpoint, headers)
	if stop != nil && !stop() {
		<-interrupted
	}
	if bounded.Err() != nil {
		if raw != nil {
			_ = raw.Close()
		}
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		return nil, nil, classify(bounded.Err())
	}
	if err != nil {
		if response != nil {
			if response.Body != nil {
				_ = response.Body.Close()
			}
			return nil, nil, &WebSocketHandshakeError{StatusCode: response.StatusCode, ViaProxy: proxyURL != nil}
		}
		if bounded.Err() != nil {
			return nil, nil, classify(bounded.Err())
		}
		return nil, nil, classify(err)
	}
	conn.SetReadLimit(32 << 20)
	return conn, raw, nil
}
