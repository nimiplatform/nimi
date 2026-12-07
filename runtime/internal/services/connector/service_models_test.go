package connector

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestListConnectorModelsRemoteUsesCatalogWithoutOutbound(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		http.NotFound(w, r)
	}))
	t.Cleanup(server.Close)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		Providers: map[string]nimillm.ProviderCredentials{
			"openai": {BaseURL: server.URL, APIKey: "cloud-key"},
		},
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Endpoint: server.URL,
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	if connectorID == "" {
		t.Fatalf("expected connector id")
	}
	resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	if len(resp.GetModels()) == 0 {
		t.Fatalf("expected catalog-derived model list")
	}
	foundSpeechModel := false
	for _, model := range resp.GetModels() {
		if model.GetProviderModelId() == "gpt-4o-mini-tts" {
			foundSpeechModel = true
			break
		}
	}
	if !foundSpeechModel {
		t.Fatalf("expected openai catalog model gpt-4o-mini-tts in response")
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("expected zero upstream calls for YAML-only model listing, got %d", got)
	}
}

func TestListConnectorModelsProjectsRemoteCatalogIdentity(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: created.GetConnector().GetConnectorId(),
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	var found *runtimev1.ConnectorModelDescriptor
	for _, model := range resp.GetModels() {
		if model.GetProviderModelId() == "gpt-4o-mini-tts" {
			found = model
			break
		}
	}
	if found == nil {
		t.Fatal("expected gpt-4o-mini-tts model")
	}
	if found.GetModelLabel() != "gpt-4o-mini-tts" {
		t.Fatalf("model_label = %q want %q", found.GetModelLabel(), "gpt-4o-mini-tts")
	}
	if found.GetProvider() != "openai" {
		t.Fatalf("provider = %q", found.GetProvider())
	}
	if found.GetTargetSource() != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG {
		t.Fatalf("target_source = %v, want CATALOG", found.GetTargetSource())
	}
	if found.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		t.Fatalf("verification_state = %v, want VERIFIED", found.GetVerificationState())
	}
	if found.GetDefaultWireDialectByCapability()["audio.synthesize"] != "openai.audio_speech" {
		t.Fatalf("default_wire_dialect_by_capability = %v", found.GetDefaultWireDialectByCapability())
	}
	if len(found.GetSelectableDialects()) == 0 {
		t.Fatalf("selectable_dialects missing: %#v", found)
	}
}

func TestListConnectorModelsCanonicalizesAliasesByExecutableProviderModelID(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "volcengine",
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: created.GetConnector().GetConnectorId(),
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	const providerModelID = "doubao-seed-2-0-pro-260215"
	var matches []*runtimev1.ConnectorModelDescriptor
	for _, model := range resp.GetModels() {
		if model.GetProviderModelId() == providerModelID {
			matches = append(matches, model)
		}
	}
	if len(matches) != 1 {
		t.Fatalf("provider_model_id %q projected %d descriptors, want 1", providerModelID, len(matches))
	}
	found := matches[0]
	if found.GetModelLabel() != providerModelID {
		t.Fatalf("model_label = %q want canonical catalog model label %q", found.GetModelLabel(), providerModelID)
	}
	if found.GetTargetSource() != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG {
		t.Fatalf("target_source = %v, want CATALOG", found.GetTargetSource())
	}
	if len(found.GetDefaultWireDialectByCapability()) == 0 {
		t.Fatalf("default_wire_dialect_by_capability missing: %#v", found)
	}
}

