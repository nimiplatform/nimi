package connector

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func TestRemoteModelCatalogIDDecoupledFromCatalogVersionSourceAndOverlayUpdatedAt(t *testing.T) {
	rec := ConnectorRecord{
		ConnectorID:         "conn-openai-1",
		Kind:                runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:           runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:             "user-1",
		Provider:            "openai",
		Endpoint:            "https://api.openai.com/v1",
		AuthKind:            runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
		ProviderAuthProfile: "default",
		Status:              runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		HasCredential:       true,
	}
	model := aicatalog.CatalogModelRecord{
		Model:  aicatalog.ModelEntry{ModelID: "gpt-4o-mini", ApiModelID: "gpt-4o-mini", Capabilities: []string{"text.generate"}},
		Source: aicatalog.ModelSourceBuiltin,
	}
	v1Builtin := aicatalog.CatalogProviderRecord{
		Provider:         "openai",
		Version:          1,
		CatalogVersion:   "2026-09-01",
		Source:           aicatalog.ProviderSourceBuiltin,
		OverlayUpdatedAt: "",
	}
	v2Overridden := aicatalog.CatalogProviderRecord{
		Provider:         "openai",
		Version:          2,
		CatalogVersion:   "2026-12-05",
		Source:           aicatalog.ProviderSourceOverridden,
		OverlayUpdatedAt: "2026-12-05T10:00:00Z",
	}

	idBefore := remoteModelCatalogIdentityForConnector(rec, v1Builtin, model)
	idAfter := remoteModelCatalogIdentityForConnector(rec, v2Overridden, model)

	if idBefore.remoteModelCatalogID != idAfter.remoteModelCatalogID {
		t.Fatalf("remoteModelCatalogID changed across catalog version/source/overlay update: before=%q after=%q", idBefore.remoteModelCatalogID, idAfter.remoteModelCatalogID)
	}
	if idBefore.inventorySnapshotID == idAfter.inventorySnapshotID {
		t.Fatalf("inventorySnapshotID should still track CatalogVersion/Source/OverlayUpdatedAt changes: %q", idBefore.inventorySnapshotID)
	}
	legacyID := LegacyRemoteModelCatalogID(rec, v1Builtin, model)
	if legacyID == idBefore.remoteModelCatalogID {
		t.Fatalf("expected legacy formula to differ from RST-02 decoupled ID: %q", legacyID)
	}

	// Verify real ResolveRemoteModelCatalogBinding succeeds without STALE across overlay upsert/update.
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("user-1")
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "dashscope",
		ApiKey:   "sk-dash",
		Label:    "DashScope",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connID := created.GetConnector().GetConnectorId()
	beforeDesc := connectorModelDescriptorByID(t, svc, ctx, connID, "qwen3-tts-flash")

	// Upsert an overlay with a new catalog_version + Source=overridden + OverlayUpdatedAt while keeping qwen3-tts-flash.
	if _, err := svc.UpsertModelCatalogProvider(ctx, &runtimev1.UpsertModelCatalogProviderRequest{
		Provider: "dashscope",
		Yaml: `version: 1
provider: dashscope
catalog_version: 2026-12-05-upgraded
models:
  - provider: dashscope
    model_id: qwen3-tts-flash
    model_type: tts
    updated_at: "2026-12-05"
    capabilities: [audio.synthesize]
    pricing:
      unit: char
      input: "unknown"
      output: "unknown"
      currency: CNY
      as_of: "2026-12-05"
      notes: upgraded
    voice_set_id: dashscope:qwen3-tts-system-v1
    voice_discovery_mode: static_catalog
    voice_ref_kinds: [preset_voice_id]
    source_ref:
      url: https://example.com/model
      retrieved_at: "2026-12-05"
      note: upgraded
voices: []
`,
	}); err != nil {
		t.Fatalf("UpsertModelCatalogProvider: %v", err)
	}

	afterDesc := connectorModelDescriptorByID(t, svc, ctx, connID, "qwen3-tts-flash")
	if beforeDesc.GetRemoteModelCatalogId() != afterDesc.GetRemoteModelCatalogId() {
		t.Fatalf("remote_model_catalog_id changed after catalog upgrade: before=%q after=%q", beforeDesc.GetRemoteModelCatalogId(), afterDesc.GetRemoteModelCatalogId())
	}
	if beforeDesc.GetInventorySnapshotId() == afterDesc.GetInventorySnapshotId() {
		t.Fatalf("inventory_snapshot_id should update after catalog upgrade: %q", afterDesc.GetInventorySnapshotId())
	}
	connRec, found, err := svc.Store().Get(connID)
	if err != nil || !found {
		t.Fatalf("Store.Get: found=%v err=%v", found, err)
	}
	binding, err := ResolveRemoteModelCatalogBinding(svc.modelCatalogResolver(), "user-1", connRec, RemoteModelCatalogRef{
		ConnectorID:          connID,
		RemoteModelCatalogID: beforeDesc.GetRemoteModelCatalogId(),
		ProviderModelID:      "qwen3-tts-flash",
		Provider:             "dashscope",
	})
	if err != nil {
		t.Fatalf("ResolveRemoteModelCatalogBinding after catalog upgrade failed: %v", err)
	}
	if binding.InventorySnapshotID != afterDesc.GetInventorySnapshotId() {
		t.Fatalf("binding InventorySnapshotID = %q, want %q", binding.InventorySnapshotID, afterDesc.GetInventorySnapshotId())
	}
}

