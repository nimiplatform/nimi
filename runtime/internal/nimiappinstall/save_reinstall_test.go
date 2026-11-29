package nimiappinstall

import (
	"bytes"
	"errors"
	"io"
	"path/filepath"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
)

// Exercise the actual install, update and uninstall transactions. The first
// save predates the new mapping and the next old registration had no saves.
func TestImportedAppReinstallReopensAccountSaveWithoutRevivingRegistration(t *testing.T) {
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires native package support")
	}
	ctx := t.Context()
	root := t.TempDir()
	state := filepath.Join(root, "core")
	identity, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	k, err := localappkernel.OpenEnvironmentSQLite(ctx, state, identity, localappkernel.Options{HostInstallID: "save-test", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = k.Close() })
	c, err := openPackageOwner(k)
	if err != nil {
		t.Fatal(err)
	}
	c.audit = auditlog.New(64, 16)
	t.Cleanup(func() { _ = c.Close() })
	install := func(archive string, prior *localappkernel.CommittedRelease) localappkernel.Registration {
		t.Helper()
		preview, err := c.PrepareLocalPackage(ctx, archive)
		if err != nil {
			t.Fatal(err)
		}
		var handle, version string
		if prior != nil {
			handle, version = prior.RegistrationHandle, prior.Version
		}
		job, err := c.StartLocalPackage(ctx, preview.Selector, handle, version, func(string) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		done := waitQueueJob(t, k, job.JobID, func(j localappkernel.PackageJob) bool { return terminalPackagePhase(j.Phase) })
		if done.Phase != localappkernel.PackageJobCompleted {
			t.Fatal(done.Phase, done.ReasonCode)
		}
		release, err := k.PackageLifecycle().GetCommittedRelease(ctx, preview.Metadata.Expected.AppID, localappkernel.SourceClassUserImported)
		if err != nil {
			t.Fatal(err)
		}
		reg, err := k.Registrations().GetActiveByHandle(ctx, release.RegistrationHandle)
		if err != nil {
			t.Fatal(err)
		}
		return reg
	}
	uninstall := func(reg localappkernel.Registration) {
		t.Helper()
		job, err := c.StartUninstall(ctx, reg.RegistrationHandle)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = c.CompleteUninstall(ctx, job.JobID, reg.RegistrationHandle); err != nil {
			t.Fatal(err)
		}
	}
	resolve := func(account, sub string) (appstorage.ManagedOwner, error) {
		key, err := k.Registrations().ResolveSaveSubject(ctx, account, sub, func(candidate string) (bool, error) {
			return appstorage.HasCommittedSave(ctx, state, appstorage.ManagedOwner{AccountID: account, RegisteredAppSubject: candidate})
		})
		return appstorage.ManagedOwner{AccountID: account, RegisteredAppSubject: key}, err
	}
	documents, err := appstorage.NewLocalAppJSONStore(state)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(documents.Close)
	assets, err := appstorage.NewAssetStore(state, appstorage.AssetPolicy{})
	if err != nil {
		t.Fatal(err)
	}
	oldPackage := buildManagedWebTestArchive(t, "0.1.12")
	first := install(oldPackage, nil)
	original := appstorage.ManagedOwner{AccountID: "account-a", RegisteredAppSubject: first.RegisteredAppSubject}
	if _, err := documents.Write(ctx, original, "save.json", []byte(`{"level":3}`), func(commit func() error) error { return commit() }); err != nil {
		t.Fatal(err)
	}
	if _, err := assets.Write(ctx, original, "project/world.bin", "application/octet-stream", false, io.NopCloser(bytes.NewReader([]byte("world")))); err != nil {
		t.Fatal(err)
	}
	late := appstorage.ManagedOwner{AccountID: "returning-account", RegisteredAppSubject: first.RegisteredAppSubject}
	if _, err := documents.Write(ctx, late, "return.json", []byte("7"), func(commit func() error) error { return commit() }); err != nil {
		t.Fatal(err)
	}
	uninstall(first)
	empty := install(oldPackage, nil)
	_, err = assets.List(ctx, appstorage.ManagedOwner{AccountID: original.AccountID, RegisteredAppSubject: empty.RegisteredAppSubject}, "", "", 10)
	if err != nil {
		t.Fatal(err)
	}
	uninstall(empty)
	next := install(oldPackage, nil)
	if next.RegistrationHandle == first.RegistrationHandle || next.RegisteredAppSubject == first.RegisteredAppSubject {
		t.Fatal("reused authorization")
	}
	if _, err := resolve(original.AccountID, first.RegisteredAppSubject); !errors.Is(err, localappkernel.ErrNotFound) {
		t.Fatalf("retired caller opened save: %v", err)
	}
	assertSave := func(reg localappkernel.Registration) {
		t.Helper()
		restored, err := resolve(original.AccountID, reg.RegisteredAppSubject)
		if err != nil || restored != original {
			t.Fatalf("save owner %v, %v", restored, err)
		}
		doc, err := documents.Read(ctx, restored, "save.json")
		if err != nil || string(doc.JSONValue) != `{"level":3}` {
			t.Fatal(doc, err)
		}
		asset, err := assets.Open(ctx, restored, "project/world.bin")
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(asset.Body)
		_ = asset.Body.Close()
		if err != nil || string(b) != "world" {
			t.Fatal(string(b), err)
		}
	}
	assertSave(next)
	other, err := resolve("account-b", next.RegisteredAppSubject)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := documents.Read(ctx, other, "save.json"); !errors.Is(err, appstorage.ErrLocalAppJSONNotFound) {
		t.Fatalf("another account read file: %v", err)
	}
	previous, err := k.PackageLifecycle().GetCommittedRelease(ctx, next.AppID, next.SourceClass)
	if err != nil {
		t.Fatal(err)
	}
	updatedPackage := buildManagedWebTestArchive(t, "0.1.13")
	updated := install(updatedPackage, &previous)
	assertSave(updated)
	uninstall(updated)
	reinstalled := install(updatedPackage, nil)
	assertSave(reinstalled)
	returning, err := resolve(late.AccountID, reinstalled.RegisteredAppSubject)
	if err != nil || returning != late {
		t.Fatalf("account returning after an approved update lost its original save: %v %v", returning, err)
	}
	uninstall(reinstalled)
	// A different independently imported program does not acquire this save just by using its App ID.
	unrelated := install(buildManagedWebTestArchive(t, "0.1.14"), nil)
	u, err := resolve(original.AccountID, unrelated.RegisteredAppSubject)
	if err != nil || u == original {
		t.Fatalf("unrelated program reused imported data: %v %v", u, err)
	}
}
