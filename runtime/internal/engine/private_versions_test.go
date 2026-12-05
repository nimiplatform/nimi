package engine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestFixedServiceUsesSharedEnvironmentsAndDependenciesRoots(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("POSIX fixed-service core handle fixture")
	}
	if os.Geteuid() == 0 {
		t.Skip("requires non-root process identity")
	}
	root := t.TempDir()
	coreDir := filepath.Join(root, "core")
	envDir := filepath.Join(root, "environments")
	depsDir := filepath.Join(root, "dependencies")
	if err := os.MkdirAll(coreDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(coreDir, 0o700); err != nil {
		t.Fatal(err)
	}
	mgr, err := NewManager(nil, ManagedRoots{
		FixedService: true,
		PrivateState: coreDir,
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager(FixedService): %v", err)
	}
	defer func() {
		if stopErr := mgr.StopAll(context.Background()); stopErr != nil {
			t.Errorf("StopAll: %v", stopErr)
		}
	}()
	if !sameManagedPath(mgr.baseDir, envDir) {
		t.Fatalf("fixed service baseDir = %q, want shared %q", mgr.baseDir, envDir)
	}
	if !sameManagedPath(mgr.depsDir, depsDir) {
		t.Fatalf("fixed service depsDir = %q, want shared %q", mgr.depsDir, depsDir)
	}
	if !sameManagedPath(mgr.registry.path, filepath.Join(envDir, "registry.json")) {
		t.Fatalf("fixed service registry path = %q, want %q", mgr.registry.path, filepath.Join(envDir, "registry.json"))
	}
	for _, legacy := range legacyPrivateEngineDirs {
		if _, statErr := os.Lstat(filepath.Join(coreDir, legacy)); !os.IsNotExist(statErr) {
			t.Fatalf("fixed service unexpectedly created legacy core/%s: %v", legacy, statErr)
		}
	}
}

func TestReclaimLegacyPrivateEnginesOnShutdownPreservesCoreStateAndSymlinks(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("POSIX fixed-service core handle fixture")
	}
	if os.Geteuid() == 0 {
		t.Skip("requires non-root process identity")
	}
	root := t.TempDir()
	coreDir := filepath.Join(root, "core")
	envDir := filepath.Join(root, "environments")
	depsDir := filepath.Join(root, "dependencies")
	if err := os.MkdirAll(coreDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(coreDir, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, legacy := range []string{"engines", "engine-dependencies"} {
		dir := filepath.Join(coreDir, legacy, "nested")
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "payload.bin"), []byte("legacy"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	outsideTarget := t.TempDir()
	outsideFile := filepath.Join(outsideTarget, "keep.txt")
	if err := os.WriteFile(outsideFile, []byte("untouched"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideTarget, filepath.Join(coreDir, "uv-cache")); err != nil {
		t.Fatal(err)
	}
	coreStateFile := filepath.Join(coreDir, "local-state.json")
	if err := os.WriteFile(coreStateFile, []byte(`{"ok":true}`), 0o600); err != nil {
		t.Fatal(err)
	}

	mgr, err := NewManager(nil, ManagedRoots{
		FixedService: true,
		PrivateState: coreDir,
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if err := mgr.StopAll(context.Background()); err != nil {
		t.Fatalf("StopAll: %v", err)
	}
	for _, legacy := range []string{"engines", "engine-dependencies"} {
		if _, err := os.Lstat(filepath.Join(coreDir, legacy)); !os.IsNotExist(err) {
			t.Fatalf("legacy core/%s survived shutdown reclamation: %v", legacy, err)
		}
	}
	if _, err := os.Stat(coreStateFile); err != nil {
		t.Fatalf("core/local-state.json was removed: %v", err)
	}
	if _, err := os.Stat(outsideFile); err != nil {
		t.Fatalf("symlink target outside core was affected: %v", err)
	}
}

func TestPinnedReleaseArchiveReusedOfflineAndReclaimed(t *testing.T) {
	root := t.TempDir()
	content := []byte("immutable package archive")
	pin := sha256Hex(content)
	source := filepath.Join(root, pin)
	if err := os.WriteFile(source, content, 0o644); err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(context.Background(), releaseArchiveDirectoryKey{}, root)
	dest := filepath.Join(t.TempDir(), "staged.zip")
	if _, err := acquireReleaseArchive(ctx, "", pin, dest, nil); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(source, []byte("changed"), 0o644); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(dest)
	if err != nil || string(b) != string(content) {
		t.Fatal("archive staging reused a writable file identity")
	}
	if _, err = acquireReleaseArchive(ctx, "", pin, filepath.Join(t.TempDir(), "bad.zip"), nil); !errors.Is(err, ErrEngineBinaryHashMismatch) {
		t.Fatalf("corrupt archive accepted: %v", err)
	}
	userFile := filepath.Join(root, "keep-me.txt")
	if err := os.WriteFile(userFile, []byte("user"), 0o644); err != nil {
		t.Fatal(err)
	}
	reclaimConsumedReleaseArchive(ctx, pin, "keep-me.txt")
	if _, err := os.Lstat(source); !os.IsNotExist(err) {
		t.Fatalf("consumed release archive was not reclaimed: %v", err)
	}
	if _, err := os.Stat(userFile); err != nil {
		t.Fatalf("non-64-hex user file was removed: %v", err)
	}
}

func TestSweepReleaseArchivesReclaimsStaleAndRetiredPreservesUnknownAndPending(t *testing.T) {
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	archivesDir := filepath.Join(depsDir, "release-archives")
	if err := os.MkdirAll(archivesDir, 0o755); err != nil {
		t.Fatal(err)
	}

	staleTmp := filepath.Join(archivesDir, ".archive-123456")
	retiredHex := strings.Repeat("a", 64)
	retiredFile := filepath.Join(archivesDir, retiredHex)
	userFile := filepath.Join(archivesDir, "user-notes.txt")

	admitted := admittedReleaseArchiveDigests()
	var admittedUninstalled string
	for digest := range admitted {
		admittedUninstalled = digest
		break
	}
	if admittedUninstalled == "" {
		t.Fatal("expected at least one admitted release archive digest")
	}
	admittedFile := filepath.Join(archivesDir, admittedUninstalled)

	// Install a verified managed uv tool for the current host if supported so we
	// also test reclaiming an admitted archive whose target is already promoted.
	installedUVArchive := ""
	if spec, ok := managedUVArchiveSpecForCurrentHost(); ok {
		uvRoot := filepath.Join(depsDir, "uv")
		if err := os.MkdirAll(uvRoot, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(managedUVPath(uvRoot), []byte("stub-uv"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := writeManagedUVManifest(uvRoot, spec); err != nil {
			t.Fatal(err)
		}
		installedUVArchive = filepath.Join(archivesDir, strings.ToLower(spec.SHA256))
		if strings.ToLower(spec.SHA256) == admittedUninstalled {
			for digest := range admitted {
				if digest != strings.ToLower(spec.SHA256) {
					admittedUninstalled = digest
					admittedFile = filepath.Join(archivesDir, admittedUninstalled)
					break
				}
			}
		}
		if err := os.WriteFile(installedUVArchive, []byte("installed-uv-archive"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	for _, f := range []string{staleTmp, retiredFile, userFile, admittedFile} {
		if err := os.WriteFile(f, []byte("fixture"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	// Symlink with a retired 64-hex name must never be followed or deleted.
	outside := filepath.Join(t.TempDir(), "outside.bin")
	if err := os.WriteFile(outside, []byte("outside"), 0o644); err != nil {
		t.Fatal(err)
	}
	symlinkHex := filepath.Join(archivesDir, strings.Repeat("b", 64))
	symlinkCreated := os.Symlink(outside, symlinkHex) == nil

	mgr, err := NewManager(nil, ManagedRoots{
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	defer func() { _ = mgr.StopAll(context.Background()) }()

	if _, err := os.Lstat(staleTmp); !os.IsNotExist(err) {
		t.Fatalf("stale temp archive survived startup sweep: %v", err)
	}
	if _, err := os.Lstat(retiredFile); !os.IsNotExist(err) {
		t.Fatalf("retired 64-hex archive survived startup sweep: %v", err)
	}
	if installedUVArchive != "" {
		if _, err := os.Lstat(installedUVArchive); !os.IsNotExist(err) {
			t.Fatalf("already-installed admitted archive survived startup sweep: %v", err)
		}
	}
	if _, err := os.Stat(admittedFile); err != nil {
		t.Fatalf("pending admitted archive was deleted before promotion: %v", err)
	}
	if _, err := os.Stat(userFile); err != nil {
		t.Fatalf("unknown non-64-hex user file was deleted: %v", err)
	}
	if symlinkCreated {
		if _, err := os.Lstat(symlinkHex); err != nil {
			t.Fatalf("symlink entry was unexpectedly removed: %v", err)
		}
		if _, err := os.Stat(outside); err != nil {
			t.Fatalf("symlink target was affected: %v", err)
		}
	}
}

func TestSharedPayloadPermissionsNormalizedAcrossRestrictiveStagedModes(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX mode normalization test")
	}
	root := t.TempDir()
	staged := filepath.Join(root, "staged")
	if err := os.MkdirAll(filepath.Join(staged, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	execFile := filepath.Join(staged, "engine-bin")
	dataFile := filepath.Join(staged, "sub", "data.txt")
	roFile := filepath.Join(staged, "sub", "manifest.json")
	if err := os.WriteFile(execFile, []byte("bin"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dataFile, []byte("data"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(roFile, []byte("{}"), 0o400); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(root, "environments", "llama", "v1")
	if err := installManagedBinaryPayload(dest, staged); err != nil {
		t.Fatalf("installManagedBinaryPayload: %v", err)
	}
	checks := []struct {
		path string
		want os.FileMode
	}{
		{filepath.Dir(dest), 0o755},
		{dest, 0o755},
		{filepath.Join(dest, "sub"), 0o755},
		{filepath.Join(dest, "engine-bin"), 0o755},
		{filepath.Join(dest, "sub", "data.txt"), 0o644},
		{filepath.Join(dest, "sub", "manifest.json"), 0o444},
	}
	for _, tc := range checks {
		info, err := os.Lstat(tc.path)
		if err != nil {
			t.Fatalf("lstat %s: %v", tc.path, err)
		}
		if got := info.Mode().Perm(); got != tc.want {
			t.Fatalf("%s mode = %04o, want %04o", tc.path, got, tc.want)
		}
	}
}

func TestFixedServiceAdoptsLegacyPrivateEnginesBeforeReclaimingOnShutdown(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("POSIX fixed-service core handle fixture")
	}
	if os.Geteuid() == 0 {
		t.Skip("requires non-root process identity")
	}
	version := DefaultLlamaConfig().Version
	assetName, err := preferredLlamaAssetNameForCurrentHost(version)
	if err != nil {
		t.Skipf("host has no supported llama package: %v", err)
	}

	root := t.TempDir()
	coreDir := filepath.Join(root, "core")
	envDir := filepath.Join(root, "environments")
	depsDir := filepath.Join(root, "dependencies")
	if err := os.MkdirAll(coreDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(coreDir, 0o700); err != nil {
		t.Fatal(err)
	}

	// Seed pre-D5 legacy private install inside <dataRoot>/core with EMPTY environments/.
	legacyLlamaDir := filepath.Join(coreDir, "engines", string(EngineLlama), version)
	if err := os.MkdirAll(legacyLlamaDir, 0o700); err != nil {
		t.Fatal(err)
	}
	legacyBin := filepath.Join(legacyLlamaDir, llamaBinaryName())
	legacyLib := filepath.Join(legacyLlamaDir, "libllama.0.dylib")
	if err := os.WriteFile(legacyBin, []byte("legacy-llama-binary"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacyLib, []byte("legacy-llama-dylib"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("libllama.0.dylib", filepath.Join(legacyLlamaDir, "libllama.dylib")); err != nil {
		t.Fatal(err)
	}
	binSHA, execSHA, err := computeLlamaLoaderBundleHashes(legacyLlamaDir, llamaBinaryName())
	if err != nil {
		t.Fatalf("computeLlamaLoaderBundleHashes: %v", err)
	}
	legacyReg, err := NewRegistry(filepath.Join(coreDir, "engines"))
	if err != nil {
		t.Fatal(err)
	}
	if err := legacyReg.Put(&RegistryEntry{
		Engine:           EngineLlama,
		Version:          version,
		BinaryPath:       legacyBin,
		SHA256:           binSHA,
		ExecutionSHA256:  execSHA,
		Platform:         currentGOOS() + "/" + currentGOARCH(),
		AssetName:        assetName,
		AcceleratorPlane: llamaAcceleratorPlaneForAsset(assetName),
	}); err != nil {
		t.Fatal(err)
	}

	legacyCodecDir := filepath.Join(coreDir, "engine-dependencies", "media-codec", "v1")
	if err := os.MkdirAll(legacyCodecDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacyCodecDir, "ffmpeg"), []byte("ffmpeg-stub"), 0o700); err != nil {
		t.Fatal(err)
	}
	legacyCacheDir := filepath.Join(coreDir, "uv-cache")
	if err := os.MkdirAll(legacyCacheDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacyCacheDir, "wheel.whl"), []byte("wheel"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Opening upgraded fixed-service Manager adopts legacy engine into shared roots immediately.
	mgr, err := NewManager(nil, ManagedRoots{
		FixedService: true,
		PrivateState: coreDir,
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	adopted := mgr.registry.Get(EngineLlama, version)
	if adopted == nil {
		t.Fatal("legacy llama engine was not adopted into shared registry at startup")
	}
	wantSharedBin := filepath.Join(envDir, string(EngineLlama), version, llamaBinaryName())
	if !sameManagedPath(adopted.BinaryPath, wantSharedBin) {
		t.Fatalf("adopted BinaryPath = %q, want %q", adopted.BinaryPath, wantSharedBin)
	}
	if err := verifyLlamaRegistryEntryWithCache(&mgr.llamaBundleCache, adopted, assetName); err != nil {
		t.Fatalf("adopted llama bundle failed verification: %v", err)
	}
	if _, err := os.Stat(filepath.Join(depsDir, "media-codec", "v1", "ffmpeg")); err != nil {
		t.Fatalf("legacy media-codec was not adopted into shared dependencies: %v", err)
	}
	if _, err := os.Stat(filepath.Join(depsDir, "python-package-cache", "wheel.whl")); err != nil {
		t.Fatalf("legacy uv-cache was not adopted into shared python-package-cache: %v", err)
	}

	// Normal shutdown reclaims core/{engines,engine-dependencies,uv-cache} while keeping shared adopted install intact.
	if err := mgr.StopAll(context.Background()); err != nil {
		t.Fatalf("StopAll: %v", err)
	}
	for _, legacy := range legacyPrivateEngineDirs {
		if _, err := os.Lstat(filepath.Join(coreDir, legacy)); !os.IsNotExist(err) {
			t.Fatalf("legacy core/%s was not reclaimed after adoption: %v", legacy, err)
		}
	}
	if err := verifyLlamaRegistryEntryForCurrentHost(adopted, assetName); err != nil {
		t.Fatalf("adopted shared llama install broke after shutdown reclamation: %v", err)
	}
}

func TestLlamaLoaderBundleVerificationDetectsMissingOrMutatedLibraryAndCachesWarmCalls(t *testing.T) {
	version := DefaultLlamaConfig().Version
	assetName, err := preferredLlamaAssetNameForCurrentHost(version)
	if err != nil {
		t.Skipf("host has no supported llama package: %v", err)
	}
	dir := filepath.Join(t.TempDir(), "environments", string(EngineLlama), version)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	binPath := filepath.Join(dir, llamaBinaryName())
	libName := "libllama.0.dylib"
	if runtime.GOOS == "windows" {
		libName = "llama.dll"
	}
	libPath := filepath.Join(dir, libName)
	if err := os.WriteFile(binPath, []byte("llama-server-bytes"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(libPath, []byte("llama-shared-lib-bytes"), 0o644); err != nil {
		t.Fatal(err)
	}
	binSHA, execSHA, err := computeLlamaLoaderBundleHashes(dir, llamaBinaryName())
	if err != nil {
		t.Fatalf("computeLlamaLoaderBundleHashes: %v", err)
	}
	entry := &RegistryEntry{
		Engine:           EngineLlama,
		Version:          version,
		BinaryPath:       binPath,
		SHA256:           binSHA,
		ExecutionSHA256:  execSHA,
		Platform:         currentGOOS() + "/" + currentGOARCH(),
		AssetName:        assetName,
		AcceleratorPlane: llamaAcceleratorPlaneForAsset(assetName),
	}
	var cache llamaLoaderBundleCache
	if err := verifyLlamaRegistryEntryWithCache(&cache, entry, assetName); err != nil {
		t.Fatalf("first bundle verification failed: %v", err)
	}
	if got := cache.hashCount(); got != 1 {
		t.Fatalf("first verification hashCount = %d, want 1", got)
	}
	// Warm second verification must reuse file-identity proof (0 hashes).
	if err := verifyLlamaRegistryEntryWithCache(&cache, entry, assetName); err != nil {
		t.Fatalf("warm bundle verification failed: %v", err)
	}
	if got := cache.hashCount(); got != 1 {
		t.Fatalf("warm verification rehashed bundle: hashCount = %d, want 1", got)
	}

	// Mutating a co-located loader library must immediately fail closed.
	if err := os.WriteFile(libPath, []byte("tampered-shared-lib-bytes"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := verifyLlamaRegistryEntryWithCache(&cache, entry, assetName); !errors.Is(err, ErrEngineBinaryHashMismatch) {
		t.Fatalf("mutated dylib/dll verification err = %v, want ErrEngineBinaryHashMismatch", err)
	}

	// Removing a co-located loader library must also fail closed.
	if err := os.Remove(libPath); err != nil {
		t.Fatal(err)
	}
	if err := verifyLlamaRegistryEntryWithCache(&cache, entry, assetName); !errors.Is(err, ErrEngineBinaryHashMismatch) {
		t.Fatalf("missing dylib/dll verification err = %v, want ErrEngineBinaryHashMismatch", err)
	}
}

func TestSweepReleaseArchivesEmptyDirSkipsEngineVerification(t *testing.T) {
	version := DefaultLlamaConfig().Version
	assetName, err := preferredLlamaAssetNameForCurrentHost(version)
	if err != nil {
		t.Skipf("host has no supported llama package: %v", err)
	}
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	archivesDir := filepath.Join(depsDir, "release-archives")
	if err := os.MkdirAll(archivesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	llamaDir := filepath.Join(envDir, string(EngineLlama), version)
	if err := os.MkdirAll(llamaDir, 0o755); err != nil {
		t.Fatal(err)
	}
	binPath := filepath.Join(llamaDir, llamaBinaryName())
	if err := os.WriteFile(binPath, []byte("llama-stub"), 0o755); err != nil {
		t.Fatal(err)
	}
	binSHA, execSHA, err := computeLlamaLoaderBundleHashes(llamaDir, llamaBinaryName())
	if err != nil {
		t.Fatal(err)
	}
	reg, err := NewRegistry(envDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := reg.Put(&RegistryEntry{
		Engine:           EngineLlama,
		Version:          version,
		BinaryPath:       binPath,
		SHA256:           binSHA,
		ExecutionSHA256:  execSHA,
		Platform:         currentGOOS() + "/" + currentGOARCH(),
		AssetName:        assetName,
		AcceleratorPlane: llamaAcceleratorPlaneForAsset(assetName),
	}); err != nil {
		t.Fatal(err)
	}

	mgr, err := NewManager(nil, ManagedRoots{
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	defer func() { _ = mgr.StopAll(context.Background()) }()

	// Empty release-archives directory must return early without hashing installed engines.
	if err := mgr.sweepReleaseArchives(); err != nil {
		t.Fatalf("sweepReleaseArchives(empty): %v", err)
	}
	if got := mgr.llamaBundleCache.hashCount(); got != 0 {
		t.Fatalf("empty release-archives sweep triggered %d llama bundle hashes, want 0", got)
	}
}
