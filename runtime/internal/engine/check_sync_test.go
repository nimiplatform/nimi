package engine

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestCheckSyncProfileInterpreterAcceptsOnlySharedManagedLink(t *testing.T) {
	root := t.TempDir()
	profile := managedPythonPath(filepath.Join(root, "profile"))
	if err := os.MkdirAll(filepath.Dir(profile), 0o755); err != nil {
		t.Fatal(err)
	}
	managed := filepath.Join(root, "managed-python")
	other := filepath.Join(root, "other-python")
	for _, path := range []string{managed, other} {
		if err := os.WriteFile(path, []byte("same bytes"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(managed, profile); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if !checkSyncProfileInterpreter(filepath.Join(root, "profile"), managed, true) {
		t.Fatal("verified managed interpreter link rejected")
	}
	if checkSyncProfileInterpreter(filepath.Join(root, "profile"), managed, false) {
		t.Fatal("unverified runtime accepted")
	}
	if checkSyncProfileInterpreter(filepath.Join(root, "profile"), other, true) {
		t.Fatal("different executable with the same content accepted")
	}
}

func TestFixedServiceDefersVerificationOfNewSharedPythonProfile(t *testing.T) {
	root := t.TempDir()
	interpreter := managedPythonPath(root)
	if err := os.MkdirAll(filepath.Dir(interpreter), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(interpreter, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	manager := &Manager{fixedService: true}
	_, err := manager.verifyExistingPythonDependencyProfileForCheckSync(t.Context(), root, t.TempDir(), "", PythonDependencyProfileManifest{})
	if !errors.Is(err, errPythonProfileActivationCheckRequired) {
		t.Fatalf("fixed service discovery of a copied interpreter: %v", err)
	}
}

func TestCheckSyncPreservesRetiredAudioPackageAndStillReportsDamage(t *testing.T) {
	identity, err := AudioCppPackageForPlatform(PlatformString())
	if err != nil {
		t.Skip("no audio.cpp package on this platform")
	}
	root := t.TempDir()
	env := filepath.Join(root, "environments")
	const old = "0.9.3"
	dir := filepath.Join(env, string(EngineAudioCPP), old)
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	for _, name := range identity.AdmittedFiles {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0755); err != nil {
			t.Fatal(err)
		}
	}
	hashes, err := audioCppFilesSHA256(dir, identity.AdmittedFiles)
	if err != nil {
		t.Fatal(err)
	}
	manager, err := NewManager(nil, ManagedRoots{Environments: env, Dependencies: filepath.Join(root, "dependencies")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	entry := &RegistryEntry{Engine: EngineAudioCPP, Version: old, Platform: identity.Platform, BinaryPath: filepath.Join(dir, identity.ExecutableName),
		AssetName: "audiocpp-previous-layout.zip", AcceleratorPlane: identity.AcceleratorPlane,
		SHA256: sha256Hex([]byte("old archive")), BinarySHA256: hashes[identity.ExecutableName], AudioCppFileSHA256: hashes}
	if err := manager.registry.Put(entry); err != nil {
		t.Fatal(err)
	}
	assess := func(status, reason string) {
		t.Helper()
		for _, item := range manager.CheckSyncManagedEnvironment(t.Context(), root) {
			if item.Kind == "engine_package" && item.Reference == "audio-cpp/"+old {
				if item.Status != status || item.Reason != reason {
					t.Fatalf("retired audio package = %+v", item)
				}
				return
			}
		}
		t.Fatal("retired audio package disappeared")
	}
	assess("incompatible", "ENGINE_RELEASE_NOT_ADMITTED")
	if _, err := manager.audioCppStatusFromRegistryEntry(entry); err == nil {
		t.Fatal("old release is executable")
	}
	if err := os.WriteFile(filepath.Join(dir, "LICENSE"), []byte("changed"), 0644); err != nil {
		t.Fatal(err)
	}
	assess("unavailable", "ENGINE_REGISTRY_EVIDENCE_INCOMPLETE")
}

func TestManagedEnvironmentCheckSyncDoesNotPromoteStaticOnlyProfileAndPreservesUnknown(t *testing.T) {
	dataRoot := t.TempDir()
	manager, err := NewManager(nil, ManagedRoots{
		Environments: filepath.Join(dataRoot, "environments"),
		Dependencies: filepath.Join(dataRoot, "dependencies"),
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	consumer := "speech.qwen3-tts.python"
	profilePlatform := currentGOOS() + "/" + currentGOARCH()
	identity, err := ResolvePythonDependencyProfileIdentity(consumer, profilePlatform, "cpu")
	if err != nil {
		profilePlatform = "darwin/arm64"
		identity, err = ResolvePythonDependencyProfileIdentity(consumer, profilePlatform, "cpu")
	}
	if err != nil {
		t.Fatal(err)
	}
	profileRoot := filepath.Join(dataRoot, "environments", "python-profiles", identity.ProfileDigest)
	files, err := PythonDependencyProfileStaticFiles(consumer, identity)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		path := filepath.Join(profileRoot, file.RelativePath)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, file.Content, 0o444); err != nil {
			t.Fatal(err)
		}
	}
	if err := writePythonDependencyProfileManifest(profileRoot, consumer, identity); err != nil {
		t.Fatal(err)
	}
	otherPlatform := "darwin/arm64"
	if otherPlatform == profilePlatform {
		otherPlatform = "windows/amd64"
	}
	incompatibleIdentity, err := ResolvePythonDependencyProfileIdentity(consumer, otherPlatform, "cpu")
	if err != nil {
		t.Fatal(err)
	}
	incompatibleRoot := filepath.Join(dataRoot, "environments", "python-profiles", incompatibleIdentity.ProfileDigest)
	if err := os.MkdirAll(incompatibleRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writePythonDependencyProfileManifest(incompatibleRoot, consumer, incompatibleIdentity); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dataRoot, "dependencies", "third-party-cache"), 0o755); err != nil {
		t.Fatal(err)
	}

	results := manager.checkSyncManagedEnvironment(context.Background(), dataRoot, profilePlatform)
	profileUnavailable := false
	unknownPreserved := false
	incompatiblePreserved := false
	for _, result := range results {
		profileUnavailable = profileUnavailable || result.Kind == "python_profile" && result.Reference == identity.ProfileDigest && result.Status == "unavailable" && result.Reason == "PYTHON_PROFILE_PROMOTED_INTERPRETER_UNAVAILABLE"
		unknownPreserved = unknownPreserved || result.Locator == "dependencies/third-party-cache" && result.Status == "unknown"
		incompatiblePreserved = incompatiblePreserved || result.Reference == incompatibleIdentity.ProfileDigest && result.Status == "incompatible" && result.NextAction == "rerun_check_sync"
	}
	if !profileUnavailable || !unknownPreserved || !incompatiblePreserved {
		t.Fatalf("managed environment Check & Sync = %+v", results)
	}
}

func TestManagedEnvironmentCheckSyncReportsBothManagedCUDAOwnerMaterials(t *testing.T) {
	if currentGOOS() != "windows" || currentGOARCH() != "amd64" || detectLocalGPUVendor() != "nvidia" {
		t.Skip("managed CUDA material requires a Windows NVIDIA host")
	}
	dataRoot := t.TempDir()
	manager, err := NewManager(nil, ManagedRoots{
		Environments: filepath.Join(dataRoot, "environments"),
		Dependencies: filepath.Join(dataRoot, "dependencies"),
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, dependencyID := range []string{NVIDIACUDAUserSpaceRuntimeDependencyID, NVIDIACUDA13UserSpaceRuntimeDependencyID} {
		spec, _ := sharedAcceleratorDependencySpecForID(dependencyID)
		root := filepath.Join(dataRoot, "dependencies", "accelerator-dependencies", spec.ManagedSource.InstallDirName)
		if err := os.MkdirAll(root, 0o755); err != nil {
			t.Fatal(err)
		}
		for _, name := range spec.RequiredArtifacts {
			if err := os.WriteFile(filepath.Join(root, name), []byte("fixture"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	check := func(dependencyID string, wantReason string) {
		t.Helper()
		spec, _ := sharedAcceleratorDependencySpecForID(dependencyID)
		for _, result := range manager.CheckSyncManagedEnvironment(context.Background(), dataRoot) {
			if result.Kind == "accelerator_dependency" && result.Reference == dependencyID+"/"+spec.Version {
				if result.Reason != wantReason || result.Status != "unavailable" || result.Locator != filepath.ToSlash(filepath.Join("dependencies", "accelerator-dependencies", spec.ManagedSource.InstallDirName)) {
					t.Fatalf("CUDA owner result = %+v, want reason %s", result, wantReason)
				}
				return
			}
		}
		t.Fatalf("missing CUDA owner result for %s", dependencyID)
	}
	check(NVIDIACUDAUserSpaceRuntimeDependencyID, "ACCELERATOR_DEPENDENCY_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED")
	check(NVIDIACUDA13UserSpaceRuntimeDependencyID, "ACCELERATOR_DEPENDENCY_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED")
	unknownRoot := filepath.Join(dataRoot, "dependencies", "accelerator-dependencies", "unrecognized-runtime")
	if err := os.MkdirAll(unknownRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	unknownFound := false
	for _, result := range manager.CheckSyncManagedEnvironment(context.Background(), dataRoot) {
		if result.Locator == "dependencies/accelerator-dependencies" {
			t.Fatalf("claimed accelerator container reported as unknown: %+v", result)
		}
		unknownFound = unknownFound || result.Locator == "dependencies/accelerator-dependencies/unrecognized-runtime" && result.Status == "unknown"
	}
	if !unknownFound {
		t.Fatal("unrecognized accelerator child was not preserved")
	}
	if err := os.Remove(filepath.Join(dataRoot, "dependencies", "accelerator-dependencies", nvidiaCUDA13UserSpaceRuntimeManagedSource.InstallDirName, "cufft64_12.dll")); err != nil {
		t.Fatal(err)
	}
	check(NVIDIACUDA13UserSpaceRuntimeDependencyID, "ACCELERATOR_DEPENDENCY_OWNER_MATERIAL_UNAVAILABLE")
}

func TestManagedEnvironmentCheckSyncRejectsForeignAbsoluteRegistryLocatorAsConflict(t *testing.T) {
	dataRoot := t.TempDir()
	environmentsRoot := filepath.Join(dataRoot, "environments")
	dependenciesRoot := filepath.Join(dataRoot, "dependencies")
	legacyRoot := filepath.Join(t.TempDir(), "former-root", "environments")
	legacyBinary := filepath.Join(legacyRoot, "llama", "1.0.0", llamaBinaryName())
	currentBinary := filepath.Join(environmentsRoot, "llama", "1.0.0", llamaBinaryName())
	if err := os.MkdirAll(filepath.Dir(currentBinary), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(currentBinary, []byte("engine"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dependenciesRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	registryPath := filepath.Join(environmentsRoot, "registry.json")
	payload, err := json.Marshal([]*RegistryEntry{{
		Engine: EngineLlama, Version: "1.0.0", BinaryPath: legacyBinary,
		Platform: PlatformString(), InstalledAt: "2026-01-01T00:00:00Z",
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(registryPath, payload, 0o600); err != nil {
		t.Fatal(err)
	}

	manager, err := NewManager(nil, ManagedRoots{Environments: environmentsRoot, Dependencies: dependenciesRoot}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := manager.registry.Get(EngineLlama, "1.0.0"); got != nil {
		t.Fatalf("foreign absolute registry locator became executable inventory: %+v", got)
	}
	if reason := manager.registry.ConflictReason(EngineLlama, "1.0.0"); reason != "ENGINE_REGISTRY_IDENTITY_CONFLICT" {
		t.Fatalf("foreign locator conflict reason = %q, want ENGINE_REGISTRY_IDENTITY_CONFLICT", reason)
	}

	results := manager.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	foundConflict := false
	for _, result := range results {
		foundConflict = foundConflict || result.Kind == "engine_registry" && result.Reference == "llama/1.0.0" &&
			result.Status == "conflict" && result.Reason == "ENGINE_REGISTRY_IDENTITY_CONFLICT"
	}
	if !foundConflict {
		t.Fatalf("foreign registry locator conflict was not reported by Check & Sync: %+v", results)
	}
}

func TestManagedEnvironmentRegistryDoesNotInferForeignAbsoluteSuffix(t *testing.T) {
	dataRoot := t.TempDir()
	environmentsRoot := filepath.Join(dataRoot, "environments")
	dependenciesRoot := filepath.Join(dataRoot, "dependencies")
	foreign := filepath.Join(t.TempDir(), "environments", "unrelated", "payload.exe")
	guessed := filepath.Join(environmentsRoot, "unrelated", "payload.exe")
	if err := os.MkdirAll(filepath.Dir(guessed), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(guessed, []byte("must-not-be-adopted"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dependenciesRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal([]*RegistryEntry{{
		Engine: EngineLlama, Version: "1.0.0", BinaryPath: foreign, Platform: currentGOOS() + "/" + currentGOARCH(),
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(environmentsRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(environmentsRoot, "registry.json"), payload, 0o600); err != nil {
		t.Fatal(err)
	}
	manager, err := NewManager(nil, ManagedRoots{Environments: environmentsRoot, Dependencies: dependenciesRoot}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if entries := manager.registry.List(); len(entries) != 0 {
		t.Fatalf("foreign registry suffix became executable inventory: entries=%+v guessed=%q", entries, guessed)
	}
	results := manager.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	for _, result := range results {
		if result.Kind == "engine_registry" && result.Reference == "llama/1.0.0" {
			if result.Status != "conflict" {
				t.Fatalf("foreign registry locator produced non-conflict material: %+v", result)
			}
			return
		}
	}
	t.Fatalf("foreign registry conflict result missing: %+v", results)
}

func TestManagedEnvironmentCheckSyncRequiresAndVerifiesRegistrySHAAndPlatform(t *testing.T) {
	dataRoot := t.TempDir()
	environmentsRoot := filepath.Join(dataRoot, "environments")
	dependenciesRoot := filepath.Join(dataRoot, "dependencies")
	version := DefaultLlamaConfig().Version
	assetName, err := preferredLlamaAssetNameForCurrentHost(version)
	if err != nil {
		t.Skipf("current host has no supported llama package: %v", err)
	}
	binary := filepath.Join(environmentsRoot, string(EngineLlama), version, llamaBinaryName())
	if err := os.MkdirAll(filepath.Dir(binary), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binary, []byte("verified-engine"), 0o700); err != nil {
		t.Fatal(err)
	}
	digest, err := sha256File(binary)
	if err != nil {
		t.Fatal(err)
	}
	registry, err := NewRegistry(environmentsRoot)
	if err != nil {
		t.Fatal(err)
	}
	if err := registry.Put(&RegistryEntry{
		Engine: EngineLlama, Version: version, BinaryPath: binary, SHA256: digest,
		Platform: currentGOOS() + "/" + currentGOARCH(), AssetName: assetName,
		AcceleratorPlane: llamaAcceleratorPlaneForAsset(assetName),
	}); err != nil {
		t.Fatal(err)
	}
	manager, err := NewManager(nil, ManagedRoots{Environments: environmentsRoot, Dependencies: dependenciesRoot}, nil)
	if err != nil {
		t.Fatal(err)
	}
	results := manager.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	for _, result := range results {
		if result.Kind == "engine_package" && result.Reference == string(EngineLlama)+"/"+version {
			if result.Status != "available" || result.Reason != "ENGINE_REGISTRY_ENTRY_VERIFIED" {
				t.Fatalf("verified registry result = %+v", result)
			}
			return
		}
	}
	t.Fatalf("verified registry result missing: %+v", results)
}

func TestCheckSyncSingleTrackSweepsRetiredReleaseArchivesWithoutDuplicateFixedServiceScan(t *testing.T) {
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	archivesDir := filepath.Join(depsDir, "release-archives")
	if err := os.MkdirAll(archivesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	manager, err := NewManager(nil, ManagedRoots{Environments: envDir, Dependencies: depsDir}, nil)
	if err != nil {
		t.Fatal(err)
	}
	retiredArchive := filepath.Join(archivesDir, "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc")
	staleTemp := filepath.Join(archivesDir, ".archive-leftover")
	unknownUserFile := filepath.Join(archivesDir, "keep.bin")
	for _, file := range []string{retiredArchive, staleTemp, unknownUserFile} {
		if err := os.WriteFile(file, []byte("payload"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	results := manager.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	for _, result := range results {
		if result.InstallationMaterialOnly {
			t.Fatalf("single-track Check & Sync emitted dual-track InstallationMaterialOnly result: %+v", result)
		}
	}
	if _, err := os.Lstat(retiredArchive); !os.IsNotExist(err) {
		t.Fatalf("Check & Sync did not reclaim retired release archive: %v", err)
	}
	if _, err := os.Lstat(staleTemp); !os.IsNotExist(err) {
		t.Fatalf("Check & Sync did not reclaim stale release archive temp file: %v", err)
	}
	if _, err := os.Stat(unknownUserFile); err != nil {
		t.Fatalf("Check & Sync deleted unknown non-64-hex user file: %v", err)
	}
}

func TestCheckSyncForcesStrictFullSHADespiteWarmHotCache(t *testing.T) {
	dataRoot := t.TempDir()
	environmentsRoot := filepath.Join(dataRoot, "environments")
	dependenciesRoot := filepath.Join(dataRoot, "dependencies")
	version := DefaultLlamaConfig().Version
	assetName, err := preferredLlamaAssetNameForCurrentHost(version)
	if err != nil {
		t.Skipf("current host has no supported llama package: %v", err)
	}
	binaryDir := filepath.Join(environmentsRoot, string(EngineLlama), version)
	binaryPath := filepath.Join(binaryDir, llamaBinaryName())
	if err := os.MkdirAll(binaryDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dependenciesRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binaryPath, []byte("llama-strict-check-sync-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	binSHA, execSHA, err := computeLlamaLoaderBundleHashes(binaryDir, llamaBinaryName())
	if err != nil {
		t.Fatal(err)
	}
	registry, err := NewRegistry(environmentsRoot)
	if err != nil {
		t.Fatal(err)
	}
	entry := &RegistryEntry{
		Engine:           EngineLlama,
		Version:          version,
		BinaryPath:       binaryPath,
		SHA256:           binSHA,
		ExecutionSHA256:  execSHA,
		Platform:         PlatformString(),
		AssetName:        assetName,
		AcceleratorPlane: llamaAcceleratorPlaneForAsset(assetName),
		InstalledAt:      "2026-01-01T00:00:00Z",
	}
	if err := registry.Put(entry); err != nil {
		t.Fatal(err)
	}
	manager, err := NewManager(nil, ManagedRoots{Environments: environmentsRoot, Dependencies: dependenciesRoot}, nil)
	if err != nil {
		t.Fatal(err)
	}

	// Warm the hot-path cache via normal hot verification (1 full hash, then 0 on repeat).
	if err := verifyLlamaRegistryEntryWithCache(&manager.llamaBundleCache, entry, assetName); err != nil {
		t.Fatalf("warm hot verification: %v", err)
	}
	if got := manager.llamaBundleCache.hashCount(); got != 1 {
		t.Fatalf("after warm hot verify hashCount = %d, want 1", got)
	}
	if err := verifyLlamaRegistryEntryWithCache(&manager.llamaBundleCache, entry, assetName); err != nil {
		t.Fatalf("second hot verification: %v", err)
	}
	if got := manager.llamaBundleCache.hashCount(); got != 1 {
		t.Fatalf("hot path unexpectedly re-hashed: hashCount = %d, want 1", got)
	}

	// Explicit Check & Sync MUST force strict full-SHA hashing even when cache is warm!
	results := manager.CheckSyncManagedEnvironment(context.Background(), dataRoot)
	if got := manager.llamaBundleCache.hashCount(); got != 2 {
		t.Fatalf("explicit Check & Sync skipped strict full-SHA verification: hashCount = %d, want 2", got)
	}
	found := false
	for _, r := range results {
		if r.Kind == "engine_package" && r.Reference == string(EngineLlama)+"/"+version && r.Status == "available" {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected verified llama engine_package from Check & Sync, got %+v", results)
	}
}
