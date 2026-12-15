package grpcserver

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	localservice "github.com/nimiplatform/nimi/runtime/internal/services/localservice"
	"github.com/nimiplatform/nimi/runtime/internal/storedformat"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestProtectedStoredDataPreflightIncludesMemoryExecutionSchema(t *testing.T) {
	root := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(root, "memory.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE runtime_cognition_memory_ai_job (operation_id TEXT PRIMARY KEY)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	refusal := preflightProtectedStoredData(config.Config{DataRootRef: root, LocalStatePath: filepath.Join(root, "local-state.json")})
	if refusal == nil || refusal.Owner() != "runtimepersistence.memory-execution" || refusal.Handling() != storedformat.OfflineRepair {
		t.Fatalf("protected startup lost the Memory owner refusal: %v", refusal)
	}
}

func TestProtectedStoredDataPreflightIncludesPreCutoverSchemasAndStartsMaintenanceReadOnly(t *testing.T) {
	for _, tc := range []struct {
		name      string
		ddl       string
		wantOwner string
		wantCause runtimev1.RuntimeMaintenanceCause
	}{
		{
			name: "legacy-ai-config-without-slot-id",
			ddl: `CREATE TABLE runtime_ai_config (
				account_namespace TEXT NOT NULL,
				owner_kind INTEGER NOT NULL,
				owner_id TEXT NOT NULL,
				config_blob BLOB NOT NULL,
				revision INTEGER NOT NULL,
				PRIMARY KEY(account_namespace, owner_kind, owner_id)
			);
			INSERT INTO runtime_ai_config VALUES ('acct-legacy', 1, 'owner-1', X'0102', 1);`,
			wantOwner: "runtimepersistence.ai-config-slot",
			wantCause: runtimev1.RuntimeMaintenanceCause_RUNTIME_MAINTENANCE_CAUSE_AI_CONFIG_SLOT_CONVERSION,
		},
		{
			name: "legacy-source-snapshot-v2",
			ddl: `CREATE TABLE runtime_local_agent_source_snapshot_v2 (
				local_agent_ref TEXT PRIMARY KEY,
				snapshot_schema_version INTEGER NOT NULL,
				snapshot_hash TEXT NOT NULL,
				captured_at TEXT NOT NULL,
				packet_id TEXT NOT NULL,
				packet_hash TEXT NOT NULL,
				realm_issuer TEXT NOT NULL,
				signing_key_fingerprint TEXT NOT NULL,
				source_kind TEXT NOT NULL,
				source_id TEXT NOT NULL,
				world_id TEXT NOT NULL,
				source_hash TEXT NOT NULL,
				world_content_hash TEXT NOT NULL,
				coverage_hash TEXT NOT NULL,
				materialization_context_hash TEXT NOT NULL,
				payload_hash TEXT NOT NULL,
				ordered_component_set_hash TEXT NOT NULL,
				closure_set_manifest_hash TEXT NOT NULL,
				normalization_version TEXT NOT NULL,
				compiler_compatibility_version TEXT NOT NULL,
				typed_snapshot_json BLOB NOT NULL,
				CHECK(snapshot_schema_version = 2)
			);
			INSERT INTO runtime_local_agent_source_snapshot_v2 VALUES (
				'agent-legacy', 2, 'sh', '2026-01-01T00:00:00Z', 'pid', 'ph', 'iss', 'fp',
				'worldCharacter', 'sid', 'wid', 'srch', 'wch', 'cov', 'mch', 'plh',
				'ocsh', 'csmh', 'v1', 'v1', X'7B7D'
			);`,
			wantOwner: "runtimepersistence.local-agent-source-snapshot",
			wantCause: runtimev1.RuntimeMaintenanceCause_RUNTIME_MAINTENANCE_CAUSE_AGENT_SOURCE_SNAPSHOT_CONVERSION,
		},
		{
			name: "legacy-source-snapshot-missing-v3-columns",
			ddl: `CREATE TABLE runtime_local_agent_source_snapshot_v2 (
				local_agent_ref TEXT PRIMARY KEY,
				snapshot_schema_version INTEGER NOT NULL,
				CHECK(snapshot_schema_version = 3)
			);`,
			wantOwner: "runtimepersistence.local-agent-source-snapshot",
			wantCause: runtimev1.RuntimeMaintenanceCause_RUNTIME_MAINTENANCE_CAUSE_AGENT_SOURCE_SNAPSHOT_CONVERSION,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			dbPath := filepath.Join(root, "memory.db")
			db, err := sql.Open("sqlite", dbPath)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(tc.ddl); err != nil {
				_ = db.Close()
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			before, err := os.ReadFile(dbPath)
			if err != nil {
				t.Fatal(err)
			}

			cfg := config.Config{
				DataRootRef:         root,
				LocalStatePath:      filepath.Join(root, "local-state.json"),
				AuditRingBufferSize: 64,
			}
			refusal := preflightProtectedStoredData(cfg)
			if refusal == nil || refusal.Owner() != tc.wantOwner || refusal.Handling() != storedformat.OfflineConversion {
				t.Fatalf("preflightProtectedStoredData = %v, want owner=%q handling=%q", refusal, tc.wantOwner, storedformat.OfflineConversion)
			}

			// Start Maintenance Mode with this refusal and verify the bounded surface
			// responds cleanly without opening or mutating the refused DB root.
			manager, connection := newProtectedRPCFixture(t)
			productControlRoot := filepath.Join(t.TempDir(), ".nimi")
			if err := os.MkdirAll(productControlRoot, 0o700); err != nil {
				t.Fatal(err)
			}
			serviceStateRoot := t.TempDir()
			// Older maintenance stores included ordinary tables. A schema that
			// requires offline conversion in a data root must not disable the
			// independent audit writer needed to report that refusal.
			maintenanceDir := filepath.Join(serviceStateRoot, "runtime", "maintenance")
			if err := os.MkdirAll(maintenanceDir, 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(maintenanceDir, "memory.db"), before, 0o600); err != nil {
				t.Fatal(err)
			}
			maintenance, err := newProtectedMaintenanceServer(
				slog.New(slog.NewTextHandler(io.Discard, nil)),
				cfg,
				ProtectedServiceBindings{
					ServiceStateRoot:        serviceStateRoot,
					DesktopSessions:         manager,
					RuntimeRestartRequester: func() bool { return true },
					RuntimeStopRequester:    func() bool { return true },
				},
				productControlRoot,
				localservice.ProductControlDataRootSecurityBinding{},
				filepath.Join(t.TempDir(), "runtime", "config.json"),
				refusal,
			)
			if err != nil {
				t.Fatalf("newProtectedMaintenanceServer: %v", err)
			}
			baseListener := bufconn.Listen(1024 * 1024)
			serveDone := make(chan error, 1)
			go func() {
				serveDone <- maintenance.server.Serve(&protectedDesktopTestListener{Listener: baseListener, connection: connection})
			}()
			t.Cleanup(func() {
				maintenance.Stop(context.Background())
				_ = baseListener.Close()
				if err := <-serveDone; err != nil {
					t.Errorf("maintenance shutdown: %v", err)
				}
			})
			clientConn, err := grpc.NewClient(
				"passthrough:///protected-maintenance-cutover-test",
				grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return baseListener.Dial() }),
				grpc.WithTransportCredentials(insecure.NewCredentials()),
			)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = clientConn.Close() })

			if _, err := runtimev1.NewRuntimeAuthServiceClient(clientConn).OpenDesktopSession(
				context.Background(),
				&runtimev1.OpenDesktopSessionRequest{},
			); err != nil {
				t.Fatalf("OpenDesktopSession in maintenance: %v", err)
			}

			state, err := runtimev1.NewRuntimeServiceControlServiceClient(clientConn).GetRuntimeServiceState(
				context.Background(),
				&runtimev1.GetRuntimeServiceStateRequest{},
			)
			if err != nil || state.GetMode() != runtimev1.RuntimeServiceMode_RUNTIME_SERVICE_MODE_MAINTENANCE ||
				state.GetReasonCode() != runtimev1.ReasonCode_RUNTIME_STORED_DATA_UNSUPPORTED || state.GetMaintenanceCause() != tc.wantCause {
				t.Fatalf("maintenance service state = %+v, err=%v", state, err)
			}

			// Verify the refused database was never mutated and no sidecar files were created in root.
			after, err := os.ReadFile(dbPath)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatalf("preflight/maintenance mutated refused database: %v", err)
			}
			files, err := os.ReadDir(root)
			if err != nil || len(files) != 1 {
				t.Fatalf("preflight/maintenance created files in refused root: %v, err=%v", files, err)
			}
		})
	}
}

