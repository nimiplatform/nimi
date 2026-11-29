package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

var errPythonProfileActivationCheckRequired = errors.New("verify the linked Python environment during explicit activation")

// CheckSyncManagedEnvironment performs owner-specific manifest and promoted
// generation verification for the current managed roots. It never downloads
// or starts an ExecutionHost; execution admission retains fresh verification.
// @nimi-authority: rule.nimi.runtime.local-compute.r077
func (m *Manager) CheckSyncManagedEnvironment(ctx context.Context, dataRoot string) []ManagedEnvironmentCheckResult {
	return m.checkSyncManagedEnvironment(ctx, dataRoot, currentGOOS()+"/"+currentGOARCH())
}

func (m *Manager) checkSyncManagedEnvironment(ctx context.Context, dataRoot string, platform string) []ManagedEnvironmentCheckResult {
	if m == nil {
		return []ManagedEnvironmentCheckResult{{Kind: "environment_owner", Status: "failed", Reason: "ENVIRONMENT_MANAGER_UNAVAILABLE"}}
	}
	expectedEnvironments := filepath.Join(filepath.Clean(strings.TrimSpace(dataRoot)), "environments")
	expectedDependencies := filepath.Join(filepath.Clean(strings.TrimSpace(dataRoot)), "dependencies")
	base, deps, registry := m.baseDir, m.depsDir, m.registry
	if m.fixedService && m.sharedRegistry != nil {
		base, deps, registry = m.sharedBaseDir, m.sharedDepsDir, m.sharedRegistry
	}
	if !sameManagedPath(base, expectedEnvironments) || !sameManagedPath(deps, expectedDependencies) {
		return []ManagedEnvironmentCheckResult{{Kind: "environment_owner", Status: "failed", Reason: "ENVIRONMENT_MANAGER_ROOT_MISMATCH"}}
	}
	fixed := m.fixedService && m.sharedRegistry != nil
	results := m.inspectEnvironmentRoots(ctx, dataRoot, platform, base, deps, filepath.Join(deps, "python-package-cache"), registry, fixed)
	if fixed {
		for i := range results {
			results[i].InstallationMaterialOnly = true
		}
		if err := m.verifyExecutionState(); err != nil {
			return append(results, ManagedEnvironmentCheckResult{Kind: "environment_owner", Status: "failed", Reason: "ENVIRONMENT_MANAGER_ROOT_MISMATCH"})
		}
		results = append(results, m.inspectEnvironmentRoots(ctx, dataRoot, platform, m.baseDir, m.depsDir, filepath.Join(m.privateState, "uv-cache"), m.registry, false)...)
	}
	return results
}

