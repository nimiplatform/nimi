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

func localORTWheelForTest(platform string) string {
	if platform == currentGOOS()+"/"+currentGOARCH() {
		return os.Getenv("NIMI_LIVE_ORT_WHEEL_PATH")
	}
	return ""
}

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
		"onnxruntime/capi/onnxruntime.dll":                  "dll-bytes",
		"onnxruntime/LICENSE":                               "mit-license",
		"onnxruntime/ThirdPartyNotices.txt":                 "notices",
		"onnxruntime/capi/onnxruntime_pybind11_state.pyd":   "must-not-extract",
		"onnxruntime/capi/onnxruntime_providers_shared.dll": "must-not-extract",
		"onnxruntime/__init__.py":                           "must-not-extract",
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
		{"windows/amd64", localORTWheelForTest("windows/amd64")},
		{"darwin/arm64", localORTWheelForTest("darwin/arm64")},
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
	wheelPath := localORTWheelForTest("windows/amd64")
	if platform == "darwin/arm64" {
		wheelPath = localORTWheelForTest(platform)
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
	fileDigests := identity.ExpectedFileSHA256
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

func TestONNXRuntimeHotPathReusesVerifiedFileProofsAndFailsOnTamper(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Skipf("ONNX Runtime unsupported on %s", platform)
	}
	root := t.TempDir()
	digests := make(map[string]string, len(identity.AdmittedFiles))
	for _, name := range identity.AdmittedFiles {
		p := filepath.Join(root, name)
		if err := os.WriteFile(p, []byte("ort-fixture:"+name), 0o755); err != nil {
			t.Fatal(err)
		}
		h, err := sha256File(p)
		if err != nil {
			t.Fatal(err)
		}
		digests[name] = h
	}
	identity.ExpectedFileSHA256 = digests
	identities, _, err := onnxRuntimePackageIdentities(root, identity, digests)
	if err != nil {
		t.Fatal(err)
	}
	entry := &RegistryEntry{
		Engine:                EngineONNXRuntime,
		Version:               ONNXRuntimePackageVersion,
		BinaryPath:            filepath.Join(root, identity.LibraryName),
		SHA256:                identity.ArchiveSHA256,
		BinarySHA256:          digests[identity.LibraryName],
		PackageFileSHA256:     digests,
		PackageFileIdentities: identities,
		Platform:              identity.Platform,
		AssetName:             identity.AssetName,
		AcceleratorPlane:      identity.AcceleratorPlane,
	}

	var hashes int
	var cache verifiedFileProofCache
	cache.hashFile = func(_ context.Context, path string) (string, error) {
		hashes++
		return sha256File(path)
	}

	if _, err := verifyONNXRuntimeRecordedFilesWithProofs(entry, identity, &cache, false); err != nil {
		t.Fatalf("persisted identity ORT verification failed: %v", err)
	}
	if hashes != 0 {
		t.Fatalf("persisted identity ORT hot check hashed %d files, want 0", hashes)
	}
	if _, err := verifyONNXRuntimeRecordedFilesWithProofs(entry, identity, &cache, false); err != nil {
		t.Fatalf("warm cache ORT verification failed: %v", err)
	}
	if hashes != 0 {
		t.Fatalf("warm cache ORT hot check hashed %d files, want 0", hashes)
	}

	// Tampering an admitted file must trigger re-hash and fail closed.
	if err := os.WriteFile(filepath.Join(root, identity.LibraryName), []byte("tampered-ort-library-bytes"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := verifyONNXRuntimeRecordedFilesWithProofs(entry, identity, &cache, false); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("tampered ORT library verification = %v, want SHA-256 mismatch", err)
	}
	if hashes == 0 {
		t.Fatal("tampered ORT library did not trigger full SHA-256 re-verification")
	}
}
