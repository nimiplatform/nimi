package nimillm

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/providerregistry"
)

func TestManagedConnectorProbeCoverage(t *testing.T) {
	p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
	for _, id := range providerregistry.RemoteProviders {
		record, ok := providerregistry.Lookup(id)
		if !ok || !record.ManagedConnectorSupported {
			continue
		}
		t.Run(id, func(t *testing.T) {
			var hits atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				hits.Add(1)
				if req.Method != http.MethodGet && !(id == "minimax" && req.Method == http.MethodPost && req.URL.Path == "/v1/get_voice") {
					t.Errorf("unexpected probe request: %s %s", req.Method, req.URL.Path)
				}
				w.WriteHeader(http.StatusUnauthorized)
			}))
			defer server.Close()
			key := "test-key"
			var err error
			switch id {
			case "openai_chatgpt_plan":
				err = p.ProbeChatGPTPlanConnector(t.Context(), &RemoteTarget{ProviderType: id, Endpoint: server.URL, APIKey: key})
			case "aws_polly", "azure_speech", "elevenlabs", "fish_audio", "flux", "google_cloud_tts", "ideogram", "luma", "perplexity", "stability", "volcengine_openspeech":
				err = p.ProbeConnector(t.Context(), id, server.URL, key, nil)
				reason, _ := grpcerr.ExtractReasonCode(err)
				metadata, _ := grpcerr.ExtractReasonMetadata(err)
				if reason != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED || metadata["action_hint"] == "" || hits.Load() != 0 {
					t.Fatalf("unsupported check: %v hits=%d", err, hits.Load())
				}
				return
			default:
				if id == "mubert" || id == "kling" {
					key = "fixture-id::fixture-key"
				}
				err = p.ProbeConnector(t.Context(), id, server.URL, key, nil)
			}
			reason, typed := grpcerr.ExtractReasonCode(err)
			if !typed || (reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED && reason != runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING) || hits.Load() != 1 {
				t.Fatalf("expected one authentication failure, got %v hits=%d", err, hits.Load())
			}
		})
	}
}

func TestNormalizeTokenProviderIDCanonicalOnly(t *testing.T) {
	validCases := map[string]string{
		"": "nimillm", "cloud-dashscope": "dashscope", "cloud-volcengine-openspeech": "volcengine_openspeech",
		"cloud-groq": "groq", "fireworks": "fireworks", "qianfan": "qianfan",
	}
	for raw, want := range validCases {
		got, err := NormalizeTokenProviderID(raw)
		if err != nil {
			t.Fatalf("NormalizeTokenProviderID(%q) returned error: %v", raw, err)
		}
		if got != want {
			t.Fatalf("NormalizeTokenProviderID(%q) mismatch: got=%q want=%q", raw, got, want)
		}
	}

	invalidCases := []string{
		"alibaba",
		"aliyun",
		"bytedance",
		"byte",
		"moonshot",
		"zhipu",
		"bigmodel",
		"cloudnimillm",
		"cloudbytedance",
		"cloudalibaba",
	}
	for _, raw := range invalidCases {
		_, err := NormalizeTokenProviderID(raw)
		if err == nil {
			t.Fatalf("NormalizeTokenProviderID(%q) should reject legacy alias", raw)
		}
		if status.Code(err) != codes.InvalidArgument {
			t.Fatalf("NormalizeTokenProviderID(%q) error code mismatch: got=%v want=%v", raw, status.Code(err), codes.InvalidArgument)
		}
	}
}

