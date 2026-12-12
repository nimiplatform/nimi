package aiconfig

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"google.golang.org/protobuf/proto"
)

func TestRetiredImageResponseFormatNeverBecomesAnOutputCodec(t *testing.T) {
	for _, key := range []string{"response_format", "responseFormat"} {
		image := localIntent(t, "image.generate", nil, map[string]any{key: "png"})
		before := proto.Clone(image)
		assertCanonicalizeFails(t, image, key)
		if !proto.Equal(image, before) {
			t.Fatal("rejected write changed the caller's defaults")
		}
	}
}

func TestSQLiteRetiresImageDeliveryOnNextOwnerSave(t *testing.T) {
	ctx := context.Background()
	backend, err := runtimepersistence.Open(nil, t.TempDir()+"/state.json")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = backend.Close() })
	store, err := NewSQLiteStore(backend)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, slot string
		owner      *runtimev1.AIConfigOwner
		image      *runtimev1.AIConfigCapabilityIntent
	}{
		{"app", "art", appOwner("app.paint"), localIntent(t, "image.generate", []string{"input.image"}, nil)},
		{"account", "main", AccountDefaultOwner(), cloudIntent(t, "image.generate")},
		{"partners", "main", LocalAgentSubsystemOwner(), externalIntent(t, "image.generate", "exec", "target", nil)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			owner := tc.owner
			key, err := canonicalStoreKey("account", owner)
			if err != nil {
				t.Fatal(err)
			}
			audio := localIntent(t, "audio.transcribe", nil, map[string]any{"response_format": "verbose_json"})
			if tc.name == "account" {
				tc.image.Defaults = mustStruct(t, map[string]any{"output_format": "png", "background": "transparent", "seed": 0})
			}
			want := &runtimev1.AIConfig{Owner: owner, Capabilities: []*runtimev1.AIConfigCapabilityIntent{audio, tc.image}}
			old := proto.Clone(want).(*runtimev1.AIConfig)
			oldFields := old.Capabilities[1].Defaults.AsMap()
			oldFields["response_format"] = "b64_json"
			old.Capabilities[1].Defaults = mustStruct(t, oldFields)
			raw, err := proto.Marshal(old)
			if err != nil {
				t.Fatal(err)
			}
			err = backend.WriteTx(ctx, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, "INSERT INTO runtime_ai_config(account_namespace,owner_kind,owner_id,slot_id,revision,config_blob) VALUES(?,?,?,?,7,?)", key.accountNamespace, key.ownerKind, key.ownerID, tc.slot, raw)
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			stored := func() []byte {
				t.Helper()
				var data []byte
				if err := backend.DB().QueryRowContext(ctx, "SELECT config_blob FROM runtime_ai_config WHERE account_namespace=? AND owner_kind=? AND owner_id=? AND slot_id=?", key.accountNamespace, key.ownerKind, key.ownerID, tc.slot).Scan(&data); err != nil {
					t.Fatal(err)
				}
				return data
			}
			snap, err := store.ReadRecord(ctx, "account", owner, tc.slot, true)
			if err != nil || snap.Revision() != "7" || !proto.Equal(snap.Config, want) {
				t.Fatalf("read: %v, %v", snap, err)
			}
			if tc.name == "account" {
				refs, err := store.ConnectorReferences(ctx, "account", "connector:provider-a")
				if err != nil || len(refs.References) != 1 {
					t.Fatalf("connector index lost a reference: %v %v", refs, err)
				}
			}
			if stale, ok, err := store.OverwriteSlot(ctx, "account", tc.slot, "6", snap.Config); err != nil || ok || !proto.Equal(stale.Config, want) {
				t.Fatalf("stale save: %v %v %v", stale, ok, err)
			}
			if _, ok, err := store.OverwriteSlot(ctx, "account", tc.slot, "7", old); err == nil || ok {
				t.Fatal("accepted a retired image default")
			}
			if !bytes.Equal(raw, stored()) {
				t.Fatal("read, conflict or rejected write changed persisted bytes")
			}
			next, ok, err := store.OverwriteSlot(ctx, "account", tc.slot, "7", snap.Config)
			if err != nil || !ok || next.Revision() != "8" {
				t.Fatalf("save: %v %v %v", next, ok, err)
			}
			var cleaned runtimev1.AIConfig
			if err := proto.Unmarshal(stored(), &cleaned); err != nil || !proto.Equal(&cleaned, want) {
				t.Fatalf("persisted unexpected configuration: %v, %v", &cleaned, err)
			}
			if again, ok, err := store.OverwriteSlot(ctx, "account", tc.slot, "8", next.Config); err != nil || !ok || again.Revision() != "8" {
				t.Fatalf("second save was not a no-op: %v, %v", again, err)
			}
		})
	}
}

