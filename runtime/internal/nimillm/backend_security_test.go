package nimillm

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"io"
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

func TestNewSecuredBackendRejectsInsecureEndpoint(t *testing.T) {
	backend := NewSecuredBackend("cloud-openai", "http://example.com", "k", 3*time.Second, false)
	if backend != nil {
		t.Fatal("expected secured backend to reject non-loopback HTTP endpoint")
	}
}

func TestNewSecuredBackendAllowsLoopbackEndpoint(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{
					"finish_reason": "stop",
					"message": map[string]any{
						"content": "ok",
					},
				},
			},
			"usage": map[string]any{
				"prompt_tokens":     1,
				"completion_tokens": 1,
			},
		})
	}))
	defer func() { server.Close() }()

	backend := NewSecuredBackend("cloud-openai", server.URL, "", 3*time.Second, true)
	if backend == nil {
		t.Fatal("expected secured backend to allow loopback endpoint with allowLoopback=true")
	}

	resp, err := NewOpenAIChatCompletionsDialect().GenerateSync(context.Background(), DialectTarget{
		Provider:      "openai",
		ModelID:       "gpt-4o-mini",
		Endpoint:      server.URL,
		AllowLoopback: true,
	}, &TextRequest{
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hello"}}}},
	}, nil)
	if err != nil {
		t.Fatalf("generate text failed: %v", err)
	}
	if resp.Text != "ok" {
		t.Fatalf("unexpected text output: %q", resp.Text)
	}
}

func TestCloudProviderWithTargetLoopbackPolicy(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{
					"finish_reason": "stop",
					"message": map[string]any{
						"content": "loopback-target-ok",
					},
				},
			},
			"usage": map[string]any{
				"prompt_tokens":     2,
				"completion_tokens": 2,
			},
		})
	}))
	defer func() { server.Close() }()

	provider := NewCloudProvider(CloudConfig{
		Providers:               map[string]ProviderCredentials{},
		HTTPTimeout:             3 * time.Second,
		EnforceEndpointSecurity: true,
		AllowLoopbackEndpoint:   false,
	})
	ctx := WithOutboundTransportProvider(context.Background(), provider)
	req := &TextRequest{
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hello"}}}},
	}

	_, err := NewOpenAIChatCompletionsDialect().GenerateSync(ctx, DialectTarget{
		Provider:      "openai",
		Endpoint:      server.URL,
		ModelID:       "gpt-4o-mini",
		AllowLoopback: false,
	}, req, nil)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN || status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("expected a typed endpoint rejection when loopback is disabled, got: %v", err)
	}

	resp, err := NewOpenAIChatCompletionsDialect().GenerateSync(ctx, DialectTarget{
		Provider:      "openai",
		Endpoint:      server.URL,
		ModelID:       "gpt-4o-mini",
		AllowLoopback: true,
	}, req, nil)
	if err != nil {
		t.Fatalf("expected success with loopback allowed: %v", err)
	}
	if resp.Text != "loopback-target-ok" {
		t.Fatalf("unexpected target text: %q", resp.Text)
	}
}

func TestDoJSONRequestRejectsForbiddenEndpoint(t *testing.T) {
	err := DoJSONRequest(context.Background(), http.MethodGet, "http://example.com/v1/models", "", nil, nil)
	if status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("expected failed precondition, got: %v", err)
	}
}

