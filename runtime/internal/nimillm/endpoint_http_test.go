package nimillm

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
)

type endpointTestTransport func(*http.Request) (*http.Response, error)

func (f endpointTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func TestSecuredHTTPSameOriginPreservesCredentialsWithExplicitDefaultPort(t *testing.T) {
	for _, pair := range [][2]string{{"https://example.test", "https://EXAMPLE.test:443/path"}, {"http://[::1]", "http://[::1]:80/path"}} {
		origin, _ := url.Parse(pair[0])
		request, _ := http.NewRequest(http.MethodGet, pair[1], nil)
		request.Header.Set("Authorization", "Bearer original")
		called := false
		transport := &securedHTTPTransport{origin: origin, initial: endpointTestTransport(func(req *http.Request) (*http.Response, error) {
			called = true
			if req.Header.Get("Authorization") != "Bearer original" {
				t.Error("same-origin credential stripped")
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("same-origin"))}, nil
		})}
		response, err := transport.RoundTrip(request)
		if err != nil || !called {
			t.Fatalf("default-port alias treated as a new destination: %v", err)
		}
		if err := response.Body.Close(); err != nil {
			t.Errorf("close response body: %v", err)
		}
	}
}

func TestArtifactRedirectRevalidatesDestination(t *testing.T) {
	for _, target := range []string{"http://169.254.169.254/forbidden", "https://169.254.169.254/forbidden"} {
		t.Run(target, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				http.Redirect(w, r, target, http.StatusFound)
			}))
			defer server.Close()
			ctx := mediaAdapterEndpointPolicyContext(context.Background(), MediaAdapterConfig{AllowLoopbackEndpoint: true})
			body, _, _, err := openBinaryArtifactStream(ctx, server.URL+"/original")
			if body != nil {
				_ = body.Close()
			}
			if err == nil || requests.Load() != 1 {
				t.Fatalf("forbidden redirect dispatched: count=%d err=%v", requests.Load(), err)
			}
		})
	}
}

func TestSecuredHTTPRedirectUsesNewPortAndCurrentGate(t *testing.T) {
	for _, denied := range []bool{false, true} {
		t.Run(map[bool]string{false: "allowed", true: "revoked"}[denied], func(t *testing.T) {
			var targetRequests, admissions atomic.Int32
			target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				targetRequests.Add(1)
				if r.Header.Get("Authorization") != "" || r.Header.Get("X-Api-Key") != "" {
					t.Error("original credential crossed authority")
				}
				if r.URL.Path != "/artifact" || r.Header.Get("Range") != "bytes=0-9" {
					t.Error("artifact request changed")
				}
				_, _ = io.WriteString(w, "from-target")
			}))
			defer target.Close()
			var original *httptest.Server
			original = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/first" {
					http.Redirect(w, r, "/same-origin", http.StatusFound)
					return
				}
				if r.Header.Get("Authorization") != "Bearer original" {
					t.Error("same-origin credential lost")
				}
				http.Redirect(w, r, target.URL+"/artifact", http.StatusFound)
			}))
			defer original.Close()
			refusal := errors.New("current admission revoked")
			ctx := WithOutboundGate(context.Background(), func(_ context.Context, begin func() error) error {
				if admissions.Add(1) == 3 && denied {
					return refusal
				}
				return begin()
			})
			ctx = mediaAdapterEndpointPolicyContext(ctx, MediaAdapterConfig{AllowLoopbackEndpoint: true})
			client, req, err := newSecuredHTTPRequest(ctx, http.MethodGet, original.URL+"/first", nil)
			if err != nil {
				t.Fatal(err)
			}
			defer client.CloseIdleConnections()
			req.Header.Set("Authorization", "Bearer original")
			req.Header.Set("X-Api-Key", "secret")
			req.Header.Set("Range", "bytes=0-9")
			response, err := client.Do(req)
			if denied {
				if !errors.Is(err, refusal) || targetRequests.Load() != 0 {
					t.Fatalf("redirect bypassed gate: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				if err := response.Body.Close(); err != nil {
					t.Errorf("close response body: %v", err)
				}
			}()
			body, err := io.ReadAll(response.Body)
			if err != nil || string(body) != "from-target" || targetRequests.Load() != 1 || admissions.Load() != 3 {
				t.Fatalf("redirect result=%q requests=%d admissions=%d err=%v", body, targetRequests.Load(), admissions.Load(), err)
			}
		})
	}
}