func (m *Manager) inspectEnvironmentRoots(ctx context.Context, dataRoot, platform, base, deps, cacheRoot string, registry *Registry, materialOnly bool) []ManagedEnvironmentCheckResult {
	baseScope, _ := filepath.Rel(dataRoot, base)
	depsScope, _ := filepath.Rel(dataRoot, deps)
	cacheScope, _ := filepath.Rel(dataRoot, cacheRoot)
	if ctx.Err() != nil {
		return []ManagedEnvironmentCheckResult{{Kind: "environment_owner", Status: "failed", Reason: "RUN_INTERRUPTED"}}
	}
	rebasedEntries, rebaseErr := registry.commitPendingRebases()
	results := make([]ManagedEnvironmentCheckResult, 0)
	for _, conflict := range registry.Conflicts() {
		results = append(results, ManagedEnvironmentCheckResult{
			Kind: "engine_registry", Reference: conflict.Reference, Status: "conflict", Reason: conflict.Reason,
		})
	}
	platform = strings.ToLower(strings.TrimSpace(platform))
	claimedEnvironmentEntries := map[string]struct{}{"registry.json": {}, "python-profiles": {}, "python": {}, "managed-image-backends": {}}
	for _, entry := range registry.List() {
		if ctx.Err() != nil {
			return append(results, ManagedEnvironmentCheckResult{Kind: "engine_registry", Status: "failed", Reason: "RUN_INTERRUPTED"})
		}
		result := ManagedEnvironmentCheckResult{
			Kind: "engine_package", Reference: string(entry.Engine) + "/" + entry.Version,
			Status: "unavailable", Reason: "ENGINE_REGISTRY_EVIDENCE_INCOMPLETE",
		}
		if entry.Engine == EngineLlama || entry.Engine == EngineAudioCPP || entry.Engine == EngineONNXRuntime || entry.Engine == EngineSherpaONNX || entry.Engine == EngineMLX {
			claimedEnvironmentEntries[string(entry.Engine)] = struct{}{}
		}
		if _, rebased := rebasedEntries[registryKey(entry.Engine, entry.Version)]; rebased {
			result.Change = "rebased"
			result.Reason = "ENGINE_REGISTRY_ENTRY_REBASED"
			if rebaseErr != nil {
				result.Status = "failed"
				result.Reason = "ENGINE_REGISTRY_REBASE_FAILED"
			}
		}
		if relative, err := filepath.Rel(dataRoot, entry.BinaryPath); err == nil && !filepath.IsAbs(relative) && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			result.Locator = filepath.ToSlash(relative)
		}
		if result.Status != "failed" && !strings.EqualFold(strings.TrimSpace(entry.Platform), platform) {
			result.Status = "incompatible"
			result.Reason = "ENGINE_PLATFORM_INCOMPATIBLE"
		} else if result.Status != "failed" {
			retired, err := m.checkSyncEngineRelease(entry)
			if err == nil {
				result.EngineSHA256 = strings.TrimSpace(entry.SHA256)
			}
			switch {
			case err != nil:
				result.Status, result.Reason = "unavailable", "ENGINE_REGISTRY_EVIDENCE_INCOMPLETE"
			case retired:
				result.Status, result.Reason = "incompatible", "ENGINE_RELEASE_NOT_ADMITTED"
			case result.Change == "rebased":
				result.Status, result.Reason = "available", "ENGINE_REGISTRY_ENTRY_REBASED_AND_VERIFIED"
			default:
				result.Status, result.Reason = "available", "ENGINE_REGISTRY_ENTRY_VERIFIED"
			}
		}
		results = append(results, result)
	}

	uvRoot := filepath.Join(deps, "uv")
	var uvStatus UVToolDependencyStatus
	uvReady := false
	if spec, ok := managedUVArchiveSpecForCurrentHost(); ok {
		uvStatus, uvReady = verifiedManagedUVToolStatus(uvRoot, spec)
		uvLocator := filepath.ToSlash(filepath.Join(depsScope, "uv", filepath.Base(managedUVPath(uvRoot))))
		result := ManagedEnvironmentCheckResult{Kind: "uv_tool", Reference: ManagedUVVersion, Locator: uvLocator, Status: "unavailable", Reason: "UV_TOOL_UNAVAILABLE"}
		if uvReady {
			result.Reason = "UV_TOOL_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED"
		}
		if _, err := os.Lstat(uvRoot); err == nil || uvReady {
			results = append(results, result)
		}
	}

	pythonRoot := engineVersionDir(base, EngineKind("python"), ManagedPythonVersion)
	pythonPath, pythonFound, pythonDiscoverErr := discoverManagedPythonRuntime(pythonRoot, ManagedPythonVersion)
	pythonReady := pythonDiscoverErr == nil && pythonFound && verifyManagedPythonRuntimeManifest(pythonRoot, pythonPath)
	if _, err := os.Lstat(pythonRoot); err == nil || pythonFound {
		pythonLocator := ""
		if relative, err := filepath.Rel(dataRoot, managedPythonPath(pythonRoot)); err == nil && !filepath.IsAbs(relative) && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			pythonLocator = filepath.ToSlash(relative)
		}
		if pythonFound {
			if relative, err := filepath.Rel(dataRoot, pythonPath); err == nil && !filepath.IsAbs(relative) && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
				pythonLocator = filepath.ToSlash(relative)
			}
		}
		pythonResult := ManagedEnvironmentCheckResult{
			Kind: "python_runtime", Reference: ManagedPythonVersion, Locator: pythonLocator,
			Status: "unavailable", Reason: "PYTHON_RUNTIME_OWNER_EVIDENCE_INCOMPLETE",
		}
		if pythonReady {
			pythonResult.Reason = "PYTHON_RUNTIME_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED"
		}
		results = append(results, pythonResult)
	}

	profilesRoot := filepath.Join(base, "python-profiles")
	rebuiltProfiles := make(map[string]struct{})
	if entries, err := os.ReadDir(profilesRoot); err == nil {
		for _, entry := range entries {
			if ctx.Err() != nil {
				return append(results, ManagedEnvironmentCheckResult{Kind: "python_profile", Status: "failed", Reason: "RUN_INTERRUPTED"})
			}
			locator := filepath.ToSlash(filepath.Join(baseScope, "python-profiles", entry.Name()))
			if !entry.IsDir() {
				results = append(results, ManagedEnvironmentCheckResult{Kind: "python_profile", Locator: locator, Status: "unknown", Reason: "PYTHON_PROFILE_ENTRY_UNCLAIMED"})
				continue
			}
			profileRoot := filepath.Join(profilesRoot, entry.Name())
			manifest, err := ReadPythonDependencyProfileManifest(profileRoot)
			if err != nil {
				status, reason := "conflict", "PYTHON_PROFILE_MANIFEST_INVALID"
				switch {
				case errors.Is(err, os.ErrNotExist):
					status, reason = "unknown", "PYTHON_PROFILE_MANIFEST_MISSING"
				case errors.Is(err, errPythonProfileInputsNotCurrent):
					status, reason = "incompatible", "PYTHON_PROFILE_INPUTS_NOT_CURRENT"
				case errors.Is(err, os.ErrPermission):
					status, reason = "failed", "PYTHON_PROFILE_MANIFEST_UNREADABLE"
				}
				results = append(results, ManagedEnvironmentCheckResult{Kind: "python_profile", Locator: locator, Status: status, Reason: reason})
				continue
			}
			result := ManagedEnvironmentCheckResult{
				Kind: "python_profile", Reference: manifest.Identity.ProfileDigest, Locator: locator,
				Status: "unavailable", Reason: "PYTHON_PROFILE_PROMOTION_EVIDENCE_INCOMPLETE",
			}
			if !strings.EqualFold(manifest.Identity.PlatformTuple, platform) {
				result.Status = "incompatible"
				result.Reason = "PYTHON_PROFILE_PLATFORM_INCOMPATIBLE"
				result.NextAction = CheckSyncNextActionRerunCheckSync
				if rebuilt, ok := m.rebuildPythonDependencyProfileFromLocal(ctx, manifest); ok {
					if _, duplicate := rebuiltProfiles[rebuilt.Identity.ProfileDigest]; !duplicate {
						rebuiltProfiles[rebuilt.Identity.ProfileDigest] = struct{}{}
						results = append(results, ManagedEnvironmentCheckResult{
							Kind: "python_profile", Reference: rebuilt.Identity.ProfileDigest,
							Locator: filepath.ToSlash(filepath.Join(baseScope, "python-profiles", rebuilt.Identity.ProfileDigest)),
							Status:  "unavailable", Change: "rebuilt", Reason: "PYTHON_PROFILE_REBUILT_SELECTION_REQUIRED",
						})
					}
				}
			} else if err := VerifyPythonDependencyProfileStaticContent(profileRoot, manifest.ValidationConsumer, manifest.Identity); err != nil {
				result.Status, result.Reason = "conflict", "PYTHON_PROFILE_STATIC_CONTENT_MISMATCH"
			} else if !checkSyncProfileInterpreter(profileRoot, pythonPath, pythonReady) {
				result.Status, result.Reason = "unavailable", "PYTHON_PROFILE_PROMOTED_INTERPRETER_UNAVAILABLE"
			} else if !uvReady {
				result.Status, result.Reason = "unavailable", "PYTHON_PROFILE_VERIFICATION_TOOL_UNAVAILABLE"
			} else if _, err := m.verifyExistingPythonDependencyProfileForCheckSync(ctx, profileRoot, cacheRoot, uvStatus.ExecutablePath, manifest); errors.Is(err, errPythonProfileActivationCheckRequired) {
				result.Reason = "PYTHON_PROFILE_ACTIVATION_VERIFICATION_REQUIRED"
			} else if err != nil {
				result.Status, result.Reason = "conflict", "PYTHON_PROFILE_FULL_VERIFICATION_FAILED"
			} else {
				result.Status = "unavailable"
				result.Reason = "PYTHON_PROFILE_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED"
				result.PythonProfile = &manifest
			}
			results = append(results, result)
		}
	}

	if info, err := os.Lstat(cacheRoot); err == nil {
		status := "unknown"
		reason := "PYTHON_PACKAGE_CACHE_PRESERVED_UNCLAIMED"
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			status = "conflict"
			reason = "PYTHON_PACKAGE_CACHE_INVALID"
		}
		results = append(results, ManagedEnvironmentCheckResult{Kind: "python_package_cache", Locator: filepath.ToSlash(cacheScope), Status: status, Reason: reason})
	}
	for _, dependencyID := range []string{NVIDIACUDAUserSpaceRuntimeDependencyID, NVIDIACUDA13UserSpaceRuntimeDependencyID} {
		if ctx.Err() != nil {
			return append(results, ManagedEnvironmentCheckResult{Kind: "accelerator_dependency", Reference: dependencyID, Status: "failed", Reason: "RUN_INTERRUPTED"})
		}
		status := resolveAcceleratorAt(filepath.Join(deps, "accelerator-dependencies"), dependencyID, "")
		spec, _ := sharedAcceleratorDependencySpecForID(dependencyID)
		root := filepath.Join(deps, "accelerator-dependencies", spec.ManagedSource.InstallDirName)
		if _, err := os.Lstat(root); os.IsNotExist(err) {
			continue
		}
		result := ManagedEnvironmentCheckResult{
			Kind: "accelerator_dependency", Reference: dependencyID + "/" + status.Version,
			Locator: filepath.ToSlash(filepath.Join(depsScope, "accelerator-dependencies", spec.ManagedSource.InstallDirName)),
			Status:  "unavailable", Reason: "ACCELERATOR_DEPENDENCY_OWNER_MATERIAL_UNAVAILABLE",
		}
		if status.State == SharedAcceleratorDependencyReadyManaged && sameManagedPath(status.CanonicalRoot, root) {
			result.Reason = "ACCELERATOR_DEPENDENCY_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED"
		}
		results = append(results, result)
	}
	results = append(results, checkSyncFixedDependencies(ctx, dataRoot, baseScope, depsScope, !materialOnly)...)
	results = append(results, unclaimedManagedRootEntries(base, filepath.ToSlash(baseScope), claimedEnvironmentEntries)...)
	results = append(results, unclaimedManagedRootEntries(filepath.Join(deps, "accelerator-dependencies"), filepath.ToSlash(filepath.Join(depsScope, "accelerator-dependencies")), map[string]struct{}{
		nvidiaCUDAUserSpaceRuntimeManagedSource.InstallDirName: {}, nvidiaCUDA13UserSpaceRuntimeManagedSource.InstallDirName: {},
	})...)
	results = append(results, unclaimedManagedRootEntries(deps, filepath.ToSlash(depsScope), map[string]struct{}{
		"release-archives":         {},
		"uv":                       {},
		"python-package-cache":     {},
		"accelerator-dependencies": {},
		"media-codec":              {},
	})...)
	sort.Slice(results, func(i, j int) bool {
		return results[i].Kind+"|"+results[i].Reference+"|"+results[i].Locator < results[j].Kind+"|"+results[j].Reference+"|"+results[j].Locator
	})
	return results
}

