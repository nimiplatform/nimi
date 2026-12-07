package nimillm

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCloudProviderAlwaysEnforcesEndpointSecurity(t *testing.T) {
	provider := NewCloudProvider(CloudConfig{
		Providers: map[string]ProviderCredentials{
			"openai": {BaseURL: "http://example.com/v1"},
		},
		EnforceEndpointSecurity: false,
	})
	if backend := provider.backends["openai"]; backend != nil {
		t.Fatalf("expected insecure remote endpoint to be rejected even when EnforceEndpointSecurity=false, got %q", backend.Name)
	}
}

func TestCloudProviderBackendFromTargetNeverInheritsAmbientFacts(t *testing.T) {
	ambient := httptest.NewServer(http.NotFoundHandler())
	defer ambient.Close()
	exact := httptest.NewServer(http.NotFoundHandler())
	defer exact.Close()
	provider := NewCloudProvider(CloudConfig{
		Providers: map[string]ProviderCredentials{
			"openai": {
				BaseURL: ambient.URL,
				APIKey:  "ambient-key",
				Headers: map[string]string{
					"X-Ambient": "forbidden",
				},
			},
		},
		AllowLoopbackEndpoint: true,
	})
	target := &RemoteTarget{
		ProviderType:    "openai",
		Endpoint:        exact.URL,
		ProviderModelID: "gpt-4o-mini",
		AllowLoopback:   true,
	}
	backend := provider.backendFromTarget(target)
	if backend == nil {
		t.Fatal("exact target backend is nil")
	}
	if backend.baseURL != exact.URL || backend.apiKey != "" || len(backend.headers) != 0 {
		t.Fatalf("execution inherited ambient facts: endpoint=%q api_key=%q headers=%#v", backend.baseURL, backend.apiKey, backend.headers)
	}

	target.Endpoint = ""
	if got := provider.backendFromTarget(target); got != nil {
		t.Fatalf("missing exact endpoint fell back to configured backend: %#v", got)
	}
}