func TestMaintenanceAuditPreservesHistoryAndIgnoresUnrelatedTables(t *testing.T) {
	root := t.TempDir()
	cfg := config.Config{AuditRingBufferSize: 64}
	store, closeStore, err := openMaintenanceAuditPlane(nil, cfg, root)
	if err != nil {
		t.Fatal(err)
	}
	err = store.AppendEventChecked(&runtimev1.AuditEventRecord{
		AuditId: "previous-session", Domain: "runtime.auth", Operation: "OpenDesktopSession",
		Timestamp: timestamppb.Now(),
	})
	closeStore()
	if err != nil {
		t.Fatal(err)
	}

	// A fresh maintenance plane has no application schema. Reproduce an
	// earlier version's table next to the persisted audit record.
	db, err := sql.Open("sqlite", filepath.Join(root, "runtime", "maintenance", "memory.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`CREATE TABLE runtime_ai_config (owner_id TEXT PRIMARY KEY, config_blob BLOB NOT NULL);
		INSERT INTO runtime_ai_config VALUES ('legacy', X'0102')`); err != nil {
		t.Fatal(err)
	}

	reopened, closeReopened, err := openMaintenanceAuditPlane(nil, cfg, root)
	if err != nil {
		t.Fatal(err)
	}
	defer closeReopened()
	events, err := reopened.ListEvents(&runtimev1.ListAuditEventsRequest{Domain: "runtime.auth"})
	if err != nil || len(events.GetEvents()) != 1 || events.GetEvents()[0].GetAuditId() != "previous-session" {
		t.Fatalf("prior maintenance audit record lost: %v, %v", events, err)
	}
	var blob []byte
	if err := db.QueryRow(`SELECT config_blob FROM runtime_ai_config WHERE owner_id='legacy'`).Scan(&blob); err != nil || !bytes.Equal(blob, []byte{1, 2}) {
		t.Fatalf("legacy row changed: %x, %v", blob, err)
	}
}

func TestMaintenanceAuditRejectsUnreadableDatabaseWithoutReplacingIt(t *testing.T) {
	root := t.TempDir()
	dbPath := filepath.Join(root, "runtime", "maintenance", "memory.db")
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
		t.Fatal(err)
	}
	before := []byte("not a SQLite database")
	if err := os.WriteFile(dbPath, before, 0o600); err != nil {
		t.Fatal(err)
	}
	store, closeStore, err := openMaintenanceAuditPlane(nil, config.Config{AuditRingBufferSize: 64}, root)
	if closeStore != nil {
		closeStore()
	}
	if err == nil || store != nil {
		t.Fatal("an unreadable maintenance store must not admit audited operations")
	}
	if after, err := os.ReadFile(dbPath); err != nil || !bytes.Equal(before, after) {
		t.Fatalf("unreadable maintenance database was replaced or changed: %v", err)
	}
}

func TestMaintenanceServerServesOnlyTheBoundedSurfaceWithTheTypedReason(t *testing.T) {
	manager, connection := newProtectedRPCFixture(t)
	productControlRoot := filepath.Join(t.TempDir(), ".nimi")
	if err := os.MkdirAll(productControlRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	serviceStateRoot := t.TempDir()
	var restarts atomic.Int32
	var stops atomic.Int32
	refusal := storedformat.Refuse("runtimeagent.conversation", storedformat.OfflineRepair, runtimev1.RuntimeMaintenanceCause_RUNTIME_MAINTENANCE_CAUSE_CONVERSATION_REPAIR, errors.New("retired layout"))
	maintenance, err := newProtectedMaintenanceServer(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		config.Config{AuditRingBufferSize: 64},
		ProtectedServiceBindings{
			ServiceStateRoot:        serviceStateRoot,
			DesktopSessions:         manager,
			RuntimeRestartRequester: func() bool { restarts.Add(1); return true },
			RuntimeStopRequester:    func() bool { stops.Add(1); return true },
		},
		productControlRoot,
		localservice.ProductControlDataRootSecurityBinding{},
		filepath.Join(t.TempDir(), "runtime", "config.json"),
		refusal,
	)
	if err != nil {
		t.Fatal(err)
	}
	if maintenance.Refusal() != refusal {
		t.Fatal("maintenance lost its owner refusal")
	}
	baseListener := bufconn.Listen(1024 * 1024)
	serveDone := make(chan error, 1)
	go func() {
		serveDone <- maintenance.server.Serve(&protectedDesktopTestListener{Listener: baseListener, connection: connection})
	}()
	t.Cleanup(func() {
		maintenance.Stop(context.Background())
		_ = baseListener.Close()
		if err := <-serveDone; err != nil {
			t.Errorf("server shutdown: %v", err)
		}
	})
	clientConn, err := grpc.NewClient(
		"passthrough:///protected-maintenance-test",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return baseListener.Dial() }),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = clientConn.Close() })

	if _, err := runtimev1.NewRuntimeAuthServiceClient(clientConn).OpenDesktopSession(context.Background(), &runtimev1.OpenDesktopSessionRequest{}); err != nil {
		t.Fatalf("OpenDesktopSession in maintenance: %v", err)
	}
	control := runtimev1.NewRuntimeServiceControlServiceClient(clientConn)
	state, err := control.GetRuntimeServiceState(context.Background(), &runtimev1.GetRuntimeServiceStateRequest{})
	if err != nil || state.GetMode() != runtimev1.RuntimeServiceMode_RUNTIME_SERVICE_MODE_MAINTENANCE ||
		state.GetReasonCode() != runtimev1.ReasonCode_RUNTIME_STORED_DATA_UNSUPPORTED {
		t.Fatalf("service state = %+v, %v", state, err)
	}

	machine := metadata.NewOutgoingContext(context.Background(), metadata.Pairs(
		protectedFirstPartyProfileMetadata, protectedlocal.DesktopMachineProductNativeMarker,
		"x-nimi-app-id", envelope.ProtectedDesktopAppID,
	))
	local := runtimev1.NewRuntimeLocalServiceClient(clientConn)
	if _, err := local.GetProductControlRecord(machine, &runtimev1.GetProductControlRecordRequest{}); err != nil {
		t.Fatalf("Product Control record read in maintenance: %v", err)
	}
	if _, err := local.GetProductControlSelectedDataRoot(machine, &runtimev1.GetProductControlSelectedDataRootRequest{}); err != nil {
		t.Fatalf("selected root read in maintenance: %v", err)
	}

	refused := map[string]func() error{
		"registered service, other method": func() error {
			_, callErr := local.ListModelAssets(machine, &runtimev1.ListModelAssetsRequest{})
			return callErr
		},
		"Check and Sync start": func() error {
			_, callErr := local.StartProductControlCheckSync(machine, &runtimev1.StartProductControlCheckSyncRequest{})
			return callErr
		},
		"unregistered account service": func() error {
			_, callErr := runtimev1.NewRuntimeAccountServiceClient(clientConn).GetAccountSessionStatus(context.Background(), &runtimev1.GetAccountSessionStatusRequest{})
			return callErr
		},
		"developer mode readiness": func() error {
			_, callErr := runtimev1.NewRuntimeDevelopmentServiceClient(clientConn).GetDeveloperModeStatus(context.Background(), &runtimev1.GetDeveloperModeStatusRequest{})
			return callErr
		},
		"account event stream": func() error {
			stream, callErr := runtimev1.NewRuntimeAccountServiceClient(clientConn).SubscribeAccountSessionEvents(context.Background(), &runtimev1.SubscribeAccountSessionEventsRequest{})
			if callErr != nil {
				return callErr
			}
			_, callErr = stream.Recv()
			return callErr
		},
	}
	for name, call := range refused {
		callErr := call()
		reason, ok := grpcerr.ExtractReasonCode(callErr)
		if !ok || reason != runtimev1.ReasonCode_RUNTIME_STORED_DATA_UNSUPPORTED || status.Code(callErr) != codes.FailedPrecondition {
			t.Fatalf("%s: reason=%v present=%v code=%v err=%v", name, reason, ok, status.Code(callErr), callErr)
		}
	}

	restart, err := control.RequestRuntimeRestart(context.Background(), &runtimev1.RequestRuntimeRestartRequest{})
	if err != nil || !restart.GetAccepted() || restarts.Load() != 1 {
		t.Fatalf("restart in maintenance = %+v, %v (requests=%d)", restart, err, restarts.Load())
	}
	stopped, err := control.RequestRuntimeStop(context.Background(), &runtimev1.RequestRuntimeStopRequest{})
	if err != nil || !stopped.GetAccepted() || stops.Load() != 1 {
		t.Fatalf("stop in maintenance = %+v, %v (requests=%d)", stopped, err, stops.Load())
	}
	// Session results live in the maintenance plane under the service state
	// root, never in a data root.
	if _, err := os.Stat(filepath.Join(serviceStateRoot, "runtime", "maintenance", "memory.db")); err != nil {
		t.Fatalf("maintenance audit plane was not opened under the service state root: %v", err)
	}
}