func (m *Manager) checkSyncEngineRelease(entry *RegistryEntry) (retired bool, err error) {
	switch entry.Engine {
	case EngineLlama:
		retired = entry.Version != defaultLlamaVersion
		var name string
		if retired {
			name, err = llamaAssetName(entry.Version)
		} else {
			name, err = preferredLlamaAssetNameForCurrentHost(entry.Version)
		}
		if err != nil {
			return retired, err
		}
		return retired, verifyLlamaRegistryEntryForCurrentHost(entry, name)
	case EngineAudioCPP:
		if entry.Version == AudioCppPackageVersion {
			_, err := m.audioCppStatusFromRegistryEntry(entry)
			return false, err
		}
		identity, err := AudioCppPackageForPlatform(entry.Platform)
		if err != nil {
			return true, err
		}
		archiveHash, err := hex.DecodeString(entry.SHA256)
		if err != nil || len(archiveHash) != sha256.Size || !filepath.IsLocal(entry.AssetName) || filepath.Base(entry.AssetName) != entry.AssetName || entry.AcceleratorPlane == "" {
			return true, errors.New("incomplete retired audio.cpp release identity")
		}
		// Retired archives may predate today's file list and naming scheme.
		// Verify the recorded release's own files without admitting it to run.
		if entry.AudioCppFileSHA256[identity.ExecutableName] == "" {
			return true, errors.New("missing retired audio.cpp executable digest")
		}
		identity.AdmittedFiles = nil
		for name := range entry.AudioCppFileSHA256 {
			if !filepath.IsLocal(name) || name == "." || filepath.Base(name) != name || strings.ContainsAny(name, `\/:`) {
				return true, errors.New("invalid retired audio.cpp file locator")
			}
			identity.AdmittedFiles = append(identity.AdmittedFiles, name)
		}
		sort.Strings(identity.AdmittedFiles)
		_, err = verifyAudioCppRecordedFiles(entry, identity)
		return true, err
	case EngineONNXRuntime:
		if _, bundled := BundledInferencePaths(EngineONNXRuntime); bundled {
			_, err := InspectBundledInferencePackage(EngineONNXRuntime)
			return entry.Version != ONNXRuntimePackageVersion, err
		}
		if entry.Version == ONNXRuntimePackageVersion {
			_, err := m.onnxRuntimeStatusFromRegistryEntry(entry)
			return false, err
		}
		identity, err := ONNXRuntimePackageForPlatform(entry.Platform)
		if err != nil {
			return true, err
		}
		archiveHash, err := hex.DecodeString(entry.SHA256)
		if err != nil || len(archiveHash) != sha256.Size || !filepath.IsLocal(entry.AssetName) || filepath.Base(entry.AssetName) != entry.AssetName || entry.AcceleratorPlane == "" {
			return true, errors.New("incomplete retired ONNX Runtime release identity")
		}
		if entry.PackageFileSHA256[identity.LibraryName] == "" {
			return true, errors.New("missing retired ONNX Runtime library digest")
		}
		identity.AdmittedFiles = nil
		identity.ExpectedFileSHA256 = nil
		for name := range entry.PackageFileSHA256 {
			if !filepath.IsLocal(name) || name == "." || filepath.Base(name) != name || strings.ContainsAny(name, `\/:`) {
				return true, errors.New("invalid retired ONNX Runtime file locator")
			}
			identity.AdmittedFiles = append(identity.AdmittedFiles, name)
		}
		sort.Strings(identity.AdmittedFiles)
		_, err = verifyONNXRuntimeRecordedFiles(entry, identity)
		return true, err
	case EngineMLX:
		_, err := InspectBundledInferencePackage(EngineMLX)
		return entry.Version != MLXPackageVersion, err
	case EngineSherpaONNX:
		return m.checkSyncSherpaONNXRelease(entry)
	default:
		return false, os.ErrNotExist
	}
}

