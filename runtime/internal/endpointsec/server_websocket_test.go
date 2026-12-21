package endpointsec

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestServerWebSocketProxyFailurePhases(t *testing.T) {
	const target = "upstream.example"
	roots, certificate := generateTestTLSLeaf(t, target)
	proxy := NewProxyResolverWithOptions(ProxyResolverOptions{
		LookupEnv:      mapEnvLookup(map[string]string{"NIMI_RUNTIME_HTTPS_PROXY": "http://127.0.0.1:8989"}),
		DisableOSProxy: true,
	})
	for _, tc := range []struct{ name, phase string }{
		{"rejected", "proxy-connect-http-407"},
		{"tunnel-eof", "proxy-tunnel"},
		{"tls-eof", "proxied-tls"},
		{"upgrade-eof", "proxied-websocket-upgrade"},
		{"upgrade-rejected", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			client, peer := net.Pipe()
			defer func() { _ = client.Close() }()
			done := make(chan struct{})
			go func() {
				defer close(done)
				defer func() { _ = peer.Close() }()
				req, err := http.ReadRequest(bufio.NewReader(peer))
				if err != nil || req.Method != http.MethodConnect || req.Host != target+":443" {
					t.Error("expected CONNECT to upstream")
					return
				}
				switch tc.name {
				case "tunnel-eof":
					return
				case "rejected":
					_, _ = io.WriteString(peer, "HTTP/1.1 407 private-reason\r\nContent-Length: 0\r\n\r\n")
					return
				}
				_, _ = io.WriteString(peer, "HTTP/1.1 200 Connection Established\r\n\r\n")
				if tc.name == "tls-eof" {
					// Wait for the ClientHello so the tunnel has completed CONNECT.
					var firstByte [1]byte
					if _, err := io.ReadFull(peer, firstByte[:]); err != nil {
						t.Errorf("waiting for TLS handshake: %v", err)
					}
					return
				}
				server := tls.Server(peer, &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12})
				req, err = http.ReadRequest(bufio.NewReader(server))
				if err != nil || req.Header.Get("Upgrade") != "websocket" || req.URL.Path != "/v1/realtime" {
					t.Error("expected TLS WebSocket upgrade")
					return
				}
				if tc.name == "upgrade-rejected" {
					_, _ = io.WriteString(server, "HTTP/1.1 403 private-reason\r\nContent-Length: 0\r\n\r\n")
				}
			}()
			dial := func(_ context.Context, _ string, address string) (net.Conn, error) {
				if address != "127.0.0.1:8989" {
					t.Fatal("did not use explicit proxy")
				}
				return client, nil
			}
			resolver := testResolver{lookup: func(context.Context, string) ([]string, error) { return nil, errors.New("unexpected DNS") }}
			_, _, err := dialServerWebSocketWithProxy(ctx, "wss://"+target+"/v1/realtime", nil, false, resolver, dial, &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}, proxy)
			_ = client.Close()
			<-done
			if err == nil || strings.Contains(err.Error(), "private-") || strings.Contains(err.Error(), target) || strings.Contains(err.Error(), "127.0.0.1") {
				t.Fatal("missing failure or exposed private connection details")
			}
			if got := WebSocketFailurePhase(err); got != tc.phase {
				t.Fatalf("phase = %q, want %q", got, tc.phase)
			}
			var handshake *WebSocketHandshakeError
			if tc.name == "upgrade-rejected" {
				if !errors.As(err, &handshake) || handshake.StatusCode != 403 || !handshake.ViaProxy {
					t.Fatal("missing upstream HTTP status")
				}
			} else if errors.As(err, &handshake) {
				t.Fatal("proxy failure mapped to upstream HTTP status")
			}
		})
	}
}

