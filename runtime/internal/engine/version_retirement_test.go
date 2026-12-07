package engine

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRetirePrivateNativeVersionsSkipsWhileConcurrentDevSlotActive(t *testing.T) {
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	devDir := filepath.Join(dataRoot, "dev", "local")
	if err := os.MkdirAll(devDir, 0o700); err != nil {
		t.Fatal(err)
	}

	// Start a concurrent dev/* slot sharing the same environments root.
	devMgr, err := NewManager(nil, ManagedRoots{
		PrivateState: devDir,
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatalf("NewManager(dev/local): %v", err)
	}
	devStopped := false
	defer func() {
		if !devStopped {
			_ = devMgr.StopAll(context.Background())
		}
	}()

	// Populate an obsolete Llama version alongside the active default version.
	oldVersion := "b0001-obsolete"
	oldDir := filepath.Join(envDir, string(EngineLlama), oldVersion)
	curDir := filepath.Join(envDir, string(EngineLlama), defaultLlamaVersion)
	for _, dir := range []string{oldDir, curDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, llamaBinaryName()), []byte("llama"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	reg, err := NewRegistry(envDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, ver := range []string{oldVersion, defaultLlamaVersion} {
		if err := reg.Put(&RegistryEntry{
			Engine:     EngineLlama,
			Version:    ver,
			BinaryPath: filepath.Join(envDir, string(EngineLlama), ver, llamaBinaryName()),
			Platform:   PlatformString(),
		}); err != nil {
			t.Fatal(err)
		}
	}

	coreMgr := &Manager{
		fixedService:                      true,
		baseDir:                           envDir,
		depsDir:                           depsDir,
		registry:                          reg,
		managedImageBackendsPath:          filepath.Join(envDir, "managed-image-backends"),
		sharedAcceleratorDependenciesPath: filepath.Join(depsDir, "accelerator-dependencies"),
	}

	// While dev/local holds its shared slot lock, core retirement must NOT delete oldVersion.
	if err := coreMgr.retirePrivateNativeVersions(); err != nil {
		t.Fatalf("retirePrivateNativeVersions while dev active: %v", err)
	}
	if _, err := os.Stat(oldDir); err != nil {
		t.Fatalf("core deleted engine version while dev/local was active: %v", err)
	}
	if reg.Get(EngineLlama, oldVersion) == nil {
		t.Fatal("core removed registry entry while dev/local was active")
	}

	// Once dev/local stops and releases its shared slot lock, core retires oldVersion cleanly.
	if err := devMgr.StopAll(context.Background()); err != nil {
		t.Fatalf("devMgr.StopAll: %v", err)
	}
	devStopped = true

	if err := coreMgr.retirePrivateNativeVersions(); err != nil {
		t.Fatalf("retirePrivateNativeVersions after dev stopped: %v", err)
	}
	if _, err := os.Stat(oldDir); !os.IsNotExist(err) {
		t.Fatalf("obsolete version remained after dev stopped: stat err=%v", err)
	}
	if reg.Get(EngineLlama, oldVersion) != nil {
		t.Fatal("obsolete registry entry remained after retirement")
	}
	if reg.Get(EngineLlama, defaultLlamaVersion) == nil {
		t.Fatal("active default version was unexpectedly removed")
	}
}

func TestRetirePrivateNativeVersionsContinuesAcrossFamilyErrors(t *testing.T) {
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	if err := os.MkdirAll(envDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(depsDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// Family 1 (Llama): valid obsolete version + active default version.
	oldLlama := "b0002-obsolete"
	oldLlamaDir := filepath.Join(envDir, string(EngineLlama), oldLlama)
	curLlamaDir := filepath.Join(envDir, string(EngineLlama), defaultLlamaVersion)
	for _, dir := range []string{oldLlamaDir, curLlamaDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, llamaBinaryName()), []byte("llama"), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	// Family 2 (MLX): persist the active MLX entry on disk alongside an invalid
	// retirement record in memory so even if Llama removes its old entry first
	// (reloading registry.json), Get(EngineMLX, MLXPackageVersion) remains non-nil
	// and MLX still hits the invalid-record error branch while Llama is swept.
	badMLXVersion := "0.0.1-corrupt"
	curMLXDir := filepath.Join(envDir, string(EngineMLX), MLXPackageVersion)
	if err := os.MkdirAll(curMLXDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(curMLXDir, MLXRunnerExecutableName), []byte("mlx"), 0o755); err != nil {
		t.Fatal(err)
	}
	reg := &Registry{
		root: envDir,
		entries: map[string]*RegistryEntry{
			registryKey(EngineLlama, oldLlama): {
				Engine:     EngineLlama,
				Version:    oldLlama,
				BinaryPath: filepath.Join(oldLlamaDir, llamaBinaryName()),
				Platform:   PlatformString(),
			},
			registryKey(EngineLlama, defaultLlamaVersion): {
				Engine:     EngineLlama,
				Version:    defaultLlamaVersion,
				BinaryPath: filepath.Join(curLlamaDir, llamaBinaryName()),
				Platform:   PlatformString(),
			},
			registryKey(EngineMLX, badMLXVersion): {
				Engine:     EngineMLX,
				Version:    badMLXVersion,
				BinaryPath: filepath.Join(envDir, "wrong-path", "mlx"),
				Platform:   PlatformString(),
			},
			registryKey(EngineMLX, MLXPackageVersion): {
				Engine:     EngineMLX,
				Version:    MLXPackageVersion,
				BinaryPath: filepath.Join(curMLXDir, MLXRunnerExecutableName),
				Platform:   PlatformString(),
			},
		},
		conflictEntries: make(map[string][]*RegistryEntry),
	}
	// Persist the valid Llama + active MLX entries to disk so reg.Remove works cleanly.
	reg.path = filepath.Join(envDir, "registry.json")
	if err := persistRegistryState(envDir, reg.path, registryDiskState{
		entries: map[string]*RegistryEntry{
			registryKey(EngineLlama, oldLlama):            reg.entries[registryKey(EngineLlama, oldLlama)],
			registryKey(EngineLlama, defaultLlamaVersion): reg.entries[registryKey(EngineLlama, defaultLlamaVersion)],
			registryKey(EngineMLX, MLXPackageVersion):     reg.entries[registryKey(EngineMLX, MLXPackageVersion)],
		},
		conflictEntries: make(map[string][]*RegistryEntry),
	}); err != nil {
		t.Fatal(err)
	}
	reg.diskStamp = statRegistryFile(reg.path)

	// Also make managed-image-backends a regular file so retirePrivateImageVersions
	// fails while retirePrivateNativeVersions still completes Llama retirement.
	badImageBackendsPath := filepath.Join(envDir, "managed-image-backends")
	if err := os.WriteFile(badImageBackendsPath, []byte("not-a-directory"), 0o600); err != nil {
		t.Fatal(err)
	}

	coreMgr := &Manager{
		fixedService:                      true,
		baseDir:                           envDir,
		depsDir:                           depsDir,
		registry:                          reg,
		managedImageBackendsPath:          badImageBackendsPath,
		sharedAcceleratorDependenciesPath: filepath.Join(depsDir, "accelerator-dependencies"),
	}

	err := coreMgr.retirePrivateNativeVersions()
	if err == nil || !strings.Contains(err.Error(), "invalid engine retirement record mlx/") {
		t.Fatalf("expected aggregated MLX error, got %v", err)
	}
	if !strings.Contains(err.Error(), "managed-image-backends") {
		t.Fatalf("expected aggregated image-backend error alongside MLX error, got %v", err)
	}
	// Despite the MLX and image-backend errors, Llama's obsolete version must still have been swept!
	if _, statErr := os.Stat(oldLlamaDir); !os.IsNotExist(statErr) {
		t.Fatalf("error in one family aborted sweeping remaining family: stat err=%v", statErr)
	}
	if _, statErr := os.Stat(curLlamaDir); statErr != nil {
		t.Fatalf("active Llama version was unexpectedly removed: %v", statErr)
	}
}
