//go:build darwin && cgo

package appstorage

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func closeFinderTestResource(t *testing.T, resource io.Closer) {
	t.Helper()
	if err := resource.Close(); err != nil {
		t.Error(err)
	}
}

func newFinderAssetTest(t *testing.T) (*AssetStore, *FinderViews, ManagedOwner, string) {
	t.Helper()
	data := t.TempDir()
	state := t.TempDir()
	store, err := NewAssetStore(data, assetTestPolicy())
	if err != nil {
		t.Fatal(err)
	}
	views, err := NewFinderViews(state)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeFinderTestResource(t, views) })
	store.SetRevealViews(views)
	owner := ManagedOwner{AccountID: "account-a", RegisteredAppSubject: "test-subject"}
	for _, name := range []string{"audio/one.wav", "audio/private.wav"} {
		if _, e := store.Write(context.Background(), owner, name, "audio/wav", false, io.NopCloser(strings.NewReader(name))); e != nil {
			t.Fatal(e)
		}
	}
	return store, views, owner, state
}

func TestFinderViewSameFileAndSessionRevocation(t *testing.T) {
	store, views, owner, _ := newFinderAssetTest(t)
	ctx := context.Background()
	const uid = uint32(1) // macOS daemon; distinct from the normal test runner.
	publish := func(session string) (string, error) {
		_, p, e := store.PublishVerifiedReveal(ctx, owner, "audio/one.wav", session, uid, func(commit func() error) error { return commit() })
		return p, e
	}
	_, original, err := store.ResolveRevealTarget(ctx, owner, "audio/one.wav")
	if err != nil {
		t.Fatal(err)
	}
	view, err := publish("session-a")
	if err != nil {
		t.Fatal(err)
	}
	src, _ := os.Stat(original)
	selected, e := os.Stat(view)
	if e != nil || original == view || filepath.Base(view) != "one.wav" || !os.SameFile(src, selected) {
		t.Fatalf("Finder did not receive the original inode: %v", e)
	}
	names, e := os.ReadDir(filepath.Dir(view))
	if e != nil || len(names) != 1 || names[0].Name() != "one.wav" {
		t.Fatalf("unexpected Finder listing: %v %v", names, e)
	}
	other, e := publish("session-b")
	if e != nil || other == view {
		t.Fatalf("expected separate session pathname, got %q, %v", other, e)
	}
	if err = views.Release("session-a"); err != nil {
		t.Fatal(err)
	}
	if _, e = os.Stat(view); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("first session path survived", e)
	}
	if _, e = os.Stat(other); e != nil {
		t.Fatal("second live session lost its view", e)
	}
	if err = views.Release("session-b"); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(view); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("revoked view still present", err)
	}
	f, e := os.Open(original)
	if e != nil {
		t.Fatal(e)
	}
	defer closeFinderTestResource(t, f)
	if read, e := finderReadACE(f, uid, 0); e != nil || read {
		t.Fatal("temporary inode ACL survived", read, e)
	}
	if _, e = store.Stat(ctx, owner, "audio/private.wav"); e != nil {
		t.Fatal(e)
	}
}
func TestFinderViewGuardAndReplacement(t *testing.T) {
	store, _, owner, _ := newFinderAssetTest(t)
	ctx := context.Background()
	refused := errors.New("session rotated")
	if _, p, e := store.PublishVerifiedReveal(ctx, owner, "audio/one.wav", "a", 1, func(func() error) error { return refused }); !errors.Is(e, refused) || p != "" {
		t.Fatal(p, e)
	}
	allow := func(c func() error) error { return c() }
	_, p, e := store.PublishVerifiedReveal(ctx, owner, "audio/one.wav", "a", 1, allow)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = store.Write(ctx, owner, "audio/one.wav", "audio/wav", true, io.NopCloser(strings.NewReader("new"))); e != nil {
		t.Fatal(e)
	}
	if _, e = os.Stat(p); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("overwritten asset still exposed", e)
	}
	if _, _, e = store.PublishVerifiedReveal(ctx, ManagedOwner{AccountID: "account-b", RegisteredAppSubject: owner.RegisteredAppSubject}, "audio/one.wav", "b", 1, allow); !errors.Is(e, ErrAssetNotFound) {
		t.Fatal("wrong account resolved the asset", e)
	}
}