func TestRemoteModelCatalogIDStillInvalidatesOnEndpointAuthDeploymentInvocationAndRetirement(t *testing.T) {
	providerRec := aicatalog.CatalogProviderRecord{
		Provider:       "openai",
		Version:        1,
		CatalogVersion: "2026-12-05",
		Source:         aicatalog.ProviderSourceBuiltin,
	}
	baseModel := aicatalog.CatalogModelRecord{
		Model: aicatalog.ModelEntry{ModelID: "gpt-4o-mini", ApiModelID: "gpt-4o-mini"},
	}
	baseConn := ConnectorRecord{
		ConnectorID:         "conn-1",
		Provider:            "openai",
		Endpoint:            "https://api.openai.com/v1",
		AuthKind:            runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
		ProviderAuthProfile: "default",
	}
	baseID := remoteModelCatalogIdentityForConnector(baseConn, providerRec, baseModel).remoteModelCatalogID

	endpointChanged := baseConn
	endpointChanged.Endpoint = "https://proxy.example.test/v1"
	if got := remoteModelCatalogIdentityForConnector(endpointChanged, providerRec, baseModel).remoteModelCatalogID; got == baseID {
		t.Fatal("endpoint change did not invalidate remoteModelCatalogID")
	}

	authChanged := baseConn
	authChanged.AuthKind = runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED
	if got := remoteModelCatalogIdentityForConnector(authChanged, providerRec, baseModel).remoteModelCatalogID; got == baseID {
		t.Fatal("auth_kind change did not invalidate remoteModelCatalogID")
	}

	profileChanged := baseConn
	profileChanged.ProviderAuthProfile = "chatgpt-plan"
	if got := remoteModelCatalogIdentityForConnector(profileChanged, providerRec, baseModel).remoteModelCatalogID; got == baseID {
		t.Fatal("provider_auth_profile change did not invalidate remoteModelCatalogID")
	}

	azureBase := ConnectorRecord{
		ConnectorID:      "conn-azure",
		Provider:         "azure",
		Endpoint:         "https://example.openai.azure.com",
		AuthKind:         runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
		AzureDeployments: &AzureDeploymentsConfig{Deployments: []AzureDeployment{{ProviderModelID: "gpt-4o-mini", DeploymentName: "dep-a"}}},
	}
	azureEdited := azureBase
	azureEdited.AzureDeployments = &AzureDeploymentsConfig{Deployments: []AzureDeployment{{ProviderModelID: "gpt-4o-mini", DeploymentName: "dep-b"}}}
	if remoteModelCatalogIdentityForConnector(azureBase, providerRec, baseModel).remoteModelCatalogID ==
		remoteModelCatalogIdentityForConnector(azureEdited, providerRec, baseModel).remoteModelCatalogID {
		t.Fatal("azure deployment change did not invalidate remoteModelCatalogID")
	}

	bedrockBase := ConnectorRecord{
		ConnectorID:        "conn-bedrock",
		Provider:           "bedrock",
		Endpoint:           "https://bedrock-runtime.us-east-1.amazonaws.com",
		AuthKind:           runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
		BedrockInvocations: &BedrockInvocationsConfig{Invocations: []BedrockInvocation{{ProviderModelID: "claude-3", InvocationModelID: "us.anthropic.claude-3-v1"}}},
	}
	bedrockEdited := bedrockBase
	bedrockEdited.BedrockInvocations = &BedrockInvocationsConfig{Invocations: []BedrockInvocation{{ProviderModelID: "claude-3", InvocationModelID: "eu.anthropic.claude-3-v1"}}}
	bedrockModel := aicatalog.CatalogModelRecord{Model: aicatalog.ModelEntry{ModelID: "claude-3", ApiModelID: "claude-3"}}
	if remoteModelCatalogIdentityForConnector(bedrockBase, providerRec, bedrockModel).remoteModelCatalogID ==
		remoteModelCatalogIdentityForConnector(bedrockEdited, providerRec, bedrockModel).remoteModelCatalogID {
		t.Fatal("bedrock invocation change did not invalidate remoteModelCatalogID")
	}

	// Retired model must fail with AI_REMOTE_MODEL_CATALOG_STALE.
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("user-1")
	created, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "dashscope", ApiKey: "sk-dash"})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connID := created.GetConnector().GetConnectorId()
	// Add a custom overlay model, capture its remoteModelCatalogID, then retire/delete it.
	if _, err := svc.UpsertCatalogModelOverlay(ctx, &runtimev1.UpsertCatalogModelOverlayRequest{
		Provider: "dashscope",
		Model: &runtimev1.CatalogModelInput{
			Provider:     "dashscope",
			ModelId:      "qwen-ephemeral-retire-test",
			ModelType:    "chat",
			UpdatedAt:    "2026-12-05",
			Capabilities: []string{"text.generate"},
			Pricing:      &runtimev1.CatalogPricing{Unit: "token", Input: "unknown", Output: "unknown", Currency: "CNY", AsOf: "2026-12-05", Notes: "retire test"},
			SourceRef:    &runtimev1.CatalogSourceRef{Url: "https://example.com/model", RetrievedAt: "2026-12-05", Note: "retire test"},
		},
	}); err != nil {
		t.Fatalf("UpsertCatalogModelOverlay: %v", err)
	}
	origDesc := connectorModelDescriptorByID(t, svc, ctx, connID, "qwen-ephemeral-retire-test")
	if _, err := svc.DeleteCatalogModelOverlay(ctx, &runtimev1.DeleteCatalogModelOverlayRequest{
		Provider: "dashscope",
		ModelId:  "qwen-ephemeral-retire-test",
	}); err != nil {
		t.Fatalf("DeleteCatalogModelOverlay: %v", err)
	}
	connRec, _, _ := svc.Store().Get(connID)
	_, err = ResolveRemoteModelCatalogBinding(svc.modelCatalogResolver(), "user-1", connRec, RemoteModelCatalogRef{
		ConnectorID:          connID,
		RemoteModelCatalogID: origDesc.GetRemoteModelCatalogId(),
		ProviderModelID:      "qwen-ephemeral-retire-test",
		Provider:             "dashscope",
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_REMOTE_MODEL_CATALOG_STALE {
		t.Fatalf("retired model resolution = (reason:%v ok:%v err:%v), want AI_REMOTE_MODEL_CATALOG_STALE", reason, ok, err)
	}
}

func TestConnectorStoreMigratesLegacySVGAuthorFailClosedAndIdempotently(t *testing.T) {
	svc := newTestServiceWithModelCatalog(t)
	ctx := userContext("user-1")
	catalog := svc.modelCatalogResolver()

	// Create 3 OpenAI connectors: valid legacy, endpoint-changed stale, and retired-model stale.
	createConn := func(label, endpoint string) ConnectorRecord {
		t.Helper()
		resp, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
			Provider: "openai",
			Endpoint: endpoint,
			ApiKey:   "sk-openai",
			Label:    label,
		})
		if err != nil {
			t.Fatalf("CreateConnector %s: %v", label, err)
		}
		rec, found, err := svc.Store().Get(resp.GetConnector().GetConnectorId())
		if err != nil || !found {
			t.Fatalf("Get %s: found=%v err=%v", label, found, err)
		}
		return rec
	}

	validConn := createConn("valid", "https://api.openai.com/v1")
	staleEndpointConn := createConn("stale-endpoint", "https://new-endpoint.example.test/v1")
	retiredModelConn := createConn("retired-model", "https://api.openai.com/v1")

	models, _, err := catalog.ListModelsForProviderForSubject("user-1", "openai")
	if err != nil {
		t.Fatalf("ListModelsForProviderForSubject: %v", err)
	}
	providerRec := catalogProviderRecordForSubject(catalog, "user-1", "openai")
	var textModel aicatalog.CatalogModelRecord
	for _, m := range models {
		if catalogProviderModelID(m.Model) == "gpt-4o-mini" {
			textModel = m
			break
		}
	}
	if textModel.Model.ModelID == "" {
		t.Fatal("expected built-in openai gpt-4o-mini model")
	}

	legacyValidID := LegacyRemoteModelCatalogID(validConn, providerRec, textModel)
	expectedNewID := remoteModelCatalogIdentityForConnector(validConn, providerRec, textModel).remoteModelCatalogID

	oldEndpointSnapshot := staleEndpointConn
	oldEndpointSnapshot.Endpoint = "https://old-endpoint.example.test/v1"
	staleEndpointLegacyID := LegacyRemoteModelCatalogID(oldEndpointSnapshot, providerRec, textModel)

	retiredLegacyID := LegacyRemoteModelCatalogID(retiredModelConn, providerRec, aicatalog.CatalogModelRecord{
		Model: aicatalog.ModelEntry{ModelID: "retired-gpt-0", ApiModelID: "retired-gpt-0"},
	})

	if _, err := svc.Store().Update(validConn.ConnectorID, ConnectorMutations{
		ReplaceSVGAuthor: true,
		SVGAuthor:        &SVGAuthorConfig{ProviderModelID: "gpt-4o-mini", RemoteModelCatalogID: legacyValidID},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store().Update(staleEndpointConn.ConnectorID, ConnectorMutations{
		ReplaceSVGAuthor: true,
		SVGAuthor:        &SVGAuthorConfig{ProviderModelID: "gpt-4o-mini", RemoteModelCatalogID: staleEndpointLegacyID},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store().Update(retiredModelConn.ConnectorID, ConnectorMutations{
		ReplaceSVGAuthor: true,
		SVGAuthor:        &SVGAuthorConfig{ProviderModelID: "retired-gpt-0", RemoteModelCatalogID: retiredLegacyID},
	}); err != nil {
		t.Fatal(err)
	}

	// First startup migration: only the valid legacy connector migrates.
	migrated, err := svc.Store().MigrateLegacyRemoteModelCatalogIDs(catalog)
	if err != nil {
		t.Fatalf("MigrateLegacyRemoteModelCatalogIDs: %v", err)
	}
	if migrated != 1 {
		t.Fatalf("migrated = %d, want 1", migrated)
	}

	// Verify migrated valid connector passes ResolveRemoteModelCatalogBinding.
	gotValid, _, err := svc.Store().Get(validConn.ConnectorID)
	if err != nil {
		t.Fatal(err)
	}
	if gotValid.SVGAuthor == nil || gotValid.SVGAuthor.RemoteModelCatalogID != expectedNewID {
		t.Fatalf("valid SVGAuthor = %+v, want %q", gotValid.SVGAuthor, expectedNewID)
	}
	if _, err := ResolveRemoteModelCatalogBinding(catalog, "user-1", gotValid, RemoteModelCatalogRef{
		ConnectorID:          gotValid.ConnectorID,
		RemoteModelCatalogID: gotValid.SVGAuthor.RemoteModelCatalogID,
		ProviderModelID:      gotValid.SVGAuthor.ProviderModelID,
		Provider:             "openai",
	}); err != nil {
		t.Fatalf("ResolveRemoteModelCatalogBinding after SVGAuthor migration: %v", err)
	}

	// Truly stale endpoint & retired model connectors MUST NOT be resurrected.
	gotStaleEndpoint, _, _ := svc.Store().Get(staleEndpointConn.ConnectorID)
	if gotStaleEndpoint.SVGAuthor == nil || gotStaleEndpoint.SVGAuthor.RemoteModelCatalogID != staleEndpointLegacyID {
		t.Fatalf("endpoint-changed SVGAuthor was unexpectedly rewritten: %+v", gotStaleEndpoint.SVGAuthor)
	}
	gotRetired, _, _ := svc.Store().Get(retiredModelConn.ConnectorID)
	if gotRetired.SVGAuthor == nil || gotRetired.SVGAuthor.RemoteModelCatalogID != retiredLegacyID {
		t.Fatalf("retired-model SVGAuthor was unexpectedly rewritten: %+v", gotRetired.SVGAuthor)
	}

	// Subsequent startup migration is a strict no-op.
	migratedAgain, err := svc.Store().MigrateLegacyRemoteModelCatalogIDs(catalog)
	if err != nil || migratedAgain != 0 {
		t.Fatalf("second MigrateLegacyRemoteModelCatalogIDs = (%d, %v), want (0, nil)", migratedAgain, err)
	}
}