func TestCloudProviderTemplateProbePoolsConnectionsAndIsolatesCredentials(t *testing.T) {
	type observedProbe struct {
		server     string
		remoteAddr string
		auth       string
		workspace  string
	}
	var mu sync.Mutex
	var observed []observedProbe
	record := func(name string, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		observed = append(observed, observedProbe{
			server:     name,
			remoteAddr: r.RemoteAddr,
			auth:       r.Header.Get("Authorization"),
			workspace:  r.Header.Get("X-DashScope-WorkSpace"),
		})
	}
	writeModels := func(w http.ResponseWriter) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[]}`)
	}

	serverA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		record("A", r)
		writeModels(w)
	}))
	defer serverA.Close()

	serverB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		record("B", r)
		writeModels(w)
	}))
	defer serverB.Close()

	provider := NewCloudProvider(CloudConfig{
		Providers: map[string]ProviderCredentials{
			"openai": {
				BaseURL: serverA.URL,
				APIKey:  "cred-A",
				Headers: map[string]string{"X-DashScope-WorkSpace": "ws-A"},
			},
		},
		HTTPTimeout:             3 * time.Second,
		EnforceEndpointSecurity: true,
		AllowLoopbackEndpoint:   true,
	})
	defer provider.CloseIdleConnections()

	template, _, err := provider.ResolveProbeBackend("openai", "", "", nil)
	if err != nil || template == nil {
		t.Fatalf("expected cached template backend: err=%v", err)
	}
	if same := template.WithRequestOverridesAndHeadersWithPolicy(serverA.URL, "cred-A", map[string]string{"X-DashScope-WorkSpace": "ws-A"}, true); same != template {
		t.Fatal("expected identical overrides to reuse template instance")
	}

	// Two probes to serverA reuse the pooled connection.
	if err := provider.ProbeConnector(context.Background(), "openai", "", "", nil); err != nil {
		t.Fatalf("template probe #1 failed: %v", err)
	}
	if err := provider.ProbeConnector(context.Background(), "openai", "", "", nil); err != nil {
		t.Fatalf("template probe #2 failed: %v", err)
	}
	// Probing a forbidden cloud metadata endpoint fails closed.
	err = provider.ProbeConnector(context.Background(), "openai", "https://169.254.169.254/v1", "cred-A", nil)
	if err == nil {
		t.Fatal("expected metadata probe to fail closed")
	}
	if status.Code(err) != codes.FailedPrecondition && status.Code(err) != codes.Unavailable {
		t.Fatalf("expected policy rejection on metadata probe, got code=%v err=%v", status.Code(err), err)
	}

	// Probe with a second Connector's endpoint/credential/workspace keeps headers isolated.
	if err := provider.ProbeConnector(context.Background(), "openai", serverB.URL, "cred-B", map[string]string{"X-DashScope-WorkSpace": "ws-B"}); err != nil {
		t.Fatalf("isolated connector probe failed: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(observed) != 3 {
		t.Fatalf("expected 3 delivered probes, got %d: %+v", len(observed), observed)
	}
	if observed[0].server != "A" || observed[0].auth != "Bearer cred-A" || observed[0].workspace != "ws-A" {
		t.Fatalf("unexpected probe #1 observation: %+v", observed[0])
	}
	if observed[1].server != "A" || observed[1].auth != "Bearer cred-A" || observed[1].workspace != "ws-A" {
		t.Fatalf("unexpected probe #2 observation: %+v", observed[1])
	}
	if observed[0].remoteAddr != observed[1].remoteAddr {
		t.Fatalf("expected pooled connection reuse across same-origin GET probes, got %+v", observed)
	}
	if observed[2].server != "B" || observed[2].auth != "Bearer cred-B" || observed[2].workspace != "ws-B" {
		t.Fatalf("expected probe #3 to keep Connector B credentials/workspace isolated: %+v", observed[2])
	}
}

func TestSecuredBackendPoolingTLSIdentityRedirectsAndJobGate(t *testing.T) {
	t.Run("PooledHTTP2TLSIdentityHostAndMetadataBlocking", func(t *testing.T) {
		var remoteAddrs []string
		var protos []string
		var mu sync.Mutex
		var hits atomic.Int32
		tlsServer := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			mu.Lock()
			remoteAddrs = append(remoteAddrs, r.RemoteAddr)
			protos = append(protos, r.Proto)
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"choices":[{"finish_reason":"stop","message":{"content":"tls-ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}`)
		}))
		tlsServer.EnableHTTP2 = true
		tlsServer.StartTLS()
		defer tlsServer.Close()

		baseTLS := tlsServer.Client().Transport.(*http.Transport).TLSClientConfig
		backend := NewSecuredBackendWithHeaders("cloud-openai", tlsServer.URL, "tls-cred", nil, 3*time.Second, true)
		if backend == nil {
			t.Fatal("expected secured HTTPS loopback backend")
		}
		defer backend.client.CloseIdleConnections()
		secured, ok := backend.client.Transport.(*securedHTTPTransport)
		if !ok {
			t.Fatalf("expected *securedHTTPTransport, got %T", backend.client.Transport)
		}
		customOutbound := endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{
			AllowLoopback:   true,
			TLSClientConfig: &tls.Config{RootCAs: baseTLS.RootCAs},
			ProxyResolver:   endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{DisableOSProxy: true}),
		})
		secured.outbound = customOutbound
		cloudProvider := NewCloudProvider(CloudConfig{HTTPTimeout: 3 * time.Second, AllowLoopbackEndpoint: true})
		cloudProvider.loopbackTransport = customOutbound
		defer cloudProvider.CloseIdleConnections()
		tlsCtx := WithOutboundTransportProvider(context.Background(), cloudProvider)

		for i := 0; i < 2; i++ {
			resp, err := NewOpenAIChatCompletionsDialect().GenerateSync(tlsCtx, DialectTarget{
				Provider:      "openai",
				ModelID:       "gpt-4o-mini",
				Endpoint:      tlsServer.URL,
				APIKey:        "tls-cred",
				AllowLoopback: true,
			}, &TextRequest{
				Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "ping"}}}},
			}, nil)
			if err != nil || resp.Text != "tls-ok" {
				t.Fatalf("HTTPS send #%d failed: resp=%+v err=%v", i+1, resp, err)
			}
		}
		if len(remoteAddrs) != 2 || remoteAddrs[0] != remoteAddrs[1] {
			t.Fatalf("expected pooled TLS connection reuse across sends, remoteAddrs=%v", remoteAddrs)
		}
		if protos[0] != "HTTP/2.0" || protos[1] != "HTTP/2.0" {
			t.Fatalf("expected HTTP/2.0 negotiation, got %v", protos)
		}

		// Mismatched HTTP Host must be rejected before dialing.
		spoofReq, err := backend.newRequest(context.Background(), http.MethodGet, tlsServer.URL+"/v1/models", nil)
		if err != nil {
			t.Fatal(err)
		}
		spoofReq.Host = "spoofed.example.com"
		if resp, err := backend.do(spoofReq); err == nil {
			_ = resp.Body.Close()
			t.Fatal("expected mismatched Host header to be rejected")
		}
		if hits.Load() != 2 {
			t.Fatalf("spoofed Host dialed server: hits=%d", hits.Load())
		}

		// Cloud metadata endpoint is rejected with AI_PROVIDER_ENDPOINT_FORBIDDEN.
		metaReq, err := backend.newRequest(context.Background(), http.MethodGet, "https://169.254.169.254/latest/meta-data/", nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp, err := backend.do(metaReq); err == nil {
			_ = resp.Body.Close()
			t.Fatal("expected metadata endpoint to be rejected")
		} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN || status.Code(err) != codes.FailedPrecondition {
			t.Fatalf("expected FailedPrecondition/AI_PROVIDER_ENDPOINT_FORBIDDEN on metadata request, got code=%v reason=%v err=%v", status.Code(err), reason, err)
		}
		if hits.Load() != 2 {
			t.Fatalf("blocked request dialed server: hits=%d", hits.Load())
		}
	})

	t.Run("CrossOriginDecodeMediaStripsCredentialsAndBlocksForbiddenRedirect", func(t *testing.T) {
		var cdnHits atomic.Int32
		cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			cdnHits.Add(1)
			if r.Header.Get("Authorization") != "" || r.Header.Get("X-DashScope-WorkSpace") != "" {
				t.Errorf("cross-origin media download leaked connector headers: auth=%q ws=%q", r.Header.Get("Authorization"), r.Header.Get("X-DashScope-WorkSpace"))
			}
			_, _ = io.WriteString(w, "png-bytes")
		}))
		defer cdn.Close()

		api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer connector-secret" || r.Header.Get("X-DashScope-WorkSpace") != "ws-alpha" {
				t.Errorf("same-origin request lost connector headers: auth=%q ws=%q", r.Header.Get("Authorization"), r.Header.Get("X-DashScope-WorkSpace"))
			}
			switch r.URL.Path {
			case "/redir-cdn":
				http.Redirect(w, r, cdn.URL+"/from-redir.png", http.StatusFound)
			case "/redir-forbidden":
				http.Redirect(w, r, "http://169.254.169.254/latest/meta-data", http.StatusFound)
			default:
				http.NotFound(w, r)
			}
		}))
		defer api.Close()

		backend := NewSecuredBackendWithHeaders("cloud-openai", api.URL, "connector-secret", map[string]string{"X-DashScope-WorkSpace": "ws-alpha"}, 3*time.Second, true)
		if backend == nil {
			t.Fatal("expected secured backend")
		}

		// Direct cross-origin DecodeMedia pins actual CDN host and strips connector credentials.
		direct, err := backend.DecodeMedia(context.Background(), "", cdn.URL+"/direct.png")
		if err != nil || string(direct) != "png-bytes" {
			t.Fatalf("direct cross-origin DecodeMedia failed: body=%q err=%v", string(direct), err)
		}
		// Redirected cross-origin DecodeMedia keeps same-origin credentials on hop 1 and strips on hop 2.
		redirected, err := backend.DecodeMedia(context.Background(), "", api.URL+"/redir-cdn")
		if err != nil || string(redirected) != "png-bytes" {
			t.Fatalf("redirected cross-origin DecodeMedia failed: body=%q err=%v", string(redirected), err)
		}
		if cdnHits.Load() != 2 {
			t.Fatalf("expected 2 CDN hits, got %d", cdnHits.Load())
		}
		// Forbidden redirect fails closed with AI_PROVIDER_ENDPOINT_FORBIDDEN.
		_, err = backend.DecodeMedia(context.Background(), "", api.URL+"/redir-forbidden")
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN || status.Code(err) != codes.FailedPrecondition {
			t.Fatalf("expected FailedPrecondition/AI_PROVIDER_ENDPOINT_FORBIDDEN on forbidden redirect, got code=%v reason=%v err=%v", status.Code(err), reason, err)
		}
	})

	t.Run("PostDoesNotReplayOnRedirectOrMidFlightDrop", func(t *testing.T) {
		for _, mode := range []string{"redirect", "drop"} {
			t.Run(mode, func(t *testing.T) {
				var hits atomic.Int32
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					hits.Add(1)
					if mode == "redirect" {
						w.Header().Set("Location", "/redirected")
						w.WriteHeader(http.StatusTemporaryRedirect)
						return
					}
					if hijacker, ok := w.(http.Hijacker); ok {
						if conn, _, err := hijacker.Hijack(); err == nil {
							_ = conn.Close()
							return
						}
					}
					w.WriteHeader(http.StatusBadGateway)
				}))
				defer server.Close()

				_, err := NewOpenAIChatCompletionsDialect().GenerateSync(context.Background(), DialectTarget{
					Provider:      "openai",
					ModelID:       "gpt-4o-mini",
					Endpoint:      server.URL,
					APIKey:        "cred",
					AllowLoopback: true,
					Quirks:        &DialectQuirks{Flags: map[string]bool{QuirkFlagNoRedirects: true}},
				}, &TextRequest{
					Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "no-replay"}}}},
				}, nil)
				if err == nil {
					t.Fatalf("expected error in mode %s", mode)
				}
				if hits.Load() != 1 {
					t.Fatalf("mode %s replayed POST: hits=%d", mode, hits.Load())
				}
			})
		}
	})

	t.Run("JobOutboundGateCoexistsWithSecuredBackend", func(t *testing.T) {
		var serverHits atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			serverHits.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"choices":[{"finish_reason":"stop","message":{"content":"gated-ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}`)
		}))
		defer server.Close()

		target := DialectTarget{
			Provider:      "openai",
			ModelID:       "gpt-4o-mini",
			Endpoint:      server.URL,
			APIKey:        "cred",
			AllowLoopback: true,
		}

		var gateCalls atomic.Int32
		allowedCtx := WithOutboundGate(context.Background(), func(_ context.Context, begin func() error) error {
			gateCalls.Add(1)
			return begin()
		})
		resp, err := NewOpenAIChatCompletionsDialect().GenerateSync(allowedCtx, target, &TextRequest{
			Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "gated-allow"}}}},
		}, nil)
		if err != nil || resp.Text != "gated-ok" {
			t.Fatalf("expected gated secured backend call to succeed, resp=%+v err=%v", resp, err)
		}
		if gateCalls.Load() != 1 || serverHits.Load() != 1 {
			t.Fatalf("expected gateCalls=1 serverHits=1, got gate=%d hits=%d", gateCalls.Load(), serverHits.Load())
		}

		revokedErr := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
		revokedCtx := WithOutboundGate(context.Background(), func(_ context.Context, _ func() error) error {
			gateCalls.Add(1)
			return revokedErr
		})
		_, err = NewOpenAIChatCompletionsDialect().GenerateSync(revokedCtx, target, &TextRequest{
			Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "gated-deny"}}}},
		}, nil)
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_CONNECTOR_DISABLED {
			t.Fatalf("expected AI_CONNECTOR_DISABLED on revoked gate, got ok=%v reason=%v err=%v", ok, reason, err)
		}
		if gateCalls.Load() != 2 || serverHits.Load() != 1 {
			t.Fatalf("revoked gate must not dial server: gate=%d hits=%d", gateCalls.Load(), serverHits.Load())
		}
	})
}
