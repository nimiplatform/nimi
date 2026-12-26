package nimiappinstall

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
)

func buildManagedWebTestArchive(t *testing.T, version string) string {
	t.Helper()
	icon := image.NewNRGBA(image.Rect(0, 0, 128, 128))
	icon.Set(64, 64, color.NRGBA{R: 35, G: 165, B: 220, A: 255})
	var iconBytes bytes.Buffer
	if err := png.Encode(&iconBytes, icon); err != nil {
		t.Fatal(err)
	}
	manifest, err := json.Marshal(map[string]any{
		"format":        "nimi.app-package/v2",
		"app_id":        "publisher.managed-demo",
		"version":       version,
		"target_id":     nimiapppackage.ManagedWebTargetID,
		"os":            "any",
		"arch":          "any",
		"runtime_entry": nimiapppackage.ManagedWebRuntimeEntry,
		"native_trust": map[string]any{
			"posture":             "nimi-managed-carrier",
			"certificate_subject": nil,
		},
		"execution_profile": map[string]any{
			"launch_mode": nimiapppackage.ManagedWebExecutionProfileRef,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	appInfo, err := json.Marshal(map[string]any{
		"format":                   "nimi.app-info/v1",
		"app_id":                   "publisher.managed-demo",
		"version":                  version,
		"target_id":                nimiapppackage.ManagedWebTargetID,
		"display_name":             "Managed Demo",
		"summary":                  "Managed web test app.",
		"icon":                     map[string]any{"media_type": "image/png", "data_base64": base64.StdEncoding.EncodeToString(iconBytes.Bytes())},
		"readme_markdown":          "Use managed demo.",
		"release_notes_markdown":   "Release " + version,
		"license":                  map[string]any{"identifier": "MIT", "text": "MIT\n"},
		"carriers":                 []string{"managed-web"},
		"surface_tone":             "dark",
		"access_mode":              "auth-required",
		"app_access":               []string{"runtime.consume"},
		"ai_slots":                 []any{},
		"capability_contract_refs": []string{},
		"storage_policy":           map[string]any{"kind": "nimi-mediated-default"},
	})
	if err != nil {
		t.Fatal(err)
	}
	declaration := []byte(
		"schema_version: 2\n" +
			"app_id: publisher.managed-demo\n" +
			"version: " + version + "\n" +
			"display_name: Managed Demo\n" +
			"carriers: [managed-web]\n" +
			"surface_tone: dark\n" +
			"access_mode: auth-required\n" +
			"capability_contract_refs: []\n" +
			"storage_policy: { kind: nimi-mediated-default }\n" +
			"app_access:\n  - runtime.consume\n" +
			"desktop:\n  window:\n    width: 1320\n    height: 900\n    min_width: 390\n    min_height: 620\n    title_bar_style: hidden\n",
	)
	entries := []struct {
		name string
		data []byte
	}{
		{"LICENSE", []byte("MIT\n")},
		{"app-info.json", appInfo},
		{"manifest.json", manifest},
		{"nimi.app.yaml", declaration},
		{"payload/assets/app.js", []byte("console.log('ok');\n")},
		{nimiapppackage.ManagedWebRuntimeEntry, []byte("<!doctype html><html><body>managed</body></html>")},
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	for _, entry := range entries {
		header := &zip.FileHeader{
			Name:               entry.name,
			Method:             zip.Store,
			Flags:              0x800,
			CreatorVersion:     (3 << 8) | 20,
			ReaderVersion:      20,
			CRC32:              crc32.ChecksumIEEE(entry.data),
			CompressedSize:     uint32(len(entry.data)),
			UncompressedSize:   uint32(len(entry.data)),
			CompressedSize64:   uint64(len(entry.data)),
			UncompressedSize64: uint64(len(entry.data)),
			ExternalAttrs:      (0o100644) << 16,
		}
		w, err := writer.CreateRaw(header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(entry.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "managed-demo-"+version+".nimiapp")
	if err := os.WriteFile(path, output.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestManagedWebLocalImportAndCarrierCohortUpgradeSurvival(t *testing.T) {
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	ctx := context.Background()
	root := t.TempDir()
	identity, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, dbPath, identity, localappkernel.Options{
		HostInstallID: "managed-web-cohort-test", DataRoot: root,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = kernel.Close() }()

	coordinator, err := openPackageOwner(kernel)
	if err != nil {
		t.Fatal(err)
	}
	coordinator.logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	coordinator.audit = auditlog.New(64)
	defer func() { _ = coordinator.Close() }()

	archivePath := buildManagedWebTestArchive(t, "0.1.12")
	preview, err := coordinator.PrepareLocalPackage(ctx, archivePath)
	if err != nil {
		t.Fatalf("PrepareLocalPackage managed-web: %v", err)
	}
	if preview.Metadata.Expected.OS != "any" || preview.Metadata.Expected.Arch != "any" ||
		preview.Metadata.Expected.TargetID != nimiapppackage.ManagedWebTargetID ||
		preview.Metadata.Expected.ExecutionProfileRef != nimiapppackage.ManagedWebExecutionProfileRef {
		t.Fatalf("unexpected local preview expected: %+v", preview.Metadata.Expected)
	}
	job, err := coordinator.StartLocalPackage(ctx, preview.Selector, "", "", nil)
	if err != nil {
		t.Fatalf("StartLocalPackage: %v", err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		current, err := coordinator.GetJob(ctx, job.JobID)
		if err != nil {
			t.Fatal(err)
		}
		if current.Phase == localappkernel.PackageJobCompleted {
			break
		}
		if current.Phase == localappkernel.PackageJobFailed {
			t.Fatalf("managed-web local install failed: %s", current.ReasonCode)
		}
		time.Sleep(15 * time.Millisecond)
	}
	release, err := kernel.PackageLifecycle().GetCommittedRelease(ctx, "publisher.managed-demo", localappkernel.SourceClassUserImported)
	if err != nil {
		t.Fatalf("GetCommittedRelease: %v", err)
	}
	originalHostDigest := release.HostExecutableDigest

	// Cohort 1: verify PrepareInstalledLaunch resolves Nimi carrier v1.
	var digestV1 protectedlocal.Identifier
	digestV1[0] = 0x11
	carrierV1 := protectedlocal.ManagedWebCarrier{
		ExecutablePath:   filepath.Join(root, "Product", "0.3.0", "NimiAppHost.exe"),
		ExecutableDigest: digestV1,
	}
	coordinator.SetManagedWebCarrierResolver(protectedlocal.ManagedWebCarrierResolverFunc(func(context.Context) (protectedlocal.ManagedWebCarrier, error) {
		return carrierV1, nil
	}))
	var launchV1 InstalledLaunch
	if err := coordinator.PrepareInstalledLaunch(ctx, release.RegistrationHandle, func(l InstalledLaunch) error {
		launchV1 = l
		return nil
	}); err != nil {
		t.Fatalf("PrepareInstalledLaunch cohort 1: %v", err)
	}
	if launchV1.CarrierExecutablePath != carrierV1.ExecutablePath || launchV1.CarrierExecutableDigest != digestV1 ||
		launchV1.WorkingDirectory != launchV1.Registration.ProjectRoot ||
		len(launchV1.Arguments) != 2 || launchV1.Arguments[0] != protectedlocal.ManagedWebLaunchArgument ||
		!strings.HasPrefix(launchV1.Arguments[1], protectedlocal.ManagedWebPayloadDigestArgPrefix+release.PayloadRootDigest) {
		t.Fatalf("unexpected cohort 1 launch: %+v", launchV1)
	}

	// Cohort 2: simulate Nimi upgrade without re-installing the App or touching SQLite!
	var digestV2 protectedlocal.Identifier
	digestV2[0] = 0x22
	carrierV2 := protectedlocal.ManagedWebCarrier{
		ExecutablePath:   filepath.Join(root, "Product", "0.4.0", "NimiAppHost.exe"),
		ExecutableDigest: digestV2,
	}
	coordinator.SetManagedWebCarrierResolver(protectedlocal.ManagedWebCarrierResolverFunc(func(context.Context) (protectedlocal.ManagedWebCarrier, error) {
		return carrierV2, nil
	}))
	var launchV2 InstalledLaunch
	if err := coordinator.WithInstalledLaunch(ctx, release.RegistrationHandle, func(l InstalledLaunch) error {
		launchV2 = l
		return nil
	}); err != nil {
		t.Fatalf("WithInstalledLaunch cohort 2 after Nimi upgrade: %v", err)
	}
	if launchV2.CarrierExecutablePath != carrierV2.ExecutablePath || launchV2.CarrierExecutableDigest != digestV2 {
		t.Fatalf("cohort 2 did not bind new carrier: %+v", launchV2)
	}
	if launchV2.Release.HostExecutableDigest != originalHostDigest {
		t.Fatalf("persisted HostExecutableDigest mutated across Nimi upgrade")
	}
}

type unexpectedArchiveDownloader struct{}

func (unexpectedArchiveDownloader) Download(context.Context, publicappregistry.ResolvedApprovedTarget, *os.Root, DownloadHooks) (DownloadedPackage, error) {
	return DownloadedPackage{}, fmt.Errorf("a verified shared tree must not start a download")
}

func TestVerifiedSharedPackageCommitsInSeparateEnvironmentWithoutDownload(t *testing.T) {
	if _, _, _, err := publicappregistry.CurrentPlatformTarget(); err != nil {
		t.Skip("requires admitted desktop platform")
	}
	ctx := context.Background()
	root := t.TempDir()
	identity, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	open := func(state, host string) *localappkernel.Kernel {
		t.Helper()
		kernel, err := localappkernel.OpenEnvironmentSQLite(ctx, filepath.Join(root, state), identity, localappkernel.Options{HostInstallID: host, DataRoot: root})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = kernel.Close() })
		return kernel
	}
	sourceKernel := open("dev/local", "source-home")
	source, err := openPackageOwner(sourceKernel)
	if err != nil {
		t.Fatal(err)
	}
	source.audit = auditlog.New(64)
	t.Cleanup(func() { _ = source.Close() })
	path := buildManagedWebTestArchive(t, "0.1.12")
	preview, err := source.PrepareLocalPackage(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	job, err := source.StartLocalPackage(ctx, preview.Selector, "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	var original localappkernel.Registration
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		current, err := source.GetJob(ctx, job.JobID)
		if err != nil || current.Phase == localappkernel.PackageJobFailed {
			t.Fatalf("publish shared package: %v, %v", current, err)
		}
		if current.Phase == localappkernel.PackageJobCompleted {
			release, err := sourceKernel.PackageLifecycle().GetCommittedRelease(ctx, preview.Metadata.Expected.AppID, localappkernel.SourceClassUserImported)
			if err != nil {
				t.Fatal(err)
			}
			original, err = sourceKernel.Registrations().GetByHandle(ctx, release.RegistrationHandle)
			if err != nil {
				t.Fatal(err)
			}
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if original.ProjectRoot == "" {
		t.Fatal("initial publication did not complete")
	}
	if err := source.Close(); err != nil {
		t.Fatal(err)
	}
	expected := preview.Metadata.Expected
	archiveInfo, err := nimiapppackage.Inspect(ctx, path, expected)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(archiveInfo.AppInfoJSON)
	ref := expected.AppID + "@" + expected.Version
	revision := strings.Repeat("a", 40)
	encode := base64.RawURLEncoding.EncodeToString
	selector, err := publicappregistry.ParseApprovedTargetSelector("nats_v1_" + encode([]byte(ref)) + "." + encode([]byte(expected.TargetID)) + "." + encode([]byte(revision)) + "." + strings.Repeat("1", 64) + ".100")
	if err != nil {
		t.Fatal(err)
	}
	target := publicappregistry.ResolvedApprovedTarget{
		Selector: selector, DescriptorID: ref, RegistryRevision: revision, Visibility: "public",
		AppID: expected.AppID, Version: expected.Version, DisplayName: preview.Metadata.DisplayName, AppAccess: expected.AppAccess,
		Package:       publicappregistry.Package{Kind: "nimiapp", RuntimeKind: "managed-web", RegistrationMode: "app-managed"},
		StoragePolicy: publicappregistry.StoragePolicy{Kind: "nimi-mediated-default"},
		Release:       publicappregistry.Release{Tag: "v" + expected.Version, Immutable: true},
		Source:        publicappregistry.Source{Repository: "https://github.com/publisher/managed-demo", License: publicappregistry.SourceLicense{SPDXExpression: "MIT"}},
		Target: publicappregistry.Target{
			TargetID: expected.TargetID, OS: expected.OS, Arch: expected.Arch, RuntimeEntry: expected.RuntimeEntry,
			ExecutionProfileRef: expected.ExecutionProfileRef, Size: expected.ArchiveSize, SHA256: expected.ArchiveSHA256,
			PayloadRootDigest:         original.PayloadRootDigest,
			AssetName:                 "managed-demo.nimiapp",
			AssetURL:                  "https://github.com/publisher/managed-demo/releases/download/v" + expected.Version + "/managed-demo.nimiapp",
			NativeTrust:               publicappregistry.NativeTrust{WindowsCodeSigning: "not-applicable", MacOSNotarization: "not-applicable"},
			ProvenanceAttestationRefs: []string{"https://api.github.com/repos/publisher/managed-demo/attestations/sha256:" + expected.ArchiveSHA256},
			AppInfo:                   publicappregistry.AppInfoAsset{SHA256: hex.EncodeToString(digest[:])},
		},
	}
	if _, err := nimiapppackage.ReadApprovedMaterialized(ctx, original.ProjectRoot, packageExpectation(target), original.PayloadRootDigest); err != nil {
		t.Fatal("verify existing publication:", err)
	}
	registry := &queueRegistry{targets: map[string]publicappregistry.ResolvedApprovedTarget{ref: target}}
	installed, err := newCoordinator(registry, unexpectedArchiveDownloader{}, open("core", "installed-home"))
	if err != nil {
		t.Fatal(err)
	}
	installed.audit = auditlog.New(64)
	t.Cleanup(func() { _ = installed.Close() })
	result, err := installed.Install(ctx, selector)
	if err != nil {
		t.Fatal(err)
	}
	if result.Registration.ProjectRoot != original.ProjectRoot ||
		result.Registration.RegisteredAppSubject == original.RegisteredAppSubject ||
		result.Release.SourceClass != localappkernel.SourceClassVerified {
		t.Fatalf("shared package and private registration did not separate: %v", result)
	}
	coreData, err := appstorage.NewLocalAppJSONStore(filepath.Join(root, "core"))
	if err != nil {
		t.Fatal(err)
	}
	defer coreData.Close()
	devData, err := appstorage.NewLocalAppJSONStore(filepath.Join(root, "dev", "local"))
	if err != nil {
		t.Fatal(err)
	}
	defer devData.Close()
	coreOwner := appstorage.ManagedOwner{AccountID: "same-account", RegisteredAppSubject: result.Registration.RegisteredAppSubject}
	devOwner := appstorage.ManagedOwner{AccountID: "same-account", RegisteredAppSubject: original.RegisteredAppSubject}
	commit := func(write func() error) error { return write() }
	if _, err := coreData.Write(ctx, coreOwner, "save.json", []byte(`"core"`), commit); err != nil {
		t.Fatal(err)
	}
	if _, err := devData.Write(ctx, devOwner, "save.json", []byte(`"dev"`), commit); err != nil {
		t.Fatal(err)
	}
	stopped := func(string) error { return nil }
	// Simulate program bytes lost outside Nimi; the registration survives for repair.
	if err := os.RemoveAll(result.Registration.ProjectRoot); err != nil {
		t.Fatal(err)
	}
	for _, reg := range []localappkernel.Registration{original, result.Registration} {
		if missing, err := ProgramFilesMissing(reg); err != nil || !missing {
			t.Fatalf("missing shared files: %v, %v", missing, err)
		}
	}
	// A newer Registry head still serves this exact installed descriptor. Only
	// the HTTPS transport is local; selection, archive and tree checks are real.
	target.RegistryRevision = strings.Repeat("b", 40)
	// Ordinary withdrawal stops new distribution, not an exact installed repair.
	target.Visibility = "hidden"
	if _, err := validateResolvedInstallTarget(target); err == nil {
		t.Fatal("hidden target accepted for new installation")
	}
	registry.targets[ref] = target
	installed.downloader = newDownloader(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() != target.Target.AssetURL {
			return nil, fmt.Errorf("unexpected release URL %s", req.URL)
		}
		file, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: 200, Header: make(http.Header), ContentLength: expected.ArchiveSize, Body: file, Request: req}, nil
	}), nil)
	repair, err := installed.StartRepair(ctx, result.Registration.RegistrationHandle, stopped)
	if err != nil {
		t.Fatal(err)
	}
	terminal := waitQueueJob(t, installed.kernel, repair.JobID, func(job localappkernel.PackageJob) bool { return terminalPackagePhase(job.Phase) })
	if terminal.Phase != localappkernel.PackageJobCompleted {
		t.Fatalf("exact package restore: %+v", terminal)
	}
	restored, err := installed.kernel.Registrations().GetByHandle(ctx, result.Registration.RegistrationHandle)
	if err != nil || restored.RegisteredAppSubject != result.Registration.RegisteredAppSubject || restored.SourceGeneration != result.Registration.SourceGeneration || restored.DeclarationGeneration != result.Registration.DeclarationGeneration {
		t.Fatalf("repair changed registration: %+v, %v", restored, err)
	}
	if missing, err := ProgramFilesMissing(original); err != nil || missing {
		t.Fatalf("other environment after repair: %v, %v", missing, err)
	}
	coreOwner.RegisteredAppSubject = restored.RegisteredAppSubject
	if save, err := coreData.Read(ctx, coreOwner, "save.json"); err != nil || string(save.JSONValue) != `"core"` {
		t.Fatalf("installed private save after restore: %q, %v", save.JSONValue, err)
	}
	if save, err := devData.Read(ctx, devOwner, "save.json"); err != nil || string(save.JSONValue) != `"dev"` {
		t.Fatalf("source private save after restore: %q, %v", save.JSONValue, err)
	}
	// A private environment can switch sources only after explicit removal.
	conflict, err := installed.PrepareLocalPackage(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = installed.StartLocalPackage(ctx, conflict.Selector, "", "", nil); !errors.Is(err, ErrAppAlreadyInstalled) {
		t.Fatalf("cross-source install: %v", err)
	}
	uninstall, err := installed.StartUninstall(ctx, result.Registration.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := installed.CompleteUninstall(ctx, uninstall.JobID, result.Registration.RegistrationHandle); err != nil {
		t.Fatal(err)
	}
	second, err := installed.PrepareLocalPackage(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	added, err := installed.StartLocalPackage(ctx, second.Selector, "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	added = waitQueueJob(t, installed.kernel, added.JobID, func(j localappkernel.PackageJob) bool { return terminalPackagePhase(j.Phase) })
	if added.Phase != localappkernel.PackageJobCompleted {
		t.Fatalf("second source: %+v", added)
	}
	imported, err := installed.lifecycle.GetCommittedRelease(ctx, expected.AppID, localappkernel.SourceClassUserImported)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(original.ProjectRoot); err != nil {
		t.Fatalf("private uninstall removed shared package: %v", err)
	}
	// Emulate the residual directory after a previous removal was interrupted.
	// A new installation of the same digest can already be present.
	withdrawn := filepath.Join(filepath.Dir(original.ProjectRoot), removedSharedProgramPrefix+filepath.Base(original.ProjectRoot))
	if err := os.Mkdir(withdrawn, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(withdrawn, "remaining-file"), []byte("partial cleanup"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := installed.CheckSharedPrograms(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(withdrawn); !os.IsNotExist(err) {
		t.Fatalf("withdrawn program survived recovery: %v", err)
	}
	if missing, err := ProgramFilesMissing(original); err != nil || missing {
		t.Fatalf("published program after cleanup: missing=%v, err=%v", missing, err)
	}
	source, err = openPackageOwner(sourceKernel)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := source.Close(); err != nil {
			t.Error(err)
		}
	}()
	source.audit = auditlog.New(64)
	last, err := source.StartUninstall(ctx, original.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}
	last, err = source.CompleteUninstall(ctx, last.JobID, original.RegistrationHandle)
	if err != nil || last.ReasonCode != programRetained {
		t.Fatalf("remaining imported use was lost: %+v %v", last, err)
	}
	last, err = installed.StartUninstall(ctx, imported.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}
	last, err = installed.CompleteUninstall(ctx, last.JobID, imported.RegistrationHandle)
	if err != nil || last.ReasonCode != "" {
		t.Fatalf("last uninstall: %+v %v", last, err)
	}
	if _, err := os.Stat(original.ProjectRoot); !os.IsNotExist(err) {
		t.Fatalf("last uninstall retained program: %v", err)
	}

}
