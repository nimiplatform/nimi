package aiconfig

import (
	"context"
	"errors"
	"strconv"
	"testing"

	v1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
)

func TestSlotAddressedRecordsAccountDefaultAndSeed(t *testing.T) {
	db, e := runtimepersistence.Open(nil, t.TempDir()+"/local-state.json")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	sqlStore, e := NewSQLiteStore(db)
	if e != nil {
		t.Fatal(e)
	}
	for name, store := range map[string]RecordStore{"memory": NewMemoryStore(), "sqlite": sqlStore} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			owner := appOwner("ai.nimi.harness")
			config := &v1.AIConfig{Owner: owner, Capabilities: []*v1.AIConfigCapabilityIntent{localIntent(t, "text.generate", nil, nil)}}
			put := func(slotID, expected string, c *v1.AIConfig) RecordSnapshot {
				r, ok, err := store.OverwriteSlot(ctx, "account", slotID, expected, c)
				if !ok || err != nil {
					t.Fatalf("write slot %q: ok=%v err=%v", slotID, ok, err)
				}
				return r
			}
			mainSnap := put("", "0", config)
			if mainSnap.Record == nil || mainSnap.Record.SlotId != DefaultSlotID || mainSnap.Revision() == "" || mainSnap.Revision() == InitialRevision {
				t.Fatalf("empty slot_id did not normalize to main: %+v", mainSnap)
			}
			altSnap := put("fast_draft", "0", config)
			if altSnap.Record == nil || altSnap.Record.SlotId != "fast_draft" || altSnap.Revision() == "" || altSnap.Revision() == InitialRevision {
				t.Fatalf("named slot creation failed: %+v", altSnap)
			}
			// Stale expected_revision="0" on an existing slot conflicts cleanly.
			if conflict, ok, err := store.OverwriteSlot(ctx, "account", "fast_draft", "0", config); err != nil || ok || conflict.Revision() != altSnap.Revision() {
				t.Fatalf("existing slot accepted expected_revision=0: ok=%v rev=%q err=%v", ok, conflict.Revision(), err)
			}
			// Cross-account and cross-app isolation.
			if got, err := store.ReadRecord(ctx, "other", owner, "fast_draft", false); err != nil || got.Record != nil {
				t.Fatalf("cross-account slot resolved: %+v %v", got, err)
			}
			if got, err := store.ReadRecord(ctx, "account", appOwner("another.app"), "fast_draft", false); err != nil || got.Record != nil {
				t.Fatalf("cross-App slot resolved: %+v %v", got, err)
			}
			// Directory lists deterministic sorted slots.
			got, err := store.ReadRecord(ctx, "account", owner, "", true)
			if err != nil || len(got.Records) != 2 || got.Records[0].SlotId != "fast_draft" || got.Records[1].SlotId != "main" {
				t.Fatalf("directory inconsistent: %+v err=%v", got, err)
			}
			// Invalid slot_id syntax rejected.
			for _, bad := range []string{"Main", "0abc", "bad.slot", "../bad", "a_slot_name_that_exceeds_32_chars"} {
				if _, _, err := store.OverwriteSlot(ctx, "account", bad, "0", config); !errors.Is(err, ErrRecordInvalid) {
					t.Fatalf("invalid slot %q accepted: %v", bad, err)
				}
			}
			// SeedMissingSlots inserts only absent slots and never overwrites existing ones.
			seeded, existing, err := store.SeedMissingSlots(ctx, "account", owner, map[string]*v1.AIConfig{
				"main":      {Owner: owner},
				"voice_tts": config,
			})
			if err != nil || len(seeded) != 1 || seeded[0] != "voice_tts" || len(existing) != 1 || existing[0] != "main" {
				t.Fatalf("SeedMissingSlots = seeded=%v existing=%v err=%v", seeded, existing, err)
			}
			// DeleteSlot requires matching revision.
			if _, ok, err := store.DeleteSlot(ctx, "account", owner, "fast_draft", "99"); err != nil || ok {
				t.Fatalf("DeleteSlot with stale rev: ok=%v err=%v", ok, err)
			}
			if _, ok, err := store.DeleteSlot(ctx, "account", owner, "fast_draft", altSnap.Revision()); err != nil || !ok {
				t.Fatalf("DeleteSlot: ok=%v err=%v", ok, err)
			}
			if _, _, err := store.DeleteSlot(ctx, "account", owner, "fast_draft", altSnap.Revision()); !errors.Is(err, ErrRecordMissing) {
				t.Fatalf("DeleteSlot missing expected ErrRecordMissing, got %v", err)
			}
			// Recreating the deleted slot strictly advances revision past the deleted row.
			recreatedSnap := put("fast_draft", "0", config)
			oldRev, err := strconv.ParseUint(altSnap.Revision(), 10, 64)
			if err != nil {
				t.Fatalf("parse old rev %q: %v", altSnap.Revision(), err)
			}
			newRev, err := strconv.ParseUint(recreatedSnap.Revision(), 10, 64)
			if err != nil {
				t.Fatalf("parse recreated rev %q: %v", recreatedSnap.Revision(), err)
			}
			if newRev <= oldRev {
				t.Fatalf("recreated slot reused or regressed revision: old=%d new=%d", oldRev, newRev)
			}
			// Stale CAS using the deleted row's revision conflicts cleanly against the recreated slot.
			if conflict, ok, err := store.OverwriteSlot(ctx, "account", "fast_draft", altSnap.Revision(), &v1.AIConfig{Owner: owner}); err != nil || ok || conflict.Revision() != recreatedSnap.Revision() {
				t.Fatalf("stale deleted revision admitted on recreated slot: ok=%v rev=%q err=%v", ok, conflict.Revision(), err)
			}
			// Update -> delete -> seed recreate also strictly advances revision.
			updatedSnap := put("fast_draft", recreatedSnap.Revision(), &v1.AIConfig{Owner: owner})
			updatedRev, _ := strconv.ParseUint(updatedSnap.Revision(), 10, 64)
			if updatedRev != newRev+1 {
				t.Fatalf("update rev = %d, want %d", updatedRev, newRev+1)
			}
			if _, ok, err := store.DeleteSlot(ctx, "account", owner, "fast_draft", updatedSnap.Revision()); err != nil || !ok {
				t.Fatalf("DeleteSlot(updated): ok=%v err=%v", ok, err)
			}
			seededAgain, _, err := store.SeedMissingSlots(ctx, "account", owner, map[string]*v1.AIConfig{"fast_draft": config})
			if err != nil || len(seededAgain) != 1 || seededAgain[0] != "fast_draft" {
				t.Fatalf("SeedMissingSlots(recreate) = %v err=%v", seededAgain, err)
			}
			reseededSnap, err := store.ReadRecord(ctx, "account", owner, "fast_draft", false)
			if err != nil || reseededSnap.Record == nil {
				t.Fatalf("ReadRecord(reseeded) = %+v err=%v", reseededSnap, err)
			}
			reseededRev, _ := strconv.ParseUint(reseededSnap.Revision(), 10, 64)
			if reseededRev <= updatedRev {
				t.Fatalf("reseeded slot reused or regressed revision: updated=%d reseeded=%d", updatedRev, reseededRev)
			}
			// AccountDefaultOwner and LocalAgentSubsystemOwner are singular ("main" only).
			acctCfg := &v1.AIConfig{Owner: AccountDefaultOwner(), Capabilities: []*v1.AIConfigCapabilityIntent{localIntent(t, "text.generate", nil, nil)}}
			acctSnap := put("", "0", acctCfg)
			if acctSnap.Record == nil || acctSnap.Record.SlotId != DefaultSlotID {
				t.Fatalf("AccountDefaultOwner write failed: %+v", acctSnap)
			}
			if _, _, err := store.OverwriteSlot(ctx, "account", "secondary", "0", acctCfg); !errors.Is(err, ErrRecordInvalid) {
				t.Fatalf("AccountDefaultOwner admitted secondary slot: %v", err)
			}
			localCfg := &v1.AIConfig{Owner: LocalAgentSubsystemOwner()}
			if _, _, err := store.OverwriteSlot(ctx, "account", "secondary", "0", localCfg); !errors.Is(err, ErrRecordInvalid) {
				t.Fatalf("LocalAgentSubsystemOwner admitted secondary slot: %v", err)
			}
		})
	}
}
