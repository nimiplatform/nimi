package catalog

import (
	"errors"
	"log/slog"
	"testing"
)

func TestLocalOfferCarriesCatalogFitnessCapacity(t *testing.T) {
	local, err := LoadBuiltInLocalProviderCatalog()
	if err != nil {
		t.Fatalf("LoadBuiltInLocalProviderCatalog: %v", err)
	}

	row, ok := local.ModelRow("gemma-4-e2b-it-local")
	if !ok || row.Fitness == nil {
		t.Fatalf("expected gemma-4-e2b-it-local fitness row")
	}
	if row.Fitness.ContextLength != 32768 {
		t.Fatalf("context window = %d, want 32768", row.Fitness.ContextLength)
	}
}

func TestBuiltInRemoteTextModelsReportOnlyDeclaredContextCapacity(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	textModelCount := 0
	for _, provider := range resolver.ListProviders() {
		if provider.Provider == "local" {
			continue
		}
		models, _, listErr := resolver.ListModelsForProvider(provider.Provider)
		if listErr != nil {
			t.Fatalf("ListModelsForProvider(%s): %v", provider.Provider, listErr)
		}
		for _, model := range models {
			if !modelHasCapability(model, "text.generate") {
				if model.ContextWindowTokens != 0 && !modelHasCapability(model, "realtime.interact") {
					t.Fatalf("non-text model %s/%s carries context_window_tokens=%d", provider.Provider, model.ModelID, model.ContextWindowTokens)
				}
				continue
			}
			textModelCount++
			metadata, resolveErr := resolver.ResolveTextContextMetadata(provider.Provider, model.ModelID)
			if model.ContextWindowTokens == 0 {
				if !errors.Is(resolveErr, ErrModelContextWindowUnavailable) {
					t.Fatalf("missing capacity for %s/%s: %v", provider.Provider, model.ModelID, resolveErr)
				}
				continue
			}
			if resolveErr != nil {
				t.Fatalf("ResolveTextContextMetadata(%s/%s): %v", provider.Provider, model.ModelID, resolveErr)
			}
			if metadata.ContextWindowTokens != model.ContextWindowTokens {
				t.Fatalf("resolved capacity for %s/%s = %d, catalog row = %d", provider.Provider, model.ModelID, metadata.ContextWindowTokens, model.ContextWindowTokens)
			}
		}
	}
	if textModelCount == 0 {
		t.Fatal("expected built-in remote text.generate rows")
	}
}

func TestRealtimeContextUsesItsOwnReviewedModelFloor(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		provider, model string
		floor           uint64
	}{{"openai", "gpt-realtime-2.1", 96000}, {"dashscope", "qwen3.5-omni-flash-realtime", 196608}} {
		metadata, err := resolver.ResolveRealtimeContextMetadata(tc.provider, tc.model)
		if err != nil || metadata.ContextWindowTokens != tc.floor || metadata.ModelID != tc.model {
			t.Fatalf("Realtime capacity not captured from its model: %+v %v", metadata, err)
		}
		if _, err := resolver.ResolveTextContextMetadata(tc.provider, tc.model); err == nil {
			t.Fatal("Realtime model admitted as a text.generate route")
		}
	}
}
func TestResolveTextContextMetadataUsesRealCloudCatalogCapacity(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	if _, err := resolver.ResolveTextContextMetadata("openai", "gpt-5.5"); !errors.Is(err, ErrModelContextWindowUnavailable) {
		t.Fatalf("expected no provider-wide window for a model without a declared limit, got %v", err)
	}
	metadata, err := resolver.ResolveTextContextMetadata("openai", "gpt-6.1-terra")
	if err != nil {
		t.Fatalf("ResolveTextContextMetadata: %v", err)
	}
	if metadata.Provider != "openai" || metadata.ModelID != "gpt-6.1-terra" {
		t.Fatalf("resolved cloud identity = %+v", metadata)
	}
	if metadata.ContextWindowTokens != 922000 {
		t.Fatalf("cloud context window = %d, want model window 922000", metadata.ContextWindowTokens)
	}
	if metadata.CatalogVersion == "" || metadata.ModelRevision == "" {
		t.Fatalf("cloud catalog identity incomplete: %+v", metadata)
	}
}

func TestResolveTextContextMetadataPreservesSourceModelOverrides(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	tests := []struct {
		provider string
		model    string
		want     uint64
	}{
		{provider: "stepfun", model: "step-1-256k", want: 262144},
		{provider: "qianfan", model: "ernie-5.1", want: 131072},
		{provider: "mimo", model: "mimo-v2.6-pro", want: 1000000},
		{provider: "mimo", model: "mimo-v2.6-flash", want: 1000000},
		{provider: "dashscope", model: "qwen3-vl-plus", want: 262144},
		{provider: "gemini", model: "gemini-4-hydrogen", want: 1048576},
	}
	for _, tt := range tests {
		t.Run(tt.provider+"/"+tt.model, func(t *testing.T) {
			metadata, resolveErr := resolver.ResolveTextContextMetadata(tt.provider, tt.model)
			if resolveErr != nil {
				t.Fatalf("ResolveTextContextMetadata: %v", resolveErr)
			}
			if metadata.ContextWindowTokens != tt.want {
				t.Fatalf("context window = %d, want %d", metadata.ContextWindowTokens, tt.want)
			}
		})
	}
}

func TestResolveTextContextMetadataFailsClosedWithoutCatalogCapacity(t *testing.T) {
	fixture := []byte(`schema_version: 4
provider: openai
catalog_version: missing-context-fixture-v1
models:
  - model_id: missing-context-fixture
    provider: openai
    model_type: chat
    updated_at: 2026-07-11
    capabilities: [text.generate]
voices: []
`)
	doc, err := parseProviderDocumentYAML(fixture, "openai.yaml")
	if err != nil {
		t.Fatalf("parseProviderDocumentYAML: %v", err)
	}
	resolver := &Resolver{
		logger:           slog.Default(),
		builtInProviders: map[string]ProviderDocument{"openai": doc},
	}
	if err := resolver.initGlobalState(); err != nil {
		t.Fatalf("initGlobalState: %v", err)
	}

	_, err = resolver.ResolveTextContextMetadata("openai", "missing-context-fixture")
	if !errors.Is(err, ErrModelContextWindowUnavailable) {
		t.Fatalf("expected missing context_window_tokens to fail closed with ErrModelContextWindowUnavailable, got %v", err)
	}
}
