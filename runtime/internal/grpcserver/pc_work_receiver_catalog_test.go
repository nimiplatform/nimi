package grpcserver

import (
	"bytes"
	k "github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"
)

func TestBrokenReceiverPackageDoesNotFailCatalog(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	dbPath, err := k.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	user, err := k.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := k.OpenSQLite(ctx, dbPath, user, k.Options{HostInstallID: "receiver-test", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := kernel.Close(); err != nil {
			t.Errorf("kernel.Close: %v", err)
		}
	}()
	store := kernel.PackageLifecycle()
	job, err := store.Begin(ctx, k.BeginPackageJobInput{AppID: "example.broken", SourceClass: k.SourceClassVerified, Kind: k.PackageJobInstall, TargetRef: "descriptor:broken:1.0.0", ProgressBasis: k.PackageProgressIndeterminate})
	if err != nil {
		t.Fatal(err)
	}
	for _, phase := range []k.PackageJobPhase{k.PackageJobVerifying, k.PackageJobStaging, k.PackageJobCommitting} {
		job, err = store.Advance(ctx, job.JobID, job.Phase, phase, k.PackageJobProgress{})
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err = store.CommitPackageRelease(ctx, k.CommitPackageReleaseInput{JobID: job.JobID, Version: "1.0.0", LaunchConfigJSON: []byte("{}"), AppInfoJSON: []byte("{}"), Registration: k.RegisterInstalledInput{
		AppID: "example.broken", DisplayName: "Broken", SourceClass: k.SourceClassVerified, SourceRef: "platform-app:example.broken", ProjectRoot: root, ManifestPath: filepath.Join(root, "nimi.app.yaml"),
		RawDeclaration: []string{"agent.body.pc"}, ImmutableLineageID: "lineage:broken", ProvenanceAttestationRefs: []string{"attestation:broken"}, ProvenanceRevision: 1, ExecutionProfileRef: "execution:electron", HostExecutableDigest: "host:broken", PayloadRootDigest: "payload:broken",
	}})
	if err != nil {
		t.Fatal(err)
	}
	var warnings bytes.Buffer
	items, err := installedPCWorkReceivers(ctx, kernel, "account", "", slog.New(slog.NewTextHandler(&warnings, nil)))
	if err != nil || len(items) != 0 || !strings.Contains(warnings.String(), "example.broken") {
		t.Fatalf("catalog did not isolate invalid app: %v %v %s", items, err, warnings.String())
	}
}
