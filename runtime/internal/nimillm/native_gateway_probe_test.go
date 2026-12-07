package nimillm

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNativeGatewayProbeKeepsBearerBehindAnthropicNamedProxy(t *testing.T) {
	for _, provider := range []string{"openrouter", "together", "siliconflow", "groq", "deepseek"} {
		t.Run(provider, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.URL.Path != "/proxy/anthropic/v1/models" || r.Header.Get("Authorization") != "Bearer test-key" || r.Header.Get("x-api-key") != "" {
					t.Errorf("proxy name changed native protocol: path=%q auth=%q x-api-key=%q", r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("x-api-key"))
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"data":[]}`))
			}))
			defer server.Close()
			b := NewBackend("cloud-"+provider, server.URL+"/proxy/anthropic/v1", "test-key", defaultHTTPTimeout)
			if err := b.ProbeConnector(context.Background()); err != nil || calls != 1 {
				t.Fatal(err, calls)
			}
		})
	}
	for _, provider := range []string{"groq", "deepseek"} {
		t.Run(provider+"_bare_anthropic_suffix_discovery", func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.URL.Path != "/anthropic/models" || r.Header.Get("Authorization") != "Bearer test-key" || r.Header.Get("x-api-key") != "" {
					t.Errorf("bare /anthropic suffix changed native auth: path=%q auth=%q x-api-key=%q", r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("x-api-key"))
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"data":[{"id":"model-1"}]}`))
			}))
			defer server.Close()
			p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
			models, err := p.DiscoverConnectorModels(context.Background(), provider, server.URL+"/anthropic", "test-key", nil, DiscoverySpec{Transport: "openai_models", Path: "/models"})
			if err != nil || calls != 1 || len(models) != 1 || models[0].ModelID != "model-1" {
				t.Fatalf("DiscoverConnectorModels(%s) = (%+v, %v) calls=%d", provider, models, err, calls)
			}
		})
	}
}
