package aiconfig

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"google.golang.org/protobuf/types/known/structpb"
)

func cloudIntentWithCatalogID(t *testing.T, contract, connectorRef, provider, providerModelID, remoteCatalogID string) *runtimev1.AIConfigCapabilityIntent {
	t.Helper()
	target, err := structpb.NewStruct(map[string]any{
		"provider":             provider,
		"providerModelId":      providerModelID,
		"remoteModelCatalogId": remoteCatalogID,
	})
	if err != nil {
		t.Fatal(err)
	}
	return &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: contract,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{
			Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: connectorRef,
				Implementation: &runtimev1.CapabilityImplementationIdentity{
					ImplementationId: "cloud." + provider + ".test",
					DriverId:         "driver." + provider,
					DriverDialect:    provider + "/v1",
				},
				ProviderModelTarget: target,
			},
		},
	}
}

func TestSQLiteStoreMigratesLegacyRemoteModelCatalogIDsFailClosedAndIdempotently(t *testing.T) {
	ctx := context.Background()
	localStatePath := t.TempDir() + "/local-state.json"
	backend, err := runtimepersistence.Open(nil, localStatePath)
	if err != nil {
		t.Fatalf("runtimepersistence.Open: %v", err)
	}
	defer func() { _ = backend.Close() }()

	store, err := NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}

	// Seed:
	// 1. App owner with one valid legacy target + one truly stale endpoint-changed target.
	appCfg := &runtimev1.AIConfig{
		Owner: appOwner("app.chat"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			cloudIntentWithCatalogID(t, "text.generate", "conn-valid", "openai", "gpt-4o-mini", "remote-model-catalog_legacy_valid"),
			cloudIntentWithCatalogID(t, "image.generate", "conn-stale", "openai", "gpt-image-1", "remote-model-catalog_stale_endpoint"),
		},
	}
	if _, _, ok, err := store.Overwrite(ctx, "acct-1", InitialRevision, appCfg); err != nil || !ok {
		t.Fatalf("seed app config: ok=%v err=%v", ok, err)
	}

	// 2. Shared LocalAgent subsystem owner with a valid legacy target.
	agentCfg := &runtimev1.AIConfig{
		Owner: LocalAgentSubsystemOwner(),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			cloudIntentWithCatalogID(t, "text.generate", "conn-valid", "openai", "gpt-4o-mini", "remote-model-catalog_legacy_valid"),
		},
	}
	if _, _, ok, err := store.Overwrite(ctx, "acct-1", InitialRevision, agentCfg); err != nil || !ok {
		t.Fatalf("seed local agent config: ok=%v err=%v", ok, err)
	}

	// 3. Different account with retired model (must not migrate).
	otherCfg := &runtimev1.AIConfig{
		Owner: appOwner("app.chat"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			cloudIntentWithCatalogID(t, "text.generate", "conn-other", "openai", "retired-model", "remote-model-catalog_retired"),
		},
	}
	if _, _, ok, err := store.Overwrite(ctx, "acct-2", InitialRevision, otherCfg); err != nil || !ok {
		t.Fatalf("seed other account config: ok=%v err=%v", ok, err)
	}

	rewriter := func(account, connectorRef, provider, modelID, oldID string) (string, bool) {
		if account == "acct-1" && connectorRef == "conn-valid" && provider == "openai" && modelID == "gpt-4o-mini" && oldID == "remote-model-catalog_legacy_valid" {
			return "remote-model-catalog_new_decoupled", true
		}
		return "", false
	}

	migrated, err := store.MigrateRemoteModelCatalogIDs(ctx, rewriter)
	if err != nil {
		t.Fatalf("MigrateRemoteModelCatalogIDs: %v", err)
	}
	if migrated != 2 {
		t.Fatalf("migrated rows = %d, want 2", migrated)
	}

	// Verify app row migrated ONLY the valid capability, leaving stale untouched.
	gotApp, rev, found, err := store.Get(ctx, "acct-1", appOwner("app.chat"))
	if err != nil || !found || rev != "1" {
		t.Fatalf("Get app after migration: found=%v rev=%q err=%v", found, rev, err)
	}
	byContract := map[string]string{}
	for _, cap := range gotApp.GetCapabilities() {
		byContract[cap.GetCapabilityContract()] = cap.GetCloud().GetProviderModelTarget().GetFields()["remoteModelCatalogId"].GetStringValue()
	}
	if byContract["text.generate"] != "remote-model-catalog_new_decoupled" {
		t.Fatalf("migrated text.generate ID = %q", byContract["text.generate"])
	}
	if byContract["image.generate"] != "remote-model-catalog_stale_endpoint" {
		t.Fatalf("stale image.generate ID was unexpectedly mutated: %q", byContract["image.generate"])
	}

	// Verify LocalAgent row migrated.
	gotAgent, _, found, err := store.Get(ctx, "acct-1", LocalAgentSubsystemOwner())
	if err != nil || !found {
		t.Fatalf("Get LocalAgent after migration: found=%v err=%v", found, err)
	}
	if got := gotAgent.GetCapabilities()[0].GetCloud().GetProviderModelTarget().GetFields()["remoteModelCatalogId"].GetStringValue(); got != "remote-model-catalog_new_decoupled" {
		t.Fatalf("migrated LocalAgent ID = %q", got)
	}

	// Verify retired model row stayed untouched.
	gotOther, _, found, err := store.Get(ctx, "acct-2", appOwner("app.chat"))
	if err != nil || !found {
		t.Fatalf("Get other account after migration: found=%v err=%v", found, err)
	}
	if got := gotOther.GetCapabilities()[0].GetCloud().GetProviderModelTarget().GetFields()["remoteModelCatalogId"].GetStringValue(); got != "remote-model-catalog_retired" {
		t.Fatalf("retired model row was unexpectedly mutated: %q", got)
	}

	// Second run is a strict idempotent no-op.
	migratedAgain, err := store.MigrateRemoteModelCatalogIDs(ctx, rewriter)
	if err != nil || migratedAgain != 0 {
		t.Fatalf("second MigrateRemoteModelCatalogIDs = (%d, %v), want (0, nil)", migratedAgain, err)
	}
}