func TestListConnectorModelsDashScopeAliasHasOneExecutableTarget(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("user-1")
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "dashscope",
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: created.GetConnector().GetConnectorId(),
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	seen := make(map[string]*runtimev1.ConnectorModelDescriptor, len(resp.GetModels()))
	for _, model := range resp.GetModels() {
		pid := strings.TrimSpace(model.GetProviderModelId())
		if pid == "" {
			t.Fatalf("empty provider_model_id in descriptor: %#v", model)
		}
		if prev, dup := seen[pid]; dup {
			t.Fatalf("duplicate provider_model_id %q: %q and %q", pid, prev.GetModelLabel(), model.GetModelLabel())
		}
		seen[pid] = model
	}
	found := seen["qwen3.8-flash"]
	if found == nil {
		t.Fatalf("expected qwen3.8-flash in dashscope models")
	}
	capabilities := map[string]bool{}
	for _, capability := range found.GetCapabilities() {
		capabilities[strings.TrimSpace(capability)] = true
	}
	if !capabilities["text.generate"] {
		t.Fatalf("canonical descriptor capabilities = %v", found.GetCapabilities())
	}
	if found.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		t.Fatalf("official dashscope model verification_state = %v, want VERIFIED", found.GetVerificationState())
	}
}

func TestListConnectorModelsCustomEndpointDowngradesVerificationState(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	customEndpoint := "https://custom-proxy.example.test/v1"
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	official := connectorModelDescriptorByID(t, svc, ctx, connectorID, "gpt-4o-mini-tts")
	if official.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		t.Fatalf("official default endpoint verification_state = %v, want VERIFIED", official.GetVerificationState())
	}
	_, err = svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: connectorID,
		Endpoint:    &customEndpoint,
	})
	if err != nil {
		t.Fatalf("UpdateConnector endpoint: %v", err)
	}
	custom := connectorModelDescriptorByID(t, svc, ctx, connectorID, "gpt-4o-mini-tts")
	if custom.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("custom endpoint verification_state = %v, want UNVERIFIED", custom.GetVerificationState())
	}
}

func connectorModelDescriptorByID(t *testing.T, svc *Service, ctx context.Context, connectorID string, providerModelID string) *runtimev1.ConnectorModelDescriptor {
	t.Helper()
	resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	for _, model := range resp.GetModels() {
		if model.GetProviderModelId() == providerModelID {
			return model
		}
	}
	t.Fatalf("provider model %q not found", providerModelID)
	return nil
}