func TestSecuredHTTPRejectsHostOverrideAndKeepsControlRedirectDisabled(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		http.Redirect(w, r, "/next", http.StatusFound)
	}))
	defer server.Close()
	ctx := mediaAdapterEndpointPolicyContext(context.Background(), MediaAdapterConfig{AllowLoopbackEndpoint: true})
	client, req, err := newSecuredHTTPRequest(originalControlRequest(ctx), http.MethodGet, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseIdleConnections()
	req.Host = "different.example"
	if response, err := client.Do(req); err == nil {
		if err := response.Body.Close(); err != nil {
			t.Errorf("close response body: %v", err)
		}
		t.Fatal("Host override accepted")
	}
	if calls.Load() != 0 {
		t.Fatal("mismatched Host reached server")
	}
	req.Host = ""
	response, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if err := response.Body.Close(); err != nil {
		t.Errorf("close response body: %v", err)
	}
	if response.StatusCode != http.StatusFound || calls.Load() != 1 {
		t.Fatal("control request followed redirect")
	}
}

func TestSecuredHTTPRedirectUsesDestinationTLS(t *testing.T) {
	// The redirect destination is a real TLS peer. Its untrusted certificate must be
	// rejected at the new target, rather than accepting an initial transport's
	// TLS configuration. No fixture disables certificate verification.
	target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("untrusted TLS reached HTTP")
		w.WriteHeader(200)
	}))
	defer target.Close()
	original := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, http.StatusFound) }))
	defer original.Close()
	ctx := mediaAdapterEndpointPolicyContext(context.Background(), MediaAdapterConfig{AllowLoopbackEndpoint: true})
	client, req, err := newSecuredHTTPRequest(ctx, http.MethodGet, original.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseIdleConnections()
	_, err = client.Do(req)
	var requestErr *url.Error
	if !errors.As(err, &requestErr) || !strings.Contains(err.Error(), "certificate") {
		t.Fatalf("target TLS not verified: %v", err)
	}
}

