package connector

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestListConnectorModelsSnapshotZeroOutboundVsLiveDiscoveryCacheAndForceRefresh(t *testing.T) {
	var hits atomic.Int32
	var lastAuth atomic.Value
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		lastAuth.Store(r.Header.Get("Authorization"))
		n := hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch n {
		case 1:
			_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"day0-model-a","context_length":131072},{"id":"day0-model-unknown-ctx"}]}`)
		case 2:
			_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"day0-model-b"}]}`)
		default:
			_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"day0-model-c"}]}`)
		}
	}))
	t.Cleanup(server.Close)

	now := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	store := NewConnectorStoreWithMemorySecrets(t.TempDir(), WithClock(func() time.Time { return now }))
	svc := New(slog.New(slog.NewTextHandler(io.Discard, nil)), store, auditlog.New(128))
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	ctx := userContext("user-1")

	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai_compatible",
		Endpoint: server.URL + "/v1",
		ApiKey:   "managed-live-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()

	// UNSPECIFIED and SNAPSHOT modes must perform zero outbound network calls even with force_refresh=true.
	for _, req := range []*runtimev1.ListConnectorModelsRequest{
		{ConnectorId: connectorID, PageSize: 50},
		{ConnectorId: connectorID, PageSize: 50, Mode: runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_SNAPSHOT, ForceRefresh: true},
	} {
		if _, err := svc.ListConnectorModels(ctx, req); err != nil {
			t.Fatalf("ListConnectorModels(%v): %v", req.GetMode(), err)
		}
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("SNAPSHOT listing triggered %d outbound requests, want 0", got)
	}

	// LIVE mode fetches /v1/models with connector credential and marks entries DISCOVERED.
	firstLive, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    50,
		Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels LIVE first: %v", err)
	}
	if got := hits.Load(); got != 1 {
		t.Fatalf("first LIVE hits = %d, want 1", got)
	}
	if auth, _ := lastAuth.Load().(string); auth != "Bearer managed-live-key" {
		t.Fatalf("LIVE Authorization header = %q, want Bearer managed-live-key", auth)
	}
	byID := map[string]*runtimev1.ConnectorModelDescriptor{}
	for _, m := range firstLive.GetModels() {
		byID[m.GetProviderModelId()] = m
	}
	modelA := byID["day0-model-a"]
	if modelA == nil {
		t.Fatalf("missing day0-model-a in LIVE models: %+v", firstLive.GetModels())
	}
	if modelA.GetTargetSource() != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED {
		t.Fatalf("day0-model-a target_source = %v, want DISCOVERED", modelA.GetTargetSource())
	}

	if modelA.ContextWindowTokens == nil || *modelA.ContextWindowTokens != 131072 {
		t.Fatalf("day0-model-a context_window_tokens = %v, want 131072", modelA.ContextWindowTokens)
	}
	modelUnknownCtx := byID["day0-model-unknown-ctx"]
	if modelUnknownCtx == nil {
		t.Fatalf("missing day0-model-unknown-ctx in LIVE models: %+v", firstLive.GetModels())
	}
	if len(modelUnknownCtx.Capabilities) != 0 {
		t.Fatalf("ID-only model has fabricated capabilities: %v", modelUnknownCtx.Capabilities)
	}
	if modelUnknownCtx.ContextWindowTokens != nil {
		t.Fatalf("unknown context_window_tokens = %v, want nil", *modelUnknownCtx.ContextWindowTokens)
	}

	// Second LIVE call within TTL hits the cache without outbound requests.
	now = now.Add(time.Minute)
	cachedLive, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    50,
		Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels LIVE cached: %v", err)
	}
	if got := hits.Load(); got != 1 {
		t.Fatalf("cached LIVE hits = %d, want 1", got)
	}
	if len(cachedLive.GetModels()) != 2 || cachedLive.GetModels()[0].GetProviderModelId() != "day0-model-a" {
		t.Fatalf("cached LIVE models unexpected: %+v", cachedLive.GetModels())
	}

	// force_refresh=true bypasses TTL cache and fetches fresh inventory.
	refreshedLive, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId:  connectorID,
		PageSize:     50,
		Mode:         runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
		ForceRefresh: true,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels LIVE force_refresh: %v", err)
	}
	if got := hits.Load(); got != 2 {
		t.Fatalf("force_refresh LIVE hits = %d, want 2", got)
	}
	if len(refreshedLive.GetModels()) != 1 || refreshedLive.GetModels()[0].GetProviderModelId() != "day0-model-b" {
		t.Fatalf("force_refresh LIVE models unexpected: %+v", refreshedLive.GetModels())
	}

	// After TTL elapses, LIVE fetches again even with force_refresh=false.
	now = now.Add(defaultLiveDiscoveryCacheTTL + time.Second)
	expiredLive, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    50,
		Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels LIVE after TTL: %v", err)
	}
	if got := hits.Load(); got != 3 {
		t.Fatalf("post-TTL LIVE hits = %d, want 3", got)
	}
	if len(expiredLive.GetModels()) != 1 || expiredLive.GetModels()[0].GetProviderModelId() != "day0-model-c" {
		t.Fatalf("post-TTL LIVE models unexpected: %+v", expiredLive.GetModels())
	}
}

func TestListConnectorModelsLiveForbidsCrossHostRedirect(t *testing.T) {
	var targetHits atomic.Int32
	targetServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targetHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"leaked-model"}]}`)
	}))
	t.Cleanup(targetServer.Close)

	redirectServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, targetServer.URL+"/v1/models", http.StatusFound)
	}))
	t.Cleanup(redirectServer.Close)

	svc := newTestService(t)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	ctx := userContext("user-1")

	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai_compatible",
		Endpoint: redirectServer.URL,
		ApiKey:   "sensitive-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}

	_, err = svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: created.GetConnector().GetConnectorId(),
		Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
	})
	if err == nil {
		t.Fatal("expected cross-host HTTP redirect during LIVE discovery to fail")
	}
	if status.Code(err) != codes.PermissionDenied {
		t.Fatalf("gRPC code = %v, want PermissionDenied (err=%v)", status.Code(err), err)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
		t.Fatalf("reason = %v (ok=%v), want AI_PROVIDER_ENDPOINT_FORBIDDEN (err=%v)", reason, ok, err)
	}
	if got := targetHits.Load(); got != 0 {
		t.Fatalf("redirect target received %d requests, want 0 (credentials must not follow cross-host redirect)", got)
	}
}

