package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func testSherpaUpstreamPaths(t *testing.T) (string, string) {
	t.Helper()
	tarBz2 := strings.TrimSpace(os.Getenv("NIMI_LIVE_SHERPA_ARCHIVE_PATH"))
	if tarBz2 == "" {
		t.Skip("live fixture env NIMI_LIVE_SHERPA_ARCHIVE_PATH is unset")
	}
	if _, err := os.Stat(tarBz2); err != nil {
		t.Skipf("upstream sherpa archive absent at %s: %v", tarBz2, err)
	}
	ortWhl := strings.TrimSpace(os.Getenv("NIMI_LIVE_ORT_WHEEL_PATH"))
	if ortWhl == "" {
		t.Skip("live fixture env NIMI_LIVE_ORT_WHEEL_PATH is unset")
	}
	if _, err := os.Stat(ortWhl); err != nil {
		t.Skipf("upstream ORT wheel absent at %s: %v", ortWhl, err)
	}
	return tarBz2, ortWhl
}

func TestSherpaPackagePublicBoundaryAndIdentity(t *testing.T) {
	if _, err := parseEngineKind("sherpa-onnx"); err == nil {
		t.Fatal("parseEngineKind must reject Runtime-private supervised engine sherpa-onnx")
	}
	cfg, err := resolveEngineBinaryDependencyConfig("sherpa-onnx", "")
	if err != nil {
		t.Fatalf("resolveEngineBinaryDependencyConfig(sherpa-onnx): %v", err)
	}
	if cfg.Kind != EngineSherpaONNX || cfg.Version != SherpaPackageVersion {
		t.Fatalf("resolved config = %+v, want kind=%s version=%s", cfg, EngineSherpaONNX, SherpaPackageVersion)
	}

	winIdentity, err := SherpaPackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatalf("SherpaPackageForPlatform(windows/amd64): %v", err)
	}
	if winIdentity.PairedORTVersion != "1.31.0" || winIdentity.PrimaryLibraryName != "sherpa-onnx-c-api.dll" || winIdentity.PairedORTName != "onnxruntime.dll" {
		t.Fatalf("unexpected windows/amd64 identity: %+v", winIdentity)
	}
	if len(winIdentity.PinnedFileBytes) != len(winIdentity.AdmittedFiles) {
		t.Fatalf("windows/amd64 PinnedFileBytes count = %d, want %d", len(winIdentity.PinnedFileBytes), len(winIdentity.AdmittedFiles))
	}

	macIdentity, err := SherpaPackageForPlatform("darwin/arm64")
	if err != nil {
		t.Fatalf("SherpaPackageForPlatform(darwin/arm64): %v", err)
	}
	if macIdentity.PairedORTVersion != "1.31.0" || macIdentity.PrimaryLibraryName != "libsherpa-onnx-c-api.dylib" || macIdentity.PairedORTName != "libonnxruntime.dylib" {
		t.Fatalf("unexpected darwin/arm64 identity: %+v", macIdentity)
	}
	if macIdentity.ORTArchiveSHA256 != ONNXRuntimeDarwinArchiveSHA256 || macIdentity.PinnedFileSHA256[macIdentity.PairedORTName] != ONNXRuntimeDarwinLibrarySHA256 {
		t.Fatalf("darwin/arm64 paired ORT identity drifted from pinned ORT wheel: %+v", macIdentity)
	}
	if len(macIdentity.PinnedFileBytes) != len(macIdentity.AdmittedFiles) {
		t.Fatalf("darwin/arm64 PinnedFileBytes count = %d, want %d", len(macIdentity.PinnedFileBytes), len(macIdentity.AdmittedFiles))
	}
	if SherpaPackageCompositeDigest(winIdentity) == SherpaPackageCompositeDigest(macIdentity) {
		t.Fatal("windows/amd64 and darwin/arm64 composite digests must be distinct")
	}

	if _, err := SherpaPackageForPlatform("linux/amd64"); err == nil {
		t.Fatal("expected unsupported error for linux/amd64")
	}
	sum := sha256.Sum256(embeddedSherpaV1138License)
	if !strings.EqualFold(hex.EncodeToString(sum[:]), SherpaUpstreamLicenseSHA256) {
		t.Fatalf("embedded LICENSE digest mismatch: got %x want %s", sum, SherpaUpstreamLicenseSHA256)
	}
}