func TestServerWebSocketOmitsOriginAndPinsOriginalTLSHost(t *testing.T) {
	type seen struct {
		host, sni string
		origin    bool
	}
	observed := make(chan seen, 1)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, origin := r.Header["Origin"]
		observed <- seen{r.Host, r.TLS.ServerName, origin}
		if origin {
			http.Error(w, "browser Origin rejected", http.StatusForbidden)
			return
		}
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func(cleanup func() error) { _ = cleanup() }(conn.Close)
		_ = conn.WriteMessage(websocket.TextMessage, []byte("ready"))
	}))
	defer server.Close()
	host := server.Certificate().DNSNames[0]
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	lookups := 0
	addresses := []string{}
	resolver := testResolver{lookup: func(context.Context, string) ([]string, error) {
		lookups++
		if lookups > 1 {
			return []string{"169.254.1.1"}, nil
		}
		return []string{"169.254.1.1", "203.0.113.10", "203.0.113.11"}, nil
	}}
	dial := func(ctx context.Context, network, address string) (net.Conn, error) {
		addresses = append(addresses, address)
		if len(addresses) == 1 {
			return nil, errors.New("first safe address unavailable")
		}
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	conn, raw, err := dialServerWebSocket(context.Background(), "wss://"+host+"/live/sessions", http.Header{"Authorization": []string{"Bearer test-key"}}, false, resolver, dial, &tls.Config{RootCAs: roots, ServerName: "must-not-override.invalid"})
	if err != nil {
		t.Fatal(err)
	}
	defer func(cleanup func() error) { _ = cleanup() }(raw.Close)
	kind, payload, err := conn.ReadMessage()
	if err != nil || kind != websocket.TextMessage || string(payload) != "ready" {
		t.Fatalf("read: %d %q %v", kind, payload, err)
	}
	sort.Strings(addresses)
	if lookups != 1 || !reflect.DeepEqual(addresses, []string{"203.0.113.10:443", "203.0.113.11:443"}) {
		t.Fatalf("unpinned: %d %v", lookups, addresses)
	}
	if got := <-observed; got.host != host || got.sni != host || got.origin {
		t.Fatalf("HTTP/TLS identity: %+v", got)
	}
}

func TestServerWebSocketRejectsUnsafeAddressAndOriginOverrides(t *testing.T) {
	for _, headers := range []http.Header{nil, {"Origin": []string{"https://runtime.nimi.local"}}, {"Host": []string{"other.invalid"}}} {
		_, _, err := dialServerWebSocket(context.Background(), "wss://blocked.invalid/", headers, false, testResolver{lookup: func(context.Context, string) ([]string, error) { return []string{"169.254.1.1", "fd00:ec2::254"}, nil }}, func(context.Context, string, string) (net.Conn, error) { t.Fatal("unsafe dial"); return nil, nil }, nil)
		if !errors.Is(err, ErrWebSocketEndpoint) {
			t.Fatalf("unexpected error: %v", err)
		}
	}
}

func TestServerWebSocketCancellationInterruptsHandshake(t *testing.T) {
	client, peer := net.Pipe()
	defer func(cleanup func() error) { _ = cleanup() }(peer.Close)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		_, _, err := dialServerWebSocket(ctx, "ws://127.0.0.1/", nil, true, testResolver{lookup: func(context.Context, string) ([]string, error) { return []string{"127.0.0.1"}, nil }}, func(context.Context, string, string) (net.Conn, error) { close(started); return client, nil }, nil)
		done <- err
	}()
	<-started
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancel: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("stalled handshake ignored cancellation")
	}
}

func TestServerWebSocketRetainsSafeHTTPHandshakeStatus(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "private provider detail", http.StatusForbidden)
	}))
	defer server.Close()
	_, _, err := DialServerWebSocket(context.Background(), "ws"+server.URL[4:]+"/live", nil, true)
	var status *WebSocketHandshakeError
	if !errors.As(err, &status) || status.StatusCode != 403 || err.Error() != "provider WebSocket handshake returned HTTP 403" {
		t.Fatalf("handshake: %v", err)
	}
}
