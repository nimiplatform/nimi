package localappkernel

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOpenSQLiteRejectsNonCanonicalRegistrationSchema(t *testing.T) {
	dataRoot := t.TempDir()
	databasePath, err := CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(databasePath), 0o700); err != nil {
		t.Fatal(err)
	}
	database, err := sql.Open("sqlite", "file:"+filepath.ToSlash(databasePath))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`CREATE TABLE canonical_registration (
		registration_handle TEXT PRIMARY KEY,
		source_digest TEXT NOT NULL
	)`); err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}

	identity := mustWindowsIdentity(t, "S-1-5-21-1000-1001-1002-1003")
	_, err = OpenSQLite(context.Background(), databasePath, identity, Options{
		HostInstallID: "host-install-schema-cut",
		DataRoot:      dataRoot,
	})
	if err == nil || !strings.Contains(err.Error(), "unsupported canonical_registration shape") {
		t.Fatalf("noncanonical schema error = %v", err)
	}

	inspected, err := sql.Open("sqlite", "file:"+filepath.ToSlash(databasePath))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = inspected.Close() }()
	columns, err := sqliteTableColumns(context.Background(), inspected, "canonical_registration")
	if err != nil {
		t.Fatal(err)
	}
	if !columns["source_digest"] || columns["immutable_lineage_id"] {
		t.Fatalf("schema rejection mutated the existing table: %#v", columns)
	}
}

func TestOpenSQLiteRejectsLegacyInstalledShellKindConstraint(t *testing.T) {
	dataRoot := t.TempDir()
	databasePath, err := CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(databasePath), 0o700); err != nil {
		t.Fatal(err)
	}
	database, err := sql.Open("sqlite", "file:"+filepath.ToSlash(databasePath))
	if err != nil {
		t.Fatal(err)
	}
	legacy := strings.Replace(canonicalRegistrationCreateStatement,
		"shell_kind INTEGER NOT NULL,", "shell_kind INTEGER NOT NULL CHECK(shell_kind > 0),", 1)
	legacy = strings.Replace(legacy,
		"\tCHECK((source_class IN ('verified','user_imported','remote') AND shell_kind = 0) OR (source_class = 'local_development' AND shell_kind > 0)),\n", "", 1)
	if _, err := database.Exec(legacy); err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}

	identity := mustWindowsIdentity(t, "S-1-5-21-1000-1001-1002-1003")
	_, err = OpenSQLite(context.Background(), databasePath, identity, Options{
		HostInstallID: "host-install-shell-kind-cut",
		DataRoot:      dataRoot,
	})
	if err == nil || !strings.Contains(err.Error(), "shell-kind-owner") {
		t.Fatalf("legacy shell-kind schema error = %v", err)
	}
}

func TestOpenSQLiteRejectsPreCutoverRemoteSourceAccessSchema(t *testing.T) {
	dataRoot := t.TempDir()
	databasePath, err := CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(databasePath), 0o700); err != nil {
		t.Fatal(err)
	}
	database, err := sql.Open("sqlite", "file:"+filepath.ToSlash(databasePath))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(canonicalRegistrationCreateStatement); err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	if _, err := database.Exec(`CREATE TABLE remote_source_access (
		host_install_id TEXT NOT NULL, local_os_user_scope TEXT NOT NULL,
		realm_environment_id TEXT NOT NULL, account_id TEXT NOT NULL, binding_id TEXT NOT NULL,
		client_id TEXT NOT NULL, registration_handle TEXT NOT NULL REFERENCES canonical_registration(registration_handle),
		approved_revision INTEGER NOT NULL CHECK(approved_revision > 0), paused INTEGER NOT NULL CHECK(paused IN (0,1)),
		PRIMARY KEY(host_install_id, local_os_user_scope, realm_environment_id, account_id, binding_id, client_id)
	)`); err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}

	identity := mustWindowsIdentity(t, "S-1-5-21-1000-1001-1002-1003")
	_, err = OpenSQLite(context.Background(), databasePath, identity, Options{
		HostInstallID: "host-install-remote-source-cut",
		DataRoot:      dataRoot,
	})
	if err == nil || !strings.Contains(err.Error(), "unsupported remote_source_access schema") {
		t.Fatalf("pre-cutover remote_source_access schema error = %v", err)
	}
}
