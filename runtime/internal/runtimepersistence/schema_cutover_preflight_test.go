package runtimepersistence

import (
	"bytes"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/storedformat"
)

func TestAIConfigSlotPreflightClassifiesWithoutChangingStoredData(t *testing.T) {
	for _, tc := range []struct {
		name, ddl string
		refused   bool
	}{
		{
			name: "legacy-missing-slot-id",
			ddl: `CREATE TABLE runtime_ai_config (
				account_namespace TEXT NOT NULL,
				owner_kind INTEGER NOT NULL,
				owner_id TEXT NOT NULL,
				config_blob BLOB NOT NULL,
				revision INTEGER NOT NULL,
				PRIMARY KEY(account_namespace, owner_kind, owner_id)
			);
			INSERT INTO runtime_ai_config VALUES ('acct-1', 1, 'owner-1', X'0102', 3);`,
			refused: true,
		},
		{
			name: "current",
			ddl: `CREATE TABLE runtime_ai_config (
				account_namespace TEXT NOT NULL,
				owner_kind INTEGER NOT NULL,
				owner_id TEXT NOT NULL,
				slot_id TEXT NOT NULL DEFAULT 'main',
				config_blob BLOB NOT NULL,
				revision INTEGER NOT NULL,
				PRIMARY KEY(account_namespace, owner_kind, owner_id, slot_id)
			);`,
			refused: false,
		},
		{
			name: "sqlite-column-case",
			ddl: `CREATE TABLE runtime_ai_config (
				account_namespace TEXT NOT NULL,
				owner_kind INTEGER NOT NULL,
				owner_id TEXT NOT NULL,
				SLOT_ID TEXT NOT NULL DEFAULT 'main',
				config_blob BLOB NOT NULL,
				revision INTEGER NOT NULL,
				PRIMARY KEY(account_namespace, owner_kind, owner_id, SLOT_ID)
			);`,
			refused: false,
		},
		{
			name:    "fresh-table",
			ddl:     `CREATE TABLE unrelated_history (value TEXT); INSERT INTO unrelated_history VALUES ('keep');`,
			refused: false,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, dbFileName)
			db, err := sql.Open(dbDriverName, path)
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
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			refusal := PreflightStoredAIConfigSlot(filepath.Join(dir, "local-state.json"))
			if (refusal != nil) != tc.refused {
				t.Fatalf("refusal = %v, expected refused=%v", refusal, tc.refused)
			}
			if refusal != nil {
				if refusal.Owner() != aiConfigSlotStorageOwner || refusal.Handling() != storedformat.OfflineConversion {
					t.Fatalf("wrong owner classification: %v (owner=%q handling=%q)", refusal, refusal.Owner(), refusal.Handling())
				}
				if !strings.Contains(refusal.Error(), "unsupported AIConfig slot schema") {
					t.Fatalf("unexpected refusal message: %v", refusal)
				}
			}
			after, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatalf("classification changed stored data: %v", err)
			}
			files, err := os.ReadDir(dir)
			if err != nil || len(files) != 1 {
				t.Fatalf("classification created files: %v, %v", files, err)
			}
		})
	}
}

func TestLocalAgentSourceSnapshotPreflightClassifiesWithoutChangingStoredData(t *testing.T) {
	const v3Cols = `local_agent_ref TEXT PRIMARY KEY,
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
		typed_snapshot_json BLOB NOT NULL`

	for _, tc := range []struct {
		name, ddl   string
		refused     bool
		wantContain string
	}{
		{
			name: "legacy-v2-check",
			ddl: `CREATE TABLE runtime_local_agent_source_snapshot_v2 (` + v3Cols + `, CHECK(snapshot_schema_version = 2));
				INSERT INTO runtime_local_agent_source_snapshot_v2 VALUES (
					'agent-1', 2, 'sh', '2026-01-01T00:00:00Z', 'pid', 'ph', 'iss', 'fp',
					'worldCharacter', 'sid', 'wid', 'srch', 'wch', 'cov', 'mch', 'plh',
					'ocsh', 'csmh', 'v1', 'v1', X'7B7D'
				);`,
			refused:     true,
			wantContain: "snapshot_schema_version must be hard-cut to 3",
		},
		{
			name:        "legacy-no-check",
			ddl:         `CREATE TABLE runtime_local_agent_source_snapshot_v2 (` + v3Cols + `);`,
			refused:     true,
			wantContain: "snapshot_schema_version must be hard-cut to 3",
		},
		{
			name: "legacy-missing-v3-column",
			ddl: `CREATE TABLE runtime_local_agent_source_snapshot_v2 (
				local_agent_ref TEXT PRIMARY KEY,
				snapshot_schema_version INTEGER NOT NULL,
				snapshot_hash TEXT NOT NULL,
				CHECK(snapshot_schema_version = 3)
			);`,
			refused:     true,
			wantContain: "missing required v3 column",
		},
		{
			name:    "current-v3",
			ddl:     `CREATE TABLE runtime_local_agent_source_snapshot_v2 (` + v3Cols + `, CHECK(snapshot_schema_version = 3));`,
			refused: false,
		},
		{
			name:    "current-v3-uppercase-and-spaced-check",
			ddl:     `CREATE TABLE runtime_local_agent_source_snapshot_v2 (` + strings.ToUpper(v3Cols) + `, CHECK (SNAPSHOT_SCHEMA_VERSION = 3));`,
			refused: false,
		},
		{
			name:    "fresh-table",
			ddl:     `CREATE TABLE unrelated_history (value TEXT);`,
			refused: false,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, dbFileName)
			db, err := sql.Open(dbDriverName, path)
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
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			refusal := PreflightStoredLocalAgentSourceSnapshot(filepath.Join(dir, "local-state.json"))
			if (refusal != nil) != tc.refused {
				t.Fatalf("refusal = %v, expected refused=%v", refusal, tc.refused)
			}
			if refusal != nil {
				if refusal.Owner() != localAgentSourceSnapshotStorageOwner || refusal.Handling() != storedformat.OfflineConversion {
					t.Fatalf("wrong owner classification: %v (owner=%q handling=%q)", refusal, refusal.Owner(), refusal.Handling())
				}
				if tc.wantContain != "" && !strings.Contains(refusal.Error(), tc.wantContain) {
					t.Fatalf("refusal %q missing %q", refusal.Error(), tc.wantContain)
				}
			}
			after, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatalf("classification changed stored data: %v", err)
			}
			files, err := os.ReadDir(dir)
			if err != nil || len(files) != 1 {
				t.Fatalf("classification created files: %v, %v", files, err)
			}
		})
	}
}