func TestSecuredHTTPDispatchesIsolateCredentialsWorkspacesAndConnectionsPerRequest(t *testing.T) {
	type observedReq struct {
		auth       string
		workspace  string
		remoteAddr string
		host       string
	}
	var observed []observedReq
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("X-DashScope-WorkSpace") != "" {
			t.Errorf("artifact redirect leaked credential or workspace: auth=%q ws=%q", r.Header.Get("Authorization"), r.Header.Get("X-DashScope-WorkSpace"))
		}
		_, _ = io.WriteString(w, "artifact-ok")
	}))
	defer target.Close()

	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect-artifact" {
			http.Redirect(w, r, target.URL+"/audio.wav", http.StatusFound)
			return
		}
		observed = append(observed, observedReq{
			auth:       r.Header.Get("Authorization"),
			workspace:  r.Header.Get("X-DashScope-WorkSpace"),
			remoteAddr: r.RemoteAddr,
			host:       r.Host,
		})
		_, _ = io.WriteString(w, "ok")
	}))
	defer peer.Close()

	ctx := mediaAdapterEndpointPolicyContext(context.Background(), MediaAdapterConfig{AllowLoopbackEndpoint: true})
	cases := []struct {
		auth      string
		workspace string
	}{
		{auth: "Bearer connector-a-key", workspace: "ws-alpha"},
		{auth: "Bearer connector-b-key", workspace: "ws-beta"},
		{auth: "Bearer connector-c-key", workspace: ""},
	}
	for _, tc := range cases {
		client, req, err := newSecuredHTTPRequest(ctx, http.MethodPost, peer.URL+"/api/v1/services/aigc/multimodal-generation/generation", nil)
		if err != nil {
			t.Fatalf("newSecuredHTTPRequest(%s): %v", tc.auth, err)
		}
		req.Header.Set("Authorization", tc.auth)
		if tc.workspace != "" {
			req.Header.Set("X-DashScope-WorkSpace", tc.workspace)
		}
		resp, err := client.Do(req)
		if err != nil {
			client.CloseIdleConnections()
			t.Fatalf("dispatch %s failed: %v", tc.auth, err)
		}
		_, _ = io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		client.CloseIdleConnections()
	}

	if len(observed) != 3 {
		t.Fatalf("observed requests = %d, want 3", len(observed))
	}
	for i, tc := range cases {
		if observed[i].auth != tc.auth || observed[i].workspace != tc.workspace {
			t.Fatalf("request %d leaked headers: got=%+v want auth=%q ws=%q", i, observed[i], tc.auth, tc.workspace)
		}
	}
	if observed[0].remoteAddr != observed[1].remoteAddr || observed[1].remoteAddr != observed[2].remoteAddr {
		t.Fatalf("expected pooled OutboundTransport TCP reuse while keeping credentials isolated: %+v", observed)
	}

	// Host header spoofing to a workspace hostname on a regional-validated transport is rejected.
	client, spoofedReq, err := newSecuredHTTPRequest(ctx, http.MethodPost, peer.URL+"/api/v1/services/aigc/multimodal-generation/generation", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseIdleConnections()
	spoofedReq.Host = "ws-alpha.cn-beijing.maas.aliyuncs.com"
	if resp, err := client.Do(spoofedReq); err == nil {
		_ = resp.Body.Close()
		t.Fatal("expected mismatched Host header to be rejected")
	}

	// Cross-origin artifact redirect strips both Authorization and X-DashScope-WorkSpace.
	redirClient, redirReq, err := newSecuredHTTPRequest(ctx, http.MethodGet, peer.URL+"/redirect-artifact", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer redirClient.CloseIdleConnections()
	redirReq.Header.Set("Authorization", "Bearer connector-a-key")
	redirReq.Header.Set("X-DashScope-WorkSpace", "ws-alpha")
	redirResp, err := redirClient.Do(redirReq)
	if err != nil {
		t.Fatalf("artifact redirect failed: %v", err)
	}
	body, _ := io.ReadAll(redirResp.Body)
	_ = redirResp.Body.Close()
	if string(body) != "artifact-ok" {
		t.Fatalf("artifact redirect body = %q, want artifact-ok", string(body))
	}
}

func TestSecuredHTTPSameOriginSubsequentSendsPoolAndBlockMetadataRedirects(t *testing.T) {
	var serverHits atomic.Int32
	var remoteAddrs []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serverHits.Add(1)
		remoteAddrs = append(remoteAddrs, r.RemoteAddr)
		if r.Header.Get("Authorization") != "Bearer same-origin-token" {
			t.Errorf("same-origin credential missing on %s", r.URL.Path)
		}
		switch r.URL.Path {
		case "/redirect-start":
			http.Redirect(w, r, "/redirect-same-origin", http.StatusFound)
			return
		case "/redirect-metadata":
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
			return
		}
		_, _ = io.WriteString(w, "ok:"+r.URL.Path)
	}))
	defer server.Close()

	// 1. Two subsequent same-origin sends on the SAME client reuse the pooled TCP connection.
	ctx := mediaAdapterEndpointPolicyContext(context.Background(), MediaAdapterConfig{AllowLoopbackEndpoint: true})
	client, err := NewSecuredHTTPClient(ctx, server.URL, true)
	if err != nil {
		t.Fatalf("newSecuredHTTPClient: %v", err)
	}
	defer client.CloseIdleConnections()

	for _, path := range []string{"/send-1", "/send-2"} {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer same-origin-token")
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s failed: %v", path, err)
		}
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if string(body) != "ok:"+path {
			t.Fatalf("%s body = %q, want ok:%s", path, string(body), path)
		}
	}
	if serverHits.Load() != 2 {
		t.Fatalf("expected 2 hits, got %d", serverHits.Load())
	}
	if len(remoteAddrs) != 2 || remoteAddrs[0] != remoteAddrs[1] {
		t.Fatalf("expected pooled TCP reuse across subsequent same-origin sends, got %v", remoteAddrs)
	}

	// 2. Same-origin GET redirect succeeds while preserving same-origin credentials.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/redirect-start", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer same-origin-token")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("same-origin redirect failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(body) != "ok:/redirect-same-origin" {
		t.Fatalf("same-origin redirect body = %q", string(body))
	}

	// 3. Redirect to cloud metadata IP is blocked fail-closed.
	metaReq, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/redirect-metadata", nil)
	if err != nil {
		t.Fatal(err)
	}
	metaReq.Header.Set("Authorization", "Bearer same-origin-token")
	if metaResp, metaErr := client.Do(metaReq); metaErr == nil {
		_ = metaResp.Body.Close()
		t.Fatal("expected metadata redirect to be blocked")
	}
}