func TestFinderViewsRecoverAfterProcessExit(t *testing.T) {
	root := os.Getenv("NIMI_TEST_FINDER_CRASH_ROOT")
	if root != "" {
		store, e := NewAssetStore(filepath.Join(root, "data"), assetTestPolicy())
		if e != nil {
			t.Fatal(e)
		}
		v, e := NewFinderViews(filepath.Join(root, "state"))
		if e != nil {
			t.Fatal(e)
		}
		store.SetRevealViews(v)
		o := ManagedOwner{AccountID: "account", RegisteredAppSubject: "subject"}
		if _, e = store.Write(context.Background(), o, "test.wav", "audio/wav", false, io.NopCloser(strings.NewReader("recovery"))); e != nil {
			t.Fatal(e)
		}
		_, path, e := store.PublishVerifiedReveal(context.Background(), o, "test.wav", "session", 1, func(c func() error) error { return c() })
		if e != nil {
			t.Fatal(e)
		}
		if e = os.WriteFile(filepath.Join(root, "view"), []byte(path), 0o600); e != nil {
			t.Fatal(e)
		}
		os.Exit(0) // No defer, session callback, or service shutdown is run.
	}
	root = t.TempDir()
	for _, d := range []string{"state", "data"} {
		if e := os.Mkdir(filepath.Join(root, d), 0o700); e != nil {
			t.Fatal(e)
		}
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestFinderViewsRecoverAfterProcessExit$")
	cmd.Env = append(os.Environ(), "NIMI_TEST_FINDER_CRASH_ROOT="+root)
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Fatalf("child: %v\n%s", e, out)
	}
	raw, e := os.ReadFile(filepath.Join(root, "view"))
	if e != nil {
		t.Fatal(e)
	}
	f, e := os.Open(string(raw))
	if e != nil {
		t.Fatal(e)
	}
	defer closeFinderTestResource(t, f)
	v, e := NewFinderViews(filepath.Join(root, "state"))
	if e != nil {
		t.Fatal(e)
	}
	defer closeFinderTestResource(t, v)
	if _, e = os.Stat(string(raw)); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("stale view survived recovery", e)
	}
	if read, e := finderReadACE(f, 1, 0); e != nil || read {
		t.Fatal("stale ACL survived recovery", read, e)
	}
}

func TestFinderViewMoveAndRemoveWithdrawThePublication(t *testing.T) {
	store, _, owner, _ := newFinderAssetTest(t)
	ctx := context.Background()
	allow := func(commit func() error) error { return commit() }
	_, first, err := store.PublishVerifiedReveal(ctx, owner, "audio/one.wav", "session", 1, allow)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = store.Move(ctx, owner, "audio/one.wav", "audio/moved.wav", false); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(first); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("move kept old Finder path", err)
	}
	_, next, err := store.PublishVerifiedReveal(ctx, owner, "audio/moved.wav", "session", 1, allow)
	if err != nil {
		t.Fatal(err)
	}
	if removed, err := store.Remove(ctx, owner, "audio/moved.wav"); err != nil || !removed {
		t.Fatal(removed, err)
	}
	if _, err = os.Stat(next); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("remove kept old Finder path", err)
	}
}