func TestValidateAIConfigCloudSelectionUnlistedDirectDiscoveredAndCatalogMatching(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("account-a")
	catalog := svc.modelCatalogResolver()

	officialOpenAI, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "sk-official",
	})
	if err != nil {
		t.Fatalf("create official openai connector: %v", err)
	}
	officialID := officialOpenAI.GetConnector().GetConnectorId()

	proxyOpenAI, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Endpoint: "https://proxy.example.test/v1",
		ApiKey:   "sk-proxy",
	})
	if err != nil {
		t.Fatalf("create proxy openai connector: %v", err)
	}
	proxyID := proxyOpenAI.GetConnector().GetConnectorId()

	compatConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai_compatible",
		Endpoint: "https://compat.example.test/v1",
		ApiKey:   "sk-compat",
	})
	if err != nil {
		t.Fatalf("create openai_compatible connector: %v", err)
	}
	compatID := compatConn.GetConnector().GetConnectorId()

	// 1. Unlisted DIRECT and DISCOVERED models are accepted on official openai and openai_compatible,
	// empty wire_dialect is frozen to the provider default, no catalog row is applied, and
	// CapabilityProfile.ContextWindowTokens stays nil when unknown.
	unlistedCases := []struct {
		name        string
		connectorID string
		provider    string
		modelID     string
		source      runtimev1.CloudModelTargetSource
		inputDial   string
		wantDial    string
	}{
		{
			name:        "official openai unlisted DIRECT freezes default dialect",
			connectorID: officialID,
			provider:    "openai",
			modelID:     "gpt-7-day0-direct",
			source:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			wantDial:    nimillm.DialectOpenAIResponses,
		},
		{
			name:        "official openai unlisted DISCOVERED freezes default dialect",
			connectorID: officialID,
			provider:    "openai",
			modelID:     "gpt-7-day0-discovered",
			source:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
			wantDial:    nimillm.DialectOpenAIResponses,
		},
		{
			name:        "openai_compatible unlisted DIRECT freezes default dialect",
			connectorID: compatID,
			provider:    "openai_compatible",
			modelID:     "org/custom-day0-model",
			source:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			wantDial:    nimillm.DialectOpenAIChatCompletions,
		},
		{
			name:        "openai_compatible unlisted DISCOVERED preserves admitted explicit dialect",
			connectorID: compatID,
			provider:    "openai_compatible",
			modelID:     "claude-proxy-day0",
			source:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
			inputDial:   "anthropic.messages",
			wantDial:    "anthropic.messages",
		},
	}

	for _, tc := range unlistedCases {
		t.Run(tc.name, func(t *testing.T) {
			res, err := ValidateAIConfigCloudSelection(svc.Store(), catalog, "account-a", "text.generate", tc.connectorID, &runtimev1.CloudModelTarget{
				Provider:     tc.provider,
				ModelId:      tc.modelID,
				WireDialect:  tc.inputDial,
				TargetSource: tc.source,
			})
			if err != nil {
				t.Fatalf("ValidateAIConfigCloudSelection: %v", err)
			}
			if res.Target.GetWireDialect() != tc.wantDial {
				t.Fatalf("frozen wire_dialect = %q, want %q", res.Target.GetWireDialect(), tc.wantDial)
			}
			if res.Target.GetTargetSource() != tc.source {
				t.Fatalf("target_source = %v, want %v", res.Target.GetTargetSource(), tc.source)
			}
			if res.CatalogModel != nil {
				t.Fatal("unexpected catalog match")
			}
			if res.CapabilityProfile == nil {
				t.Fatal("expected non-nil CapabilityProfile")
			}
			if res.CapabilityProfile.ContextWindowTokens != nil {
				t.Fatalf("unknown ContextWindowTokens = %d, want nil", *res.CapabilityProfile.ContextWindowTokens)
			}
		})
	}

	// Any source can match an official model. A custom endpoint cannot claim its parameters.
	const auditedModel = "gpt-6.2-sol"
	for _, src := range []runtimev1.CloudModelTargetSource{
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	} {
		res, err := ValidateAIConfigCloudSelection(svc.Store(), catalog, "account-a", "text.generate", officialID, &runtimev1.CloudModelTarget{
			Provider:     "openai",
			ModelId:      auditedModel,
			TargetSource: src,
		})
		if err != nil {
			t.Fatalf("official %s (%v): %v", auditedModel, src, err)
		}
		if res.CatalogModel == nil || res.Target.TargetSource != src {
			t.Fatalf("missing catalog match or changed source for %s (%v)", auditedModel, src)
		}
		if res.Target.GetWireDialect() != nimillm.DialectOpenAIResponses {
			t.Fatalf("official %s (%v) wire_dialect = %q, want %q", auditedModel, src, res.Target.GetWireDialect(), nimillm.DialectOpenAIResponses)
		}
	}

	proxyRes, err := ValidateAIConfigCloudSelection(svc.Store(), catalog, "account-a", "text.generate", proxyID, &runtimev1.CloudModelTarget{
		Provider:     "openai",
		ModelId:      auditedModel,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	})
	if err != nil {
		t.Fatalf("proxy %s: %v", auditedModel, err)
	}
	if proxyRes.CatalogModel != nil {
		t.Fatal("unexpected catalog match")
	}

	// 3. Invalid wire_dialect or malformed model_id still fails closed with AI_CONFIG_INVALID.
	for _, bad := range []*runtimev1.CloudModelTarget{
		{Provider: "openai", ModelId: "gpt-7-day0", WireDialect: "anthropic.messages", TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT},
		{Provider: "openai", ModelId: "https://evil.example/model", TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT},
		{Provider: "openai", ModelId: "gpt-7-day0", TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_UNSPECIFIED},
	} {
		_, err := ValidateAIConfigCloudSelection(svc.Store(), catalog, "account-a", "text.generate", officialID, bad)
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
			t.Fatalf("invalid target %+v: reason=%v ok=%v err=%v", bad, reason, ok, err)
		}
	}

	// Ensure context import is exercised cleanly with ListAIConfigCloudTargetOptions on openai_compatible (no static catalog rows).
	opts, _, err := ListAIConfigCloudTargetOptions(context.Background(), svc.Store(), catalog, "account-a", &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: "text.generate", ConnectorRef: compatID}, 50)
	if err != nil || len(opts) != 0 {
		t.Fatalf("openai_compatible static options = %d err=%v, want 0 nil", len(opts), err)
	}
}

func TestProjectCloudCapabilityProfileDetails(t *testing.T) {
	vid := ProjectCloudCapabilityProfile("gemini", "video.generate", "veo-day0-future", nimillm.DialectGeminiOmniVideo, nil, nil)
	if vid.GetVideo() == nil || vid.GetWireDialect() != nimillm.DialectGeminiOmniVideo || vid.ContextWindowTokens != nil {
		t.Fatalf("expected Video detail projection, got %+v", vid)
	}

	emb := ProjectCloudCapabilityProfile("openai", "text.embed", "text-embed-day0", nimillm.DialectOpenAIEmbeddings, nil, nil)
	if emb.GetEmbed() == nil || !emb.GetEmbed().GetSupportsCustomDimensions() || emb.GetEmbed().OutputDimension != nil {
		t.Fatalf("expected Embed detail projection with nil unknown OutputDimension, got %+v", emb)
	}

	tts := ProjectCloudCapabilityProfile("elevenlabs", "audio.synthesize", "eleven-day0", nimillm.DialectElevenLabsTTS, nil, nil)
	if tts.GetSpeech() == nil || !tts.GetSpeech().GetSupportsNativeStreaming() {
		t.Fatalf("expected Speech detail projection for TTS, got %+v", tts)
	}

	stt := ProjectCloudCapabilityProfile("openai", "audio.transcribe", "whisper-day0", nimillm.DialectOpenAIAudioTranscriptions, nil, nil)
	if stt.GetSpeech() == nil || !stt.GetSpeech().GetSupportsLanguageSelection() {
		t.Fatalf("expected Speech detail projection for STT, got %+v", stt)
	}

	vc := ProjectCloudCapabilityProfile("stepfun", "voice.create", "step-tts-mini", nimillm.DialectStepFunVoice, nil, nil)
	if vc.GetSpeech() == nil || vc.GetSpeech().GetReferenceTextMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED {
		t.Fatalf("expected StepFun voice.create ReferenceTextMode=REQUIRED, got %+v", vc.GetSpeech())
	}

	lyria := ProjectCloudCapabilityProfile("gemini", "music.generate", "lyria-3-clip", nimillm.DialectGeminiLyria, nil, nil)
	if lyria.GetMusic() == nil || lyria.GetMusic().GetMaxDurationSeconds() != 300 || lyria.GetMusic().GetScoreMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED {
		t.Fatalf("expected Lyria music detail without model-name clip heuristic, got %+v", lyria.GetMusic())
	}

	rt := ProjectCloudCapabilityProfile("gemini", "realtime.interact", "gemini-live-day0", nimillm.DialectGeminiBidiWS, nil, nil)
	if rt.GetRealtime() == nil || !rt.GetRealtime().GetSupportsOwnerContextInput() || !rt.GetRealtime().GetSupportsAudioOutput() {
		t.Fatalf("expected Realtime detail projection, got %+v", rt)
	}
}