func TestSQLiteStoreMigrateSkipsCorruptSingleRowAndMigratesHealthyRows(t *testing.T) {
	ctx := context.Background()
	statePath := filepath.Join(t.TempDir(), "local-state.json")
	backend, err := runtimepersistence.Open(nil, statePath)
	if err != nil {
		t.Fatalf("runtimepersistence.Open: %v", err)
	}
	defer func() { _ = backend.Close() }()

	store, err := NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}

	healthyCfg := &runtimev1.AIConfig{
		Owner: appOwner("app.healthy"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			cloudIntentWithCatalogID(t, "text.generate", "conn-valid", "openai", "gpt-4o-mini", "remote-model-catalog_legacy_valid"),
		},
	}
	if _, _, ok, err := store.Overwrite(ctx, "acct-1", InitialRevision, healthyCfg); err != nil || !ok {
		t.Fatalf("seed healthy app config: ok=%v err=%v", ok, err)
	}

	// Inject a truncated/corrupt protobuf row for a separate App directly into SQLite.
	if err := backend.WriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx,
			`INSERT INTO runtime_ai_config (account_namespace, owner_kind, owner_id, config_ref, display_name, is_default, config_blob, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			"acct-1", storeOwnerKindApp, "app.corrupt", "main", "Corrupt", 1, []byte{0xff, 0xff, 0xff}, 1,
		)
		return err
	}); err != nil {
		t.Fatalf("insert corrupt row: %v", err)
	}

	rewriter := func(account, connectorRef, provider, modelID, oldID string) (string, bool) {
		if account == "acct-1" && connectorRef == "conn-valid" && provider == "openai" && modelID == "gpt-4o-mini" && oldID == "remote-model-catalog_legacy_valid" {
			return "remote-model-catalog_new_decoupled", true
		}
		return "", false
	}

	migrated, err := store.MigrateRemoteModelCatalogIDs(ctx, rewriter)
	if err != nil {
		t.Fatalf("MigrateRemoteModelCatalogIDs failed on single corrupt row: %v", err)
	}
	if migrated != 1 {
		t.Fatalf("migrated rows = %d, want 1", migrated)
	}

	// Healthy App row migrated cleanly.
	gotHealthy, _, found, err := store.Get(ctx, "acct-1", appOwner("app.healthy"))
	if err != nil || !found {
		t.Fatalf("Get healthy app: found=%v err=%v", found, err)
	}
	if got := gotHealthy.GetCapabilities()[0].GetCloud().GetProviderModelTarget().GetFields()["remoteModelCatalogId"].GetStringValue(); got != "remote-model-catalog_new_decoupled" {
		t.Fatalf("healthy app migrated ID = %q, want remote-model-catalog_new_decoupled", got)
	}

	// Corrupt App row remains isolated to that App's own Get/repair path.
	if _, _, _, err := store.Get(ctx, "acct-1", appOwner("app.corrupt")); err == nil {
		t.Fatal("expected corrupt app Get to still surface its own decode error")
	}
}
