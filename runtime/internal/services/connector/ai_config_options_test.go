package connector

import (
	"context"
	"errors"
	"slices"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func TestAIConfigEffectiveFailureState(t *testing.T) {
	tests := []struct {
		name string
		err  error
		want runtimev1.AIConfigEffectiveState
	}{
		{
			name: "connector missing",
			err:  grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND),
			want: runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING,
		},
		{
			name: "credential blocked",
			err:  grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING),
			want: runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED,
		},
		{
			name: "provider internal",
			err:  grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL),
			want: runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE,
		},
		{
			name: "provider unavailable",
			err:  grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE),
			want: runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE,
		},
		{
			name: "untyped dependency failure",
			err:  errors.New("dependency failure"),
			want: runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := AIConfigEffectiveFailureState(test.err); got != test.want {
				t.Fatalf("state = %s, want %s", got, test.want)
			}
		})
	}
}

func TestAIConfigCloudTargetOptionsCanonicalizeExecutableAliases(t *testing.T) {
	svc := newTestService(t)
	created, err := svc.CreateConnector(userContext("user-1"), &runtimev1.CreateConnectorRequest{
		Provider: "dashscope", ApiKey: "managed-key",
	})
	if err != nil {
		t.Fatal(err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	catalog := svc.modelCatalogResolver()
	options, truncated, err := ListAIConfigCloudTargetOptions(context.Background(), svc.Store(), catalog, "user-1", &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: "audio.transcribe", ConnectorRef: connectorID}, 200)
	if err != nil || truncated || len(options) == 0 {
		t.Fatalf("options=%d truncated=%v err=%v", len(options), truncated, err)
	}
	seen := make(map[string]AIConfigCloudTargetOption)
	for _, option := range options {
		id := option.Target.GetModelId()
		if previous, found := seen[id]; found {
			t.Fatalf("same executable target appears twice: %q and %q", previous.Label, option.Label)
		}
		seen[id] = option
		res, err := ValidateAIConfigCloudSelection(svc.Store(), catalog, "user-1", "audio.transcribe", connectorID, option.Target)
		if err != nil {
			t.Fatalf("listed target %q cannot be selected: %v", option.Label, err)
		}
		if res.Target.GetWireDialect() == "" {
			t.Fatalf("listed target %q did not freeze wire_dialect", option.Label)
		}
	}
	// Searching a dated catalog alias must retain the same exact target and
	// canonical display label, rather than making the alias a second resource.
	filtered, truncated, err := ListAIConfigCloudTargetOptions(context.Background(), svc.Store(), catalog, "user-1", &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: "audio.transcribe", ConnectorRef: connectorID, Search: "2025-09-08"}, 1)
	if err != nil || truncated || len(filtered) != 1 {
		t.Fatalf("alias search: options=%d truncated=%v err=%v", len(filtered), truncated, err)
	}
	got := filtered[0]
	id := got.Target.GetModelId()
	if canonical, ok := seen[id]; !ok || got.Label != canonical.Label {
		t.Fatalf("alias search changed the target presentation: got=%q canonical=%q", got.Label, canonical.Label)
	}
}

func TestAIConfigCloudEmbeddingAdmitsModelsWithoutDimensionLock(t *testing.T) {
	svc := newTestService(t)
	catalog := svc.modelCatalogResolver()
	for _, tc := range []struct {
		provider    string
		model       string
		hasFixedDim bool
	}{
		{provider: "volcengine", model: "doubao-embedding-vision-251215", hasFixedDim: true},
		{provider: "volcengine", model: "doubao-embedding-vision-250615", hasFixedDim: true},
		{provider: "gemini", model: "gemini-embedding-2-preview", hasFixedDim: false},
		{provider: "gemini", model: "gemini-embedding-2", hasFixedDim: true},
		{provider: "gemini", model: "gemini-embedding-001", hasFixedDim: true},
	} {
		t.Run(tc.provider+"/"+tc.model, func(t *testing.T) {
			created, err := svc.CreateConnector(userContext("user-1"), &runtimev1.CreateConnectorRequest{
				Provider: tc.provider, ApiKey: "managed-key",
			})
			if err != nil {
				t.Fatal(err)
			}
			connectorID := created.GetConnector().GetConnectorId()
			options, _, err := ListAIConfigCloudTargetOptions(context.Background(), svc.Store(), catalog, "user-1", &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: "text.embed", ConnectorRef: connectorID, Search: tc.model}, 200)
			if err != nil {
				t.Fatal(err)
			}
			var option *AIConfigCloudTargetOption
			for i := range options {
				if options[i].Label == tc.model {
					option = &options[i]
					break
				}
			}
			if option == nil {
				t.Fatalf("model %q missing from target options", tc.model)
			}
			res, err := ValidateAIConfigCloudSelection(svc.Store(), catalog, "user-1", "text.embed", connectorID, option.Target)
			if option.State != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY || err != nil {
				t.Fatalf("embedding target rejected: state=%s err=%v", option.State, err)
			}
			if tc.hasFixedDim && res.EmbeddingDimension <= 0 {
				t.Fatalf("expected catalog embedding dimension > 0 for %s, got %d", tc.model, res.EmbeddingDimension)
			}
		})
	}
}

