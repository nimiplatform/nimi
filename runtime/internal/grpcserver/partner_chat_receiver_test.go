package grpcserver

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	appservice "github.com/nimiplatform/nimi/runtime/internal/services/app"
	"github.com/nimiplatform/nimi/runtime/internal/services/appactivity"
)

func TestPartnerChatReceiverProductionCatalog(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, dbPath, identity, localappkernel.Options{HostInstallID: "test-chat", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	svc, err := buildProductionAgentSessionService(
		config.Config{LocalStatePath: filepath.Join(t.TempDir(), "state.json")},
		nil, nil, nil, nil, kernel, func(context.Context) (string, bool) { return "acct", true },
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = svc.Close() })
	domains := []string{"agent.local", "agent.companion", "app.activity"}
	assertCandidate := func(reg localappkernel.Registration) {
		t.Helper()
		ref := appactivity.AppSourceRef("acct", reg.RegisteredAppSubject)
		current, err := svc.GetPartnerChatReceiver(ctx, &runtimev1.GetPartnerChatReceiverRequest{})
		if err != nil || len(current.Candidates) != 1 || current.Selected != nil || current.Candidates[0].SourceRef != ref || current.Candidates[0].DisplayName != "Chat" {
			t.Fatalf("receiver catalog: %v %v", current, err)
		}
		result, err := svc.SetPartnerChatReceiver(ctx, &runtimev1.SetPartnerChatReceiverRequest{SourceRef: ref})
		if err != nil || result.GetSelected().GetAppId() != reg.AppID {
			t.Fatalf("set receiver: %v %v", result, err)
		}
		if selected, err := svc.SelectedPartnerChatSubject(ctx, "acct"); err != nil || selected != reg.RegisteredAppSubject {
			t.Fatalf("selected receiver: %q %v", selected, err)
		}
	}
	assertUnavailable := func() {
		t.Helper()
		if selected, err := svc.SelectedPartnerChatSubject(ctx, "acct"); err != nil || selected != "" {
			t.Fatalf("ineligible receiver: %q %v", selected, err)
		}
		current, err := svc.GetPartnerChatReceiver(ctx, &runtimev1.GetPartnerChatReceiverRequest{})
		if err != nil || len(current.Candidates) != 0 || current.Selected != nil {
			t.Fatalf("ineligible registration in catalog: %v %v", current, err)
		}
	}
	t.Run("committed installation", func(t *testing.T) {
		packages := kernel.PackageLifecycle()
		reg := localappkernel.RegisterInstalledInput{
			AppID: "example.chat", DisplayName: "Chat", SourceRef: "package:chat", SourceClass: localappkernel.SourceClassUserImported,
			ProjectRoot: root, ManifestPath: filepath.Join(root, "nimi.app.yaml"), RawDeclaration: domains,
			ImmutableLineageID: "lineage:chat", ProvenanceRevision: 1, ExecutionProfileRef: "exec:chat",
			HostExecutableDigest: "host:chat", PayloadRootDigest: "payload:chat",
		}
		job, err := packages.Begin(ctx, localappkernel.BeginPackageJobInput{AppID: reg.AppID, SourceClass: reg.SourceClass, Kind: localappkernel.PackageJobInstall, TargetRef: "file:chat", ProgressBasis: localappkernel.PackageProgressIndeterminate})
		if err != nil {
			t.Fatal(err)
		}
		for _, phase := range []localappkernel.PackageJobPhase{localappkernel.PackageJobVerifying, localappkernel.PackageJobStaging, localappkernel.PackageJobCommitting} {
			job, err = packages.Advance(ctx, job.JobID, job.Phase, phase, localappkernel.PackageJobProgress{})
			if err != nil {
				t.Fatal(err)
			}
		}
		var icon bytes.Buffer
		art := image.NewNRGBA(image.Rect(0, 0, 128, 128))
		art.Set(64, 64, color.White)
		if err := png.Encode(&icon, art); err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(nimiapppackage.AppInfo{
			Format: "nimi.app-info/v1", AppID: reg.AppID, DisplayName: reg.DisplayName, Summary: "Chat receiver", Version: "1.0.0", TargetID: "windows-x86_64",
			Icon:           nimiapppackage.AppInfoIcon{MediaType: "image/png", DataBase64: base64.StdEncoding.EncodeToString(icon.Bytes())},
			ReadmeMarkdown: "Chat", ReleaseNotesMarkdown: "Initial release.", License: nimiapppackage.AppInfoLicense{Identifier: "MIT", Text: "MIT"},
			Carriers: []string{"native"}, SurfaceTone: "dark", AccessMode: "auth-required", AppAccess: domains, AcceptsPartnerChat: true,
			AISlots: []nimiapppackage.DeclaredAISlot{}, CapabilityContractRefs: []string{}, StoragePolicy: nimiapppackage.AppInfoStoragePolicy{Kind: "nimi-mediated-default"},
		})
		if err != nil {
			t.Fatal(err)
		}
		result, err := packages.CommitPackageRelease(ctx, localappkernel.CommitPackageReleaseInput{
			JobID: job.JobID, Version: "1.0.0", Registration: reg, AppInfoJSON: raw, LaunchConfigJSON: []byte("{}"),
		})
		if err != nil {
			t.Fatal(err)
		}
		assertCandidate(result.Registration)
		if err := kernel.Registrations().Tombstone(ctx, result.Registration.RegistrationHandle); err != nil {
			t.Fatal(err)
		}
		assertUnavailable()
	})
	t.Run("native development only", func(t *testing.T) {
		if runtime.GOOS != "windows" && runtime.GOOS != "darwin" {
			t.Skip("native development project identity requires a supported desktop OS")
		}
		project := t.TempDir()
		manifest := filepath.Join(project, "nimi.app.yaml")
		const declaration = `schema_version: 2
app_id: example.chat
locales:
  en:
    display_name: Chat
carriers: [native, web]
app_access: [agent.local, agent.companion, app.activity]
`
		if err := os.WriteFile(manifest, []byte(declaration+"accepts_partner_chat: true\n"), 0600); err != nil {
			t.Fatal(err)
		}
		release, err := appservice.ReadDevelopmentDisplayRelease(project, manifest)
		if err != nil {
			t.Fatal(err)
		}
		register := func(shell runtimev1.LocalDevelopmentShellKind) localappkernel.Registration {
			reg, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
				AppID: release.AppID, DisplayName: release.DisplayName, SourceRef: release.SourceRef,
				ProjectRoot: project, ManifestPath: manifest, ShellKind: int32(shell), RawDeclaration: domains, HostExecutableDigest: "host:chat",
			})
			if err != nil {
				t.Fatal(err)
			}
			return reg
		}
		register(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB)
		assertUnavailable()
		reg := register(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON)
		assertCandidate(reg)
		if err := os.WriteFile(manifest, []byte(declaration), 0600); err != nil {
			t.Fatal(err)
		}
		assertUnavailable()
	})
}