func TestMemoryStoreIsolatesAccountsAppsAndClones(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	input := &runtimev1.AIConfig{
		Owner:        appOwner("app.a"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{localIntent(t, "text.generate", []string{"input.image"}, nil)},
	}
	_, firstRev, committed, err := store.Overwrite(ctx, "account-a", InitialRevision, input)
	if err != nil || !committed || firstRev == "" || firstRev == InitialRevision {
		t.Fatalf("Overwrite: rev=%q committed=%v err=%v", firstRev, committed, err)
	}
	input.Capabilities[0].CapabilityContract = "mutated.input"

	if _, revision, found, err := store.Get(ctx, "account-b", appOwner("app.a")); err != nil || found || revision != InitialRevision {
		t.Fatalf("cross-account Get = found %v, err %v", found, err)
	}
	if _, _, found, err := store.Get(ctx, "account-a", appOwner("app.b")); err != nil || found {
		t.Fatalf("cross-App Get = found %v, err %v", found, err)
	}
	got, revision, found, err := store.Get(ctx, "account-a", appOwner("app.a"))
	if err != nil || !found {
		t.Fatalf("Get = found %v, err %v", found, err)
	}
	if revision != firstRev {
		t.Fatalf("revision = %q, want %q", revision, firstRev)
	}
	if got.GetCapabilities()[0].GetCapabilityContract() != "text.generate" {
		t.Fatalf("stored config followed caller mutation: %v", got)
	}
	got.Capabilities[0].CapabilityContract = "mutated.output"
	again, _, found, err := store.Get(ctx, "account-a", appOwner("app.a"))
	if err != nil || !found {
		t.Fatalf("Get again = found %v, err %v", found, err)
	}
	if again.GetCapabilities()[0].GetCapabilityContract() != "text.generate" {
		t.Fatalf("stored config followed result mutation: %v", again)
	}
}

func TestMemoryStoreRuntimeLocalAgentSubsystemIsOneAccountScopedOwner(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	owner := &runtimev1.AIConfigOwner{
		Owner: &runtimev1.AIConfigOwner_RuntimeLocalAgentSubsystem{RuntimeLocalAgentSubsystem: &runtimev1.AIConfigRuntimeLocalAgentSubsystemOwner{}},
	}
	if _, _, committed, err := store.Overwrite(ctx, "account-a", InitialRevision, &runtimev1.AIConfig{Owner: owner}); err != nil || !committed {
		t.Fatalf("Overwrite shared LocalAgent: %v", err)
	}
	if _, _, found, err := store.Get(ctx, "account-a", owner); err != nil || !found {
		t.Fatalf("Get shared LocalAgent = found %v, err %v", found, err)
	}
	if _, _, found, err := store.Get(ctx, "account-b", owner); err != nil || found {
		t.Fatalf("shared LocalAgent crossed account namespace: found %v, err %v", found, err)
	}
}

func TestSQLiteStorePersistsAndCompletelyOverwrites(t *testing.T) {
	ctx := context.Background()
	localStatePath := t.TempDir() + "/local-state.json"
	backend, err := runtimepersistence.Open(nil, localStatePath)
	if err != nil {
		t.Fatalf("runtimepersistence.Open: %v", err)
	}
	store, err := NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	first := &runtimev1.AIConfig{
		Owner: appOwner("app.persisted"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			localIntent(t, "text.generate", nil, nil),
			cloudIntent(t, "image.generate"),
		},
	}
	_, firstRev, committed, err := store.Overwrite(ctx, "account-a", InitialRevision, first)
	if err != nil || !committed || firstRev == "" || firstRev == InitialRevision {
		t.Fatalf("Overwrite first: rev=%q committed=%v err=%v", firstRev, committed, err)
	}
	firstRevNum, err := strconv.ParseUint(firstRev, 10, 64)
	if err != nil || firstRevNum == 0 {
		t.Fatalf("parse firstRev %q: %v", firstRev, err)
	}
	wantSecondRev := strconv.FormatUint(firstRevNum+1, 10)
	second := &runtimev1.AIConfig{
		Owner:        appOwner("app.persisted"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{localIntent(t, "audio.transcribe", nil, nil)},
	}
	if _, revision, committed, err := store.Overwrite(ctx, "account-a", firstRev, second); err != nil || !committed || revision != wantSecondRev {
		t.Fatalf("Overwrite second: rev=%q want=%q committed=%v err=%v", revision, wantSecondRev, committed, err)
	}
	if err := backend.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	backend, err = runtimepersistence.Open(nil, localStatePath)
	if err != nil {
		t.Fatalf("runtimepersistence.Open(restart): %v", err)
	}
	defer func() { _ = backend.Close() }()
	store, err = NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("NewSQLiteStore(restart): %v", err)
	}
	got, revision, found, err := store.Get(ctx, "account-a", appOwner("app.persisted"))
	if err != nil || !found {
		t.Fatalf("Get after restart = found %v, err %v", found, err)
	}
	if len(got.GetCapabilities()) != 1 || got.GetCapabilities()[0].GetCapabilityContract() != "audio.transcribe" {
		t.Fatalf("overwrite retained old capability intent: %v", got)
	}
	if revision != wantSecondRev {
		t.Fatalf("revision after restart = %q, want %q", revision, wantSecondRev)
	}
}

func TestSQLiteStoreKeepsAccountAndOwnerInCompositePrimaryKey(t *testing.T) {
	ctx := context.Background()
	backend, err := runtimepersistence.Open(nil, t.TempDir()+"/local-state.json")
	if err != nil {
		t.Fatalf("runtimepersistence.Open: %v", err)
	}
	defer func() { _ = backend.Close() }()
	store, err := NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	for _, row := range []struct {
		account string
		owner   *runtimev1.AIConfigOwner
	}{
		{account: "account-a", owner: appOwner("app.a")},
		{account: "account-a", owner: appOwner("app.b")},
		{account: "account-b", owner: appOwner("app.a")},
	} {
		if _, _, committed, err := store.Overwrite(ctx, row.account, InitialRevision, &runtimev1.AIConfig{Owner: row.owner}); err != nil || !committed {
			t.Fatalf("Overwrite(%s,%v): %v", row.account, row.owner.GetOwner(), err)
		}
	}
	var count int
	if err := backend.DB().QueryRow(`SELECT COUNT(*) FROM runtime_ai_config`).Scan(&count); err != nil {
		t.Fatalf("count runtime_ai_config: %v", err)
	}
	if count != 3 {
		t.Fatalf("runtime_ai_config count = %d, want 3", count)
	}
}

func TestSQLiteStoreRejectsPersistedOwnerKeyMismatch(t *testing.T) {
	ctx := context.Background()
	backend, err := runtimepersistence.Open(nil, t.TempDir()+"/local-state.json")
	if err != nil {
		t.Fatalf("runtimepersistence.Open: %v", err)
	}
	defer func() { _ = backend.Close() }()
	store, err := NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	raw, err := proto.MarshalOptions{Deterministic: true}.Marshal(&runtimev1.AIConfig{Owner: appOwner("app.actual")})
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	if err := backend.WriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_ai_config(account_namespace, owner_kind, owner_id, config_blob, revision)
			VALUES (?, ?, ?, ?, ?)
		`, "account-a", storeOwnerKindApp, "app.requested", raw, 1)
		return err
	}); err != nil {
		t.Fatalf("seed mismatched row: %v", err)
	}
	_, _, found, err := store.Get(ctx, "account-a", appOwner("app.requested"))
	if found || err == nil || !errors.Is(err, ErrInvalidPersistedConfig) || !strings.Contains(err.Error(), "does not match storage key") {
		t.Fatalf("Get mismatched row = found %v, err %v", found, err)
	}
}

func TestSQLiteStoreClassifiesRetiredLocalIntentFieldsAsInvalidPersistedConfig(t *testing.T) {
	ctx := context.Background()
	backend, err := runtimepersistence.Open(nil, t.TempDir()+"/local-state.json")
	if err != nil {
		t.Fatalf("runtimepersistence.Open: %v", err)
	}
	defer func() { _ = backend.Close() }()
	store, err := NewSQLiteStore(backend)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	config := &runtimev1.AIConfig{
		Owner: appOwner("app.retired"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: "text.generate",
			Route:              &runtimev1.AIConfigCapabilityIntent_Local{Local: &runtimev1.AIConfigLocalIntent{}},
		}},
	}
	config.GetCapabilities()[0].GetLocal().ProtoReflect().SetUnknown([]byte{0x0a, 0x01, 'x'})
	raw, err := proto.MarshalOptions{Deterministic: true}.Marshal(config)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	if err := backend.WriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_ai_config(account_namespace, owner_kind, owner_id, config_blob, revision)
			VALUES (?, ?, ?, ?, ?)
		`, "account-a", storeOwnerKindApp, "app.retired", raw, 1)
		return err
	}); err != nil {
		t.Fatalf("seed retired row: %v", err)
	}
	_, _, found, err := store.Get(ctx, "account-a", appOwner("app.retired"))
	if found || !errors.Is(err, ErrInvalidPersistedConfig) {
		t.Fatalf("Get retired row = found %v, err %v", found, err)
	}
}