func TestBackendProbeConnectorAndListModelsUseAnthropicAPI(t *testing.T) {
	var probeHits int
	var listHits int
	var capturedAPIKey string

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedAPIKey = r.Header.Get("x-api-key")
		if r.Header.Get("anthropic-version") == "" || r.Header.Get("Authorization") != "" {
			t.Error("Anthropic discovery must send the version and API key headers")
		}
		switch r.URL.Path {
		case "/v1/models":
			if r.Method == http.MethodGet {
				probeHits++
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"claude-sonnet-4-6","display_name":"Claude Sonnet 4.6","type":"model"}]}`))
			listHits++
		default:
			http.NotFound(w, r)
		}
	}))
	defer func() { server.Close() }()

	backend := NewBackendWithHeaders("cloud-anthropic", server.URL, "sk-ant-api-test", nil, defaultHTTPTimeout).
		WithDiscoverySpec(DiscoverySpec{Transport: "anthropic_models", Path: "/v1/models"})
	if backend == nil {
		t.Fatal("expected backend")
	}
	if err := backend.ProbeConnector(context.Background()); err != nil {
		t.Fatalf("ProbeConnector: %v", err)
	}
	models, err := backend.ListModels(context.Background())
	if err != nil {
		t.Fatalf("ListModels: %v", err)
	}
	if probeHits < 1 || listHits < 2 {
		t.Fatalf("expected anthropic probe and list hits, probe=%d list=%d", probeHits, listHits)
	}
	if capturedAPIKey != "sk-ant-api-test" {
		t.Fatalf("expected x-api-key auth, got %q", capturedAPIKey)
	}
	if len(models) != 1 || models[0].ModelID != "claude-sonnet-4-6" {
		t.Fatalf("unexpected models: %+v", models)
	}
}

// TypeSafe publishes an authenticated GET /v1/models (401 on a bad key, 403
// without one), so a connection test reaches it instead of reporting the
// provider unavailable without any outbound call.
func TestResolveProbeBackendTestsTypeSafeCredentialsAgainstAuthenticatedModelList(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer typesafe-valid" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"detail":{"error_type":"authentication_error"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"models":[{"name":"jev-latest"}]}`))
	}))
	defer server.Close()

	provider := &CloudProvider{allowLoopbackEndpoint: true}
	backend, providerID, err := provider.ResolveProbeBackend("typesafe", server.URL, "typesafe-valid", nil)
	if err != nil || providerID != "typesafe" {
		t.Fatalf("ResolveProbeBackend(typesafe) = %q, %v", providerID, err)
	}
	if err := backend.ProbeConnector(context.Background()); err != nil {
		t.Fatalf("valid TypeSafe credential failed the probe: %v", err)
	}
	rejected, _, err := provider.ResolveProbeBackend("typesafe", server.URL, "typesafe-invalid", nil)
	if err != nil {
		t.Fatal(err)
	}
	err = rejected.ProbeConnector(context.Background())
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		t.Fatalf("invalid TypeSafe credential probe = %v, want AI_PROVIDER_AUTH_FAILED", err)
	}
}