func TestResolveAccountCloudTargetHonorsExplicitProviderBindingOverConnectorDefault(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("account-a")
	catalog := svc.modelCatalogResolver()

	azureConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "azure",
		Endpoint: "https://example.openai.azure.com/openai/v1",
		ApiKey:   "azure-key",
	})
	if err != nil {
		t.Fatalf("create azure connector: %v", err)
	}
	if _, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: azureConn.GetConnector().GetConnectorId(),
		AzureDeployments: &runtimev1.ConnectorAzureDeployments{
			Deployments: []*runtimev1.ConnectorAzureDeployment{
				{ProviderModelId: "gpt-6.2-sol", DeploymentName: "default-sol-deployment"},
			},
		},
	}); err != nil {
		t.Fatalf("update azure deployments: %v", err)
	}
	res, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", azureConn.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
		Provider:          "azure",
		ModelId:           "gpt-6.2-sol",
		TargetSource:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
		ProviderBindingId: "override-sol-deployment",
	})
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget explicit azure binding override failed: %v", err)
	}
	if res.AzureDeployment != "override-sol-deployment" {
		t.Fatalf("AzureDeployment = %q, want override-sol-deployment", res.AzureDeployment)
	}

	bedrockConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "bedrock",
		Endpoint: "https://bedrock-runtime.us-east-1.amazonaws.com",
		ApiKey:   "bedrock-key",
	})
	if err != nil {
		t.Fatalf("create bedrock connector: %v", err)
	}
	if _, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: bedrockConn.GetConnector().GetConnectorId(),
		BedrockInvocations: &runtimev1.ConnectorBedrockInvocations{
			Invocations: []*runtimev1.ConnectorBedrockInvocation{
				{ProviderModelId: "amazon.nova-pro-v1:0", InvocationModelId: "amazon.nova-pro-v1:0"},
			},
		},
	}); err != nil {
		t.Fatalf("update bedrock invocations: %v", err)
	}
	bedrockRes, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", bedrockConn.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
		Provider:          "bedrock",
		ModelId:           "amazon.nova-pro-v1:0",
		TargetSource:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
		ProviderBindingId: "us.amazon.nova-pro-v1:0",
	})
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget explicit bedrock binding override failed: %v", err)
	}
	if bedrockRes.BedrockInvocation != "us.amazon.nova-pro-v1:0" {
		t.Fatalf("BedrockInvocation = %q, want us.amazon.nova-pro-v1:0", bedrockRes.BedrockInvocation)
	}
}

func TestCloudCatalogRequiresMatchingDialectAndUnofficialNeverLeaksContextWindow(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("account-a")
	catalog := svc.modelCatalogResolver()

	officialOpenAI, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "sk-official",
	})
	if err != nil {
		t.Fatalf("create official openai connector: %v", err)
	}
	proxyOpenAI, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Endpoint: "https://proxy.example.test/v1",
		ApiKey:   "sk-proxy",
	})
	if err != nil {
		t.Fatalf("create proxy openai connector: %v", err)
	}

	// Official endpoint + non-audited selectable dialect (chat_completions instead of audited responses) -> no leaked context window.
	nonAudited, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", officialOpenAI.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
		Provider:     "openai",
		ModelId:      "gpt-6.2-sol",
		WireDialect:  nimillm.DialectOpenAIChatCompletions,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	})
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget non-audited dialect: %v", err)
	}
	if nonAudited.CatalogModel != nil {
		t.Fatal("unexpected catalog match")
	}
	if nonAudited.CapabilityProfile.ContextWindowTokens != nil {
		t.Fatalf("non-audited dialect leaked ContextWindowTokens=%d, want nil", *nonAudited.CapabilityProfile.ContextWindowTokens)
	}

	// Unofficial proxy endpoint + audited model -> MUST NOT leak audited ContextWindowTokens.
	proxyRes, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", proxyOpenAI.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
		Provider:     "openai",
		ModelId:      "gpt-6.2-sol",
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	})
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget proxy: %v", err)
	}
	if proxyRes.CatalogModel != nil {
		t.Fatal("unexpected catalog match")
	}
	if proxyRes.CapabilityProfile.ContextWindowTokens != nil {
		t.Fatalf("unofficial endpoint leaked audited ContextWindowTokens=%d, want nil", *proxyRes.CapabilityProfile.ContextWindowTokens)
	}

	// The default Gemini protocol includes document input. An explicit alternate stays selectable.
	officialGemini, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "gemini",
		ApiKey:   "gm-official",
	})
	if err != nil {
		t.Fatalf("create official gemini connector: %v", err)
	}
	carbonMatch, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", officialGemini.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
		Provider:     "gemini",
		ModelId:      "gemini-4-carbon",
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	})
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget gemini-4-carbon: %v", err)
	}
	if carbonMatch.Target.GetWireDialect() != nimillm.DialectGeminiGenerateContent || carbonMatch.CatalogModel == nil {
		t.Fatalf("gemini-4-carbon dialect=%q row=%v, expected catalog protocol", carbonMatch.Target.GetWireDialect(), carbonMatch.CatalogModel)
	}
	if carbonMatch.CapabilityProfile.ContextWindowTokens == nil || *carbonMatch.CapabilityProfile.ContextWindowTokens == 0 {
		t.Fatalf("expected audited ContextWindowTokens on catalog gemini-4-carbon, got %+v", carbonMatch.CapabilityProfile)
	}
	carbonWrongDialect, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", officialGemini.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
		Provider:     "gemini",
		ModelId:      "gemini-4-carbon",
		WireDialect:  nimillm.DialectGeminiInteractions,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	})
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget gemini-4-carbon wrong dialect: %v", err)
	}
	if carbonWrongDialect.CatalogModel != nil {
		t.Fatal("unexpected catalog match")
	}
}