func TestSchemaCutoverPreflightDoesNotInventRefusalsOrCreateState(t *testing.T) {
	dir := t.TempDir()
	state := filepath.Join(dir, "missing", "local-state.json")
	if refusal := PreflightStoredAIConfigSlot(state); refusal != nil {
		t.Fatalf("missing database classified as incompatible AIConfig slot schema: %v", refusal)
	}
	if refusal := PreflightStoredLocalAgentSourceSnapshot(state); refusal != nil {
		t.Fatalf("missing database classified as incompatible source snapshot schema: %v", refusal)
	}
	if _, err := os.Stat(filepath.Dir(state)); !os.IsNotExist(err) {
		t.Fatalf("classification created the absent directory: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, dbFileName), []byte("unreadable database"), 0o600); err != nil {
		t.Fatal(err)
	}
	corruptState := filepath.Join(dir, "local-state.json")
	if refusal := PreflightStoredAIConfigSlot(corruptState); refusal != nil {
		t.Fatalf("unclassified corruption attributed to AIConfig slot schema: %v", refusal)
	}
	if refusal := PreflightStoredLocalAgentSourceSnapshot(corruptState); refusal != nil {
		t.Fatalf("unclassified corruption attributed to source snapshot schema: %v", refusal)
	}
}

func TestBackendOpenDefenseInDepthReturnsStoredFormatRefusal(t *testing.T) {
	t.Run("legacy-ai-config", func(t *testing.T) {
		dir := t.TempDir()
		db, err := sql.Open(dbDriverName, filepath.Join(dir, dbFileName))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`CREATE TABLE runtime_ai_config (
			account_namespace TEXT NOT NULL,
			owner_kind INTEGER NOT NULL,
			owner_id TEXT NOT NULL,
			config_blob BLOB NOT NULL,
			revision INTEGER NOT NULL,
			PRIMARY KEY(account_namespace, owner_kind, owner_id)
		)`); err != nil {
			_ = db.Close()
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		backend, err := Open(nil, filepath.Join(dir, "local-state.json"))
		if err == nil {
			_ = backend.Close()
			t.Fatal("expected legacy runtime_ai_config open to fail")
		}
		refusal, ok := storedformat.As(err)
		if !ok || refusal.Owner() != aiConfigSlotStorageOwner || refusal.Handling() != storedformat.OfflineConversion {
			t.Fatalf("expected storedformat.Refusal for AIConfig slot, got %v (ok=%v refusal=%v)", err, ok, refusal)
		}
	})

	t.Run("legacy-source-snapshot", func(t *testing.T) {
		dir := t.TempDir()
		db, err := sql.Open(dbDriverName, filepath.Join(dir, dbFileName))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`CREATE TABLE runtime_local_agent_source_snapshot_v2 (
			local_agent_ref TEXT PRIMARY KEY,snapshot_schema_version INTEGER NOT NULL,snapshot_hash TEXT NOT NULL,captured_at TEXT NOT NULL,
			packet_id TEXT NOT NULL,packet_hash TEXT NOT NULL,realm_issuer TEXT NOT NULL,signing_key_fingerprint TEXT NOT NULL,
			source_kind TEXT NOT NULL,source_id TEXT NOT NULL,world_id TEXT NOT NULL,source_hash TEXT NOT NULL,world_content_hash TEXT NOT NULL,
			coverage_hash TEXT NOT NULL,materialization_context_hash TEXT NOT NULL,payload_hash TEXT NOT NULL,ordered_component_set_hash TEXT NOT NULL,
			closure_set_manifest_hash TEXT NOT NULL,normalization_version TEXT NOT NULL,compiler_compatibility_version TEXT NOT NULL,typed_snapshot_json BLOB NOT NULL,
			CHECK(snapshot_schema_version = 2))`); err != nil {
			_ = db.Close()
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		backend, err := Open(nil, filepath.Join(dir, "local-state.json"))
		if err == nil {
			_ = backend.Close()
			t.Fatal("expected legacy source snapshot open to fail")
		}
		refusal, ok := storedformat.As(err)
		if !ok || refusal.Owner() != localAgentSourceSnapshotStorageOwner || refusal.Handling() != storedformat.OfflineConversion {
			t.Fatalf("expected storedformat.Refusal for source snapshot, got %v (ok=%v refusal=%v)", err, ok, refusal)
		}
	})
}
