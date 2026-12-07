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
	for _, retired := range []string{"engines", "engine-dependencies", "uv-cache"} {
		if _, statErr := os.Lstat(filepath.Join(coreDir, retired)); !os.IsNotExist(statErr) {
			t.Fatalf("fixed service unexpectedly created core/%s: %v", retired, statErr)
		}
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

func TestSlotPrivateSupervisedStateIsolatesDevSlotFromFixedCore(t *testing.T) {
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	coreDir := filepath.Join(dataRoot, "core")
	devDir := filepath.Join(dataRoot, "dev", "local")
	if err := os.MkdirAll(coreDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(devDir, 0o700); err != nil {
		t.Fatal(err)
	}

	// Plant a pid record under core's slot-private supervised directory.
	coreSupDir := filepath.Join(resolveSupervisedStateRoot(coreDir, envDir), string(EngineLlama))
	if err := os.MkdirAll(coreSupDir, 0o700); err != nil {
		t.Fatal(err)
	}
	corePIDPath := filepath.Join(coreSupDir, "supervised.pid")
	if err := os.WriteFile(corePIDPath, []byte("999999"), 0o600); err != nil {
		t.Fatal(err)
	}

	devMgr, err := NewManager(nil, ManagedRoots{
		PrivateState: devDir,
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager(dev/local): %v", err)
	}
	defer func() { _ = devMgr.StopAll(context.Background()) }()

	wantDevRoot := filepath.Join(devDir, "supervised")
	if !sameManagedPath(devMgr.supervisedStateRoot(), wantDevRoot) {
		t.Fatalf("devMgr.supervisedStateRoot() = %q, want %q", devMgr.supervisedStateRoot(), wantDevRoot)
	}
	// Starting dev/local must never touch or delete core's supervised PID record.
	if _, err := os.Stat(corePIDPath); err != nil {
		t.Fatalf("dev/local startup touched core's slot-private supervised.pid: %v", err)
	}

	// Isolated test managers without PrivateState fall back to baseDir.
	isoMgr, err := NewManager(nil, ManagedRoots{
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager(isolated): %v", err)
	}
	defer func() { _ = isoMgr.StopAll(context.Background()) }()
	if !sameManagedPath(isoMgr.supervisedStateRoot(), envDir) {
		t.Fatalf("isolated manager supervisedStateRoot() = %q, want fallback %q", isoMgr.supervisedStateRoot(), envDir)
	}
}

func TestCheckSyncRecognizesESpeakNGDependencyDir(t *testing.T) {
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	espeakVersionDir := filepath.Join(depsDir, "espeak-ng", ESpeakNGDependencyVersion)
	if err := os.MkdirAll(espeakVersionDir, 0o755); err != nil {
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

	results := mgr.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	for _, res := range results {
		if res.Locator == "dependencies/espeak-ng" && res.Reason == "OWNER_MATERIAL_UNRECOGNIZED" {
			t.Fatalf("dependencies/espeak-ng was flagged as unrecognized: %+v", res)
		}
	}
	if runtime.GOOS == "windows" && runtime.GOARCH == "amd64" {
		foundESpeak := false
		for _, res := range results {
			if res.Kind == "espeak_ng" && res.Reference == ESpeakNGDependencyID+"/"+ESpeakNGDependencyVersion {
				foundESpeak = true
			}
		}
		if !foundESpeak {
			t.Fatalf("expected Windows Check & Sync to report espeak_ng entry, got: %+v", results)
		}
	}
}