func TestRealtimeCloudImplementationKeepsProviderDialectsSeparate(t *testing.T) {
	want := map[string]string{
		"openai":    "openai.realtime_ws",
		"dashscope": "openai.realtime_ws",
		"gemini":    "gemini.bidi_ws",
	}
	for provider, wantDialect := range want {
		dialect, ok := ResolveProviderWireDialect(provider, "realtime.interact", "")
		if !ok || dialect != wantDialect {
			t.Fatalf("%s: dialect=%q ok=%v want=%q", provider, dialect, ok, wantDialect)
		}
	}
	for _, provider := range []string{"openai_chatgpt_plan", "anthropic", "unknown"} {
		if _, ok := ResolveProviderWireDialect(provider, "realtime.interact", ""); ok {
			t.Fatalf("%s was offered without a realtime protocol", provider)
		}
	}
}

func TestP13DiscoveredAndUnlistedCloudTargetsDeriveDialectFeatures(t *testing.T) {
	svc := newTestService(t)
	created, err := svc.CreateConnector(userContext("user-1"), &runtimev1.CreateConnectorRequest{
		Provider: "openai", ApiKey: "managed-key",
	})
	if err != nil {
		t.Fatal(err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	for _, src := range []runtimev1.CloudModelTargetSource{
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	} {
		res, err := ResolveAccountCloudTarget(svc.Store(), svc.modelCatalogResolver(), "user-1", aicapabilities.ImageGenerate, connectorID, &runtimev1.CloudModelTarget{
			Provider:     "openai",
			ModelId:      "gpt-image-day0-live",
			WireDialect:  "openai.images",
			TargetSource: src,
		})
		if err != nil {
			t.Fatalf("ResolveAccountCloudTarget(%v): %v", src, err)
		}
		if res.CatalogModel != nil {
			t.Fatalf("expected nil CatalogModel for unlisted Day-0 model, got %+v", res.CatalogModel)
		}
		if !slices.Contains(res.Features, aicapabilities.FeatureInputImage) {
			t.Fatalf("%v openai.images target missing input.image feature: %v", src, res.Features)
		}
		if slices.Contains(res.Features, aicapabilities.FeatureInputVideo) {
			t.Fatalf("%v openai.images target unexpectedly claimed input.video: %v", src, res.Features)
		}
	}
	derived, ok := DeriveCloudDialectFeatures("openai", aicapabilities.ImageGenerate, "openai.images", "future", nil)
	if !ok || !slices.Contains(derived, aicapabilities.FeatureInputImage) || slices.Contains(derived, aicapabilities.FeatureInputVideo) {
		t.Fatalf("DeriveCloudDialectFeatures(openai.images) = (%v, %v)", derived, ok)
	}
}

func TestP22GPTLive1ResolvesToOpenAILiveWSUniformly(t *testing.T) {
	svc := newTestService(t)
	created, err := svc.CreateConnector(userContext("user-1"), &runtimev1.CreateConnectorRequest{
		Provider: "openai", ApiKey: "managed-key",
	})
	if err != nil {
		t.Fatal(err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	catalog := svc.modelCatalogResolver()
	options, _, err := ListAIConfigCloudTargetOptions(context.Background(), svc.Store(), catalog, "user-1", &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: aicapabilities.RealtimeInteract, ConnectorRef: connectorID}, 200)
	if err != nil {
		t.Fatal(err)
	}
	var liveOpt, realtimeOpt *AIConfigCloudTargetOption
	for i := range options {
		switch options[i].Target.GetModelId() {
		case "gpt-live-1":
			liveOpt = &options[i]
		case "gpt-realtime-2.1":
			realtimeOpt = &options[i]
		}
	}
	if liveOpt == nil {
		t.Fatal("gpt-live-1 missing from openai realtime.interact options")
	}
	if liveOpt.Target.GetWireDialect() != "openai.live_ws" {
		t.Fatalf("gpt-live-1 option wire_dialect = %q, want openai.live_ws", liveOpt.Target.GetWireDialect())
	}
	if liveOpt.CapabilityProfile.GetWireDialect() != "openai.live_ws" {
		t.Fatalf("gpt-live-1 profile wire_dialect = %q, want openai.live_ws", liveOpt.CapabilityProfile.GetWireDialect())
	}
	if realtimeOpt == nil || realtimeOpt.Target.GetWireDialect() != "openai.realtime_ws" {
		t.Fatalf("gpt-realtime-2.1 option = %+v, want openai.realtime_ws", realtimeOpt)
	}
	// Resolve with empty WireDialect must freeze the same per-model override.
	resolved, err := ResolveAccountCloudTarget(svc.Store(), catalog, "user-1", aicapabilities.RealtimeInteract, connectorID, &runtimev1.CloudModelTarget{
		Provider:     "openai",
		ModelId:      "gpt-live-1",
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	})
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget(gpt-live-1): %v", err)
	}
	if resolved.Target.GetWireDialect() != "openai.live_ws" {
		t.Fatalf("resolved gpt-live-1 wire_dialect = %q, want openai.live_ws", resolved.Target.GetWireDialect())
	}
}
