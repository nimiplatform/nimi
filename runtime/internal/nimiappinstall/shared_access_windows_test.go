//go:build windows

package nimiappinstall

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"golang.org/x/sys/windows"
)

// Exercise actual kernel reads on both sides of publication. The reader uses
// the built-in anonymous token, without elevation or changes to any account.
func TestWindowsPublishedProgramReadableByDifferentToken(t *testing.T) {
	coordinator, registry, _, _ := newInstallFixture(t, false)
	shared := coordinator.programsRoot
	anonymous, err := windows.CreateWellKnownSid(windows.WinAnonymousSid)
	if err != nil {
		t.Fatal(err)
	}
	descriptor, err := windows.GetNamedSecurityInfo(shared.Name(), windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	old, _, err := descriptor.DACL()
	if err != nil {
		t.Fatal(err)
	}
	acl, err := windows.ACLFromEntries([]windows.EXPLICIT_ACCESS{{
		AccessPermissions: windows.FILE_GENERIC_READ | windows.FILE_GENERIC_EXECUTE,
		AccessMode:        windows.GRANT_ACCESS, Inheritance: windows.SUB_CONTAINERS_AND_OBJECTS_INHERIT,
		Trustee: windows.TRUSTEE{TrusteeForm: windows.TRUSTEE_IS_SID, TrusteeType: windows.TRUSTEE_IS_USER, TrusteeValue: windows.TrusteeValueFromSID(anonymous)},
	}}, old)
	if err != nil {
		t.Fatal(err)
	}
	if err = windows.SetNamedSecurityInfo(shared.Name(), windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, acl, nil); err != nil {
		t.Fatal(err)
	}
	if err = coordinator.workRoot.WriteFile("reader-negative-control", []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	installed, err := coordinator.Install(context.Background(), resolveInstallFixture(t, registry))
	if err != nil {
		t.Fatal(err)
	}
	public := filepath.Join(filepath.Base(installed.Registration.ProjectRoot), "manifest.json")
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	proc := windows.NewLazySystemDLL("advapi32.dll").NewProc("ImpersonateAnonymousToken")
	ok, _, callErr := proc.Call(uintptr(windows.CurrentThread()))
	if ok == 0 {
		t.Fatalf("obtain unprivileged reader token: %v", callErr)
	}
	defer func() {
		if err := windows.RevertToSelf(); err != nil {
			t.Fatalf("release reader token: %v", err)
		}
	}()
	if _, err := coordinator.workRoot.ReadFile("reader-negative-control"); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("reader private access: %v", err)
	}
	if data, err := shared.ReadFile(public); err != nil || len(data) == 0 {
		t.Fatalf("reader could not read published manifest: %v", err)
	}
}

// A foreign slot with missing evidence preserves the program. Once its
// private directory is actually gone, owner reconciliation completes the job.
func TestUninstallKeepsUnknownSlotUntilReconciled(t *testing.T) {
	c, registry, kernel, _ := newInstallFixture(t, false)
	ctx := context.Background()
	program, err := c.Install(ctx, resolveInstallFixture(t, registry))
	if err != nil {
		t.Fatal(err)
	}
	slot := filepath.Join(kernel.DataRoot(), "dev", "local")
	if err := os.MkdirAll(slot, 0700); err != nil {
		t.Fatal(err)
	}
	handle := program.Registration.RegistrationHandle
	job, err := c.StartUninstall(ctx, handle)
	if err != nil {
		t.Fatal(err)
	}
	job, err = c.CompleteUninstall(ctx, job.JobID, handle)
	if err != nil || job.ReasonCode != cleanupPending {
		t.Fatalf("missing slot evidence: %+v %v", job, err)
	}
	if _, err := os.Stat(program.Registration.ProjectRoot); err != nil {
		t.Fatal(err)
	}
	lease := filepath.Join("leases", "dev-local.json")
	snapshot, err := json.Marshal([]string{program.Release.PayloadRootDigest})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.packagesRoot.WriteFile(lease, snapshot, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(slot); err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(program.Registration.ProjectRoot, "manifest.json")
	if err := os.Rename(manifest, manifest+".pending"); err != nil {
		t.Fatal(err)
	}
	if err := c.CheckSharedPrograms(ctx); err == nil {
		t.Fatal("incomplete program was reclaimed")
	}
	if _, err := c.packagesRoot.Lstat(lease); err != nil {
		t.Fatalf("cleanup lost the stale slot's recovery evidence: %v", err)
	}
	if err := os.Rename(manifest+".pending", manifest); err != nil {
		t.Fatal(err)
	}
	if err := c.CheckSharedPrograms(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(program.Registration.ProjectRoot); !os.IsNotExist(err) {
		t.Fatalf("unclaimed tree survived: %v", err)
	}
	if _, err := c.packagesRoot.Lstat(lease); !os.IsNotExist(err) {
		t.Fatalf("deleted slot's usage snapshot survived: %v", err)
	}
	job, err = c.GetJob(ctx, job.JobID)
	if err != nil || job.ReasonCode != "" {
		t.Fatalf("cleanup was not settled: %+v %v", job, err)
	}
}