func TestBackendProbeConnectorUsesGeminiNativeModelsPath(t *testing.T) {
	var capturedPath string
	var capturedKey string
	var capturedAuth string
	var wrongPathHits int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedPath = r.URL.Path
		capturedKey = r.Header.Get("x-goog-api-key")
		capturedAuth = r.Header.Get("Authorization")
		if r.Method != http.MethodGet || r.URL.Path != "/v1beta/models" {
			wrongPathHits++
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"models":[{"name":"models/gemini-2.5-flash"}]}`))
	}))
	defer func() { server.Close() }()

	backend := NewBackend("cloud-gemini", server.URL+"/v1beta/openai", "gemini-key", defaultHTTPTimeout)
	if backend == nil {
		t.Fatal("expected backend")
	}
	if err := backend.ProbeConnector(context.Background()); err != nil {
		t.Fatalf("ProbeConnector: %v (captured path %q)", err, capturedPath)
	}
	if capturedPath != "/v1beta/models" || capturedKey != "gemini-key" || capturedAuth != "" {
		t.Fatalf("expected Gemini probe to use native /v1beta/models with x-goog-api-key, got path=%q key=%q auth=%q", capturedPath, capturedKey, capturedAuth)
	}
	if wrongPathHits != 0 {
		t.Fatalf("Gemini probe must not try non-Gemini model-list paths, wrong hits=%d", wrongPathHits)
	}
}

func TestDiscoverConnectorModelsAzureCohereGeminiAndBoundedPagination(t *testing.T) {
	t.Run("non-discovery provider rejected without outbound request", func(t *testing.T) {
		p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
		_, err := p.DiscoverConnectorModels(context.Background(), "bedrock", "https://bedrock-runtime.us-east-1.amazonaws.com", "key", nil, DiscoverySpec{Transport: "none", Path: ""})
		if status.Code(err) != codes.Unimplemented {
			t.Fatalf("bedrock discovery code = %v, want Unimplemented (err=%v)", status.Code(err), err)
		}
	})

	t.Run("azure normalizes endpoint and sends api-key header", func(t *testing.T) {
		var gotPath, gotAPIKey, gotAuth string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			gotAPIKey = r.Header.Get("api-key")
			gotAuth = r.Header.Get("Authorization")
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"gpt-6.1-sol"}]}`))
		}))
		defer srv.Close()

		p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
		models, err := p.DiscoverConnectorModels(context.Background(), "azure", srv.URL, "az-secret", nil, DiscoverySpec{Transport: "openai_models", Path: "/models"})
		if err != nil {
			t.Fatalf("DiscoverConnectorModels(azure): %v", err)
		}
		if gotPath != "/openai/v1/models" || gotAPIKey != "az-secret" || gotAuth != "" {
			t.Fatalf("azure discovery path=%q api-key=%q auth=%q, want /openai/v1/models + api-key", gotPath, gotAPIKey, gotAuth)
		}
		if len(models) != 1 || models[0].ModelID != "gpt-6.1-sol" {
			t.Fatalf("unexpected azure models: %+v", models)
		}
	})

	t.Run("cohere preserves context_length and paginates up to 5 pages", func(t *testing.T) {
		pages := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			pages++
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Query().Get("page_token") {
			case "":
				_, _ = w.Write([]byte(`{"models":[{"name":"command-a","context_length":256000,"endpoints":["chat"]}],"next_page_token":"p2"}`))
			case "p2":
				_, _ = w.Write([]byte(`{"models":[{"name":"command-b","context_length":128000,"endpoints":["embed"]}],"next_page_token":"p3"}`))
			case "p3":
				_, _ = w.Write([]byte(`{"models":[{"name":"command-c","endpoints":["rerank"]}],"next_page_token":"p4"}`))
			case "p4":
				_, _ = w.Write([]byte(`{"models":[{"name":"command-d","endpoints":["classify"]}],"next_page_token":"p5"}`))
			case "p5":
				_, _ = w.Write([]byte(`{"models":[{"name":"command-e"}],"next_page_token":"p6"}`))
			default:
				_, _ = w.Write([]byte(`{"models":[{"name":"should-not-fetch"}]}`))
			}
		}))
		defer srv.Close()

		p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
		models, err := p.DiscoverConnectorModels(context.Background(), "cohere", srv.URL, "cohere-key", nil, DiscoverySpec{Transport: "cohere_models", Path: "/v1/models"})
		if err != nil {
			t.Fatalf("DiscoverConnectorModels(cohere): %v", err)
		}
		if pages != 5 {
			t.Fatalf("fetched %d pages, want bounded 5", pages)
		}
		if len(models) != 5 {
			t.Fatalf("got %d models, want 5: %+v", len(models), models)
		}
		for i, want := range []string{"text.generate", "text.embed", "text.rerank"} {
			if !models[i].CapabilitiesDeclared || len(models[i].Capabilities) != 1 || models[i].Capabilities[0] != want {
				t.Fatalf("cohere capability %s: %+v", want, models[i])
			}
		}
		if !models[3].CapabilitiesDeclared || len(models[3].Capabilities) != 0 || models[4].CapabilitiesDeclared {
			t.Fatal("unsupported endpoints and missing endpoints must stay distinct")
		}
		if models[0].ContextWindowTokens == nil || *models[0].ContextWindowTokens != 256000 {
			t.Fatalf("cohere context_length = %v, want 256000", models[0].ContextWindowTokens)
		}
	})

	t.Run("gemini ListModels uses native /v1beta/models with x-goog-api-key", func(t *testing.T) {
		var wrongHits int
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1beta/models" || r.Header.Get("x-goog-api-key") != "gm-key" || r.Header.Get("Authorization") != "" {
				wrongHits++
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"models":[{"name":"models/gemini-3.8-flash"}]}`))
		}))
		defer srv.Close()

		p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
		models, err := p.DiscoverConnectorModels(context.Background(), "gemini", srv.URL+"/v1beta/openai", "gm-key", nil, DiscoverySpec{Transport: "gemini_models", Path: "/v1beta/models"})
		if err != nil {
			t.Fatalf("DiscoverConnectorModels(gemini): %v", err)
		}
		if wrongHits != 0 || len(models) != 1 || models[0].ModelID != "gemini-3.8-flash" {
			t.Fatalf("wrongHits=%d models=%+v", wrongHits, models)
		}
	})

	t.Run("fireworks ListModels 404 returns error without OpenAI fallback", func(t *testing.T) {
		var fireworksHits, openAIHits int
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v1/accounts/fireworks/models":
				fireworksHits++
				http.NotFound(w, r)
			case "/v1/models", "/models", "/inference/v1/v1/models", "/inference/v1/models":
				openAIHits++
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"data":[{"id":"should-never-be-discovered"}]}`))
			default:
				openAIHits++
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
		models, err := p.DiscoverConnectorModels(context.Background(), "fireworks", srv.URL+"/inference/v1", "fw-key", nil, DiscoverySpec{Transport: "fireworks_models", Path: "/v1/accounts/fireworks/models"})
		if err == nil {
			t.Fatalf("expected Fireworks 404 to fail without OpenAI fallback, got models=%+v", models)
		}
		if fireworksHits != 1 {
			t.Fatalf("fireworksHits = %d, want 1", fireworksHits)
		}
		if openAIHits != 0 {
			t.Fatalf("Fireworks 404 fell back to OpenAI discovery (%d hits), want 0", openAIHits)
		}
	})

	t.Run("openai strictly requests catalog /models path with zero /v1/models retry", func(t *testing.T) {
		var modelsHits, v1ModelsHits, otherHits int
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/models":
				modelsHits++
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"gpt-6.1-sol"}]}`))
			case "/v1/models":
				v1ModelsHits++
				http.NotFound(w, r)
			default:
				otherHits++
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
		models, err := p.DiscoverConnectorModels(context.Background(), "openai", srv.URL, "sk-openai", nil, DiscoverySpec{Transport: "openai_models", Path: "/models"})
		if err != nil {
			t.Fatalf("DiscoverConnectorModels(openai): %v", err)
		}
		if modelsHits != 1 || v1ModelsHits != 0 || otherHits != 0 {
			t.Fatalf("openai discovery hits: /models=%d /v1/models=%d other=%d, want 1/0/0", modelsHits, v1ModelsHits, otherHits)
		}
		if len(models) != 1 || models[0].ModelID != "gpt-6.1-sol" {
			t.Fatalf("unexpected openai models: %+v", models)
		}
	})

	t.Run("openai_compatible on /v1beta/openai requests /v1beta/openai/models without Gemini hijack", func(t *testing.T) {
		var compatHits, geminiHits, otherHits int
		var gotAuth, gotGoogKey string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v1beta/openai/models":
				compatHits++
				gotAuth = r.Header.Get("Authorization")
				gotGoogKey = r.Header.Get("x-goog-api-key")
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"proxy-model-1"}]}`))
			case "/v1beta/models":
				geminiHits++
				http.NotFound(w, r)
			default:
				otherHits++
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
		models, err := p.DiscoverConnectorModels(context.Background(), "openai_compatible", srv.URL+"/v1beta/openai", "compat-key", nil, DiscoverySpec{Transport: "openai_models", Path: "/models"})
		if err != nil {
			t.Fatalf("DiscoverConnectorModels(openai_compatible /v1beta/openai): %v", err)
		}
		if compatHits != 1 || geminiHits != 0 || otherHits != 0 {
			t.Fatalf("openai_compatible hits: /v1beta/openai/models=%d /v1beta/models=%d other=%d, want 1/0/0", compatHits, geminiHits, otherHits)
		}
		if gotAuth != "Bearer compat-key" || gotGoogKey != "" {
			t.Fatalf("headers auth=%q x-goog-api-key=%q, want Bearer compat-key + empty", gotAuth, gotGoogKey)
		}
		if len(models) != 1 || models[0].ModelID != "proxy-model-1" {
			t.Fatalf("unexpected openai_compatible models: %+v", models)
		}
	})
}