func TestListConnectorModelsDashScopeIncludesRepresentativeImageModels(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "dashscope",
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	if connectorID == "" {
		t.Fatalf("expected connector id")
	}
	resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	if len(resp.GetModels()) == 0 {
		t.Fatalf("expected dashscope catalog-derived model list")
	}
	expectedImageModels := map[string]bool{"qwen-image-2.0-pro": true, "qwen-image-2.0": true, "z-image-turbo": true, "wan2.6-t2i": true, "wan2.7-image-pro": true, "wan2.7-image": true, "flux-schnell": true, "flux-dev": true, "flux-merged": true}
	foundImageModels := map[string]bool{}
	foundVoiceWorkflowCapabilities := map[string]string{}
	foundSpeechSynthesizeModels := map[string]bool{}
	foundRetiredDesignModels := map[string]bool{}
	for _, model := range resp.GetModels() {
		modelID := strings.TrimSpace(model.GetModelLabel())
		switch model.GetProviderModelId() {
		case "qwen3-tts-vd-2026-01-26", "qwen3-tts-vd-realtime-2026-01-15":
			foundRetiredDesignModels[model.GetProviderModelId()] = true
		}
		for _, capability := range model.GetCapabilities() {
			switch strings.TrimSpace(capability) {
			case "audio.synthesize":
				switch modelID {
				case "cosyvoice-v3.5-flash", "qwen3-tts-flash":
					foundSpeechSynthesizeModels[modelID] = true
				}
			case "image.generate":
				if !expectedImageModels[modelID] {
					continue
				}
				foundImageModels[modelID] = true
			case "voice.create":
				foundVoiceWorkflowCapabilities[modelID] = strings.TrimSpace(capability)
			}
		}
	}
	if len(foundImageModels) != len(expectedImageModels) {
		t.Fatalf("expected representative dashscope image models %v, found %v", expectedImageModels, foundImageModels)
	}
	if !foundSpeechSynthesizeModels["cosyvoice-v3.5-flash"] || !foundSpeechSynthesizeModels["qwen3-tts-flash"] {
		t.Fatalf("expected representative dashscope audio.synthesize models, found %v", foundSpeechSynthesizeModels)
	}
	if foundVoiceWorkflowCapabilities["qwen3-tts-vc"] != "" {
		t.Fatal("retired VC creation remains available")
	}
	if len(foundRetiredDesignModels) != 0 {
		t.Fatalf("retired design synthesis models still advertised: %v", foundRetiredDesignModels)
	}
	for _, model := range []string{"qwen-audio-3.0-tts-plus", "qwen-audio-3.0-tts-flash", "cosyvoice-v3.5-plus", "cosyvoice-v3.5-flash"} {
		if foundVoiceWorkflowCapabilities[model] != "voice.create" {
			t.Fatalf("active voice creation missing for %s", model)
		}
	}
}
func TestListConnectorModelsForceRefreshIsNoOpAndDoesNotOutbound(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		http.NotFound(w, r)
	}))
	t.Cleanup(server.Close)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		Providers: map[string]nimillm.ProviderCredentials{
			"openai": {BaseURL: server.URL, APIKey: "cloud-key"},
		},
		AllowLoopbackEndpoint: true,
	}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Endpoint: server.URL,
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	first, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels first: %v", err)
	}
	refreshed, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId:  connectorID,
		PageSize:     200,
		ForceRefresh: true,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels force_refresh: %v", err)
	}
	if len(first.GetModels()) != len(refreshed.GetModels()) {
		t.Fatalf("force_refresh should return same catalog-derived model count: first=%d refreshed=%d", len(first.GetModels()), len(refreshed.GetModels()))
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("force_refresh must not trigger outbound discovery, got %d upstream calls", got)
	}
}
func TestListConnectorModelsDynamicProviderForceRefreshIsNoOp(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":"openai/gpt-4.1","architecture":{"input_modalities":["text"],"output_modalities":["text"],"modality":"text->text"}},{"id":"openai/text-embedding-3-large","architecture":{"input_modalities":["text"],"output_modalities":["embeddings"],"modality":"text->embeddings"}}]}`))
	}))
	t.Cleanup(server.Close)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		Providers: map[string]nimillm.ProviderCredentials{
			"openrouter": {BaseURL: server.URL, APIKey: "cloud-key"},
		},
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openrouter",
		Endpoint: server.URL,
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	first, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels first: %v", err)
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("expected dynamic provider ListConnectorModels to use snapshot without outbound, got %d upstream calls", got)
	}
	second, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels second: %v", err)
	}
	if len(second.GetModels()) != len(first.GetModels()) {
		t.Fatalf("expected stable catalog-derived model count on second call")
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("expected second snapshot read to avoid outbound, got %d upstream calls", got)
	}
	refreshed, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId:  connectorID,
		PageSize:     200,
		ForceRefresh: true,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels force_refresh: %v", err)
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("force_refresh must not trigger dynamic discovery, got %d upstream calls", got)
	}
	if len(refreshed.GetModels()) != len(first.GetModels()) {
		t.Fatalf("force_refresh should preserve catalog-derived model count: first=%d refreshed=%d", len(first.GetModels()), len(refreshed.GetModels()))
	}
}
func TestListConnectorModelsFireworksUsesSnapshotWithoutAccountModelsEndpoint(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path != "/v1/accounts/fireworks/models" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"models":[{"name":"accounts/fireworks/models/deepseek-v3","displayName":"DeepSeek V3","state":"READY","supportsImageInput":false,"baseModelDetails":{"modelType":"chat"}},{"name":"accounts/fireworks/models/qwen3-vl","displayName":"Qwen3 VL","state":"READY","supportsImageInput":true,"baseModelDetails":{"modelType":"chat"}}]}`))
	}))
	t.Cleanup(server.Close)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		Providers: map[string]nimillm.ProviderCredentials{
			"fireworks": {BaseURL: server.URL + "/inference/v1", APIKey: "cloud-key"},
		},
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "fireworks",
		Endpoint: server.URL + "/inference/v1",
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	if _, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    200,
	}); err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("expected fireworks ListConnectorModels to use snapshot without account models probe, got %d upstream calls", got)
	}
}
func TestTestConnectorRemoteStillProbesOutbound(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		hits.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(server.Close)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		Providers: map[string]nimillm.ProviderCredentials{
			"openai": {BaseURL: server.URL, APIKey: "cloud-key"},
		},
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Endpoint: server.URL,
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	resp, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{
		ConnectorId: created.GetConnector().GetConnectorId(),
	})
	if err != nil {
		t.Fatalf("TestConnector: %v", err)
	}
	if !resp.GetAck().GetOk() {
		t.Fatalf("expected probe success")
	}
	if got := hits.Load(); got != 1 {
		t.Fatalf("expected exactly one outbound probe during TestConnector, got %d", got)
	}
}

func TestTestConnectorRemotePropagatesProviderAuthFailure(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"message":"API key not valid. Please pass a valid API key."}}`)
	}))
	t.Cleanup(server.Close)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		Providers: map[string]nimillm.ProviderCredentials{
			"openai": {BaseURL: server.URL, APIKey: "cloud-key"},
		},
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Endpoint: server.URL,
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	resp, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{
		ConnectorId: created.GetConnector().GetConnectorId(),
	})
	if err != nil {
		t.Fatalf("TestConnector: %v", err)
	}
	if resp.GetAck().GetOk() {
		t.Fatalf("expected probe failure")
	}
	if resp.GetAck().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		t.Fatalf("expected AI_PROVIDER_AUTH_FAILED, got %v", resp.GetAck().GetReasonCode())
	}
}

