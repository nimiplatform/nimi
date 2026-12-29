package storage

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRuntimeSourceStoresUseLiteralDirectories(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"source#1", "source#2", "source%20one"} {
		dir := filepath.Join(root, name)
		backend, err := NewRuntimeSourceBackend(dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := backend.Close(); err != nil {
			t.Fatal(err)
		}
		if info, err := os.Stat(filepath.Join(dir, runtimeSourceSQLiteFileName)); err != nil || info.Size() == 0 {
			t.Errorf("expected initialized source database in %s: %v", dir, err)
		}
	}
}

func TestInspectRuntimeSourceStateRejectsCorruptCurrentScopeUnits(t *testing.T) {
	backend, err := NewRuntimeSourceBackend(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := backend.Close(); err != nil {
			t.Errorf("close Runtime Source backend: %v", err)
		}
	})
	scopeID := "scope-inspection"
	_, err = backend.ReplaceRuntimeSourceCorpus(
		scopeID,
		strings.Repeat("a", 64),
		strings.Repeat("b", 64),
		[]RuntimeSourceUnit{{
			UnitID: "unit-inspection", Category: "biography_event", SourcePath: "profile.biography",
			SourceRef: RuntimeSourceRef{Kind: "worldCharacter", WorldID: "world-1", RefID: "character-1", SchemaVersion: "realm.world-character-core/v1", ContentHash: strings.Repeat("c", 64)},
			Text:      "Owner source", ProvenanceRefs: []string{"realm:source"}, Priority: 1,
		}},
		[]RuntimeSourceOmission{},
		"unavailable", "", 0, 0, time.Now().UTC(),
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := backend.db.Exec(`UPDATE runtime_source_unit SET provenance_refs_json = 'not-json' WHERE scope_id = ?`, scopeID); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.InspectRuntimeSourceState(context.Background(), scopeID); err == nil {
		t.Fatal("corrupt current owner source unit passed structural inspection")
	}
}