func TestSherpaPackageHotPathFastStatVsStrongBoundaryVerification(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}

	// Build a synthetic package directory whose files have the exact pinned byte sizes
	// (but synthetic contents, not matching pinned SHA-256).
	root := t.TempDir()
	baseDir := filepath.Join(root, "environments")
	pkgDir := engineVersionDir(baseDir, EngineSherpaONNX, SherpaPackageVersion)
	if err := os.MkdirAll(pkgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range identity.AdmittedFiles {
		size := identity.PinnedFileBytes[name]
		f, err := os.Create(filepath.Join(pkgDir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := f.Truncate(size); err != nil {
			_ = f.Close()
			t.Fatal(err)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
	}

	reg, err := NewRegistry(baseDir)
	if err != nil {
		t.Fatal(err)
	}
	primaryPath := filepath.Join(pkgDir, identity.PrimaryLibraryName)
	if err := reg.Put(&RegistryEntry{
		Engine:           EngineSherpaONNX,
		Version:          SherpaPackageVersion,
		BinaryPath:       primaryPath,
		SHA256:           identity.ArchiveSHA256,
		BinarySHA256:     identity.PinnedFileSHA256[identity.PrimaryLibraryName],
		SherpaFileSHA256: identity.PinnedFileSHA256,
		Platform:         identity.Platform,
		AssetName:        identity.AssetName,
		AcceleratorPlane: identity.AcceleratorPlane,
	}); err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{baseDir: baseDir, registry: reg}

	// Hot path (RequireEngineBinaryDependency & VerifySherpaONNXPackageRootFast) uses fast
	// stat/identity checks without re-hashing all 6 files on every inference call.
	if err := VerifySherpaONNXPackageRootFast(pkgDir); err != nil {
		t.Fatalf("VerifySherpaONNXPackageRootFast: %v", err)
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err != nil {
		t.Fatalf("RequireEngineBinaryDependency (hot path): %v", err)
	}

	// Strong verification boundaries (VerifySherpaONNXPackageRoot & CheckSync) MUST still
	// hash all files and catch same-size content tamper.
	if err := VerifySherpaONNXPackageRoot(pkgDir); err == nil {
		t.Fatal("VerifySherpaONNXPackageRoot must fail on synthetic content via strong SHA-256")
	}
	if _, err := mgr.checkSyncSherpaONNXRelease(reg.Get(EngineSherpaONNX, SherpaPackageVersion)); err == nil {
		t.Fatal("checkSyncSherpaONNXRelease must fail on synthetic content via strong SHA-256")
	}

	// Stray file must fail fast hot-path check too.
	stray := filepath.Join(pkgDir, "unexpected.dylib")
	if err := os.WriteFile(stray, []byte("stray"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRootFast(pkgDir); err == nil {
		t.Fatal("VerifySherpaONNXPackageRootFast must reject stray unadmitted file")
	}
	if err := os.Remove(stray); err != nil {
		t.Fatal(err)
	}

	// Size-altering tamper must fail fast hot-path check too.
	ortPath := filepath.Join(pkgDir, identity.PairedORTName)
	if err := os.WriteFile(ortPath, []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRootFast(pkgDir); err == nil {
		t.Fatal("VerifySherpaONNXPackageRootFast must reject size-tampered paired ORT library")
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("RequireEngineBinaryDependency must reject size-tampered paired ORT library")
	}
}

func TestSherpaPackagePromoteVerifyCheckSyncAndTamper(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	sherpaTarBz2, ortWhl := testSherpaUpstreamPaths(t)

	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	archivesDir := filepath.Join(depsDir, "release-archives")
	if err := os.MkdirAll(archivesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	copyTestFile(t, sherpaTarBz2, filepath.Join(archivesDir, identity.ArchiveSHA256))
	copyTestFile(t, ortWhl, filepath.Join(archivesDir, identity.ORTArchiveSHA256))

	mgr, err := NewManager(slog.New(slog.NewTextHandler(io.Discard, nil)), ManagedRoots{
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	adapter := NewServiceAdapter(mgr)

	// Read-only Require before materialization must fail closed.
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("expected RequireEngineBinaryDependency to fail before materialization")
	}

	status, err := adapter.EnsureEngineBinaryDependency(context.Background(), "sherpa-onnx", SherpaPackageVersion)
	if err != nil {
		t.Fatalf("EnsureEngineBinaryDependency(sherpa-onnx): %v", err)
	}
	if status.Engine != string(EngineSherpaONNX) || status.Version != SherpaPackageVersion {
		t.Fatalf("unexpected status: %+v", status)
	}
	if !strings.EqualFold(status.SHA256, identity.ArchiveSHA256) {
		t.Fatalf("status SHA256 = %q, want %q", status.SHA256, identity.ArchiveSHA256)
	}
	pkgRoot := filepath.Dir(status.BinaryPath)
	if err := VerifySherpaONNXPackageRoot(pkgRoot); err != nil {
		t.Fatalf("VerifySherpaONNXPackageRoot: %v", err)
	}
	if err := VerifySherpaONNXPackageRootFast(pkgRoot); err != nil {
		t.Fatalf("VerifySherpaONNXPackageRootFast: %v", err)
	}
	if err := adapter.VerifyEngineBinaryDependency("sherpa-onnx", SherpaPackageVersion, status.BinaryPath); err != nil {
		t.Fatalf("VerifyEngineBinaryDependency: %v", err)
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err != nil {
		t.Fatalf("RequireEngineBinaryDependency after promote: %v", err)
	}

	// Verify exact promoted files and zero stray files.
	entries, err := os.ReadDir(pkgRoot)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != len(identity.AdmittedFiles) {
		t.Fatalf("promoted entry count = %d, want %d", len(entries), len(identity.AdmittedFiles))
	}

	// Verify CheckSync claims sherpa-onnx and reports available.
	results := mgr.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	foundPackage := false
	for _, r := range results {
		if r.Kind == "engine_package" && r.Reference == "sherpa-onnx/"+SherpaPackageVersion {
			foundPackage = true
			if r.Status != "available" || r.Reason != "ENGINE_REGISTRY_ENTRY_VERIFIED" {
				t.Fatalf("unexpected CheckSync sherpa result: %+v", r)
			}
		}
		if r.Reason == "OWNER_MATERIAL_UNRECOGNIZED" && strings.Contains(r.Locator, "sherpa-onnx") {
			t.Fatalf("sherpa-onnx directory flagged as unclaimed: %+v", r)
		}
	}
	if !foundPackage {
		t.Fatalf("CheckSyncManagedEnvironment omitted sherpa-onnx package result: %+v", results)
	}

	// Adding an unadmitted file must fail verification.
	stray := filepath.Join(pkgRoot, "onnxruntime_pybind11_state.pyd")
	if err := os.WriteFile(stray, []byte("unadmitted"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRoot(pkgRoot); err == nil {
		t.Fatal("expected stray unadmitted file to fail VerifySherpaONNXPackageRoot")
	}
	if err := VerifySherpaONNXPackageRootFast(pkgRoot); err == nil {
		t.Fatal("expected stray unadmitted file to fail VerifySherpaONNXPackageRootFast")
	}
	if err := os.Remove(stray); err != nil {
		t.Fatal(err)
	}

	// Tampering with isolated paired ORT library must fail closed everywhere.
	ortPath := filepath.Join(pkgRoot, identity.PairedORTName)
	if err := os.WriteFile(ortPath, []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRoot(pkgRoot); err == nil {
		t.Fatal("expected tampered paired ORT library to fail VerifySherpaONNXPackageRoot")
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("expected tampered paired ORT library to fail RequireEngineBinaryDependency")
	}
}

func TestSherpaPackageCheckSyncRetiredVersion(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	root := t.TempDir()
	primaryPath := filepath.Join(root, identity.PrimaryLibraryName)
	ortPath := filepath.Join(root, identity.PairedORTName)
	if err := os.WriteFile(primaryPath, []byte("old-sherpa"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ortPath, []byte("old-ort"), 0o600); err != nil {
		t.Fatal(err)
	}
	digests, err := sherpaPackageFilesSHA256(root, []string{identity.PrimaryLibraryName, identity.PairedORTName})
	if err != nil {
		t.Fatal(err)
	}
	entry := &RegistryEntry{
		Engine:           EngineSherpaONNX,
		Version:          "1.13.0",
		BinaryPath:       primaryPath,
		SHA256:           strings.Repeat("a", 64),
		BinarySHA256:     digests[identity.PrimaryLibraryName],
		SherpaFileSHA256: digests,
		Platform:         identity.Platform,
		AssetName:        "sherpa-onnx-v1.13.0-retired.tar.bz2",
		AcceleratorPlane: "cpu",
	}
	mgr := &Manager{}
	retired, err := mgr.checkSyncEngineRelease(entry)
	if err != nil || !retired {
		t.Fatalf("checkSyncEngineRelease(retired 1.13.0) = retired:%v err:%v, want retired:true err:nil", retired, err)
	}
}

func TestSherpaPackageRetirePrivateNativeVersion(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	root := t.TempDir()
	baseDir := filepath.Join(root, "environments")
	oldDir := engineVersionDir(baseDir, EngineSherpaONNX, "1.13.0")
	curDir := engineVersionDir(baseDir, EngineSherpaONNX, SherpaPackageVersion)
	for _, dir := range []string{oldDir, curDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, identity.PrimaryLibraryName), []byte("stub"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	reg, err := NewRegistry(baseDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, ver := range []string{"1.13.0", SherpaPackageVersion} {
		if err := reg.Put(&RegistryEntry{
			Engine:     EngineSherpaONNX,
			Version:    ver,
			BinaryPath: filepath.Join(engineVersionDir(baseDir, EngineSherpaONNX, ver), identity.PrimaryLibraryName),
			Platform:   identity.Platform,
		}); err != nil {
			t.Fatal(err)
		}
	}
	mgr := &Manager{
		baseDir:                  baseDir,
		fixedService:             true,
		registry:                 reg,
		managedImageBackendsPath: filepath.Join(baseDir, "managed-image-backends"),
		sharedDepsDir:            filepath.Join(root, "dependencies"),
	}
	if err := mgr.retirePrivateNativeVersions(); err != nil {
		t.Fatalf("retirePrivateNativeVersions: %v", err)
	}
	if reg.Get(EngineSherpaONNX, "1.13.0") != nil {
		t.Fatal("superseded sherpa-onnx/1.13.0 registry entry was not retired")
	}
	if _, err := os.Stat(oldDir); !os.IsNotExist(err) {
		t.Fatalf("superseded sherpa-onnx/1.13.0 directory still exists: %v", err)
	}
	if reg.Get(EngineSherpaONNX, SherpaPackageVersion) == nil {
		t.Fatal("current sherpa-onnx registry entry was unexpectedly removed")
	}
}

func copyTestFile(t *testing.T, src, dst string) {
	t.Helper()
	in, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = in.Close() }()
	out, err := os.Create(dst)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}
