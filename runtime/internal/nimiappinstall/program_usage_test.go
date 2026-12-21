package nimiappinstall

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
)

func openProgramUsageTestKernel(t *testing.T, root, state, host string) *localappkernel.Kernel {
	t.Helper()
	ctx := context.Background()
	identity, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenEnvironmentSQLite(ctx, filepath.Join(root, state), identity, localappkernel.Options{
		HostInstallID: host,
		DataRoot:      root,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	return kernel
}

func installLocalManagedWebForUsageTest(t *testing.T, coordinator *Coordinator, kernel *localappkernel.Kernel, version string) (localappkernel.Registration, localappkernel.CommittedRelease) {
	t.Helper()
	ctx := context.Background()
	path := buildManagedWebTestArchive(t, version)
	preview, err := coordinator.PrepareLocalPackage(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	job, err := coordinator.StartLocalPackage(ctx, preview.Selector, "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		current, err := coordinator.GetJob(ctx, job.JobID)
		if err != nil || current.Phase == localappkernel.PackageJobFailed {
			t.Fatalf("local package install failed: %+v err=%v", current, err)
		}
		if current.Phase == localappkernel.PackageJobCompleted {
			release, err := kernel.PackageLifecycle().GetCommittedRelease(ctx, preview.Metadata.Expected.AppID, localappkernel.SourceClassUserImported)
			if err != nil {
				t.Fatal(err)
			}
			reg, err := kernel.Registrations().GetByHandle(ctx, release.RegistrationHandle)
			if err != nil {
				t.Fatal(err)
			}
			return reg, release
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("local package install timed out")
	return localappkernel.Registration{}, localappkernel.CommittedRelease{}
}

func TestUninstallCleanupWriteFailureKeepsCommittedReceipt(t *testing.T) {
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	root := t.TempDir()
	kernel := openProgramUsageTestKernel(t, root, "core", "installed-home")
	owner, err := openPackageOwner(kernel)
	if err != nil {
		t.Fatal(err)
	}
	owner.audit = auditlog.New(64)
	t.Cleanup(func() { _ = owner.Close() })
	reg, _ := installLocalManagedWebForUsageTest(t, owner, kernel, "0.2.1")
	job, err := owner.StartUninstall(t.Context(), reg.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}
	path, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`CREATE TRIGGER fail_cleanup_write BEFORE UPDATE OF reason_code ON app_package_job
		WHEN OLD.kind='uninstall' AND OLD.phase='completed'
		BEGIN SELECT RAISE(ABORT,'cleanup disposition unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	completed, err := owner.CompleteUninstall(t.Context(), job.JobID, reg.RegistrationHandle)
	if err != nil || completed.Phase != localappkernel.PackageJobCompleted || completed.JobID != job.JobID || completed.ReasonCode != cleanupPending {
		t.Fatalf("uninstall lost its receipt: %+v, err=%v", completed, err)
	}
	if _, err := kernel.Registrations().GetActiveByHandle(t.Context(), reg.RegistrationHandle); err == nil {
		t.Fatal("completed uninstall left a live registration")
	}
	if _, err := db.Exec("DROP TRIGGER fail_cleanup_write"); err != nil {
		t.Fatal(err)
	}
	if err := owner.CheckSharedPrograms(t.Context()); err != nil {
		t.Fatal(err)
	}
	recovered, err := owner.GetJob(t.Context(), job.JobID)
	if err != nil || recovered.Phase != localappkernel.PackageJobCompleted || recovered.ReasonCode != "" {
		t.Fatalf("cleanup failed to settle: %+v, err=%v", recovered, err)
	}
	if results := packageAuditRecords(t, owner.audit, "app_package.uninstall"); len(results) != 1 {
		t.Fatalf("recorded %d uninstall effects", len(results))
	}
}

func TestStartupRecoveryPublishesEmptyUsageLeaseEagerly(t *testing.T) {
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	ctx := context.Background()
	root := t.TempDir()

	// Source slot initializes and runs startup recovery with zero installed Apps.
	devKernel := openProgramUsageTestKernel(t, root, "dev/local", "source-home")
	if err := Recover(ctx, devKernel); err != nil {
		t.Fatalf("dev/local Recover: %v", err)
	}
	leasePath := filepath.Join(root, "apps", "packages", "leases", "dev-local.json")
	leaseBytes, err := os.ReadFile(leasePath)
	if err != nil {
		t.Fatalf("dev-local lease was not eagerly published on startup recovery: %v", err)
	}
	if string(leaseBytes) != "[]" {
		t.Fatalf("empty dev-local lease = %q, want []", string(leaseBytes))
	}

	// Core slot installs and uninstalls an App while dev/local exists on disk.
	// Because dev-local eagerly published [], core reclaims the shared binary immediately.
	coreKernel := openProgramUsageTestKernel(t, root, "core", "installed-home")
	if err := Recover(ctx, coreKernel); err != nil {
		t.Fatalf("core Recover: %v", err)
	}
	core, err := openPackageOwner(coreKernel)
	if err != nil {
		t.Fatal(err)
	}
	core.audit = auditlog.New(64)
	t.Cleanup(func() { _ = core.Close() })

	reg, _ := installLocalManagedWebForUsageTest(t, core, coreKernel, "0.2.1")
	uninstallJob, err := core.StartUninstall(ctx, reg.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}
	completed, err := core.CompleteUninstall(ctx, uninstallJob.JobID, reg.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}
	if completed.ReasonCode != "" {
		t.Fatalf("expected immediate reclamation with empty sibling lease, got reason=%q", completed.ReasonCode)
	}
	if _, err := os.Stat(reg.ProjectRoot); !os.IsNotExist(err) {
		t.Fatalf("shared program binary survived uninstall despite empty sibling lease: %v", err)
	}
}

func TestUsedProgramDigestsReportsPermissionErrorInsteadOfMissingLease(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("POSIX non-root EACCES container test")
	}
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	ctx := context.Background()
	root := t.TempDir()

	coreKernel := openProgramUsageTestKernel(t, root, "core", "installed-home")
	core, err := openPackageOwner(coreKernel)
	if err != nil {
		t.Fatal(err)
	}
	core.audit = auditlog.New(64)
	t.Cleanup(func() { _ = core.Close() })

	reg, _ := installLocalManagedWebForUsageTest(t, core, coreKernel, "0.2.2")

	// Simulate an unreadable <dataRoot>/dev container (EACCES on Lstat("<dataRoot>/dev/local")).
	devContainer := filepath.Join(root, "dev")
	if err := os.MkdirAll(filepath.Join(devContainer, "local"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(devContainer, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(devContainer, 0o755) })

	_, err = core.usedProgramDigests(ctx, nil)
	if err == nil {
		t.Fatal("expected permission error when inspecting unreadable dev container")
	}
	if !errors.Is(err, os.ErrPermission) {
		t.Fatalf("expected os.ErrPermission, got: %v", err)
	}
	if !strings.Contains(err.Error(), "inspect App environment") || strings.Contains(err.Error(), "is unknown") {
		t.Fatalf("EACCES was misreported as missing lease: %v", err)
	}

	// Uninstall must fail safe (retain program binary) while container is unreadable.
	uninstallJob, err := core.StartUninstall(ctx, reg.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}
	completed, err := core.CompleteUninstall(ctx, uninstallJob.JobID, reg.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}
	if completed.ReasonCode != cleanupPending {
		t.Fatalf("expected %q when container is unreadable, got %q", cleanupPending, completed.ReasonCode)
	}
	if _, err := os.Stat(reg.ProjectRoot); err != nil {
		t.Fatalf("program binary was deleted despite unreadable dev container: %v", err)
	}
}

func TestReconcileUnusedProgramsSweepsOrphansOnlyWhenAllSlotsKnown(t *testing.T) {
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	ctx := context.Background()
	root := t.TempDir()

	// Use dev/local to materialize a genuine verified release directory, then delete
	// dev/local and its lease completely so the release directory becomes a true orphan
	// with no lease and no job referencing it.
	devKernel := openProgramUsageTestKernel(t, root, "dev/local", "source-home")
	devOwner, err := openPackageOwner(devKernel)
	if err != nil {
		t.Fatal(err)
	}
	devOwner.audit = auditlog.New(64)
	orphanReg, _ := installLocalManagedWebForUsageTest(t, devOwner, devKernel, "0.2.3")
	if err := devOwner.Close(); err != nil {
		t.Fatal(err)
	}
	if err := devKernel.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(filepath.Join(root, "dev", "local")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, "apps", "packages", "leases", "dev-local.json")); err != nil {
		t.Fatal(err)
	}

	// Also plant an unverified user directory with a sha256-<64hex> name; orphan
	// sweep must verify package bytes and never delete unverified user directories.
	unverifiedDir := filepath.Join(root, "apps", "packages", "releases", "sha256-"+strings.Repeat("0", 64))
	if err := os.MkdirAll(unverifiedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(unverifiedDir, "user-file.txt"), []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}

	coreKernel := openProgramUsageTestKernel(t, root, "core", "installed-home")
	core, err := openPackageOwner(coreKernel)
	if err != nil {
		t.Fatal(err)
	}
	core.audit = auditlog.New(64)
	t.Cleanup(func() { _ = core.Close() })

	// r045 safety floor: a historical foreign slot existing on disk without a
	// readable lease MUST preserve all shared programs (including orphans).
	unknownSlot := filepath.Join(root, "dev", "official")
	if err := os.MkdirAll(unknownSlot, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := core.CheckSharedPrograms(ctx); err == nil {
		t.Fatal("CheckSharedPrograms succeeded despite unknown foreign slot without lease")
	}
	if _, err := os.Stat(orphanReg.ProjectRoot); err != nil {
		t.Fatalf("r045 violation: shared program deleted while foreign slot lease was unknown: %v", err)
	}

	// Once the foreign slot publishes an empty readable lease (all existing slots known),
	// orphan release sweep reclaims the genuine unreferenced package while keeping
	// unverified directories untouched.
	if err := os.WriteFile(filepath.Join(root, "apps", "packages", "leases", "dev-official.json"), []byte("[]"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := core.CheckSharedPrograms(ctx); err != nil {
		t.Fatalf("CheckSharedPrograms with all slots known: %v", err)
	}
	if _, err := os.Stat(orphanReg.ProjectRoot); !os.IsNotExist(err) {
		t.Fatalf("unreferenced orphaned release directory survived sweep: %v", err)
	}
	if _, err := os.Stat(filepath.Join(unverifiedDir, "user-file.txt")); err != nil {
		t.Fatalf("unverified directory was deleted by orphan sweep: %v", err)
	}
}

func TestReconcileUnusedProgramsSkipsOrphanSweepWhileJobActive(t *testing.T) {
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	ctx := context.Background()
	root := t.TempDir()

	devKernel := openProgramUsageTestKernel(t, root, "dev/local", "source-home")
	devOwner, err := openPackageOwner(devKernel)
	if err != nil {
		t.Fatal(err)
	}
	devOwner.audit = auditlog.New(64)
	orphanReg, _ := installLocalManagedWebForUsageTest(t, devOwner, devKernel, "0.2.4")
	if err := devOwner.Close(); err != nil {
		t.Fatal(err)
	}
	if err := devKernel.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(filepath.Join(root, "dev", "local")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, "apps", "packages", "leases", "dev-local.json")); err != nil {
		t.Fatal(err)
	}

	coreKernel := openProgramUsageTestKernel(t, root, "core", "installed-home")
	core, err := openPackageOwner(coreKernel)
	if err != nil {
		t.Fatal(err)
	}
	core.audit = auditlog.New(64)
	t.Cleanup(func() { _ = core.Close() })

	// Create a non-terminal queued install job.
	total := uint64(1024)
	if _, err := coreKernel.PackageLifecycle().Begin(ctx, localappkernel.BeginPackageJobInput{
		AppID:           "publisher.active-job",
		SourceClass:     localappkernel.SourceClassVerified,
		Kind:            localappkernel.PackageJobInstall,
		TargetRef:       "publisher.active-job@1.0.0",
		ProgressBasis:   localappkernel.PackageProgressBytes,
		BytesTotal:      &total,
		Cancelable:      true,
		DisplayName:     "Active Job",
		TargetVersion:   "1.0.0",
		TargetOS:        "any",
		TargetArch:      "any",
	}); err != nil {
		t.Fatal(err)
	}

	if err := core.CheckSharedPrograms(ctx); err != nil {
		t.Fatalf("CheckSharedPrograms with active job: %v", err)
	}
	if _, err := os.Stat(orphanReg.ProjectRoot); err != nil {
		t.Fatalf("orphan sweep removed release directory while a package job was active: %v", err)
	}
}

func TestSharedPackagesOSLockSerializesCrossSlotReconcile(t *testing.T) {
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	ctx := context.Background()
	root := t.TempDir()

	coreKernel := openProgramUsageTestKernel(t, root, "core", "installed-home")
	core, err := openPackageOwner(coreKernel)
	if err != nil {
		t.Fatal(err)
	}
	core.audit = auditlog.New(64)
	t.Cleanup(func() { _ = core.Close() })

	devKernel := openProgramUsageTestKernel(t, root, "dev/local", "source-home")
	dev, err := openPackageOwner(devKernel)
	if err != nil {
		t.Fatal(err)
	}
	dev.audit = auditlog.New(64)
	t.Cleanup(func() { _ = dev.Close() })

	// Publish initial leases for both slots via startup recovery.
	if err := core.Recover(ctx); err != nil {
		t.Fatalf("core initial Recover: %v", err)
	}
	if err := dev.Recover(ctx); err != nil {
		t.Fatalf("dev initial Recover: %v", err)
	}

	// Hold the cross-slot OS lock via core (simulating an in-flight publish in core).
	unlockCore, err := core.lockSharedPackages()
	if err != nil {
		t.Fatalf("core.lockSharedPackages: %v", err)
	}

	reconcileDone := make(chan error, 1)
	go func() {
		reconcileDone <- dev.CheckSharedPrograms(ctx)
	}()

	// While core holds the OS lock, dev's CheckSharedPrograms must block.
	select {
	case err := <-reconcileDone:
		unlockCore()
		t.Fatalf("dev CheckSharedPrograms bypassed cross-slot OS lock (err=%v)", err)
	case <-time.After(120 * time.Millisecond):
	}

	unlockCore()

	select {
	case err := <-reconcileDone:
		if err != nil {
			t.Fatalf("dev CheckSharedPrograms after lock release: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("dev CheckSharedPrograms timed out after core released cross-slot OS lock")
	}
}