func TestSecuredHTTPClearsGetBodyWithOutboundGateAndHonorsProxyConfig(t *testing.T) {
	// 1. OutboundGate must still clear GetBody on body-bearing POST requests so
	// http.Transport never silently replays a non-idempotent POST on a closed keep-alive socket.
	var postHits atomic.Int32
	var gateCalls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/warm" {
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, "warm")
			return
		}
		if postHits.Add(1) == 1 {
			if hj, ok := w.(http.Hijacker); ok {
				conn, _, err := hj.Hijack()
				if err == nil {
					_ = conn.Close()
					return
				}
			}
		}
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "replayed")
	}))
	defer server.Close()

	// Warm a pooled connection on a dedicated OutboundTransport, then send a POST with GetBody != nil and OutboundGate set.
	dedicated := endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{AllowLoopback: true})
	defer dedicated.CloseIdleConnections()
	baseCtx := WithOutboundTransport(mediaAdapterEndpointPolicyContext(context.Background(), MediaAdapterConfig{AllowLoopbackEndpoint: true}), dedicated)

	warmClient, warmReq, err := newSecuredHTTPRequest(baseCtx, http.MethodGet, server.URL+"/warm", nil)
	if err != nil {
		t.Fatalf("warm request: %v", err)
	}
	warmResp, err := warmClient.Do(warmReq)
	if err != nil {
		t.Fatalf("warm Do: %v", err)
	}
	_, _ = io.ReadAll(warmResp.Body)
	_ = warmResp.Body.Close()

	gatedCtx := WithOutboundGate(baseCtx, func(_ context.Context, begin func() error) error {
		gateCalls.Add(1)
		return begin()
	})
	postClient, postReq, err := newSecuredHTTPRequest(gatedCtx, http.MethodPost, server.URL+"/once", strings.NewReader(`{"once":true}`))
	if err != nil {
		t.Fatalf("post request: %v", err)
	}
	if postReq.GetBody == nil {
		t.Fatal("expected strings.NewReader to set GetBody before RoundTrip")
	}
	if resp, doErr := postClient.Do(postReq); doErr == nil {
		_ = resp.Body.Close()
		t.Fatal("expected hijacked-closed POST not to succeed via silent GetBody replay")
	}
	if postHits.Load() != 1 || gateCalls.Load() != 1 {
		t.Fatalf("expected non-replayed POST (hits=1, gate=1), got hits=%d gate=%d", postHits.Load(), gateCalls.Load())
	}

	// 2. CloudProvider ProxyConfig is honored by newSecuredHTTPRequest via WithOutboundTransportProvider.
	var proxyHits atomic.Int32
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyHits.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer proxySrv.Close()

	cp := NewCloudProvider(CloudConfig{
		AllowLoopbackEndpoint: false,
		ProxyConfig: endpointsec.ProxyConfig{
			HTTPProxy:  proxySrv.URL,
			HTTPSProxy: proxySrv.URL,
		},
	})
	defer cp.CloseIdleConnections()
	proxyCtx := WithOutboundTransportProvider(context.Background(), cp)
	proxyClient, proxyReq, err := newSecuredHTTPRequest(proxyCtx, http.MethodPost, "https://proxy-target.example/proxied", strings.NewReader(`{"ok":true}`))
	if err != nil {
		t.Fatalf("newSecuredHTTPRequest(proxied): %v", err)
	}
	if proxyResp, doErr := proxyClient.Do(proxyReq); doErr == nil {
		_ = proxyResp.Body.Close()
	}
	if proxyHits.Load() != 1 {
		t.Fatalf("expected request routed through CloudProvider ProxyConfig: hits=%d", proxyHits.Load())
	}
}

func TestDownloadDialectBinaryURLForbidsRedirectWhenAttachAuth(t *testing.T) {
	var targetHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targetHits.Add(1)
		_, _ = w.Write([]byte("secret-leak"))
	}))
	defer target.Close()

	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect-same" {
			http.Redirect(w, r, "/final", http.StatusFound)
			return
		}
		if r.URL.Path == "/redirect-cross" {
			http.Redirect(w, r, target.URL+"/final", http.StatusFound)
			return
		}
		_, _ = w.Write([]byte("ok"))
	}))
	defer origin.Close()

	dialect := &OpenAIVideoCompatDialect{}
	dt := DialectTarget{
		Provider:      "openai",
		ModelID:       "sora-2",
		Endpoint:      origin.URL,
		APIKey:        "sk-secret",
		AllowLoopback: true,
	}
	for _, path := range []string{"/redirect-same", "/redirect-cross"} {
		_, _, err := downloadDialectBinaryURL(context.Background(), dialect, dt, origin.URL+path, "*/*", 1<<20, true, "")
		if err == nil {
			t.Fatalf("expected 3xx redirect on %s with attachAuth=true to be forbidden", path)
		}
	}
	if targetHits.Load() != 0 {
		t.Fatalf("expected zero redirect target hits when attachAuth=true, got %d", targetHits.Load())
	}
}