func checkSyncProfileInterpreter(profileRoot, verifiedPython string, pythonReady bool) bool {
	path := managedPythonPath(profileRoot)
	entry, err := os.Lstat(path)
	if err != nil {
		return false
	}
	if entry.Mode()&os.ModeSymlink == 0 {
		return entry.Mode().IsRegular()
	}
	if !pythonReady {
		return false
	}
	profile, err := os.Stat(path)
	if err != nil || !profile.Mode().IsRegular() {
		return false
	}
	managed, err := os.Stat(verifiedPython)
	return err == nil && os.SameFile(profile, managed)
}

func (m *Manager) verifyExistingPythonDependencyProfileForCheckSync(ctx context.Context, profileRoot, cacheRoot, uvPath string, manifest PythonDependencyProfileManifest) (PythonDependencyProfileStatus, error) {
	// Discovery by the fixed service requires its own verification of this
	// generation for both copied interpreters and venv links.
	if m.fixedService && (m.privateHandle == nil || !managedPathWithin(m.baseDir, profileRoot)) {
		return PythonDependencyProfileStatus{}, errPythonProfileActivationCheckRequired
	}
	generationDigest, err := m.pythonDependencyProfileGenerationDigest(profileRoot, manifest.ValidationConsumer, manifest.Identity)
	if err != nil {
		return PythonDependencyProfileStatus{}, err
	}
	if cached, ok := m.cachedPythonDependencyProfileVerification(manifest.Identity.ProfileDigest, profileRoot, generationDigest); ok {
		if cached.Failure != nil {
			return PythonDependencyProfileStatus{}, clonePythonDependencyProfileVerificationError(cached.Failure)
		}
		status := clonePythonDependencyProfileStatus(cached.Status)
		status.Reused = true
		return status, nil
	}
	status, err := verifyPythonDependencyProfile(ctx, runCommandOutput, profileRoot, cacheRoot, uvPath, manifest.ValidationConsumer, manifest.Identity, true)
	if err != nil {
		failure := newPythonDependencyProfileVerificationError(manifest.Identity, profileRoot, err)
		m.cachePythonDependencyProfileVerification(manifest.Identity.ProfileDigest, pythonDependencyProfileVerificationCacheEntry{
			ProfileRoot: profileRoot, GenerationDigest: generationDigest, Failure: failure,
		})
		return PythonDependencyProfileStatus{}, failure
	}
	m.cachePythonDependencyProfileVerification(manifest.Identity.ProfileDigest, pythonDependencyProfileVerificationCacheEntry{
		ProfileRoot: profileRoot, GenerationDigest: generationDigest, Status: status,
	})
	return status, nil
}