func TestConnectorCheckAllowsColdResponseBeyondFourSecondsAndHonorsCallerDeadline(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(4200 * time.Millisecond):
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"data":[]}`)
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(server.Close)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		Providers:   map[string]nimillm.ProviderCredentials{"openai": {BaseURL: server.URL}},
		HTTPTimeout: 10 * time.Second, AllowLoopbackEndpoint: true,
	}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "openai", Endpoint: server.URL, ApiKey: "test-key"})
	if err != nil {
		t.Fatal(err)
	}
	request := &runtimev1.TestConnectorRequest{ConnectorId: created.GetConnector().GetConnectorId()}
	result, err := svc.TestConnector(ctx, request)
	if err != nil || !result.GetAck().GetOk() {
		t.Fatalf("reachable delayed endpoint rejected: %v %v", result, err)
	}
	bounded, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	started := time.Now()
	result, err = svc.TestConnector(bounded, request)
	if err != nil || result.GetAck().GetOk() || time.Since(started) > time.Second {
		t.Fatalf("caller deadline not preserved: %v %v", result, err)
	}
	if result.GetAck().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
		t.Fatalf("timeout reason changed: %v", result.GetAck())
	}
}

func TestTestConnectorQwenOAuthUsesBearerTokenThroughOpenAICompatibleProvider(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	var capturedAuthorization string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		capturedAuthorization = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"qwen-max","object":"model"}]}`)
	}))
	t.Cleanup(server.Close)
	svc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		Providers: map[string]nimillm.ProviderCredentials{
			"openai_compatible": {BaseURL: server.URL + "/v1", APIKey: "cloud-key"},
		},
		HTTPTimeout:           5 * time.Second,
		AllowLoopbackEndpoint: true,
	}))
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider:            "openai_compatible",
		Endpoint:            server.URL + "/v1",
		AuthKind:            runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED,
		ProviderAuthProfile: "qwen_oauth",
		CredentialJson:      `{"access_token":"qwen-oauth-token"}`,
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	resp, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{
		ConnectorId: created.GetConnector().GetConnectorId(),
	})
	if err != nil {
		t.Fatalf("TestConnector: %v", err)
	}
	if !resp.GetAck().GetOk() {
		t.Fatalf("expected probe success, got reason=%v", resp.GetAck().GetReasonCode())
	}
	if capturedAuthorization != "Bearer qwen-oauth-token" {
		t.Fatalf("expected bearer oauth token, got %q", capturedAuthorization)
	}
}
func TestTestConnectorSystemOwnedRemoteFailsClosedWithoutCloudProvider(t *testing.T) {
	svc := newTestService(t)
	if _, err := svc.store.Create(ConnectorRecord{
		ConnectorID: "sys-openai",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:     "system",
		Provider:    "openai",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "system-key"); err != nil {
		t.Fatalf("create system connector: %v", err)
	}
	resp, err := svc.TestConnector(context.Background(), &runtimev1.TestConnectorRequest{
		ConnectorId: "sys-openai",
	})
	if err != nil {
		t.Fatalf("TestConnector: %v", err)
	}
	if resp.GetAck().GetOk() {
		t.Fatalf("expected system-owned remote connector probe to fail closed without cloud provider")
	}
	if resp.GetAck().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE {
		t.Fatalf("expected AI_PROVIDER_UNAVAILABLE, got %v", resp.GetAck().GetReasonCode())
	}
}
func TestTestConnectorInvalidKindFailsClosed(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	_, err := svc.store.Create(ConnectorRecord{
		ConnectorID: "invalid-kind",
		Kind:        runtimev1.ConnectorKind(99),
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:     "system",
		Provider:    "local",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "")
	if err != nil {
		t.Fatalf("seed invalid kind connector: %v", err)
	}
	resp, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{ConnectorId: "invalid-kind"})
	if err != nil {
		t.Fatalf("TestConnector invalid kind: %v", err)
	}
	if resp.GetAck().GetOk() {
		t.Fatalf("expected invalid kind connector to fail closed")
	}
	if resp.GetAck().GetReasonCode() != runtimev1.ReasonCode_AI_CONNECTOR_INVALID {
		t.Fatalf("expected AI_CONNECTOR_INVALID, got %v", resp.GetAck().GetReasonCode())
	}
}
func TestListConnectorModelsInvalidKindFailsClosed(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	_, err := svc.store.Create(ConnectorRecord{
		ConnectorID: "invalid-kind",
		Kind:        runtimev1.ConnectorKind(99),
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:     "system",
		Provider:    "local",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "")
	if err != nil {
		t.Fatalf("seed invalid kind connector: %v", err)
	}
	_, err = svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: "invalid-kind",
		PageSize:    20,
	})
	if err == nil {
		t.Fatalf("expected invalid kind connector model listing to fail closed")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.FailedPrecondition {
		t.Fatalf("expected FailedPrecondition, got %v", st.Code())
	}
	if st.Message() != runtimev1.ReasonCode_AI_CONNECTOR_INVALID.String() {
		t.Fatalf("expected AI_CONNECTOR_INVALID, got %s", st.Message())
	}
}
func TestListConnectorModelsSystemOwnedRemoteVisibleWithoutCaller(t *testing.T) {
	svc := newTestService(t)
	if _, err := svc.store.Create(ConnectorRecord{
		ConnectorID: "sys-openai",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:     "system",
		Provider:    "openai",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "system-key"); err != nil {
		t.Fatalf("create system connector: %v", err)
	}
	resp, err := svc.ListConnectorModels(context.Background(), &runtimev1.ListConnectorModelsRequest{
		ConnectorId: "sys-openai",
		PageSize:    20,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	if len(resp.GetModels()) == 0 {
		t.Fatalf("expected catalog-derived models for system-owned remote connector")
	}
}