func TestFinderViewPreservesExistingReadGrant(t *testing.T) {
	store, views, owner, _ := newFinderAssetTest(t)
	ctx := context.Background()
	_, original, err := store.ResolveRevealTarget(ctx, owner, "audio/one.wav")
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(original)
	if err != nil {
		t.Fatal(err)
	}
	defer closeFinderTestResource(t, f)
	if _, err = finderReadACE(f, 1, 1); err != nil {
		t.Fatal(err)
	}
	_, _, err = store.PublishVerifiedReveal(ctx, owner, "audio/one.wav", "session", 1, func(commit func() error) error { return commit() })
	if err != nil {
		t.Fatal(err)
	}
	if err = views.Release("session"); err != nil {
		t.Fatal(err)
	}
	if present, err := finderReadACE(f, 1, 0); err != nil || !present {
		t.Fatal("pre-existing read ACL changed", err)
	}
}

func TestFinderViewsCorruptAndStaleJournalRecoveryIsNonFatal(t *testing.T) {
	state := t.TempDir()
	journal := filepath.Join(state, "finder-reveal-journal")
	if err := os.Mkdir(journal, 0o700); err != nil {
		t.Fatal(err)
	}
	// Populate corrupt JSON, malformed record, stale missing-target record,
	// non-empty staging directory, leftover .prepare file, and stray symlink.
	if err := os.WriteFile(filepath.Join(journal, "Nimi Finder corrupt.json"), []byte("{not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(journal, "Nimi Finder malformed.json"), []byte(`{"Key":{"UID":0},"Path":"relative","Source":"relative"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(journal, "Nimi Finder missing.json"), []byte(`{"Key":{"UID":501},"Path":"/nonexistent/Nimi Finder missing","Source":"/nonexistent/missing.wav","AddRead":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(journal, ".prepare-leftover"), []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	nonEmptyBase := filepath.Join(journal, ".base-stale")
	if err := os.Mkdir(nonEmptyBase, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nonEmptyBase, "leftover"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/tmp", filepath.Join(journal, "stray-link")); err != nil {
		t.Fatal(err)
	}

	views, err := NewFinderViews(state)
	if err != nil {
		t.Fatalf("NewFinderViews failed fatally on corrupt/stale journal: %v", err)
	}
	defer closeFinderTestResource(t, views)
	if !views.Recovered() {
		t.Fatal("expected Recovered() to report stale journal entries were processed")
	}
	remaining, err := os.ReadDir(journal)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining) != 0 {
		t.Fatalf("corrupt/stale journal entries survived recovery (would loop launchd QueueDirectories): %v", remaining)
	}

	// Verify FinderViews remains fully usable after non-fatal recovery.
	data := t.TempDir()
	store, err := NewAssetStore(data, assetTestPolicy())
	if err != nil {
		t.Fatal(err)
	}
	store.SetRevealViews(views)
	owner := ManagedOwner{AccountID: "acct", RegisteredAppSubject: "subj"}
	if _, err := store.Write(context.Background(), owner, "ok.wav", "audio/wav", false, io.NopCloser(strings.NewReader("audio"))); err != nil {
		t.Fatal(err)
	}
	_, view, err := store.PublishVerifiedReveal(context.Background(), owner, "ok.wav", "session-1", 1, func(commit func() error) error { return commit() })
	if err != nil {
		t.Fatalf("publish after non-fatal recovery: %v", err)
	}
	if _, err := os.Stat(view); err != nil {
		t.Fatalf("published view missing: %v", err)
	}
}

func simulateFinderCrashPublish(t *testing.T, state, data string) (originalPath, viewPath, recordPath string) {
	t.Helper()
	store, err := NewAssetStore(data, assetTestPolicy())
	if err != nil {
		t.Fatal(err)
	}
	views, err := NewFinderViews(state)
	if err != nil {
		t.Fatal(err)
	}
	store.SetRevealViews(views)
	owner := ManagedOwner{AccountID: "acct-crash", RegisteredAppSubject: "subj-crash"}
	if _, err := store.Write(context.Background(), owner, "audio/one.wav", "audio/wav", false, io.NopCloser(strings.NewReader("audio"))); err != nil {
		t.Fatal(err)
	}
	_, originalPath, err = store.ResolveRevealTarget(context.Background(), owner, "audio/one.wav")
	if err != nil {
		t.Fatal(err)
	}
	_, viewPath, err = store.PublishVerifiedReveal(context.Background(), owner, "audio/one.wav", "session-crash", 1, func(commit func() error) error { return commit() })
	if err != nil {
		t.Fatal(err)
	}
	recordPath = filepath.Join(state, "finder-reveal-journal", filepath.Base(filepath.Dir(viewPath))+".json")
	if _, err := os.Stat(recordPath); err != nil {
		t.Fatalf("expected journal record at %s: %v", recordPath, err)
	}
	// Simulate an ungraceful process crash: release fds and flock without calling revoke().
	views.mu.Lock()
	for v := range views.views {
		_ = v.dir.Close()
		_ = v.file.Close()
		_ = v.base.Close()
	}
	_ = views.journal.Close()
	views.mu.Unlock()
	return originalPath, viewPath, recordPath
}

func TestFinderViewsRecoveryRetainsRecordOnTransientFailureAndForgetsStale(t *testing.T) {
	t.Run("transient_unlink_failure_retains_live_record_while_stale_and_malformed_are_forgotten", func(t *testing.T) {
		state := t.TempDir()
		data := t.TempDir()
		originalPath, viewPath, recordPath := simulateFinderCrashPublish(t, state, data)
		viewDir := filepath.Dir(viewPath)
		journal := filepath.Join(state, "finder-reveal-journal")

		// Seed permanently stale/corrupt entries alongside the live crashed record.
		for name, content := range map[string]string{
			"Nimi Finder corrupt.json":   "{broken-json",
			"Nimi Finder malformed.json": `{"Key":{"UID":0},"Path":"rel","Source":"rel"}`,
			"Nimi Finder missing.json":   `{"Key":{"UID":501},"Path":"/nonexistent/Nimi Finder missing","Source":"/nonexistent/missing.wav","AddRead":true}`,
		} {
			if err := os.WriteFile(filepath.Join(journal, name), []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
		}

		// Force transient Unlinkat EACCES inside the live view directory.
		if err := os.Chmod(viewDir, 0o500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(viewDir, 0o700) })

		views, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("NewFinderViews must remain non-fatal on transient cleanup failure: %v", err)
		}
		closeFinderTestResource(t, views)

		// Permanently stale/corrupt records must be forgotten; live failed record must be retained.
		entries, err := os.ReadDir(journal)
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 1 || entries[0].Name() != filepath.Base(recordPath) {
			t.Fatalf("journal entries after transient unlink failure = %v, want only %q retained", entries, filepath.Base(recordPath))
		}
		if _, err := os.Stat(viewPath); err != nil {
			t.Fatalf("expected live hardlink to still exist after failed unlink: %v", err)
		}

		// Clear the transient condition; next startup recovery must finish cleanup and forget the record.
		if err := os.Chmod(viewDir, 0o700); err != nil {
			t.Fatal(err)
		}
		viewsRetry, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("retry NewFinderViews failed: %v", err)
		}
		defer closeFinderTestResource(t, viewsRetry)

		if _, err := os.Stat(viewPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("view hardlink survived retry recovery: %v", err)
		}
		if _, err := os.Stat(viewDir); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("view directory survived retry recovery: %v", err)
		}
		origFile, err := os.Open(originalPath)
		if err != nil {
			t.Fatal(err)
		}
		defer closeFinderTestResource(t, origFile)
		if present, err := finderReadACE(origFile, 1, 0); err != nil || present {
			t.Fatalf("temporary read ACE survived retry recovery: present=%v err=%v", present, err)
		}
		remaining, err := os.ReadDir(journal)
		if err != nil {
			t.Fatal(err)
		}
		if len(remaining) != 0 {
			t.Fatalf("journal record survived completed retry cleanup: %v", remaining)
		}
	})

	t.Run("transient_acl_revocation_failure_retains_record_until_retry", func(t *testing.T) {
		state := t.TempDir()
		data := t.TempDir()
		originalPath, viewPath, recordPath := simulateFinderCrashPublish(t, state, data)

		if err := unix.Chflags(originalPath, unix.UF_IMMUTABLE); err != nil {
			if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EOPNOTSUPP) {
				t.Skipf("UF_IMMUTABLE unsupported on temp filesystem: %v", err)
			}
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = unix.Chflags(originalPath, 0) })

		views, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("NewFinderViews must remain non-fatal on ACL revocation failure: %v", err)
		}
		closeFinderTestResource(t, views)

		if _, err := os.Stat(recordPath); err != nil {
			t.Fatalf("journal record was deleted despite failed ACL revocation: %v", err)
		}
		origFile, err := os.Open(originalPath)
		if err != nil {
			t.Fatal(err)
		}
		present, aceErr := finderReadACE(origFile, 1, 0)
		closeFinderTestResource(t, origFile)
		if aceErr != nil || !present {
			t.Fatalf("expected read ACE to still be present before retry: present=%v err=%v", present, aceErr)
		}

		if err := unix.Chflags(originalPath, 0); err != nil {
			t.Fatal(err)
		}
		viewsRetry, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("retry NewFinderViews failed: %v", err)
		}
		defer closeFinderTestResource(t, viewsRetry)

		if _, err := os.Stat(viewPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("view hardlink survived retry recovery: %v", err)
		}
		origFile2, err := os.Open(originalPath)
		if err != nil {
			t.Fatal(err)
		}
		defer closeFinderTestResource(t, origFile2)
		if present, err := finderReadACE(origFile2, 1, 0); err != nil || present {
			t.Fatalf("temporary read ACE survived retry recovery: present=%v err=%v", present, err)
		}
		if _, err := os.Stat(recordPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("journal record survived completed ACL retry recovery: %v", err)
		}
	})

	t.Run("transient_journal_read_failure_retains_record_until_readable", func(t *testing.T) {
		state := t.TempDir()
		data := t.TempDir()
		originalPath, viewPath, recordPath := simulateFinderCrashPublish(t, state, data)

		if err := os.Chmod(recordPath, 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(recordPath, 0o600) })

		views, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("NewFinderViews must remain non-fatal on journal read failure: %v", err)
		}
		closeFinderTestResource(t, views)

		if _, err := os.Stat(recordPath); err != nil {
			t.Fatalf("journal record was deleted on transient os.ReadFile failure: %v", err)
		}

		if err := os.Chmod(recordPath, 0o600); err != nil {
			t.Fatal(err)
		}
		viewsRetry, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("retry NewFinderViews failed: %v", err)
		}
		defer closeFinderTestResource(t, viewsRetry)

		if _, err := os.Stat(viewPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("view hardlink survived retry recovery: %v", err)
		}
		origFile, err := os.Open(originalPath)
		if err != nil {
			t.Fatal(err)
		}
		defer closeFinderTestResource(t, origFile)
		if present, err := finderReadACE(origFile, 1, 0); err != nil || present {
			t.Fatalf("temporary read ACE survived retry recovery: present=%v err=%v", present, err)
		}
		if _, err := os.Stat(recordPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("journal record survived completed retry recovery: %v", err)
		}
	})
}