func TestListConnectorModelsLiveGatedOnSupportsLiveDiscoveryAndUsesProxyMetadata(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"models":[{"name":"models/gemini-4-carbon","displayName":"Gemini 4 Carbon","inputTokenLimit":1048576}]}`)
	}))
	t.Cleanup(server.Close)

	svc := newTestServiceWithModelCatalog(t)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	ctx := userContext("user-1")

	// Non-discovery provider (minimax / bedrock) must be rejected before any outbound call.
	minimaxConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "minimax",
		Endpoint: server.URL,
		ApiKey:   "mm-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector(minimax): %v", err)
	}
	_, err = svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: minimaxConn.GetConnector().GetConnectorId(),
		Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
	})
	if status.Code(err) != codes.Unimplemented {
		t.Fatalf("minimax LIVE code = %v, want Unimplemented (err=%v)", status.Code(err), err)
	}
	_, _, err = ListAIConfigCloudTargetOptions(ctx, svc.Store(), svc.modelCatalogResolver(), "user-1", &runtimev1.AIConfigCloudTargetOptionsQuery{
		CapabilityContract: "text.generate", ConnectorRef: minimaxConn.GetConnector().GetConnectorId(), RefreshLive: true,
	}, 100)
	if status.Code(err) != codes.Unimplemented {
		t.Fatalf("non-discoverable refresh code = %v, want Unimplemented", status.Code(err))
	}
	if hits.Load() != 0 {
		t.Fatalf("non-discovery provider triggered %d outbound requests, want 0", hits.Load())
	}

	// A proxy response supplies its own context window.
	geminiConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "gemini",
		Endpoint: server.URL + "/v1beta/openai",
		ApiKey:   "gm-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector(gemini): %v", err)
	}
	liveResp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: geminiConn.GetConnector().GetConnectorId(),
		Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels(gemini LIVE): %v", err)
	}
	if len(liveResp.GetModels()) != 1 {
		t.Fatalf("expected 1 discovered gemini model, got %+v", liveResp.GetModels())
	}
	got := liveResp.GetModels()[0]
	if got.GetDefaultWireDialectByCapability()["text.generate"] != nimillm.DialectGeminiGenerateContent {
		t.Fatalf("proxy inherited a catalog dialect override: defaults=%+v", got.GetDefaultWireDialectByCapability())
	}

	if got.ContextWindowTokens == nil || *got.ContextWindowTokens != 1048576 {
		t.Fatalf("expected live-discovered context window 1048576, got %v", got.ContextWindowTokens)
	}
}

func TestProviderBindingIDRulesAndCatalogOverrideInBothModes(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("account-a")
	catalog := svc.modelCatalogResolver()

	// Non-Azure/non-Bedrock providers must reject non-empty provider_binding_id.
	openaiConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "openai", ApiKey: "sk-key"})
	if err != nil {
		t.Fatalf("create openai connector: %v", err)
	}
	for _, src := range []runtimev1.CloudModelTargetSource{
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	} {
		_, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", openaiConn.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
			Provider:          "openai",
			ModelId:           "gpt-6.2-sol",
			TargetSource:      src,
			ProviderBindingId: "spoofed-wire-model",
		})
		if status.Code(err) != codes.InvalidArgument {
			t.Fatalf("openai non-empty provider_binding_id (%v) code=%v, want InvalidArgument (err=%v)", src, status.Code(err), err)
		}
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
			t.Fatalf("openai non-empty provider_binding_id (%v) reason=%v ok=%v, want AI_CONFIG_INVALID", src, reason, ok)
		}
	}

	// Azure and Bedrock allow explicit provider_binding_id override in BOTH CATALOG and DIRECT modes.
	azureConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "azure",
		Endpoint: "https://example.openai.azure.com/openai/v1",
		ApiKey:   "azure-key",
	})
	if err != nil {
		t.Fatalf("create azure connector: %v", err)
	}
	if _, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: azureConn.GetConnector().GetConnectorId(),
		AzureDeployments: &runtimev1.ConnectorAzureDeployments{
			Deployments: []*runtimev1.ConnectorAzureDeployment{
				{ProviderModelId: "gpt-6.2-sol", DeploymentName: "connector-default-dep"},
			},
		},
	}); err != nil {
		t.Fatalf("update azure deployments: %v", err)
	}
	for _, src := range []runtimev1.CloudModelTargetSource{
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	} {
		res, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", azureConn.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
			Provider:          "azure",
			ModelId:           "gpt-6.2-sol",
			TargetSource:      src,
			ProviderBindingId: "explicit-override-dep",
		})
		if err != nil || res.AzureDeployment != "explicit-override-dep" {
			t.Fatalf("azure override (%v) = (%q, %v), want explicit-override-dep", src, res.AzureDeployment, err)
		}
	}

	bedrockConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "bedrock",
		Endpoint: "https://bedrock-runtime.us-east-1.amazonaws.com",
		ApiKey:   "bedrock-key",
	})
	if err != nil {
		t.Fatalf("create bedrock connector: %v", err)
	}
	if _, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: bedrockConn.GetConnector().GetConnectorId(),
		BedrockInvocations: &runtimev1.ConnectorBedrockInvocations{
			Invocations: []*runtimev1.ConnectorBedrockInvocation{
				{ProviderModelId: "amazon.nova-pro-v1:0", InvocationModelId: "amazon.nova-pro-v1:0"},
			},
		},
	}); err != nil {
		t.Fatalf("update bedrock invocations: %v", err)
	}
	for _, src := range []runtimev1.CloudModelTargetSource{
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	} {
		res, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "text.generate", bedrockConn.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
			Provider:          "bedrock",
			ModelId:           "amazon.nova-pro-v1:0",
			TargetSource:      src,
			ProviderBindingId: "us.amazon.nova-pro-v1:0",
		})
		if err != nil || res.BedrockInvocation != "us.amazon.nova-pro-v1:0" {
			t.Fatalf("bedrock override (%v) = (%q, %v), want us.amazon.nova-pro-v1:0", src, res.BedrockInvocation, err)
		}
	}
}

func TestSingleSourceQuirksGeminiEmbedding2AndDashScopeRealtime38AndLiveDiscoveryOption(t *testing.T) {
	q2 := DialectQuirksForTarget("gemini", nimillm.DialectGeminiEmbed, "gemini-embedding-2", nil)
	if q2 == nil || !q2.DisableTaskType || q2.APIKeyHeader != "x-goog-api-key" {
		t.Fatalf("gemini-embedding-2 quirks = %+v, want DisableTaskType=true", q2)
	}
	q2p := DialectQuirksForTarget("gemini", nimillm.DialectGeminiEmbed, "gemini-embedding-2-preview", nil)
	if q2p == nil || !q2p.DisableTaskType {
		t.Fatalf("gemini-embedding-2-preview quirks = %+v, want DisableTaskType=true", q2p)
	}
	q1 := DialectQuirksForTarget("gemini", nimillm.DialectGeminiEmbed, "gemini-embedding-001", nil)
	if q1 == nil || q1.DisableTaskType {
		t.Fatalf("gemini-embedding-001 quirks = %+v, want DisableTaskType=false", q1)
	}

	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("account-a")
	catalog := svc.modelCatalogResolver()

	dashConn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "dashscope", ApiKey: "ds-key"})
	if err != nil {
		t.Fatalf("create dashscope connector: %v", err)
	}
	res38, err := ResolveAccountCloudTarget(svc.Store(), catalog, "account-a", "realtime.interact", dashConn.GetConnector().GetConnectorId(), &runtimev1.CloudModelTarget{
		Provider:     "dashscope",
		ModelId:      "qwen3.8-omni-flash-realtime",
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	})
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget qwen3.8-omni-flash-realtime: %v", err)
	}
	if res38.Target.GetWireDialect() != nimillm.DialectDashScopeRealtime38WS {
		t.Fatalf("qwen3.8-omni-flash-realtime dialect = %q, want %q", res38.Target.GetWireDialect(), nimillm.DialectDashScopeRealtime38WS)
	}

	if _, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "openai", ApiKey: "sk-key"}); err != nil {
		t.Fatalf("create openai connector: %v", err)
	}
	if _, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "minimax", ApiKey: "mm-key"}); err != nil {
		t.Fatalf("create minimax connector: %v", err)
	}
	opts, _, err := ListAIConfigCloudConnectorOptions(svc.Store(), catalog, "account-a", "text.generate", "", 50)
	if err != nil {
		t.Fatalf("ListAIConfigCloudConnectorOptions: %v", err)
	}
	byProvider := map[string]AIConfigCloudConnectorOption{}
	for _, opt := range opts {
		byProvider[opt.Provider] = opt
	}
	if !byProvider["openai"].SupportsLiveDiscovery {
		t.Fatalf("expected openai SupportsLiveDiscovery=true, got %+v", byProvider["openai"])
	}
	if byProvider["minimax"].SupportsLiveDiscovery {
		t.Fatalf("expected minimax SupportsLiveDiscovery=false, got %+v", byProvider["minimax"])
	}
}

func TestListConnectorModelsLiveStrictCatalogPathOpenAIAndOpenAICompatibleV1BetaOpenAI(t *testing.T) {
	t.Run("openai connector against loopback server requests only /models without /v1/models retry", func(t *testing.T) {
		var modelsHits, v1ModelsHits, otherHits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/models":
				modelsHits.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"gpt-6.2-sol"}]}`)
			case "/v1/models":
				v1ModelsHits.Add(1)
				http.NotFound(w, r)
			default:
				otherHits.Add(1)
				http.NotFound(w, r)
			}
		}))
		t.Cleanup(srv.Close)

		svc := newTestServiceWithModelCatalog(t)
		svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
			HTTPTimeout:           5 * time.Second,
			AllowLoopbackEndpoint: true,
		}))
		ctx := userContext("user-1")
		created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
			Provider: "openai",
			Endpoint: srv.URL,
			ApiKey:   "sk-openai-loopback",
		})
		if err != nil {
			t.Fatalf("CreateConnector(openai): %v", err)
		}
		resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
			ConnectorId: created.GetConnector().GetConnectorId(),
			Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
		})
		if err != nil {
			t.Fatalf("ListConnectorModels(openai LIVE): %v", err)
		}
		if modelsHits.Load() != 1 || v1ModelsHits.Load() != 0 || otherHits.Load() != 0 {
			t.Fatalf("openai LIVE hits: /models=%d /v1/models=%d other=%d, want 1/0/0", modelsHits.Load(), v1ModelsHits.Load(), otherHits.Load())
		}
		if len(resp.GetModels()) != 1 || resp.GetModels()[0].GetProviderModelId() != "gpt-6.2-sol" {
			t.Fatalf("unexpected openai LIVE models: %+v", resp.GetModels())
		}
	})

	t.Run("openai_compatible connector on /v1beta/openai requests /v1beta/openai/models without /v1beta/models hijack", func(t *testing.T) {
		var compatHits, geminiHits, otherHits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v1beta/openai/models":
				compatHits.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"object":"list","data":[
					{"id":"compat-v1beta-model"},
					{"id":"compat-embed","architecture":{"output_modalities":["embeddings"]}},
					{"id":"compat-unknown","architecture":{"output_modalities":["unknown"]}}
				]}`)
			case "/v1beta/models":
				geminiHits.Add(1)
				http.NotFound(w, r)
			default:
				otherHits.Add(1)
				http.NotFound(w, r)
			}
		}))
		t.Cleanup(srv.Close)

		svc := newTestServiceWithModelCatalog(t)
		svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
			HTTPTimeout:           5 * time.Second,
			AllowLoopbackEndpoint: true,
		}))
		ctx := userContext("user-1")
		created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
			Provider: "openai_compatible",
			Endpoint: srv.URL + "/v1beta/openai",
			ApiKey:   "compat-live-key",
		})
		if err != nil {
			t.Fatalf("CreateConnector(openai_compatible): %v", err)
		}
		resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
			ConnectorId: created.GetConnector().GetConnectorId(),
			Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
		})
		if err != nil {
			t.Fatalf("ListConnectorModels(openai_compatible LIVE): %v", err)
		}
		if compatHits.Load() != 1 || geminiHits.Load() != 0 || otherHits.Load() != 0 {
			t.Fatalf("openai_compatible LIVE hits: /v1beta/openai/models=%d /v1beta/models=%d other=%d, want 1/0/0", compatHits.Load(), geminiHits.Load(), otherHits.Load())
		}
		if len(resp.GetModels()) != 2 || resp.GetModels()[1].GetProviderModelId() != "compat-v1beta-model" {
			t.Fatalf("unexpected openai_compatible LIVE models: %+v", resp.GetModels())
		}
		opts, _, err := ListAIConfigCloudTargetOptions(ctx, svc.Store(), svc.modelCatalogResolver(), "user-1", &runtimev1.AIConfigCloudTargetOptionsQuery{
			CapabilityContract: "text.generate", ConnectorRef: created.GetConnector().GetConnectorId(),
		}, 100)
		if err != nil || len(opts) != 1 || opts[0].Target.ModelId != "compat-v1beta-model" || compatHits.Load() != 1 {
			t.Fatalf("compatible text options=%v err=%v requests=%d", opts, err, compatHits.Load())
		}
	})
}

func TestListConnectorModelsLiveFireworksDeletingGeminiMethodsAndOfficialBareOrigin(t *testing.T) {
	t.Run("fireworks DELETING state preserves Available=false", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/accounts/fireworks/models" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"models":[
				{"name":"accounts/fireworks/models/live-ready","displayName":"Live Ready","state":"READY"},
				{"name":"accounts/fireworks/models/embedding","state":"READY","baseModelDetails":{"modelType":"embedding"}},
				{"name":"accounts/fireworks/models/rerank","state":"READY","baseModelDetails":{"modelType":"rerank"}},
				{"name":"accounts/fireworks/models/live-deleting","displayName":"Live Deleting","state":"DELETING"}
			]}`)
		}))
		t.Cleanup(srv.Close)

		svc := newTestServiceWithModelCatalog(t)
		svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
			HTTPTimeout:           5 * time.Second,
			AllowLoopbackEndpoint: true,
		}))
		ctx := userContext("user-1")
		created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
			Provider: "fireworks",
			Endpoint: srv.URL + "/inference/v1",
			ApiKey:   "fw-live-key",
		})
		if err != nil {
			t.Fatalf("CreateConnector(fireworks): %v", err)
		}
		resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
			ConnectorId: created.GetConnector().GetConnectorId(),
			Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
		})
		if err != nil {
			t.Fatalf("ListConnectorModels(fireworks LIVE): %v", err)
		}
		byID := map[string]*runtimev1.ConnectorModelDescriptor{}
		for _, item := range resp.GetModels() {
			byID[item.GetProviderModelId()] = item
		}
		if len(byID) != 2 {
			t.Fatalf("Fireworks published incompatible models: %v", byID)
		}
		ready := byID["accounts/fireworks/models/live-ready"]
		deleting := byID["accounts/fireworks/models/live-deleting"]
		if ready == nil || !ready.GetAvailable() {
			t.Fatalf("expected READY fireworks model Available=true, got %+v", ready)
		}
		if deleting == nil || deleting.GetAvailable() {
			t.Fatalf("expected DELETING fireworks model Available=false, got %+v", deleting)
		}
	})

	t.Run("gemini unlisted embedContent model maps strictly to text.embed", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1beta/models" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"models":[
				{"name":"models/custom-unlisted-embed-99","displayName":"Unlisted Embed","supportedGenerationMethods":["embedContent"]},
				{"name":"models/custom-unlisted-live-99","displayName":"Unlisted Live","supportedGenerationMethods":["bidiGenerateContent"]}
			]}`)
		}))
		t.Cleanup(srv.Close)

		svc := newTestServiceWithModelCatalog(t)
		svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
			HTTPTimeout:           5 * time.Second,
			AllowLoopbackEndpoint: true,
		}))
		ctx := userContext("user-1")
		created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
			Provider: "gemini",
			Endpoint: srv.URL + "/v1beta/openai",
			ApiKey:   "gm-live-key",
		})
		if err != nil {
			t.Fatalf("CreateConnector(gemini): %v", err)
		}
		resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
			ConnectorId: created.GetConnector().GetConnectorId(),
			Mode:        runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE,
		})
		if err != nil {
			t.Fatalf("ListConnectorModels(gemini LIVE): %v", err)
		}
		byID := map[string]*runtimev1.ConnectorModelDescriptor{}
		for _, item := range resp.GetModels() {
			byID[item.GetProviderModelId()] = item
		}
		embed := byID["custom-unlisted-embed-99"]
		if embed == nil || len(embed.GetCapabilities()) != 1 || embed.GetCapabilities()[0] != "text.embed" {
			t.Fatalf("expected unlisted embedContent model caps=[text.embed], got %+v", embed)
		}
		live := byID["custom-unlisted-live-99"]
		if live == nil || len(live.GetCapabilities()) != 1 || live.GetCapabilities()[0] != "realtime.interact" {
			t.Fatalf("expected unlisted bidiGenerateContent model caps=[realtime.interact], got %+v", live)
		}
	})

	t.Run("official bare origin normalizes to audited default while custom bare loopback stays exact", func(t *testing.T) {
		if got := EffectiveDiscoveryEndpoint(ConnectorRecord{Provider: "openai", Endpoint: "https://api.openai.com"}); got != "https://api.openai.com/v1" {
			t.Fatalf("EffectiveDiscoveryEndpoint(openai bare official) = %q, want https://api.openai.com/v1", got)
		}
		if got := EffectiveDiscoveryEndpoint(ConnectorRecord{Provider: "openai", Endpoint: "https://api.openai.com/"}); got != "https://api.openai.com/v1" {
			t.Fatalf("EffectiveDiscoveryEndpoint(openai bare official trailing slash) = %q, want https://api.openai.com/v1", got)
		}
		if got := EffectiveDiscoveryEndpoint(ConnectorRecord{Provider: "openrouter", Endpoint: "https://openrouter.ai"}); got != "https://openrouter.ai/api/v1" {
			t.Fatalf("EffectiveDiscoveryEndpoint(openrouter bare official) = %q, want https://openrouter.ai/api/v1", got)
		}
		if got := EffectiveDiscoveryEndpoint(ConnectorRecord{Provider: "openai", Endpoint: "http://127.0.0.1:43210"}); got != "http://127.0.0.1:43210" {
			t.Fatalf("EffectiveDiscoveryEndpoint(openai custom loopback) = %q, want exact loopback", got)
		}
		if got := EffectiveDiscoveryEndpoint(ConnectorRecord{Provider: "openai", Endpoint: "https://custom-proxy.example.com"}); got != "https://custom-proxy.example.com" {
			t.Fatalf("EffectiveDiscoveryEndpoint(openai custom bare host) = %q, want exact custom host", got)
		}
		if got := EffectiveDiscoveryEndpoint(ConnectorRecord{Provider: "openai_compatible", Endpoint: "https://api.openai.com"}); got != "https://api.openai.com" {
			t.Fatalf("EffectiveDiscoveryEndpoint(openai_compatible) = %q, want exact endpoint", got)
		}
	})
}

func TestSunburstProfileProjectsPortraitSizeAndTransparentPNG(t *testing.T) {
	resolver, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	model, err := resolver.ResolveModelEntry("openai", "gpt-image-2.6-sunburst")
	if err != nil {
		t.Fatal(err)
	}
	row := &aicatalog.CatalogModelRecord{Model: model}
	image := ProjectCloudCapabilityProfile("openai", "image.generate", model.ModelID, nimillm.DialectOpenAIImages, row, nil).GetImage()
	if !slices.Contains(image.GetSupportedSizes(), "864x1152") || !slices.Contains(image.GetSupportedBackgrounds(), "transparent") ||
		!slices.Contains(image.GetSupportedOutputFormats(), "png") || !slices.Contains(image.GetSupportedOutputFormats(), "svg") {
		t.Fatalf("incomplete Sunburst image profile: %v", image)
	}
}

func TestCloudImageProfileAdvertisesOnlyReviewedSupportedOptions(t *testing.T) {
	row := &aicatalog.CatalogModelRecord{Model: aicatalog.ModelEntry{Profile: &aicatalog.ModelProfile{
		ImageSizes: []string{"1024x1536"}, ImageAspectRatios: []string{"3:4"}, ImageBackgrounds: []string{"transparent"},
	}}}

	image := ProjectCloudCapabilityProfile("openai", "image.generate", "gpt-image-2.6-flare", nimillm.DialectOpenAIImages, row, nil).GetImage()
	if !slices.Equal(image.GetSupportedSizes(), []string{"1024x1536"}) || len(image.GetSupportedAspectRatios()) != 0 || !slices.Equal(image.GetSupportedBackgrounds(), []string{"transparent"}) {
		t.Fatalf("projected OpenAI image options: %v", image)
	}
	for _, target := range []struct {
		provider, model, dialect string
		row                      *aicatalog.CatalogModelRecord
	}{
		{"openai_compatible", "future-image", nimillm.DialectOpenAIImages, nil},
		{"openai", "gpt-image-2.6-flare", nimillm.DialectOpenAIImages, nil},
		{"openai", "other-image", nimillm.DialectOpenAIImages, &aicatalog.CatalogModelRecord{}},
		{"gemini", "gemini-3.1-flash-image", nimillm.DialectGeminiImages, row},
	} {
		image := ProjectCloudCapabilityProfile(target.provider, "image.generate", target.model, target.dialect, target.row, nil).GetImage()
		if len(image.GetSupportedBackgrounds()) != 0 {
			t.Fatalf("%s/%s unexpectedly advertised %v", target.provider, target.model, image.GetSupportedBackgrounds())
		}
	}
}

func TestCloudOptionsShareLiveInventoryWithoutPassiveProbes(t *testing.T) {
	var hits atomic.Int32
	var reject atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if reject.Load() {
			http.Error(w, "rate limited", http.StatusTooManyRequests)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"models":[
			{"name":"models/fresh-text","displayName":"New text","inputTokenLimit":98304,"supportedGenerationMethods":["generateContent"]},
			{"name":"models/fresh-embed","supportedGenerationMethods":["embedContent"]},
			{"name":"models/fresh-unknown","supportedGenerationMethods":["newUnsupportedMethod"]},
			{"name":"models/fresh-empty","supportedGenerationMethods":[]},
			{"name":"models/fresh-bare"},
			{"name":"models/gemini-embedding-2"},
			{"name":"models/gemini-4-carbon","supportedGenerationMethods":["generateContent"]}
		]}`)
	}))
	defer server.Close()
	now := time.Now()
	store := NewConnectorStoreWithMemorySecrets(t.TempDir(), WithClock(func() time.Time { return now }))
	svc := New(slog.Default(), store, auditlog.New(128))
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true}))
	ctx := userContext("owner")
	create := func(provider, endpoint string) string {
		t.Helper()
		response, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: provider, Endpoint: endpoint, ApiKey: "test-key"})
		if err != nil {
			t.Fatal(err)
		}
		return response.GetConnector().GetConnectorId()
	}
	conn := create("gemini", server.URL+"/v1beta/openai")
	read := func(ref, capability, search string, refresh bool) []AIConfigCloudTargetOption {
		t.Helper()
		opts, _, err := ListAIConfigCloudTargetOptions(ctx, store, svc.modelCatalogResolver(), "owner", &runtimev1.AIConfigCloudTargetOptionsQuery{
			ConnectorRef: ref, CapabilityContract: capability, Search: search, RefreshLive: refresh,
		}, 100)
		if err != nil {
			t.Fatal(err)
		}
		return opts
	}
	if got := read(conn, "text.generate", "fresh-", false); len(got) != 0 || hits.Load() != 0 {
		t.Fatalf("cold read: %v, requests=%d", got, hits.Load())
	}
	fresh := read(conn, "text.generate", "fresh-", true)
	if len(fresh) != 2 || hits.Load() != 1 {
		t.Fatalf("text candidates: %+v hits=%d", fresh, hits.Load())
	}
	textRow := read(conn, "text.generate", "fresh-text", false)
	if len(textRow) != 1 || textRow[0].Label != "New text" ||
		textRow[0].Target.GetTargetSource() != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED ||
		!slices.Contains(textRow[0].SupportedFeatures, "input.image") || textRow[0].CapabilityProfile.GetContextWindowTokens() != 98304 {
		t.Fatalf("discovered projection: %+v", textRow)
	}
	if got := read(conn, "text.embed", "fresh-", false); len(got) != 2 {
		t.Fatalf("embedding candidates: %v", got)
	}
	if got := read(conn, "text.generate", "gemini-embedding-2", false); len(got) != 0 {
		t.Fatal("bare ID overrode catalog type")
	}
	if got := read(conn, "text.generate", "gemini-4-carbon", false); len(got) != 1 || got[0].Target.WireDialect != nimillm.DialectGeminiGenerateContent {
		t.Fatalf("proxy inherited an official protocol override: %+v", got)
	}
	live, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{ConnectorId: conn, Mode: runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE})
	if err != nil || hits.Load() != 1 {
		t.Fatalf("LIVE failed to reuse options cache: %v, hits=%d", err, hits.Load())
	}
	bare := false
	for _, model := range live.Models {
		switch model.ProviderModelId {
		case "fresh-unknown", "fresh-empty":
			t.Fatalf("unsupported declaration admitted: %v", model)
		case "fresh-bare":
			bare = true
			if len(model.Capabilities) != 0 {
				t.Fatalf("manufactured capabilities: %v", model.Capabilities)
			}
		}
	}
	if !bare {
		t.Fatal("missing ID-only model")
	}
	snapshot, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{ConnectorId: conn})
	if err != nil {
		t.Fatal(err)
	}
	for _, model := range snapshot.Models {
		if model.ProviderModelId == "fresh-text" {
			t.Fatal("LIVE polluted SNAPSHOT")
		}
	}
	reject.Store(true)
	query := &runtimev1.AIConfigCloudTargetOptionsQuery{ConnectorRef: conn, CapabilityContract: "text.generate", RefreshLive: true}
	if _, _, err := ListAIConfigCloudTargetOptions(ctx, store, svc.modelCatalogResolver(), "other", query, 100); status.Code(err) != codes.NotFound || hits.Load() != 1 {
		t.Fatalf("foreign owner: %v, hits=%d", err, hits.Load())
	}
	if _, _, err := ListAIConfigCloudTargetOptions(ctx, store, svc.modelCatalogResolver(), "owner", query, 100); err == nil || hits.Load() != 2 {
		t.Fatalf("refresh hid failure: %v, hits=%d", err, hits.Load())
	} else if _, ok := grpcerr.ExtractReasonCode(err); !ok {
		t.Fatalf("untyped failure %v", err)
	}
	if got := read(conn, "text.generate", "fresh-text", false); len(got) != 1 {
		t.Fatal("failed refresh discarded cache")
	}
	now = now.Add(6 * time.Minute)
	if got := read(conn, "text.generate", "fresh-text", false); len(got) != 0 || hits.Load() != 2 {
		t.Fatalf("expired passive read %v hits=%d", got, hits.Load())
	}
	reject.Store(false)
	_, err = svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{ConnectorId: conn, Mode: runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE})
	if err != nil || len(read(conn, "text.generate", "fresh-text", false)) != 1 || hits.Load() != 3 {
		t.Fatalf("options did not reuse LIVE: %v", err)
	}
	secret := "different-test-key"
	if _, err := store.Update(conn, ConnectorMutations{SecretPayload: &secret}); err != nil {
		t.Fatal(err)
	}
	if got := read(conn, "text.generate", "fresh-text", false); len(got) != 0 || hits.Load() != 3 {
		t.Fatal("rotated credentials reused inventory")
	}
}

