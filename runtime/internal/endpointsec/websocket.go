package endpointsec

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/websocket"
)

var ErrWebSocketEndpoint = errors.New("WebSocket endpoint is not permitted")

// DialWebSocket resolves once at dispatch and connects only to that validated
// address set. The returned transport belongs to the caller: closing it directly
// interrupts a blocked frame writer without waiting for a WebSocket close frame.
// @nimi-authority: rule.nimi.runtime.security-core.r034
func DialWebSocket(ctx context.Context, config *websocket.Config, allowLoopback bool) (*websocket.Conn, net.Conn, error) {
	return dialWebSocketWithProxy(ctx, config, allowLoopback, net.DefaultResolver, nil, nil)
}

// DialWebSocketWithProxy dials a validated WebSocket endpoint using an explicit
// ProxyResolver when provided, falling back to the cached default proxy resolver.
// @nimi-authority: rule.nimi.runtime.security-core.r034
func DialWebSocketWithProxy(ctx context.Context, config *websocket.Config, allowLoopback bool, proxyResolver *ProxyResolver) (*websocket.Conn, net.Conn, error) {
	return dialWebSocketWithProxy(ctx, config, allowLoopback, net.DefaultResolver, nil, proxyResolver)
}

func dialWebSocket(ctx context.Context, config *websocket.Config, allowLoopback bool, resolver HostResolver, dial dialContextFunc) (*websocket.Conn, net.Conn, error) {
	return dialWebSocketWithProxy(ctx, config, allowLoopback, resolver, dial, nil)
}

func dialWebSocketWithProxy(ctx context.Context, config *websocket.Config, allowLoopback bool, resolver HostResolver, dial dialContextFunc, proxyResolver *ProxyResolver) (*websocket.Conn, net.Conn, error) {
	if config == nil || config.Location == nil || config.Origin == nil {
		return nil, nil, fmt.Errorf("%w: incomplete configuration", ErrWebSocketEndpoint)
	}
	endpoint := *config.Location
	switch strings.ToLower(endpoint.Scheme) {
	case "wss":
		endpoint.Scheme = "https"
	case "ws":
		endpoint.Scheme = "http"
	default:
		return nil, nil, fmt.Errorf("%w: unsupported scheme", ErrWebSocketEndpoint)
	}
	// Bound connection and handshake work even when the session lifetime has no
	// deadline. A successful connection is detached from this handshake context.
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var (
		parsed    *url.URL
		addresses []string
		proxyURL  *url.URL
		err       error
	)
	pr := proxyResolver
	if pr == nil && dial == nil && resolver == net.DefaultResolver {
		pr = defaultProxyResolver()
	}
	if pr != nil && endpoint.Scheme == "https" {
		validatedURL, valErr := ValidateEndpointURL(endpoint.String(), allowLoopback)
		if valErr != nil {
			return nil, nil, fmt.Errorf("%w: %w", ErrWebSocketEndpoint, valErr)
		}
		pURL, proxyErr := pr.ProxyURLForTarget(ctx, validatedURL)
		if proxyErr != nil {
			return nil, nil, fmt.Errorf("%w: %w", ErrWebSocketEndpoint, proxyErr)
		}
		if pURL != nil {
			parsed = validatedURL
			proxyURL = pURL
		}
	}
	if proxyURL == nil {
		parsed, addresses, err = ResolveValidatedEndpoint(ctx, resolver, endpoint.String(), allowLoopback)
		if err != nil {
			if errors.Is(err, ErrDNSResolution) {
				return nil, nil, err
			}
			return nil, nil, fmt.Errorf("%w: %w", ErrWebSocketEndpoint, err)
		}
	}
	if dial == nil {
		dialer := &net.Dialer{Timeout: 10 * time.Second}
		if config.Dialer != nil {
			copy := *config.Dialer
			dialer = &copy
		}
		dial = dialer.DialContext
	}
	port := parsed.Port()
	if port == "" {
		port = "443"
		if parsed.Scheme == "http" {
			port = "80"
		}
	}
	var transport net.Conn
	if proxyURL != nil {
		tunnelDial, tunnelErr := NewProxyTunnelDialContext(proxyURL, ProxyTunnelOptions{
			Resolver:       resolver,
			DialFn:         dial,
			ProxyTLSConfig: config.TlsConfig,
			DialTimeout:    10 * time.Second,
		})
		if tunnelErr != nil {
			return nil, nil, fmt.Errorf("%w: %w", ErrWebSocketEndpoint, tunnelErr)
		}
		transport, err = tunnelDial(ctx, "tcp", net.JoinHostPort(parsed.Hostname(), port))
		if err != nil {
			return nil, nil, err
		}
	} else {
		for _, address := range addresses {
			transport, err = dial(ctx, "tcp", net.JoinHostPort(address, port))
			if err == nil {
				break
			}
			if ctx.Err() != nil {
				return nil, nil, ctx.Err()
			}
		}
		if err != nil {
			return nil, nil, err
		}
	}
	raw := transport
	interrupted := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		_ = raw.Close()
		close(interrupted)
	})
	if parsed.Scheme == "https" {
		security := &tls.Config{MinVersion: tls.VersionTLS12}
		if config.TlsConfig != nil {
			security = config.TlsConfig.Clone()
			if security.MinVersion < tls.VersionTLS12 {
				security.MinVersion = tls.VersionTLS12
			}
		}
		security.ServerName = parsed.Hostname()
		transport = tls.Client(raw, security)
	}
	// NewClient retains config.Location for HTTP Host and protocol negotiation;
	// only the socket destination is replaced with a validated address.
	conn, handshakeErr := websocket.NewClient(config, transport)
	if !stop() {
		<-interrupted
	}
	if ctx.Err() != nil {
		_ = raw.Close()
		return nil, nil, ctx.Err()
	}
	if handshakeErr != nil {
		_ = raw.Close()
		return nil, nil, handshakeErr
	}
	return conn, raw, nil
}
