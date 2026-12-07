package nimillm

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

type funcEndpointResolver func(ctx context.Context, host string) ([]string, error)

func (f funcEndpointResolver) LookupHost(ctx context.Context, host string) ([]string, error) {
	return f(ctx, host)
}

func generateCloudTestTLS(t *testing.T, dnsNames ...string) (*x509.CertPool, tls.Certificate) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "nimi-cloud-transport-test-ca"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cn := "localhost"
	if len(dnsNames) > 0 {
		cn = dnsNames[0]
	}
	leafTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: cn},
		DNSNames:     dnsNames,
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	return pool, tls.Certificate{
		Certificate: [][]byte{leafDER, caDER},
		PrivateKey:  leafKey,
	}
}

func writeCloudChatOK(w http.ResponseWriter, content string) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"choices": []map[string]any{
			{
				"finish_reason": "stop",
				"message":       map[string]any{"content": content},
			},
		},
		"usage": map[string]any{
			"prompt_tokens":     1,
			"completion_tokens": 1,
		},
	})
}

func TestCloudProviderPooledHTTP2AcrossPOSTAndGETAndCredentialIsolation(t *testing.T) {
	type seenReq struct {
		method     string
		proto      string
		remoteAddr string
		auth       string
		workspace  string
	}
	var mu sync.Mutex
	var seen []seenReq

	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, seenReq{
			method:     r.Method,
			proto:      r.Proto,
			remoteAddr: r.RemoteAddr,
			auth:       r.Header.Get("Authorization"),
			workspace:  r.Header.Get("X-DashScope-WorkSpace"),
		})
		mu.Unlock()
		switch r.URL.Path {
		case "/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"data":[]}`)
		case "/v1/chat/completions":
			writeCloudChatOK(w, "ok:"+r.Header.Get("Authorization"))
		default:
			http.NotFound(w, r)
		}
	}))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()

	baseTLS := srv.Client().Transport.(*http.Transport).TLSClientConfig
	provider := NewCloudProvider(CloudConfig{
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	})
	provider.loopbackTransport = endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
		AllowLoopback:   true,
		TLSClientConfig: &tls.Config{RootCAs: baseTLS.RootCAs},
		ProxyResolver:   endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{DisableOSProxy: true}),
	})
	defer provider.CloseIdleConnections()

	ctx := WithOutboundTransportProvider(context.Background(), provider)
	req := &TextRequest{Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}}}

	// 1. Target POST #1 (Connector A)
	respA, err := NewOpenAIChatCompletionsDialect().GenerateSync(ctx, DialectTarget{
		Provider:      "openai",
		Endpoint:      srv.URL,
		APIKey:        "sk-conn-a",
		Headers:       map[string]string{"X-DashScope-WorkSpace": "ws-a"},
		ConnectorID:   "conn-a",
		ModelID:       "gpt-4o-mini",
		AllowLoopback: true,
	}, req, nil)
	if err != nil || respA.Text != "ok:Bearer sk-conn-a" {
		t.Fatalf("POST A failed: resp=%+v err=%v", respA, err)
	}

	// 2. Target POST #2 (Connector B on same origin, different credential/workspace)
	respB, err := NewOpenAIChatCompletionsDialect().GenerateSync(ctx, DialectTarget{
		Provider:      "openai",
		Endpoint:      srv.URL,
		APIKey:        "sk-conn-b",
		Headers:       map[string]string{"X-DashScope-WorkSpace": "ws-b"},
		ConnectorID:   "conn-b",
		ModelID:       "gpt-4o-mini",
		AllowLoopback: true,
	}, req, nil)
	if err != nil || respB.Text != "ok:Bearer sk-conn-b" {
		t.Fatalf("POST B failed: resp=%+v err=%v", respB, err)
	}

	// 3. GET probe on the same CloudProvider's loopback backend reuses the shared HTTP/2 pool.
	probeBackend := newSecuredBackendWithOutbound("cloud-openai", srv.URL, "sk-probe", nil, 5*time.Second, true, provider.loopbackTransport)
	if probeBackend == nil {
		t.Fatal("expected probe backend")
	}
	if err := probeBackend.probeGET(context.Background(), "/v1/models"); err != nil {
		t.Fatalf("GET probe failed: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(seen) != 3 {
		t.Fatalf("expected 3 requests, got %d", len(seen))
	}
	for i, s := range seen {
		if s.proto != "HTTP/2.0" {
			t.Fatalf("req %d proto=%q, want HTTP/2.0", i, s.proto)
		}
		if s.remoteAddr != seen[0].remoteAddr {
			t.Fatalf("expected pooled HTTP/2 connection reuse across POST & GET, got %+v", seen)
		}
	}
	if seen[0].auth != "Bearer sk-conn-a" || seen[0].workspace != "ws-a" {
		t.Fatalf("req 0 auth/ws mismatch: %+v", seen[0])
	}
	if seen[1].auth != "Bearer sk-conn-b" || seen[1].workspace != "ws-b" {
		t.Fatalf("req 1 auth/ws mismatch: %+v", seen[1])
	}
	if seen[2].method != http.MethodGet || seen[2].auth != "Bearer sk-probe" || seen[2].workspace != "" {
		t.Fatalf("req 2 probe mismatch: %+v", seen[2])
	}
}

