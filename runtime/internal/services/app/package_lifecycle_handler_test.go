package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappinstall"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func commitInventoryTestRelease(t *testing.T, kernel *localappkernel.Kernel, appID string, info []byte) localappkernel.CommitPackageReleaseResult {
	t.Helper()
	ctx := context.Background()
	store := kernel.PackageLifecycle()
	job, err := store.Begin(ctx, localappkernel.BeginPackageJobInput{
		AppID: appID, SourceClass: localappkernel.SourceClassUserImported, Kind: localappkernel.PackageJobInstall,
		TargetRef: "local-package:v1:" + appID + ":1.0.0", ProgressBasis: localappkernel.PackageProgressIndeterminate,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, phase := range []localappkernel.PackageJobPhase{localappkernel.PackageJobReadingLocal, localappkernel.PackageJobVerifying, localappkernel.PackageJobStaging, localappkernel.PackageJobCommitting} {
		job, err = store.Advance(ctx, job.JobID, job.Phase, phase, localappkernel.PackageJobProgress{})
		if err != nil {
			t.Fatal(err)
		}
	}
	appRoot := filepath.Join(kernel.DataRoot(), appID)
	committed, err := store.CommitPackageRelease(ctx, localappkernel.CommitPackageReleaseInput{
		JobID: job.JobID, Version: "1.0.0", LaunchConfigJSON: []byte(`{"fixture":"storage-only"}`), AppInfoJSON: info,
		Registration: localappkernel.RegisterInstalledInput{
			AppID: appID, DisplayName: appID + " display", SourceClass: localappkernel.SourceClassUserImported,
			SourceRef: "local-package-app:v1:" + appID, ProjectRoot: appRoot, ManifestPath: filepath.Join(appRoot, "nimi.app.yaml"),
			RawDeclaration: []string{"runtime.consume"}, ImmutableLineageID: job.TargetRef, ProvenanceRevision: 1,
			ExecutionProfileRef: "macos-current-user-v1", HostExecutableDigest: "host:test", PayloadRootDigest: "payload:test",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return committed
}

func TestCommittedAppInventoryKeepsOtherHostBindingsInactive(t *testing.T) {
	ctx, originalService, original := packageHandlerFixture(t)
	foreign := commitInventoryTestRelease(t, original, "test.original", []byte(`{"fixture":"storage-only"}`))
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	database, err := localappkernel.CanonicalRegistrationDatabasePath(original.DataRoot())
	if err != nil {
		t.Fatal(err)
	}
	current, err := localappkernel.OpenSQLite(ctx, database, identity, localappkernel.Options{HostInstallID: "different-host-install", DataRoot: original.DataRoot()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = current.Close() })
	local := commitInventoryTestRelease(t, current, "test.current", []byte(`{"fixture":"storage-only"}`))
	service := New(nil, WithLocalAppKernel(current))
	for _, test := range []struct {
		service *Service
		release localappkernel.CommitPackageReleaseResult
	}{{service, local}, {originalService, foreign}} {
		response, err := test.service.ListCommittedAppReleases(ctx, &runtimev1.ListCommittedAppReleasesRequest{})
		if err != nil {
			t.Fatalf("an unbound package must not fail the current-host inventory: %v", err)
		}
		if len(response.Releases) != 1 || response.Releases[0].AppId != test.release.Registration.AppID ||
			string(response.Releases[0].LaunchSelector) != test.release.Registration.RegistrationHandle ||
			response.Releases[0].DisplayName != test.release.Registration.DisplayName ||
			len(response.Releases[0].AppAccess) != 1 {
			t.Fatalf("inventory leaked another host or lost current facts: %+v", response)
		}
	}
	if _, err := current.Registrations().GetByHandle(ctx, foreign.Registration.RegistrationHandle); !errors.Is(err, localappkernel.ErrRegistrationUnavailable) {
		t.Fatalf("listing reopened another host's registration: %v", err)
	}
	retained, err := current.PackageLifecycle().ListCommittedReleases(ctx)
	if err != nil || len(retained) != 2 {
		t.Fatalf("listing changed durable releases: %+v %v", retained, err)
	}
}

func TestCommittedAppInventoryStorageFailureRemainsTyped(t *testing.T) {
	ctx, service, kernel := packageHandlerFixture(t)
	if err := kernel.Close(); err != nil {
		t.Fatal(err)
	}
	_, err := service.ListCommittedAppReleases(ctx, &runtimev1.ListCommittedAppReleasesRequest{})
	assertPackageHandlerReason(t, err, codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	if strings.Contains(status.Convert(err).Message(), "database") {
		t.Fatalf("private storage detail leaked: %v", err)
	}
}

type staticApprovedAppCatalogProvider struct {
	targets []publicappregistry.ResolvedApprovedTarget
	err     error
}

func (provider staticApprovedAppCatalogProvider) ListCurrentPlatformTargets(context.Context) ([]publicappregistry.BrowseTarget, error) {
	out := make([]publicappregistry.BrowseTarget, len(provider.targets))
	for j, t := range provider.targets {
		out[j] = publicappregistry.Summary(t)
	}
	return out, provider.err
}

func TestApprovedAppCatalogProjectionKeepsSelectorAndDisplayFactsOwnerIssued(t *testing.T) {
	encode := base64.RawURLEncoding.EncodeToString
	revision := strings.Repeat("a", 40)
	descriptorID := "publisher.example@1.2.3"
	selectorText := "nats_v1_" + encode([]byte(descriptorID)) + "." +
		encode([]byte("windows-x86_64")) + "." + encode([]byte(revision)) + "." + strings.Repeat("1", 64) + ".100"
	selector, err := publicappregistry.ParseApprovedTargetSelector(selectorText)
	if err != nil {
		t.Fatal(err)
	}
	policyReason := "security-review-revoked"
	targets := []publicappregistry.ResolvedApprovedTarget{{
		Selector: selector, RegistryRevision: revision, DescriptorID: descriptorID,
		AppID: "publisher.example", DisplayName: "Example App", Version: "1.2.3", Visibility: "public",
		Origin:     "open-source-adapted",
		Upstream:   &publicappregistry.ProductUpstream{Name: "Example Upstream", URL: "https://github.com/upstream/example"},
		Admission:  publicappregistry.Admission{TrustTier: "community"},
		KillSwitch: publicappregistry.KillSwitch{Active: true, Reason: &policyReason, Revision: 4},
		Publisher:  publicappregistry.Publisher{GitHubNamespace: "publisher", NamespaceKind: "organization", Assurance: "pseudonymous"},
		Source: publicappregistry.Source{Repository: "https://github.com/publisher/example", License: publicappregistry.SourceLicense{
			SPDXExpression: "MIT", Files: []publicappregistry.LicenseFile{{Path: "LICENSE", SHA256: strings.Repeat("b", 64)}},
		}},
		Release:   publicappregistry.Release{Tag: "v1.2.3", CommitSHA: strings.Repeat("c", 40), ReleaseURL: "https://github.com/publisher/example/releases/tag/v1.2.3", ReleaseNotesURL: "https://github.com/publisher/example/releases/tag/v1.2.3"},
		AppAccess: []string{"runtime.consume"}, CapabilityContractRefs: []string{"text.generate"},
		StoragePolicy: publicappregistry.StoragePolicy{Kind: "app-owned-os-storage", OSStorageDisclosure: []publicappregistry.StorageDisclosure{{
			PathPattern: "%LOCALAPPDATA%/Example", Purpose: "cache", ExpectedSizeBand: "1–10 MiB",
		}}},
		UpdateChannel: "stable", Support: publicappregistry.Support{EscalationURL: "https://github.com/publisher/example/issues", RecoveryInstructions: "Reinstall."},
		Target: publicappregistry.Target{TargetID: "windows-x86_64", OS: "windows", Arch: "x86_64", AssetName: "example.nimiapp", Size: 42,
			RuntimeEntry: "payload/example.exe", ExecutionProfileRef: "windows-user-mode-as-invoker-v1",
			NativeTrust: publicappregistry.NativeTrust{WindowsCodeSigning: "unsigned", MacOSNotarization: "not-applicable"}},
	}}
	service := New(nil, WithApprovedAppCatalogProvider(staticApprovedAppCatalogProvider{targets: targets}))
	response, err := service.ListApprovedAppCatalogTargets(context.Background(), &runtimev1.ListApprovedAppCatalogTargetsRequest{AppIds: []string{targets[0].AppID}})
	if err != nil || len(response.GetTargets()) != 1 || len(response.Targets[0].ApprovedTargetSelector) != 0 || response.Targets[0].DescriptorId != descriptorID {
		t.Fatalf("summary: %v err=%v", response, err)
	}
	projected, err := approvedAppCatalogTargetProjection(targets[0])
	if err != nil {
		t.Fatal(err)
	}
	if string(projected.GetApprovedTargetSelector()) != selectorText || projected.GetObservedRegistryRevision() != revision ||
		projected.GetDescriptorId() != descriptorID || projected.GetPublisherGithubNamespace() != "publisher" ||
		projected.GetSourceLicenseSpdxExpression() != "MIT" || projected.GetWindowsCodeSigning() != "unsigned" ||
		!projected.GetPolicyBlocked() || projected.GetPolicyReason() != policyReason || projected.GetPolicyRevision() != 4 ||
		projected.GetProductOrigin() != "open-source-adapted" || projected.GetProductUpstream().GetName() != "Example Upstream" ||
		projected.GetProductUpstream().GetUrl() != "https://github.com/upstream/example" || projected.GetAdmissionTrustTier() != "community" {
		t.Fatalf("Catalog target = %+v", projected)
	}
	targets[0].AppAccess[0] = "mutated"
	targets[0].StoragePolicy.OSStorageDisclosure[0].Purpose = "mutated"
	if projected.GetAppAccess()[0] != "runtime.consume" || projected.GetOsStorageDisclosures()[0].GetPurpose() != "cache" || projected.GetOsStorageDisclosures()[0].GetExpectedSizeBand() != "1–10 MiB" {
		t.Fatalf("Catalog projection retained mutable provider slices: %+v", projected)
	}
}

func TestAppPackageInstallStartErrorsRemainTyped(t *testing.T) {
	reason := "security-review-revoked"
	tests := []struct {
		name       string
		err        error
		code       codes.Code
		reasonCode runtimev1.ReasonCode
	}{
		{name: "invalid", err: publicappregistry.ErrInvalidSelector, code: codes.InvalidArgument, reasonCode: runtimev1.ReasonCode_APP_PACKAGE_SELECTION_INVALID},
		{name: "row absent", err: publicappregistry.ErrCatalogAppNotFound, code: codes.FailedPrecondition, reasonCode: runtimev1.ReasonCode_APP_CATALOG_ROW_ABSENT},
		{name: "stale", err: publicappregistry.ErrStaleSelection, code: codes.Aborted, reasonCode: runtimev1.ReasonCode_APP_PACKAGE_SELECTION_STALE},
		{name: "policy", err: &publicappregistry.PolicyBlockedError{Reason: reason, Revision: 3}, code: codes.FailedPrecondition, reasonCode: runtimev1.ReasonCode_APP_PACKAGE_POLICY_BLOCKED},
		{name: "installed", err: nimiappinstall.ErrAppAlreadyInstalled, code: codes.AlreadyExists, reasonCode: runtimev1.ReasonCode_APP_PACKAGE_ALREADY_INSTALLED},
		{name: "active", err: localappkernel.ErrPackageJobActive, code: codes.Aborted, reasonCode: runtimev1.ReasonCode_APP_PACKAGE_JOB_ACTIVE},
		{name: "unavailable", err: nimiappinstall.ErrUnsupportedInstallPlatform, code: codes.FailedPrecondition, reasonCode: runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE},
		{name: "Registry unavailable", err: publicappregistry.ErrRegistryUnavailable, code: codes.Unavailable, reasonCode: runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE},
		{name: "persistence unavailable", err: nimiappinstall.ErrInstallPersistenceUnavailable, code: codes.Unavailable, reasonCode: runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE},
		{name: "canceled", err: context.Canceled, code: codes.Canceled},
		{name: "deadline", err: context.DeadlineExceeded, code: codes.DeadlineExceeded},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := appPackageInstallStartError(test.err)
			reasonCode, hasReason := grpcerr.ExtractReasonCode(err)
			if status.Code(err) != test.code || test.reasonCode != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED && reasonCode != test.reasonCode ||
				test.reasonCode == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED && hasReason {
				t.Fatalf("start error code=%s reason=%s err=%v", status.Code(err), reasonCode, err)
			}
		})
	}
}

func TestApprovedAppCatalogErrorsRemainTyped(t *testing.T) {
	tests := []struct {
		name       string
		err        error
		code       codes.Code
		reasonCode runtimev1.ReasonCode
	}{
		{name: "unsupported target", err: publicappregistry.ErrCatalogTargetNotFound, code: codes.FailedPrecondition, reasonCode: runtimev1.ReasonCode_APP_CATALOG_UNAVAILABLE},
		{name: "Registry unavailable", err: publicappregistry.ErrRegistryUnavailable, code: codes.Unavailable, reasonCode: runtimev1.ReasonCode_APP_CATALOG_UNAVAILABLE},
		{name: "invalid snapshot", err: publicappregistry.ErrInvalidRegistrySnapshot, code: codes.Unavailable, reasonCode: runtimev1.ReasonCode_APP_CATALOG_UNAVAILABLE},
		{name: "canceled", err: context.Canceled, code: codes.Canceled},
		{name: "deadline", err: context.DeadlineExceeded, code: codes.DeadlineExceeded},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := approvedAppCatalogError(test.err)
			reasonCode, hasReason := grpcerr.ExtractReasonCode(err)
			if status.Code(err) != test.code || test.reasonCode != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED && reasonCode != test.reasonCode ||
				test.reasonCode == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED && hasReason {
				t.Fatalf("Catalog error code=%s reason=%s err=%v", status.Code(err), reasonCode, err)
			}
		})
	}

	service := New(nil)
	_, err := service.ListApprovedAppCatalogTargets(context.Background(), &runtimev1.ListApprovedAppCatalogTargetsRequest{})
	reasonCode, _ := grpcerr.ExtractReasonCode(err)
	if status.Code(err) != codes.FailedPrecondition || reasonCode != runtimev1.ReasonCode_APP_CATALOG_UNAVAILABLE {
		t.Fatalf("unwired Catalog code=%s reason=%s err=%v", status.Code(err), reasonCode, err)
	}
}

func TestRuntimeAppPackageReadAndUnwiredMutationStaySeparated(t *testing.T) {
	for _, source := range []localappkernel.SourceClass{localappkernel.SourceClassVerified, localappkernel.SourceClassUserImported} {
		t.Run(string(source), func(t *testing.T) {
			sourceProto, _ := packageSourceClassToProto(source)
			ctx := context.Background()
			identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 77)
			if err != nil {
				t.Fatal(err)
			}
			dataRoot := t.TempDir()
			databasePath, err := localappkernel.CanonicalRegistrationDatabasePath(dataRoot)
			if err != nil {
				t.Fatal(err)
			}
			kernel, err := localappkernel.OpenSQLite(ctx, databasePath, identity, localappkernel.Options{
				Random: bytes.NewReader(bytes.Repeat([]byte{0xd1}, 1024)), HostInstallID: "package-handler-host", DataRoot: dataRoot,
			})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = kernel.Close() })
			job, err := kernel.PackageLifecycle().Begin(ctx, localappkernel.BeginPackageJobInput{
				AppID: "nimi.example", SourceClass: source,
				Kind: localappkernel.PackageJobRepair, TargetRef: "descriptor:nimi.example:1.0.0",
				ProgressBasis: localappkernel.PackageProgressIndeterminate, Cancelable: true,
			})
			if err != nil {
				t.Fatal(err)
			}
			service := New(nil, WithLocalAppKernel(kernel))

			releases, err := service.ListCommittedAppReleases(ctx, &runtimev1.ListCommittedAppReleasesRequest{})
			if err != nil || len(releases.GetReleases()) != 0 || releases.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED {
				t.Fatalf("committed releases = %+v err=%v", releases, err)
			}
			jobs, err := service.ListAppPackageJobs(ctx, &runtimev1.ListAppPackageJobsRequest{})
			if err != nil || len(jobs.GetJobs()) != 1 || string(jobs.GetJobs()[0].GetJobId()) != job.JobID ||
				jobs.GetJobs()[0].GetSourceClass() != sourceProto {
				t.Fatalf("package jobs = %+v err=%v", jobs, err)
			}
			loaded, err := service.GetAppPackageJob(ctx, &runtimev1.GetAppPackageJobRequest{JobId: []byte(job.JobID)})
			if err != nil || loaded.GetJob().GetPhase() != runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_QUEUED {
				t.Fatalf("loaded package job = %+v err=%v", loaded, err)
			}

			_, err = service.CancelAppPackageJob(ctx, &runtimev1.CancelAppPackageJobRequest{
				JobId: []byte(job.JobID), ExpectedPhase: runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_VERIFYING,
				ReasonCode: "user-canceled",
			})
			reason, _ := grpcerr.ExtractReasonCode(err)
			if status.Code(err) != codes.Aborted || reason != runtimev1.ReasonCode_APP_PACKAGE_JOB_PHASE_CONFLICT {
				t.Fatalf("unwired cancel = code=%s reason=%s err=%v", status.Code(err), reason, err)
			}
			loaded, err = service.GetAppPackageJob(ctx, &runtimev1.GetAppPackageJobRequest{JobId: []byte(job.JobID)})
			if err != nil || loaded.GetJob().GetPhase() != runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_QUEUED {
				t.Fatalf("unwired cancel mutated job = %+v err=%v", loaded, err)
			}

			canceled, err := service.CancelAppPackageJob(ctx, &runtimev1.CancelAppPackageJobRequest{
				JobId: []byte(job.JobID), ExpectedPhase: runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_QUEUED, ReasonCode: "user-canceled",
			})
			if err != nil || canceled.GetJob().GetPhase() != runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_CANCELED {
				t.Fatalf("owner cancellation = %+v err=%v", canceled, err)
			}

			_, err = service.StartAppPackageInstall(ctx, &runtimev1.StartAppPackageInstallRequest{ApprovedTargetSelector: []byte("invalid")})
			reason, _ = grpcerr.ExtractReasonCode(err)
			if status.Code(err) != codes.InvalidArgument || reason != runtimev1.ReasonCode_APP_PACKAGE_SELECTION_INVALID {
				t.Fatalf("invalid start = code=%s reason=%s err=%v", status.Code(err), reason, err)
			}
			encode := base64.RawURLEncoding.EncodeToString
			selector := "nats_v1_" + encode([]byte("publisher.example@1.2.3")) + "." +
				encode([]byte("windows-x86_64")) + "." + encode([]byte(strings.Repeat("a", 40))) + "." + strings.Repeat("1", 64) + ".100"
			_, err = service.StartAppPackageInstall(ctx, &runtimev1.StartAppPackageInstallRequest{
				ApprovedTargetSelector: []byte(selector),
			})
			reason, _ = grpcerr.ExtractReasonCode(err)
			if status.Code(err) != codes.FailedPrecondition || reason != runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE {
				t.Fatalf("unwired start = code=%s reason=%s err=%v", status.Code(err), reason, err)
			}

		})
	}
}