func TestCloudOptionsSearchBeforeLimitAndRankExactThenCatalog(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("owner")
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "gemini", ApiKey: "test-key"})
	if err != nil {
		t.Fatal(err)
	}
	store := svc.Store()
	record, _, err := store.Get(created.Connector.ConnectorId)
	if err != nil {
		t.Fatal(err)
	}
	// Seed a large inventory at the official endpoint without contacting a provider.
	entry := liveDiscoveryCacheEntry{ownerID: record.OwnerID, provider: record.Provider, endpoint: EffectiveDiscoveryEndpoint(record), credentialRevision: record.CredentialRevision, expiresAt: time.Now().Add(time.Hour)}
	for i := range 500 {
		id := fmt.Sprintf("a-%03d", i)
		entry.models = append(entry.models, nimillm.ProbeModel{ModelID: id, ModelLabel: id, Available: true})
	}
	entry.models = append(entry.models, nimillm.ProbeModel{ModelID: "gemini", ModelLabel: "Z", Available: true})
	store.discoveryCache[record.ConnectorID] = entry
	query := &runtimev1.AIConfigCloudTargetOptionsQuery{ConnectorRef: record.ConnectorID, CapabilityContract: "text.generate"}
	read := func(search string, wantTruncated bool) []AIConfigCloudTargetOption {
		t.Helper()
		query.Search = search
		opts, truncated, err := ListAIConfigCloudTargetOptions(ctx, store, svc.modelCatalogResolver(), "owner", query, 100)
		if err != nil || truncated != wantTruncated {
			t.Fatalf("search %q: %v, truncated=%v", search, err, truncated)
		}
		return opts
	}
	if got := read("", true); len(got) != 100 || got[0].Target.ModelId != ProviderCatalog["gemini"].DefaultTextModel || got[0].Target.TargetSource != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG || got[99].Target.TargetSource != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED {
		t.Fatalf("catalog priority lost, got %d", len(got))
	}
	if got := read("GEMINI", true); got[0].Target.ModelId != "gemini" {
		t.Fatalf("exact match lost: %v", got[0].Target)
	}
	if got := read("a-499", false); len(got) != 1 || got[0].Target.ModelId != "a-499" {
		t.Fatalf("search missed last row %v", got)
	}
}

