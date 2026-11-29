package engine

import (
	"archive/zip"
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const (
	testUpstreamWinORTWheel    = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\upstream\onnxruntime-1.31.0-cp312-cp312-win_amd64.whl`
	testUpstreamDarwinORTWheel = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\upstream\onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl`
)

func TestONNXRuntimePackageIdentityPlatforms(t *testing.T) {
	win, err := ONNXRuntimePackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatalf("windows/amd64 identity: %v", err)
	}
	if win.LibraryName != "onnxruntime.dll" || win.APIVersion != 31 || win.AcceleratorPlane != "cpu" || len(win.AdmittedFiles) != 3 {
		t.Fatalf("unexpected windows/amd64 identity: %+v", win)
	}
	mac, err := ONNXRuntimePackageForPlatform("darwin/arm64")
	if err != nil {
		t.Fatalf("darwin/arm64 identity: %v", err)
	}
	if mac.LibraryName != "libonnxruntime.1.31.0.dylib" || mac.APIVersion != 31 || mac.AcceleratorPlane != "cpu" || len(mac.AdmittedFiles) != 3 {
		t.Fatalf("unexpected darwin/arm64 identity: %+v", mac)
	}
	for _, unsupported := range []string{"darwin/amd64", "windows/arm64", "linux/amd64", "linux/arm64"} {
		if _, err := ONNXRuntimePackageForPlatform(unsupported); err == nil {
			t.Fatalf("unsupported platform %s admitted", unsupported)
		}
	}
}

