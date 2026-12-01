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
	identity, err := SherpaPackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatalf("SherpaPackageForPlatform(windows/amd64): %v", err)
	}
	if identity.PairedORTVersion != "1.31.0" || identity.PrimaryLibraryName != "sherpa-onnx-c-api.dll" {
		t.Fatalf("unexpected identity: %+v", identity)
	}
	if _, err := SherpaPackageForPlatform("linux/amd64"); err == nil {
		t.Fatal("expected unsupported error for linux/amd64")
	}
	sum := sha256.Sum256(embeddedSherpaV1138License)
	if !strings.EqualFold(hex.EncodeToString(sum[:]), SherpaUpstreamLicenseSHA256) {
		t.Fatalf("embedded LICENSE digest mismatch: got %x want %s", sum, SherpaUpstreamLicenseSHA256)
	}
}

func TestSherpaPackagePromoteVerifyCheckSyncAndTamper(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("sherpa-onnx package is admitted only on windows/amd64")
	}
	sherpaTarBz2, ortWhl := testSherpaUpstreamPaths(t)

	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	archivesDir := filepath.Join(depsDir, "release-archives")
	if err := os.MkdirAll(archivesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	copyTestFile(t, sherpaTarBz2, filepath.Join(archivesDir, SherpaPackageArchiveSHA256))
	copyTestFile(t, ortWhl, filepath.Join(archivesDir, SherpaPairedORTArchiveSHA256))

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
	if !strings.EqualFold(status.SHA256, SherpaPackageArchiveSHA256) {
		t.Fatalf("status SHA256 = %q, want %q", status.SHA256, SherpaPackageArchiveSHA256)
	}
	pkgRoot := filepath.Dir(status.BinaryPath)
	if err := VerifySherpaONNXPackageRoot(pkgRoot); err != nil {
		t.Fatalf("VerifySherpaONNXPackageRoot: %v", err)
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
	if len(entries) != len(sherpaWin64AdmittedFiles) {
		t.Fatalf("promoted entry count = %d, want %d", len(entries), len(sherpaWin64AdmittedFiles))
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
	if err := os.Remove(stray); err != nil {
		t.Fatal(err)
	}

	// Tampering with isolated paired onnxruntime.dll must fail closed everywhere.
	ortPath := filepath.Join(pkgRoot, SherpaPackagePairedORTLibraryName)
	if err := os.WriteFile(ortPath, []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := VerifySherpaONNXPackageRoot(pkgRoot); err == nil {
		t.Fatal("expected tampered onnxruntime.dll to fail VerifySherpaONNXPackageRoot")
	}
	if _, err := mgr.RequireEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig()); err == nil {
		t.Fatal("expected tampered onnxruntime.dll to fail RequireEngineBinaryDependency")
	}
}

func TestSherpaPackageCheckSyncRetiredVersion(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("sherpa-onnx package is admitted only on windows/amd64")
	}
	root := t.TempDir()
	primaryPath := filepath.Join(root, SherpaPackagePrimaryLibraryName)
	ortPath := filepath.Join(root, SherpaPackagePairedORTLibraryName)
	if err := os.WriteFile(primaryPath, []byte("old-sherpa"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ortPath, []byte("old-ort"), 0o600); err != nil {
		t.Fatal(err)
	}
	digests, err := sherpaPackageFilesSHA256(root, []string{SherpaPackagePrimaryLibraryName, SherpaPackagePairedORTLibraryName})
	if err != nil {
		t.Fatal(err)
	}
	entry := &RegistryEntry{
		Engine:           EngineSherpaONNX,
		Version:          "1.13.0",
		BinaryPath:       primaryPath,
		SHA256:           strings.Repeat("a", 64),
		BinarySHA256:     digests[SherpaPackagePrimaryLibraryName],
		SherpaFileSHA256: digests,
		Platform:         "windows/amd64",
		AssetName:        "sherpa-onnx-v1.13.0-win-x64.tar.bz2",
		AcceleratorPlane: "cpu",
	}
	mgr := &Manager{}
	retired, err := mgr.checkSyncEngineRelease(entry)
	if err != nil || !retired {
		t.Fatalf("checkSyncEngineRelease(retired 1.13.0) = retired:%v err:%v, want retired:true err:nil", retired, err)
	}
}

func TestSherpaPackageRetirePrivateNativeVersion(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("sherpa-onnx package is admitted only on windows/amd64")
	}
	root := t.TempDir()
	baseDir := filepath.Join(root, "environments")
	oldDir := engineVersionDir(baseDir, EngineSherpaONNX, "1.13.0")
	curDir := engineVersionDir(baseDir, EngineSherpaONNX, SherpaPackageVersion)
	for _, dir := range []string{oldDir, curDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, SherpaPackagePrimaryLibraryName), []byte("stub"), 0o600); err != nil {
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
			BinaryPath: filepath.Join(engineVersionDir(baseDir, EngineSherpaONNX, ver), SherpaPackagePrimaryLibraryName),
			Platform:   "windows/amd64",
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