func TestDiscoveredAzureTargetsUseTheConnectorsDeployment(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("owner")
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "azure", Endpoint: "https://example.openai.azure.com/openai/v1", ApiKey: "test-key",
	})
	if err != nil {
		t.Fatal(err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	_, err = svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: connectorID,
		AzureDeployments: &runtimev1.ConnectorAzureDeployments{
			Deployments: []*runtimev1.ConnectorAzureDeployment{{ProviderModelId: "new-mapped", DeploymentName: "deployment-1"}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	record, _, err := svc.store.Get(connectorID)
	if err != nil {
		t.Fatal(err)
	}
	svc.store.discoveryCache[connectorID] = liveDiscoveryCacheEntry{
		ownerID: record.OwnerID, provider: record.Provider, endpoint: EffectiveDiscoveryEndpoint(record), credentialRevision: record.CredentialRevision, expiresAt: time.Now().Add(time.Minute),
		models: []nimillm.ProbeModel{
			{ModelID: "new-mapped", ModelLabel: "Mapped", Available: true},
			{ModelID: "new-missing", ModelLabel: "Missing", Available: true},
		},
	}
	options, _, err := ListAIConfigCloudTargetOptions(ctx, svc.store, svc.modelCatalogResolver(), "owner", &runtimev1.AIConfigCloudTargetOptionsQuery{
		CapabilityContract: "text.generate", ConnectorRef: connectorID, Search: "new-",
	}, 100)
	if err != nil || len(options) != 2 {
		t.Fatalf("Azure options: %v err=%v", options, err)
	}
	if options[0].State != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY || options[0].Target.ProviderBindingId != "deployment-1" ||
		options[1].State != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED || !slices.Contains(options[1].Reasons, runtimev1.ReasonCode_AI_CONFIG_INVALID) {
		t.Fatalf("Azure deployment projection: %+v", options)
	}
}

func TestAnthropicReasoningCacheIsSharedWithEffectiveSelectionsAndExpiresPassively(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[
			{"id":"test-precise","type":"model","capabilities":{"effort":{"supported":true,"low":{"supported":true},"high":{"supported":true},"max":{"supported":true}},"thinking":{"supported":true,"types":{"adaptive":{"supported":true},"disabled":{"supported":false}}}}},
			{"id":"test-off","type":"model","capabilities":{"thinking":{"supported":false}}},
			{"id":"test-manual","type":"model","capabilities":{"thinking":{"supported":true,"types":{"enabled":{"supported":true}}}}}
		]}`)
	}))
	defer srv.Close()
	now := time.Now()
	store := NewConnectorStoreWithMemorySecrets(t.TempDir(), WithClock(func() time.Time { return now }))
	svc := New(slog.Default(), store, auditlog.New(64))
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true}))
	ctx := userContext("owner")
	conn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "anthropic", Endpoint: srv.URL, ApiKey: "demo"})
	if err != nil {
		t.Fatal(err)
	}
	id := conn.Connector.ConnectorId
	query := &runtimev1.AIConfigCloudTargetOptionsQuery{ConnectorRef: id, CapabilityContract: "text.generate", RefreshLive: true, Search: "test-"}
	options, _, err := ListAIConfigCloudTargetOptions(ctx, store, svc.modelCatalogResolver(), "owner", query, 100)
	if err != nil || len(options) != 3 {
		t.Fatalf("unexpected options=%v err=%v", options, err)
	}
	manual := options[0].CapabilityProfile.GetText().GetReasoning()
	if !manual.GetSupportsBudget() || !manual.GetSupportsRequired() || manual.GetSupportsAdaptive() || len(manual.GetEfforts()) != 0 {
		t.Fatalf("manual budget projection: %v", manual)
	}
	off := options[1].CapabilityProfile.GetText().GetReasoning()
	if off.GetSupportsRequired() || off.GetSupportsAdaptive() || len(off.GetEfforts()) > 0 {
		t.Fatalf("disabled projection: %v", off)
	}
	for _, option := range options {
		if option.Target.ModelId != "test-precise" {
			continue
		}
		observed := option.CapabilityProfile.GetText().GetReasoning()
		if observed.GetSupportsDisabled() || observed.GetSupportsRequired() || !observed.GetSupportsAdaptive() || !slices.Equal(observed.GetEfforts(), []string{"model-default", "low", "high", "maximum"}) {
			t.Fatalf("unexpected discovery controls: %v", observed)
		}
		resolved := func() *runtimev1.ReasoningInputCapabilities {
			t.Helper()
			res, err := ResolveAccountCloudTarget(store, svc.modelCatalogResolver(), "owner", "text.generate", id, option.Target)
			if err != nil || res.CatalogModel != nil {
				t.Fatalf("resolve=%v err=%v", res.CatalogModel, err)
			}
			return res.CapabilityProfile.GetText().GetReasoning()
		}
		if got := resolved(); !slices.Equal(got.GetEfforts(), observed.GetEfforts()) {
			t.Fatalf("warm controls: %v", got)
		}
		now = now.Add(time.Hour)
		if got := resolved(); !slices.Contains(got.GetEfforts(), "xhigh") || !slices.Contains(got.GetEfforts(), "maximum") {
			t.Fatalf("expired controls: %v", got)
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("passive reads made %d extra provider requests", hits.Load()-1)
	}
}

func TestCloudReasoningFollowsLiveThenCatalogThenDialect(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	row := FindCatalogModelByProviderModelID(svc.modelCatalogResolver(), "owner", "gemini", "gemini-4-carbon")

	project := func(row *aicatalog.CatalogModelRecord, live *nimillm.ProbeModel) *runtimev1.ReasoningInputCapabilities {
		return ProjectCloudCapabilityProfile("gemini", "text.generate", "gemini-4-carbon", nimillm.DialectGeminiGenerateContent, row, live).GetText().GetReasoning()
	}
	if got := project(row, nil); !slices.Equal(got.GetEfforts(), []string{"low", "medium", "high"}) || got.SupportsDisabled {
		t.Fatalf("reviewed: %v", got)
	}
	if got := project(row, &nimillm.ProbeModel{Reasoning: &runtimev1.ReasoningInputCapabilities{SupportsRequired: true, SupportsDisabled: false, Efforts: []string{"maximum", "xhigh"}}}); !slices.Equal(got.GetEfforts(), []string{"xhigh"}) || got.SupportsDisabled {
		t.Fatalf("live intersection: %v", got)
	}
	if got := project(nil, nil); !slices.Contains(got.GetEfforts(), "xhigh") || slices.Contains(got.GetEfforts(), "maximum") {
		t.Fatalf("unlisted: %v", got)
	}
}

func TestGeminiCuratedTextChoicesAndDirectControls(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("catalog-owner")
	c, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "gemini", ApiKey: "test"})
	if err != nil {
		t.Fatal(err)
	}
	ref := c.Connector.ConnectorId
	rows, truncated, err := ListAIConfigCloudTargetOptions(ctx, svc.Store(), svc.modelCatalogResolver(), "catalog-owner",
		&runtimev1.AIConfigCloudTargetOptionsQuery{ConnectorRef: ref, CapabilityContract: "text.generate"}, 100)
	if err != nil || truncated || len(rows) != 4 || rows[0].Target.ModelId != "gemini-4-hydrogen" {
		t.Fatalf("cold choices: %v, %v", rows, err)
	}
	expected := map[string][]string{
		"gemini-4-carbon":       {"low", "medium", "high"},
		"gemini-4-hydrogen":     {"low", "medium", "high", "xhigh"},
		"gemini-4-neon":         {"low", "medium", "high", "xhigh"},
		"gemini-3.5-flash-lite": {"minimal", "low", "medium", "high"},
	}
	for _, row := range rows {
		model := row.Target.ModelId
		if row.Target.TargetSource != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG ||
			row.Target.WireDialect != nimillm.DialectGeminiGenerateContent || row.CapabilityProfile.GetContextWindowTokens() != 1048576 ||
			!slices.Contains(row.SupportedFeatures, "input.pdf") {
			t.Fatalf("profile of %s: %v", model, row)
		}
		if got := row.CapabilityProfile.GetText().GetReasoning(); !slices.Equal(got.GetEfforts(), expected[model]) || got.GetSupportsDisabled() || got.GetSupportsBudget() {
			t.Fatalf("controls for %s: %v", model, got)
		}
		delete(expected, model)
	}
	if len(expected) > 0 {
		t.Fatalf("missing %v", expected)
	}
	direct, err := ValidateAIConfigCloudSelection(svc.Store(), svc.modelCatalogResolver(), "catalog-owner", "text.generate", ref,
		&runtimev1.CloudModelTarget{Provider: "gemini", ModelId: "gemini-4-neon", TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT})
	if err != nil || direct.Target.GetTargetSource() != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT || direct.CatalogModel == nil ||
		direct.CapabilityProfile.GetText().GetReasoning().GetSupportsDisabled() {
		t.Fatalf("manual target: %v %v", direct, err)
	}
}

func TestDeploymentTargetUsesCatalogProtocolWithoutAssumingEndpointMetadata(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("deploy")
	rec, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "bedrock", Endpoint: "https://bedrock-runtime.us-east-1.amazonaws.com", ApiKey: "test"})
	if err != nil {
		t.Fatal(err)
	}
	const model = "anthropic.claude-sonnet-5-5"
	ref := rec.Connector.ConnectorId
	options, _, err := ListAIConfigCloudTargetOptions(ctx, svc.Store(), svc.modelCatalogResolver(), "deploy",
		&runtimev1.AIConfigCloudTargetOptionsQuery{ConnectorRef: ref, CapabilityContract: "text.generate", Search: model}, 100)
	if err != nil || len(options) != 1 || options[0].Target.GetWireDialect() != nimillm.DialectAnthropicMessages || options[0].CapabilityProfile.ContextWindowTokens != nil {
		t.Fatalf("deployment choices: %v %v", options, err)
	}
	selection, err := ResolveAccountCloudTarget(svc.Store(), svc.modelCatalogResolver(), "deploy", "text.generate", ref,
		&runtimev1.CloudModelTarget{Provider: "bedrock", ModelId: model, ProviderBindingId: "us." + model, TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT})
	if err != nil || selection.Target.GetWireDialect() != nimillm.DialectAnthropicMessages || selection.CatalogModel != nil {
		t.Fatalf("deployment resolution: %v %v", selection, err)
	}
}

// Exercise the embedded provider rows through the same protocol projection
// as the picker. An advertised level must survive the dialect intersection.
func TestCuratedCloudTextRowsMatchTheirWireControlsAndDisplayDefaults(t *testing.T) {
	catalog := newTestServiceWithModelCatalog(t).modelCatalogResolver()
	for _, provider := range catalog.ListProviders() {
		models, _, err := catalog.ListCatalogModelsForProvider(provider.Provider)
		if err != nil {
			t.Fatal(err)
		}
		first := ProviderCatalog[provider.Provider].DefaultTextModel
		found := first == ""
		for i := range models {
			row := &models[i]
			if !slices.Contains(row.Model.Capabilities, "text.generate") {
				continue
			}
			id := catalogProviderModelID(row.Model)
			if first == id {
				found = true
			}
			profile := ProjectCloudCapabilityProfile(provider.Provider, "text.generate", id, "", row, nil)
			available, resolved := DeriveCloudDialectFeatures(provider.Provider, "text.generate", profile.GetWireDialect(), id, row)
			for _, feature := range row.Model.Features {
				if !resolved || !slices.Contains(available, feature) {
					t.Errorf("%s/%s: %s cannot encode %s", provider.Provider, id, profile.GetWireDialect(), feature)
				}
			}
			if row.Model.Profile == nil || row.Model.Profile.Reasoning == nil {
				continue
			}
			want := row.Model.Profile.Reasoning
			got := profile.GetText().GetReasoning()
			if got == nil || got.SupportsDisabled != want.SupportsDisabled || got.SupportsRequired != want.SupportsRequired ||
				got.SupportsAdaptive != want.SupportsAdaptive || got.SupportsBudget != want.SupportsBudget ||
				!slices.EqualFunc(got.Efforts, want.Efforts, func(a, b string) bool { return a == strings.ReplaceAll(b, "_", "-") }) {
				t.Errorf("%s/%s (%s) reasoning lost in projection: got %v, source %v", provider.Provider, id, profile.GetWireDialect(), got, want)
			}
		}
		if !found || first != provider.DefaultTextModel {
			t.Errorf("%s default %q does not match an executable text row or snapshot %q", provider.Provider, first, provider.DefaultTextModel)
		}
	}
}

func TestFluxCatalogSelectsEachVideoWireAndInputModes(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("catalog-owner")
	conn, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "flux", ApiKey: "test"})
	if err != nil {
		t.Fatal(err)
	}
	rows, _, err := ListAIConfigCloudTargetOptions(ctx, svc.Store(), svc.modelCatalogResolver(), "catalog-owner", &runtimev1.AIConfigCloudTargetOptionsQuery{
		ConnectorRef: conn.Connector.ConnectorId, CapabilityContract: "video.generate",
	}, 100)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"flux-3.1-video": nimillm.DialectFluxReferenceVideo, "flux-3-video": nimillm.DialectFluxAsync}
	for _, row := range rows {
		model := row.Target.ModelId
		dialect, ok := want[model]
		if !ok {
			continue
		}
		modes := row.CapabilityProfile.GetVideo().GetSupportedModes()
		reference := dialect == nimillm.DialectFluxReferenceVideo
		if row.Target.GetWireDialect() != dialect || slices.Contains(modes, "i2v_reference") != reference || slices.Contains(modes, "i2v_first_last") == reference {
			t.Fatalf("%s: %s, modes %v", model, row.Target.GetWireDialect(), modes)
		}
		delete(want, model)
	}
	if len(want) > 0 {
		t.Fatalf("missing video routes %v", want)
	}
}