func TestCloudProviderReportsDNSFailureAsUnavailableBeforeDial(t *testing.T) {
	const endpoint = "https://api.openai.test/v1"
	provider := NewCloudProvider(CloudConfig{})
	dnsErr := &net.DNSError{Err: "temporary failure", Name: "api.openai.test", IsTemporary: true}
	provider.outboundTransport = endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
		AllowLoopback: false,
		ProxyResolver: endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{
			LookupEnv:      func(string) (string, bool) { return "", false },
			DisableOSProxy: true,
		}),
		Resolver: funcEndpointResolver(func(context.Context, string) ([]string, error) {
			return nil, dnsErr
		}),
		DialFn: func(context.Context, string, string) (net.Conn, error) {
			t.Error("a request with failed DNS must not dial")
			return nil, errors.New("unexpected dial")
		},
	})
	defer provider.CloseIdleConnections()

	ctx := WithOutboundTransportProvider(context.Background(), provider)
	req := &TextRequest{Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hello"}}}}}
	_, err := NewOpenAIChatCompletionsDialect().GenerateSync(ctx, DialectTarget{
		Provider:    "openai",
		Endpoint:    endpoint,
		APIKey:      "test-key",
		ConnectorID: "conn-dns",
		ModelID:     "gpt-4o-mini",
	}, req, nil)
	reason, _ := grpcerr.ExtractReasonCode(err)
	if status.Code(err) != codes.Unavailable || reason != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE || !errors.Is(err, dnsErr) {
		t.Fatalf("DNS lookup failure = %v, want typed provider unavailable with DNS cause", err)
	}
}

func TestCloudProviderBlocksMetadataAndAllowsConfiguredAndOSProxy(t *testing.T) {
	const upstreamHost = "api.cloud-openai.example"
	upstreamPool, upstreamCert := generateCloudTestTLS(t, upstreamHost)
	upstream := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		writeCloudChatOK(w, "proxied-cloud-ok")
	}))
	upstream.EnableHTTP2 = true
	upstream.TLS = &tls.Config{Certificates: []tls.Certificate{upstreamCert}}
	upstream.StartTLS()
	defer upstream.Close()

	var connectCount atomic.Int32
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "CONNECT required", http.StatusMethodNotAllowed)
			return
		}
		connectCount.Add(1)
		targetConn, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(r.Context(), "tcp", upstream.Listener.Addr().String())
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			_ = targetConn.Close()
			return
		}
		clientConn, _, err := hijacker.Hijack()
		if err != nil {
			_ = targetConn.Close()
			return
		}
		_, _ = io.WriteString(clientConn, "HTTP/1.1 200 Connection Established\r\n\r\n")
		go func() {
			defer func() { _ = targetConn.Close(); _ = clientConn.Close() }()
			_, _ = io.Copy(targetConn, clientConn)
		}()
		go func() {
			defer func() { _ = targetConn.Close(); _ = clientConn.Close() }()
			_, _ = io.Copy(clientConn, targetConn)
		}()
	}))
	defer proxySrv.Close()

	// Configured ProxyConfig (Layer 1) routes HTTPS cloud requests via localhost proxy with allowLoopback=false.
	provider := NewCloudProvider(CloudConfig{
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: false,
		ProxyConfig:           endpointsec.ProxyConfig{HTTPSProxy: proxySrv.URL},
	})
	provider.outboundTransport = endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
		AllowLoopback:   false,
		ProxyResolver:   provider.proxyResolver,
		TLSClientConfig: &tls.Config{RootCAs: upstreamPool},
		Resolver: funcEndpointResolver(func(context.Context, string) ([]string, error) {
			return nil, errors.New("local DNS unavailable under proxy")
		}),
	})
	defer provider.CloseIdleConnections()

	ctx := WithOutboundTransportProvider(context.Background(), provider)
	req := &TextRequest{Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "via-proxy"}}}}}
	resp, err := NewOpenAIChatCompletionsDialect().GenerateSync(ctx, DialectTarget{
		Provider:      "openai",
		Endpoint:      "https://" + upstreamHost,
		APIKey:        "sk-proxy-key",
		ConnectorID:   "conn-proxy",
		ModelID:       "gpt-4o-mini",
		AllowLoopback: false,
	}, req, nil)
	if err != nil || resp.Text != "proxied-cloud-ok" {
		t.Fatalf("proxied CloudProvider call failed: resp=%+v err=%v", resp, err)
	}
	if connectCount.Load() != 1 {
		t.Fatalf("expected 1 CONNECT call to proxy, got %d", connectCount.Load())
	}

	// Metadata endpoints MUST stay blocked even with proxy configured.
	for _, blockedEndpoint := range []string{
		"https://169.254.169.254",
		"https://[fd00:ec2::254]",
		"https://metadata.google.internal",
	} {
		_, metaErr := NewOpenAIChatCompletionsDialect().GenerateSync(ctx, DialectTarget{
			Provider:    "openai",
			Endpoint:    blockedEndpoint,
			APIKey:      "sk-meta",
			ConnectorID: "conn-meta",
			ModelID:     "gpt-4o-mini",
		}, req, nil)
		if reason, ok := grpcerr.ExtractReasonCode(metaErr); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN || status.Code(metaErr) != codes.FailedPrecondition {
			t.Fatalf("expected AI_PROVIDER_ENDPOINT_FORBIDDEN for %s, got err=%v", blockedEndpoint, metaErr)
		}
	}
}

func TestSecuredHTTPTransportSharesPooledDefaultOutbound(t *testing.T) {
	tr1 := &securedHTTPTransport{allowLoopback: true}
	tr2 := &securedHTTPTransport{allowLoopback: true}
	first := tr1.ensureOutbound()
	second := tr2.ensureOutbound()
	if first == nil || first != second {
		t.Fatalf("expected ensureOutbound to reuse shared pooled outbound transport, got first=%p second=%p", first, second)
	}
	if tr1.ownedOutbound || tr2.ownedOutbound {
		t.Fatal("expected shared pooled outbound transport to be marked ownedOutbound=false")
	}
	tr1.CloseIdleConnections()
}
