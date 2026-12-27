//go:build darwin || windows

package grpcserver

import (
	"os"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	appservice "github.com/nimiplatform/nimi/runtime/internal/services/app"
)

func TestDisplayReceiversDevelopmentDirectoryReplacement(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	db, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	user, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, db, user, localappkernel.Options{HostInstallID: "receiver-test", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })

	project := filepath.Join(root, "receiver")
	manifest := filepath.Join(project, "nimi.app.yaml")
	create := func() {
		t.Helper()
		if err := os.Mkdir(project, 0o700); err != nil {
			t.Fatal(err)
		}
		const declaration = `schema_version: 2
app_id: example.receiver
carriers: [native]
locales:
  en:
    display_name: Receiver
app_access: [agent.embodiment]
embodiment_formats: [vrm]
`
		if err := os.WriteFile(manifest, []byte(declaration), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	create()
	release, err := appservice.ReadDevelopmentDisplayRelease(project, manifest)
	if err != nil {
		t.Fatal(err)
	}
	reg, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID: release.AppID, DisplayName: release.DisplayName, SourceRef: release.SourceRef,
		ProjectRoot: release.InstallRoot, ManifestPath: release.ManifestRef,
		ShellKind:      int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON),
		RawDeclaration: release.Declaration, HostExecutableDigest: "host:receiver",
	})
	if err != nil {
		t.Fatal(err)
	}
	inventory := displayReceivers(kernel)
	check := func(t *testing.T, want int) {
		t.Helper()
		for _, subject := range []string{"", reg.RegisteredAppSubject} {
			got, err := inventory(ctx, "account", subject)
			if err != nil || len(got) != want || (want == 1 && got[0].Subject != reg.RegisteredAppSubject) {
				t.Fatalf("inventory(%q) = %v, %v, want %d receivers", subject, got, err, want)
			}
		}
	}
	check(t, 1) // Cold launch does not require a live receiver or executable.
	original := filepath.Join(root, "original")
	if err := os.Rename(project, original); err != nil {
		t.Fatal(err)
	}
	create() // Same path and identical declaration, different directory.
	check(t, 0)
	if err := os.Rename(project, filepath.Join(root, "replacement")); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(original, project); err != nil {
		t.Fatal(err)
	}
	check(t, 1) // Inventory did not remove or rebind the original registration.

	t.Run("an unrelated install on another host does not hide this receiver", func(t *testing.T) {
		other, err := localappkernel.OpenSQLite(ctx, db, user, localappkernel.Options{HostInstallID: "other-host", DataRoot: root})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = other.Close() })
		foreign := commitHandoffReceiver(t, ctx, other, localappkernel.RegisterInstalledInput{
			AppID: "nimi.harness", DisplayName: "Nimi Harness", SourceClass: localappkernel.SourceClassUserImported,
			SourceRef: "package:harness", ProjectRoot: "/installed/harness", ManifestPath: "/installed/harness/nimi.app.yaml",
			RawDeclaration:     []string{"agent.body.pc", "agent.session.manage", "agent.local"},
			ImmutableLineageID: "lineage:harness", ProvenanceRevision: 1, ExecutionProfileRef: "exec:harness",
			HostExecutableDigest: "host:harness", PayloadRootDigest: "payload:harness",
		})
		check(t, 1)
		if got, err := inventory(ctx, "account", foreign.RegisteredAppSubject); err != nil || len(got) != 0 {
			t.Fatalf("other host receiver: %v, %v", got, err)
		}
		if got, err := installedPCWorkReceivers(ctx, kernel, "account", foreign.RegisteredAppSubject, nil); err != nil || len(got) != 0 {
			t.Fatalf("other host PC work receiver: %v, %v", got, err)
		}
	})
}