func TestFinderViewsOfflineVolumeDeferredRecovery(t *testing.T) {
	t.Run("offline_volume_record_moves_from_journal_to_deferred_without_queue_loop", func(t *testing.T) {
		state := t.TempDir()
		journal := filepath.Join(state, "finder-reveal-journal")
		deferred := filepath.Join(state, "finder-reveal-deferred")
		if err := os.Mkdir(journal, 0o700); err != nil {
			t.Fatal(err)
		}

		journalDir, err := openFinderItem(journal, unix.O_RDONLY|unix.O_DIRECTORY)
		if err != nil {
			t.Fatal(err)
		}
		jid, _, err := finderStat(journalDir)
		closeFinderTestResource(t, journalDir)
		if err != nil {
			t.Fatal(err)
		}

		// Construct a non-zero synthetic volume UUID distinct from the host journal volume.
		offlineVol := jid.Volume
		offlineVol[0] ^= 0xff
		if offlineVol == ([16]byte{}) {
			offlineVol[1] = 0x5a
		}
		record := finderRecord{
			Key: finderViewKey{
				File: finderIdentity{Volume: offlineVol, Inode: 424242},
				UID:  1,
			},
			Base:      finderIdentity{Volume: offlineVol, Inode: 1001},
			Directory: finderIdentity{Volume: offlineVol, Inode: 1002},
			Path:      "/Volumes/NimiOfflineVolumeTest/Nimi Finder Items-501/Nimi Finder offline001",
			Source:    "/Volumes/NimiOfflineVolumeTest/assets/one.wav",
			AddRead:   true,
		}
		raw, err := json.Marshal(record)
		if err != nil {
			t.Fatal(err)
		}
		recordName := filepath.Base(record.Path) + ".json"
		if err := os.WriteFile(filepath.Join(journal, recordName), raw, 0o600); err != nil {
			t.Fatal(err)
		}

		views, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("NewFinderViews failed on offline volume record: %v", err)
		}
		closeFinderTestResource(t, views)

		// Journal must be empty so launchd QueueDirectories does not wake-loop.
		journalEntries, err := os.ReadDir(journal)
		if err != nil {
			t.Fatal(err)
		}
		if len(journalEntries) != 0 {
			t.Fatalf("offline volume record remained in QueueDirectories journal: %v", journalEntries)
		}

		// Record must be preserved intact in finder-reveal-deferred/.
		deferredPath := filepath.Join(deferred, recordName)
		deferredRaw, err := os.ReadFile(deferredPath)
		if err != nil {
			t.Fatalf("expected deferred record at %s: %v", deferredPath, err)
		}
		var got finderRecord
		if err := json.Unmarshal(deferredRaw, &got); err != nil {
			t.Fatalf("unmarshal deferred record: %v", err)
		}
		if got != record {
			t.Fatalf("deferred record = %+v, want %+v", got, record)
		}
		if info, err := os.Lstat(deferred); err != nil || info.Mode().Perm() != 0o700 {
			t.Fatalf("deferred dir mode = %v (err=%v), want 0700", info, err)
		}

		// Subsequent restart while volume is still offline must keep the deferred record
		// without reporting recovered work or touching the empty journal.
		viewsAgain, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("second NewFinderViews failed: %v", err)
		}
		defer closeFinderTestResource(t, viewsAgain)
		if viewsAgain.Recovered() {
			t.Fatal("expected Recovered() == false when only still-offline deferred records exist")
		}
		if _, err := os.Stat(deferredPath); err != nil {
			t.Fatalf("still-offline deferred record was prematurely deleted: %v", err)
		}
	})

	t.Run("online_volume_missing_target_is_forgotten_from_both_journal_and_deferred", func(t *testing.T) {
		state := t.TempDir()
		journal := filepath.Join(state, "finder-reveal-journal")
		deferred := filepath.Join(state, "finder-reveal-deferred")
		if err := os.Mkdir(journal, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(deferred, 0o700); err != nil {
			t.Fatal(err)
		}

		journalDir, err := openFinderItem(journal, unix.O_RDONLY|unix.O_DIRECTORY)
		if err != nil {
			t.Fatal(err)
		}
		jid, _, err := finderStat(journalDir)
		closeFinderTestResource(t, journalDir)
		if err != nil {
			t.Fatal(err)
		}

		missingRoot := filepath.Join(t.TempDir(), "deleted-data-root")
		journalRec := finderRecord{
			Key:       finderViewKey{File: finderIdentity{Volume: jid.Volume, Inode: 990001}, UID: 1},
			Base:      finderIdentity{Volume: jid.Volume, Inode: 990002},
			Directory: finderIdentity{Volume: jid.Volume, Inode: 990003},
			Path:      filepath.Join(missingRoot, "Nimi Finder Items-501", "Nimi Finder gonejournal"),
			Source:    filepath.Join(missingRoot, "assets", "gone.wav"),
			AddRead:   true,
		}
		deferredRec := finderRecord{
			Key:       finderViewKey{File: finderIdentity{Volume: jid.Volume, Inode: 990011}, UID: 1},
			Base:      finderIdentity{Volume: jid.Volume, Inode: 990012},
			Directory: finderIdentity{Volume: jid.Volume, Inode: 990013},
			Path:      filepath.Join(missingRoot, "Nimi Finder Items-501", "Nimi Finder gonedeferred"),
			Source:    filepath.Join(missingRoot, "assets", "gone2.wav"),
			AddRead:   true,
		}
		rawJ, err := json.Marshal(journalRec)
		if err != nil {
			t.Fatal(err)
		}
		rawD, err := json.Marshal(deferredRec)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(journal, filepath.Base(journalRec.Path)+".json"), rawJ, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(deferred, filepath.Base(deferredRec.Path)+".json"), rawD, 0o600); err != nil {
			t.Fatal(err)
		}

		views, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("NewFinderViews failed: %v", err)
		}
		defer closeFinderTestResource(t, views)

		if entries, err := os.ReadDir(journal); err != nil || len(entries) != 0 {
			t.Fatalf("online deleted-target journal record survived: entries=%v err=%v", entries, err)
		}
		if entries, err := os.ReadDir(deferred); err != nil || len(entries) != 0 {
			t.Fatalf("online deleted-target deferred record survived: entries=%v err=%v", entries, err)
		}
	})

	t.Run("deferred_record_is_swept_and_recovered_on_startup_when_volume_is_online", func(t *testing.T) {
		state := t.TempDir()
		data := t.TempDir()
		originalPath, viewPath, recordPath := simulateFinderCrashPublish(t, state, data)
		viewDir := filepath.Dir(viewPath)

		// Move crashed journal record into finder-reveal-deferred to simulate a volume
		// that was offline on an earlier restart and is now remounted before restart.
		deferred := filepath.Join(state, "finder-reveal-deferred")
		if err := os.Mkdir(deferred, 0o700); err != nil {
			t.Fatal(err)
		}
		deferredRecordPath := filepath.Join(deferred, filepath.Base(recordPath))
		if err := os.Rename(recordPath, deferredRecordPath); err != nil {
			t.Fatal(err)
		}

		views, err := NewFinderViews(state)
		if err != nil {
			t.Fatalf("NewFinderViews failed sweeping deferred record: %v", err)
		}
		defer closeFinderTestResource(t, views)
		if !views.Recovered() {
			t.Fatal("expected Recovered() == true after sweeping online deferred record")
		}
		if _, err := os.Stat(viewPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("orphan hardlink survived deferred startup sweep: %v", err)
		}
		if _, err := os.Stat(viewDir); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("orphan view directory survived deferred startup sweep: %v", err)
		}
		origFile, err := os.Open(originalPath)
		if err != nil {
			t.Fatal(err)
		}
		defer closeFinderTestResource(t, origFile)
		if present, err := finderReadACE(origFile, 1, 0); err != nil || present {
			t.Fatalf("orphan temporary read ACE survived deferred startup sweep: present=%v err=%v", present, err)
		}
		if entries, err := os.ReadDir(deferred); err != nil || len(entries) != 0 {
			t.Fatalf("recovered deferred record was not removed: entries=%v err=%v", entries, err)
		}
	})

	t.Run("deferred_record_is_swept_and_recovered_on_publish_before_nlink_check", func(t *testing.T) {
		crashState := t.TempDir()
		liveState := t.TempDir()
		data := t.TempDir()
		originalPath, orphanViewPath, crashRecordPath := simulateFinderCrashPublish(t, crashState, data)
		orphanViewDir := filepath.Dir(orphanViewPath)

		// Open a live FinderViews first (simulating Runtime already running while the
		// external data volume was offline), then place the deferred record into its
		// deferred directory as if an earlier restart had deferred it before remount.
		views, err := NewFinderViews(liveState)
		if err != nil {
			t.Fatalf("NewFinderViews(liveState): %v", err)
		}
		defer closeFinderTestResource(t, views)

		deferred := filepath.Join(liveState, "finder-reveal-deferred")
		if err := os.Mkdir(deferred, 0o700); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(crashRecordPath)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(deferred, filepath.Base(crashRecordPath)), raw, 0o600); err != nil {
			t.Fatal(err)
		}

		// Confirm orphan hardlink (Nlink == 2) and stale read ACE exist before publish().
		var stBefore unix.Stat_t
		if err := unix.Lstat(originalPath, &stBefore); err != nil {
			t.Fatal(err)
		}
		if stBefore.Nlink != 2 {
			t.Fatalf("expected orphan hardlink Nlink == 2 before publish, got %d", stBefore.Nlink)
		}
		origBefore, err := os.Open(originalPath)
		if err != nil {
			t.Fatal(err)
		}
		hasACEBefore, aceErr := finderReadACE(origBefore, 1, 0)
		closeFinderTestResource(t, origBefore)
		if aceErr != nil || !hasACEBefore {
			t.Fatalf("expected stale read ACE before publish: present=%v err=%v", hasACEBefore, aceErr)
		}

		store, err := NewAssetStore(data, assetTestPolicy())
		if err != nil {
			t.Fatal(err)
		}
		store.SetRevealViews(views)
		owner := ManagedOwner{AccountID: "acct-crash", RegisteredAppSubject: "subj-crash"}
		_, newViewPath, err := store.PublishVerifiedReveal(context.Background(), owner, "audio/one.wav", "session-after-remount", 1, func(commit func() error) error {
			return commit()
		})
		if err != nil {
			t.Fatalf("publish after deferred sweep failed (would fail ErrAssetCorrupt without sweep): %v", err)
		}
		if newViewPath == orphanViewPath {
			t.Fatalf("expected fresh view path distinct from recovered orphan %q", orphanViewPath)
		}
		if _, err := os.Stat(orphanViewPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("orphan hardlink survived publish() deferred sweep: %v", err)
		}
		if _, err := os.Stat(orphanViewDir); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("orphan view dir survived publish() deferred sweep: %v", err)
		}
		if entries, err := os.ReadDir(deferred); err != nil || len(entries) != 0 {
			t.Fatalf("deferred record survived publish() sweep: entries=%v err=%v", entries, err)
		}

		// Releasing the new session must also revoke the read ACE, proving publish()
		// observed the cleaned inode (AddRead=true) rather than mistaking the stale
		// orphan ACE for a pre-existing user read grant.
		if err := views.Release("session-after-remount"); err != nil {
			t.Fatalf("Release: %v", err)
		}
		if _, err := os.Stat(newViewPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("new view survived Release: %v", err)
		}
		origAfter, err := os.Open(originalPath)
		if err != nil {
			t.Fatal(err)
		}
		defer closeFinderTestResource(t, origAfter)
		if present, err := finderReadACE(origAfter, 1, 0); err != nil || present {
			t.Fatalf("temporary read ACE leaked after deferred sweep + publish + release: present=%v err=%v", present, err)
		}
	})
}