func TestExtractONNXRuntimeWheelSkipsPybindAndPythonFiles(t *testing.T) {
	identity, err := ONNXRuntimePackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatal(err)
	}
	wheelPath := filepath.Join(t.TempDir(), identity.AssetName)
	f, err := os.Create(wheelPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	entries := map[string]string{
		"onnxruntime/capi/onnxruntime.dll":                "dll-bytes",
		"onnxruntime/LICENSE":                             "mit-license",
		"onnxruntime/ThirdPartyNotices.txt":               "notices",
		"onnxruntime/capi/onnxruntime_pybind11_state.pyd": "must-not-extract",
		"onnxruntime/capi/onnxruntime_providers_shared.dll": "must-not-extract",
		"onnxruntime/__init__.py":                         "must-not-extract",
	}
	for name, body := range entries {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	dest := t.TempDir()
	if err := extractONNXRuntimeWheelFiles(wheelPath, dest, identity); err != nil {
		t.Fatalf("extractONNXRuntimeWheelFiles: %v", err)
	}
	for _, admitted := range identity.AdmittedFiles {
		if _, err := os.Stat(filepath.Join(dest, admitted)); err != nil {
			t.Fatalf("missing admitted file %s: %v", admitted, err)
		}
	}
	for _, rejected := range []string{"onnxruntime_pybind11_state.pyd", "onnxruntime_providers_shared.dll", "onnxruntime", "__init__.py"} {
		if _, err := os.Stat(filepath.Join(dest, rejected)); !os.IsNotExist(err) {
			t.Fatalf("rejected entry %s was extracted", rejected)
		}
	}
}

func TestExtractRealUpstreamORTWheelsAndVerifySHA256(t *testing.T) {
	cases := []struct {
		platform  string
		wheelPath string
	}{
		{"windows/amd64", testUpstreamWinORTWheel},
		{"darwin/arm64", testUpstreamDarwinORTWheel},
	}
	for _, tc := range cases {
		t.Run(tc.platform, func(t *testing.T) {
			if _, err := os.Stat(tc.wheelPath); err != nil {
				t.Skipf("real wheel not present at %s: %v", tc.wheelPath, err)
			}
			identity, err := ONNXRuntimePackageForPlatform(tc.platform)
			if err != nil {
				t.Fatal(err)
			}
			info, err := os.Stat(tc.wheelPath)
			if err != nil || info.Size() != identity.ArchiveBytes {
				t.Fatalf("wheel size = %d want %d err=%v", info.Size(), identity.ArchiveBytes, err)
			}
			digest, err := sha256File(tc.wheelPath)
			if err != nil || digest != identity.ArchiveSHA256 {
				t.Fatalf("wheel sha256 = %s want %s err=%v", digest, identity.ArchiveSHA256, err)
			}

			dest := t.TempDir()
			if err := extractONNXRuntimeWheelFiles(tc.wheelPath, dest, identity); err != nil {
				t.Fatalf("extract real wheel: %v", err)
			}
			libPath, _, err := VerifyONNXRuntimePackageDir(dest, tc.platform)
			if err != nil {
				t.Fatalf("VerifyONNXRuntimePackageDir: %v", err)
			}
			if filepath.Base(libPath) != identity.LibraryName {
				t.Fatalf("library path = %s want base %s", libPath, identity.LibraryName)
			}
			// Injecting a rejected pybind artifact must fail closed.
			rejectedPath := filepath.Join(dest, "onnxruntime_pybind11_state.so")
			if err := os.WriteFile(rejectedPath, []byte("rogue"), 0o644); err != nil {
				t.Fatal(err)
			}
			if _, _, err := VerifyONNXRuntimePackageDir(dest, tc.platform); err == nil || !strings.Contains(err.Error(), "rejected entry") {
				t.Fatalf("expected rejected entry failure, got: %v", err)
			}
			_ = os.Remove(rejectedPath)

			// Corrupting the library must fail SHA-256 verification.
			if err := os.WriteFile(filepath.Join(dest, "LICENSE"), []byte("corrupted"), 0o644); err != nil {
				t.Fatal(err)
			}
			if _, _, err := VerifyONNXRuntimePackageDir(dest, tc.platform); err == nil || !strings.Contains(err.Error(), "SHA-256 mismatch") {
				t.Fatalf("expected SHA-256 mismatch on corrupted LICENSE, got: %v", err)
			}
		})
	}
}

func TestONNXRuntimeRegistryCheckSyncAndAdapterVerification(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Skipf("ONNX Runtime unsupported on %s", platform)
	}
	wheelPath := testUpstreamWinORTWheel
	if platform == "darwin/arm64" {
		wheelPath = testUpstreamDarwinORTWheel
	}
	if _, err := os.Stat(wheelPath); err != nil {
		t.Skipf("real wheel unavailable at %s: %v", wheelPath, err)
	}

	dataRoot := t.TempDir()
	envRoot := filepath.Join(dataRoot, "environments")
	depsRoot := filepath.Join(dataRoot, "dependencies")
	mgr, err := NewManager(nil, ManagedRoots{Environments: envRoot, Dependencies: depsRoot}, nil)
	if err != nil {
		t.Fatal(err)
	}

	pkgDir := engineVersionDir(envRoot, EngineONNXRuntime, ONNXRuntimePackageVersion)
	if err := os.MkdirAll(pkgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := extractONNXRuntimeWheelFiles(wheelPath, pkgDir, identity); err != nil {
		t.Fatal(err)
	}
	fileDigests, err := ortPackageFilesSHA256(pkgDir, identity.AdmittedFiles)
	if err != nil {
		t.Fatal(err)
	}
	libPath := filepath.Join(pkgDir, identity.LibraryName)
	if err := mgr.registry.Put(&RegistryEntry{
		Engine:            EngineONNXRuntime,
		Version:           ONNXRuntimePackageVersion,
		BinaryPath:        libPath,
		SHA256:            identity.ArchiveSHA256,
		BinarySHA256:      fileDigests[identity.LibraryName],
		PackageFileSHA256: fileDigests,
		Platform:          identity.Platform,
		AssetName:         identity.AssetName,
		AcceleratorPlane:  identity.AcceleratorPlane,
		InstalledAt:       "2026-11-29T00:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}

	adapter := NewServiceAdapter(mgr)
	if err := adapter.VerifyEngineBinaryDependency("onnxruntime", ONNXRuntimePackageVersion, libPath); err != nil {
		t.Fatalf("VerifyEngineBinaryDependency: %v", err)
	}
	if err := adapter.VerifyEngineBinaryDependency("onnxruntime", ONNXRuntimePackageVersion, filepath.Join(t.TempDir(), identity.LibraryName)); err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("mismatched path unexpectedly passed: %v", err)
	}

	results := mgr.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	found := false
	for _, r := range results {
		if r.Kind == "engine_package" && r.Reference == "onnxruntime/"+ONNXRuntimePackageVersion {
			found = true
			if r.Status != "available" || r.EngineSHA256 != identity.ArchiveSHA256 {
				t.Fatalf("unexpected CheckSync result: %+v", r)
			}
		}
	}
	if !found {
		t.Fatalf("CheckSyncManagedEnvironment did not report onnxruntime package: %+v", results)
	}
}
