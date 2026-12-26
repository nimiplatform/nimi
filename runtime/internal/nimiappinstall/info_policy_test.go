package nimiappinstall

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
)

// A candidate and the installed release share the same application-level policy.
func TestApprovedInfoPersistsDenialForInstalledRelease(t *testing.T) {
	t.Run("same-current", func(t *testing.T) { testInfoPolicyDenial(t, false) })
	t.Run("pending-update", func(t *testing.T) { testInfoPolicyDenial(t, true) })
}
func testInfoPolicyDenial(t *testing.T, update bool) {
	ctx := context.Background()
	clock := newControllableTestClock(time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC))
	co, client, _, transport := newInstalledLaunchPolicyFixture(t, clock)
	sel := resolvePolicyFixture(t, client)
	installed, err := co.Install(ctx, sel)
	if err != nil {
		t.Fatal(err)
	}
	clock.Advance(time.Hour)
	if update {
		transport.advanceVersion(t, "1.2.4")
		sel = resolvePolicyFixture(t, client)
	}
	t.Logf("installed=%s selected=%s", policyTestVersion, sel.DescriptorID())
	transport.setBlocked(true)
	_, err = co.ReadApprovedAppInfo(ctx, sel)
	if !errors.Is(err, publicappregistry.ErrPolicyBlocked) {
		t.Fatalf("unexpected info result: %v", err)
	}
	t.Logf("approved App info received an explicit policy denial: %v", err)
	transport.setOffline(true)
	clock.Advance(time.Hour)
	prepared := false
	err = co.PrepareInstalledLaunch(ctx, installed.Registration.RegistrationHandle, func(InstalledLaunch) error { prepared = true; return nil })
	waitBackgroundPolicyRefreshes(t, co)
	t.Logf("offline prepare callback=%t err=%v (no process launched)", prepared, err)
	if prepared || !errors.Is(err, publicappregistry.ErrPolicyBlocked) {
		t.Errorf("observed denial must remain effective offline")
	}
}

func TestPolicyDenialDuringDequeueOrRepair(t *testing.T) {
	for _, op := range []string{"dequeue", "repair"} {
		t.Run(op, func(t *testing.T) {
			ctx := context.Background()
			clock := newControllableTestClock(time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC))
			owner, client, kernel, feed := newInstalledLaunchPolicyFixture(t, clock)
			sel := resolvePolicyFixture(t, client)
			installed, err := owner.Install(ctx, sel)
			if err != nil {
				t.Fatal(err)
			}
			denied := func() {
				record, e := kernel.PackageLifecycle().GetVerifiedPolicy(ctx, installed.Release.AppID, installed.Release.ReleaseRef, sel.DescriptorID(), sel.TargetID())
				if e != nil || record.Status != localappkernel.VerifiedPolicyBlocked || record.PolicyRevision != 1 {
					t.Fatalf("missing persistent refusal: %+v: %v", record, e)
				}
			}
			stopped := func(string) error { return nil }
			clock.Advance(time.Hour)
			if op == "repair" {
				if err := os.Rename(installed.Registration.ProjectRoot, installed.Registration.ProjectRoot+".missing"); err != nil {
					t.Fatal(err)
				}
				feed.setBlocked(true)
				if _, err := owner.StartRepair(ctx, installed.Release.RegistrationHandle, stopped); !errors.Is(err, publicappregistry.ErrPolicyBlocked) {
					t.Fatal(err)
				}
			} else {
				feed.advanceVersion(t, "1.2.4")
				_, job, e := owner.beginInstall(ctx, resolvePolicyFixture(t, client), installed.Release.RegistrationHandle, installed.Release.Version, stopped)
				if e != nil {
					t.Fatal(e)
				}
				feed.setBlocked(true)
				owner.scheduleNext()
				waitQueueJob(t, kernel, job.JobID, func(j localappkernel.PackageJob) bool { return j.Phase == localappkernel.PackageJobFailed })
			}
			denied()
		})
	}
}

func TestExistingInstallationIdentityCannotBecomeNewSelection(t *testing.T) {
	clock := newControllableTestClock(time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC))
	owner, client, kernel, feed := newInstalledLaunchPolicyFixture(t, clock)
	fresh := resolvePolicyFixture(t, client)
	ref, _ := fresh.Encode()
	stored := strings.Join(strings.Split(ref, ".")[:3], ".")
	if _, e := publicappregistry.ParseApprovedTargetSelector(stored); !errors.Is(e, publicappregistry.ErrInvalidSelector) {
		t.Fatal("public RPC accepted identity without a digest")
	}
	id, err := publicSelector(stored)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	installed, err := owner.Install(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	// Reproduce a pre-cutover SQLite row instead of relying on today's
	// installer, which always writes the descriptor pin, even for a queued job.
	db, err := localappkernel.CanonicalRegistrationDatabasePath(kernel.DataRoot())
	if err != nil {
		t.Fatal(err)
	}
	execSQLitePolicyDDL(t, db, `UPDATE app_package_launch_config SET config_json=CAST(json_remove(CAST(config_json AS TEXT),'$.DescriptorSHA256','$.DescriptorBytes','$.Origin','$.TrustTier') AS BLOB)`)
	clock.Advance(time.Hour)
	if err = owner.PrepareInstalledLaunch(ctx, installed.Release.RegistrationHandle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatal(err)
	}
	waitBackgroundPolicyRefreshes(t, owner)
	feed.advanceVersion(t, "1.2.4")
	repaired, err := owner.revalidatePackageJob(ctx, id, localappkernel.PackageJobRepair)
	if err != nil || repaired.Version != "1.2.3" || repaired.DescriptorSHA256 == "" {
		t.Fatalf("original committed digest not available after update: %+v %v", repaired, err)
	}
	feed.setOffline(true)
	if err := owner.PrepareInstalledLaunch(ctx, installed.Release.RegistrationHandle, func(InstalledLaunch) error { return nil }); err != nil {
		t.Fatal(err)
	}
	waitBackgroundPolicyRefreshes(t, owner)
	feed.setOffline(false)
	feed.setBlocked(true)
	if _, err := client.Load(ctx); err != nil {
		t.Fatal(err)
	}
	feed.setOffline(true)
	if err := owner.PrepareInstalledLaunch(ctx, installed.Release.RegistrationHandle, func(InstalledLaunch) error { t.Fatal("reopened after denial"); return nil }); !errors.Is(err, publicappregistry.ErrPolicyBlocked) {
		t.Fatal(err)
	}
}