func (m *Manager) rebuildPythonDependencyProfileFromLocal(ctx context.Context, manifest PythonDependencyProfileManifest) (PythonDependencyProfileStatus, bool) {
	if m.fixedService {
		return PythonDependencyProfileStatus{}, false
	}
	spec, ok := managedUVArchiveSpecForCurrentHost()
	if !ok {
		return PythonDependencyProfileStatus{}, false
	}
	uvRoot := filepath.Join(m.depsDir, "uv")
	uvStatus, ok := verifiedManagedUVToolStatus(uvRoot, spec)
	if !ok {
		return PythonDependencyProfileStatus{}, false
	}
	pythonRoot := engineVersionDir(m.baseDir, EngineKind("python"), ManagedPythonVersion)
	pythonPath, found, err := discoverManagedPythonRuntime(pythonRoot, ManagedPythonVersion)
	if err != nil || !found || !verifyManagedPythonRuntimeManifest(pythonRoot, pythonPath) {
		return PythonDependencyProfileStatus{}, false
	}
	cacheInfo, err := os.Lstat(filepath.Join(m.depsDir, "python-package-cache"))
	if err != nil || !cacheInfo.IsDir() || cacheInfo.Mode()&os.ModeSymlink != 0 {
		return PythonDependencyProfileStatus{}, false
	}
	offlineRunner := func(ctx context.Context, dir string, env map[string]string, bin string, args ...string) (string, error) {
		if len(args) > 0 && args[0] == "sync" {
			hasOffline := false
			for _, arg := range args {
				hasOffline = hasOffline || arg == "--offline"
			}
			if !hasOffline {
				args = append(args, "--offline")
			}
		}
		return runCommandOutput(ctx, dir, env, bin, args...)
	}
	status, err := m.ensurePythonDependencyProfile(
		ctx,
		uvStatus.ExecutablePath,
		pythonPath,
		manifest.ValidationConsumer,
		currentGOOS()+"/"+currentGOARCH(),
		manifest.Identity.AcceleratorPlane,
		offlineRunner,
	)
	return status, err == nil
}

func unclaimedManagedRootEntries(root string, prefix string, known map[string]struct{}) []ManagedEnvironmentCheckResult {
	entries, err := os.ReadDir(root)
	if err != nil {
		return []ManagedEnvironmentCheckResult{}
	}
	results := make([]ManagedEnvironmentCheckResult, 0)
	for _, entry := range entries {
		if _, ok := known[entry.Name()]; ok {
			continue
		}
		results = append(results, ManagedEnvironmentCheckResult{
			Kind: prefix, Locator: filepath.ToSlash(filepath.Join(prefix, entry.Name())),
			Status: "unknown", Reason: "OWNER_MATERIAL_UNRECOGNIZED",
		})
	}
	return results
}
