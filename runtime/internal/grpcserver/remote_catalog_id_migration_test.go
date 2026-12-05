package grpcserver

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	aiservice "github.com/nimiplatform/nimi/runtime/internal/services/ai"
	connectorservice "github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestStartupMigrateLegacyRemoteModelCatalogIDsAcrossConnectorAndAIConfigStores(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	localStatePath := filepath.Join(root, "local-state.json")
	connStore := connectorservice.NewConnectorStore(filepath.Join(root, "connectors"))

	conn, err := connStore.Create(connectorservice.ConnectorRecord{
		ConnectorID:   "conn-openai-startup",
		Kind:          runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:     runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:       "user-startup",
		Provider:      "openai",
		Endpoint:      "https://api.openai.com/v1",
		AuthKind:      runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
		Status:        runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		HasCredential: true,
	}, "")
	if err != nil {
		t.Fatalf("create connector: %v", err)
	}

	aiSvc, err := aiservice.New(nil, nil, connStore, config.Config{LocalStatePath: localStatePath})
	if err != nil {
		t.Fatalf("aiservice.New: %v", err)
	}
	catalog := aiSvc.SpeechCatalogResolver()
	models, _, err := catalog.ListModelsForProviderForSubject("user-startup", "openai")
	if err != nil {
		t.Fatalf("list openai models: %v", err)
	}
	var providerRec aicatalog.CatalogProviderRecord
	for _, p := range catalog.ListProvidersForSubject("user-startup") {
		if p.Provider == "openai" {
			providerRec = p
			break
		}
	}
	var textModel aicatalog.CatalogModelRecord
	for _, m := range models {
		if m.Model.ModelID == "gpt-4o-mini" || m.Model.ApiModelID == "gpt-4o-mini" {
			textModel = m
			break
		}
	}
	if textModel.Model.ModelID == "" {
		t.Fatal("expected built-in openai gpt-4o-mini")
	}
	providerModelID := strings.TrimSpace(textModel.Model.ApiModelID)
	if providerModelID == "" {
		providerModelID = textModel.Model.ModelID
	}
	legacyID := connectorservice.LegacyRemoteModelCatalogID(conn, providerRec, textModel)

	if _, err := connStore.Update(conn.ConnectorID, connectorservice.ConnectorMutations{
		ReplaceSVGAuthor: true,
		SVGAuthor:        &connectorservice.SVGAuthorConfig{ProviderModelID: providerModelID, RemoteModelCatalogID: legacyID},
	}); err != nil {
		t.Fatalf("seed SVGAuthor: %v", err)
	}

	backend, err := runtimepersistence.Open(nil, localStatePath)
	if err != nil {
		t.Fatalf("runtimepersistence.Open: %v", err)
	}
	defer func() { _ = backend.Close() }()
	aiConfigStore, err := aiconfig.NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("aiconfig.NewSQLiteStore: %v", err)
	}
	targetStruct, err := structpb.NewStruct(map[string]any{
		"provider":             "openai",
		"providerModelId":      providerModelID,
		"remoteModelCatalogId": legacyID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, committed, err := aiConfigStore.Overwrite(ctx, "user-startup", aiconfig.InitialRevision, &runtimev1.AIConfig{
		Owner: &runtimev1.AIConfigOwner{
			Owner: &runtimev1.AIConfigOwner_App{App: &runtimev1.AIConfigAppOwner{AppId: "nimi.desktop"}},
		},
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: "text.generate",
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{
				Cloud: &runtimev1.AIConfigCloudIntent{
					ConnectorRef: conn.ConnectorID,
					Implementation: &runtimev1.CapabilityImplementationIdentity{
						ImplementationId: "cloud.openai.responses",
						DriverId:         "driver.openai",
						DriverDialect:    "openai/responses/v1",
					},
					ProviderModelTarget: targetStruct,
				},
			},
		}},
	}); err != nil || !committed {
		t.Fatalf("seed AIConfig: committed=%v err=%v", committed, err)
	}

	if err := migrateLegacyRemoteModelCatalogIDs(ctx, nil, connStore, catalog, aiConfigStore, aiSvc); err != nil {
		t.Fatalf("migrateLegacyRemoteModelCatalogIDs: %v", err)
	}

	gotConn, _, err := connStore.Get(conn.ConnectorID)
	if err != nil {
		t.Fatal(err)
	}
	if gotConn.SVGAuthor == nil || gotConn.SVGAuthor.RemoteModelCatalogID == legacyID {
		t.Fatalf("SVGAuthor was not migrated: %+v", gotConn.SVGAuthor)
	}
	if _, err := connectorservice.ResolveRemoteModelCatalogBinding(catalog, "user-startup", gotConn, connectorservice.RemoteModelCatalogRef{
		ConnectorID:          conn.ConnectorID,
		RemoteModelCatalogID: gotConn.SVGAuthor.RemoteModelCatalogID,
		ProviderModelID:      providerModelID,
		Provider:             "openai",
	}); err != nil {
		t.Fatalf("ResolveRemoteModelCatalogBinding after startup SVGAuthor migration: %v", err)
	}

	gotCfg, _, found, err := aiConfigStore.Get(ctx, "user-startup", &runtimev1.AIConfigOwner{
		Owner: &runtimev1.AIConfigOwner_App{App: &runtimev1.AIConfigAppOwner{AppId: "nimi.desktop"}},
	})
	if err != nil || !found {
		t.Fatalf("Get migrated AIConfig: found=%v err=%v", found, err)
	}
	migratedCfgID := gotCfg.GetCapabilities()[0].GetCloud().GetProviderModelTarget().GetFields()["remoteModelCatalogId"].GetStringValue()
	if migratedCfgID != gotConn.SVGAuthor.RemoteModelCatalogID {
		t.Fatalf("AIConfig migrated ID %q != SVGAuthor migrated ID %q", migratedCfgID, gotConn.SVGAuthor.RemoteModelCatalogID)
	}
	if _, err := connectorservice.ResolveRemoteModelCatalogBinding(catalog, "user-startup", gotConn, connectorservice.RemoteModelCatalogRef{
		ConnectorID:          conn.ConnectorID,
		RemoteModelCatalogID: migratedCfgID,
		ProviderModelID:      providerModelID,
		Provider:             "openai",
	}); err != nil {
		t.Fatalf("ResolveRemoteModelCatalogBinding after startup AIConfig migration: %v", err)
	}

	// Second startup migration must succeed cleanly as a no-op.
	if err := migrateLegacyRemoteModelCatalogIDs(ctx, nil, connStore, catalog, aiConfigStore, aiSvc); err != nil {
		t.Fatalf("second migrateLegacyRemoteModelCatalogIDs: %v", err)
	}

	// Corrupt single App row in runtime_ai_config must not block Runtime startup migration.
	if err := backend.WriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx,
			`INSERT INTO runtime_ai_config (account_namespace, owner_kind, owner_id, config_ref, display_name, is_default, config_blob, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			"user-startup", 1, "app.broken", "main", "Broken", 1, []byte{0xfe, 0xff}, 1,
		)
		return err
	}); err != nil {
		t.Fatalf("seed corrupt app config row: %v", err)
	}
	if err := migrateLegacyRemoteModelCatalogIDs(ctx, nil, connStore, catalog, aiConfigStore, aiSvc); err != nil {
		t.Fatalf("migrateLegacyRemoteModelCatalogIDs failed with one corrupt App row: %v", err)
	}
	if _, _, found, err := aiConfigStore.Get(ctx, "user-startup", &runtimev1.AIConfigOwner{
		Owner: &runtimev1.AIConfigOwner_App{App: &runtimev1.AIConfigAppOwner{AppId: "nimi.desktop"}},
	}); err != nil || !found {
		t.Fatalf("healthy desktop AIConfig unreadable after corrupt sibling row: found=%v err=%v", found, err)
	}
}
