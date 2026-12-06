package engine

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// legacyPrivateEngineDirs lists the pre-D5 duplicate directories formerly
// materialized inside <dataRoot>/core by fixed-service Runtime.
var legacyPrivateEngineDirs = []string{
	"engines",
	"engine-dependencies",
	"uv-cache",
}

// adoptLegacyPrivateEngines performs a single-track one-time migration of
// pre-D5 fixed-service installations from <dataRoot>/core/{engines,engine-dependencies,uv-cache}
// into the shared <dataRoot>/environments and <dataRoot>/dependencies roots.
// Existing entries already present in the shared roots are preserved untouched.
// It returns a set of legacy directory names that still have unmigrated or
// failed items so shutdown reclamation never deletes an unmigrated engine.
// @nimi-authority: rule.nimi.runtime.local-compute.r037
func (m *Manager) adoptLegacyPrivateEngines() (map[string]bool, error) {
	incomplete := make(map[string]bool)
	if m == nil || !m.fixedService || strings.TrimSpace(m.privateState) == "" {
		return incomplete, nil
	}
	var errs []error

	// 1. Adopt legacy <dataRoot>/core/engines registered native engines + relocatable families.
	legacyEnginesDir := filepath.Join(m.privateState, "engines")
	if info, err := os.Lstat(legacyEnginesDir); err == nil && info.IsDir() && info.Mode()&(os.ModeSymlink|os.ModeIrregular) == 0 {
		if err := m.adoptLegacyRegisteredEngines(legacyEnginesDir); err != nil {
			incomplete["engines"] = true
			errs = append(errs, err)
		}
		for _, family := range []string{"managed-image-backends", "python"} {
			if err := adoptLegacyChildDirectories(filepath.Join(legacyEnginesDir, family), filepath.Join(m.baseDir, family)); err != nil {
				incomplete["engines"] = true
				errs = append(errs, err)
			}
		}
	} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
		incomplete["engines"] = true
		errs = append(errs, err)
	}

	// 2. Adopt legacy <dataRoot>/core/engine-dependencies relocatable families.
	legacyDepsDir := filepath.Join(m.privateState, "engine-dependencies")
	if info, err := os.Lstat(legacyDepsDir); err == nil && info.IsDir() && info.Mode()&(os.ModeSymlink|os.ModeIrregular) == 0 {
		if err := adoptLegacyUVDirectory(filepath.Join(legacyDepsDir, "uv"), filepath.Join(m.depsDir, "uv")); err != nil {
			incomplete["engine-dependencies"] = true
			errs = append(errs, err)
		}
		for _, family := range []string{"media-codec", "accelerator-dependencies"} {
			if err := adoptLegacyChildDirectories(filepath.Join(legacyDepsDir, family), filepath.Join(m.depsDir, family)); err != nil {
				incomplete["engine-dependencies"] = true
				errs = append(errs, err)
			}
		}
	} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
		incomplete["engine-dependencies"] = true
		errs = append(errs, err)
	}

	// 3. Adopt legacy <dataRoot>/core/uv-cache if shared python-package-cache does not exist yet.
	legacyUVCacheDir := filepath.Join(m.privateState, "uv-cache")
	if info, err := os.Lstat(legacyUVCacheDir); err == nil && info.IsDir() && info.Mode()&(os.ModeSymlink|os.ModeIrregular) == 0 {
		sharedCacheDir := filepath.Join(m.depsDir, "python-package-cache")
		if _, dstErr := os.Lstat(sharedCacheDir); errors.Is(dstErr, fs.ErrNotExist) {
			if err := publishLegacyDirectoryToShared(legacyUVCacheDir, sharedCacheDir); err != nil {
				incomplete["uv-cache"] = true
				errs = append(errs, err)
			}
		} else if dstErr != nil {
			incomplete["uv-cache"] = true
			errs = append(errs, dstErr)
		}
	} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
		incomplete["uv-cache"] = true
		errs = append(errs, err)
	}

	return incomplete, errors.Join(errs...)
}

func (m *Manager) adoptLegacyRegisteredEngines(legacyEnginesDir string) error {
	if m == nil || m.registry == nil {
		return nil
	}
	legacyRegPath := filepath.Join(legacyEnginesDir, "registry.json")
	if _, err := os.Lstat(legacyRegPath); errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	legacyReg, err := openRegistry(legacyEnginesDir, legacyRegPath)
	if err != nil {
		return fmt.Errorf("open legacy private engine registry: %w", err)
	}
	var errs []error
	for _, entry := range legacyReg.List() {
		if entry == nil {
			continue
		}
		if existing := m.registry.Get(entry.Engine, entry.Version); existing != nil && verifyRegisteredEngineAtPath(existing, existing.BinaryPath) {
			continue
		}
		expectedDstBinary, known, err := registryBinaryPathForOwnerIdentity(m.baseDir, entry.Engine, entry.Version)
		if err != nil || !known {
			continue
		}
		dstVersionDir := filepath.Dir(expectedDstBinary)
		srcVersionDir := filepath.Join(legacyEnginesDir, string(entry.Engine), entry.Version)
		srcInfo, statErr := os.Lstat(srcVersionDir)
		if errors.Is(statErr, fs.ErrNotExist) {
			// Recover interrupted migrations where the legacy directory was
			// already moved into the shared root before m.registry.Put ran.
			dstInfo, dstErr := os.Lstat(dstVersionDir)
			if errors.Is(dstErr, fs.ErrNotExist) {
				continue
			}
			if dstErr != nil {
				errs = append(errs, dstErr)
				continue
			}
			if !dstInfo.IsDir() || dstInfo.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
				continue
			}
			migrated := cloneRegistryEntry(entry)
			if !verifyRegisteredEngineAtPath(migrated, expectedDstBinary) {
				continue
			}
			populateAdoptedLlamaExecutionSHA(migrated)
			if err := normalizeSharedTreePermissions(dstVersionDir); err != nil {
				errs = append(errs, fmt.Errorf("normalize adopted engine %s/%s: %w", entry.Engine, entry.Version, err))
				continue
			}
			migrated.BinaryPath = expectedDstBinary
			if err := m.registry.Put(migrated); err != nil {
				errs = append(errs, fmt.Errorf("register adopted engine %s/%s: %w", entry.Engine, entry.Version, err))
			}
			continue
		}
		if statErr != nil {
			errs = append(errs, statErr)
			continue
		}
		if !srcInfo.IsDir() || srcInfo.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
			continue
		}

		// Verify legacy binary/bundle completeness before adopting so a corrupt
		// partial legacy install is never registered as ready in shared roots.
		migrated := cloneRegistryEntry(entry)
		srcBinary := filepath.Join(srcVersionDir, filepath.Base(expectedDstBinary))
		if !verifyRegisteredEngineAtPath(migrated, srcBinary) {
			continue
		}
		populateAdoptedLlamaExecutionSHA(migrated)

		if _, dstErr := os.Lstat(dstVersionDir); errors.Is(dstErr, fs.ErrNotExist) {
			if err := publishLegacyDirectoryToShared(srcVersionDir, dstVersionDir); err != nil {
				errs = append(errs, fmt.Errorf("adopt legacy engine %s/%s: %w", entry.Engine, entry.Version, err))
				continue
			}
		} else if dstErr != nil {
			errs = append(errs, dstErr)
			continue
		} else if !verifyRegisteredEngineAtPath(migrated, expectedDstBinary) {
			if err := installManagedBinaryPayload(dstVersionDir, srcVersionDir); err != nil {
				errs = append(errs, fmt.Errorf("replace incomplete shared engine %s/%s: %w", entry.Engine, entry.Version, err))
				continue
			}
			if err := normalizeSharedTreePermissions(dstVersionDir); err != nil {
				errs = append(errs, fmt.Errorf("normalize replaced shared engine %s/%s: %w", entry.Engine, entry.Version, err))
				continue
			}
		}

		migrated.BinaryPath = expectedDstBinary
		if err := m.registry.Put(migrated); err != nil {
			errs = append(errs, fmt.Errorf("register adopted engine %s/%s: %w", entry.Engine, entry.Version, err))
		}
	}
	return errors.Join(errs...)
}

func populateAdoptedLlamaExecutionSHA(migrated *RegistryEntry) {
	if migrated == nil || migrated.Engine != EngineLlama {
		return
	}
	if asset, assetErr := llamaReleaseAssetByName(migrated.Version, migrated.AssetName); assetErr == nil &&
		strings.EqualFold(migrated.SHA256, asset.BinarySHA256) && asset.ExecutionSHA256 != "" {
		migrated.ExecutionSHA256 = asset.ExecutionSHA256
	}
}

func adoptLegacyUVDirectory(srcUVDir, dstUVDir string) error {
	srcInfo, err := os.Lstat(srcUVDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !srcInfo.IsDir() || srcInfo.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return nil
	}
	if spec, hasSpec := managedUVArchiveSpecForCurrentHost(); hasSpec {
		if _, ok := verifiedManagedUVToolStatus(dstUVDir, spec); ok {
			return nil
		}
		if _, ok := verifiedManagedUVToolStatus(srcUVDir, spec); !ok {
			return nil
		}
		if _, dstErr := os.Lstat(dstUVDir); errors.Is(dstErr, fs.ErrNotExist) {
			if err := publishLegacyDirectoryToShared(srcUVDir, dstUVDir); err != nil {
				return fmt.Errorf("adopt legacy uv tool: %w", err)
			}
			return nil
		} else if dstErr != nil {
			return dstErr
		}
		if err := installManagedBinaryPayload(dstUVDir, srcUVDir); err != nil {
			return fmt.Errorf("replace incomplete shared uv tool: %w", err)
		}
		if err := normalizeSharedTreePermissions(dstUVDir); err != nil {
			return fmt.Errorf("normalize replaced shared uv tool: %w", err)
		}
		return nil
	}
	if _, dstErr := os.Lstat(dstUVDir); dstErr == nil {
		return nil
	} else if !errors.Is(dstErr, fs.ErrNotExist) {
		return dstErr
	}
	if err := publishLegacyDirectoryToShared(srcUVDir, dstUVDir); err != nil {
		return fmt.Errorf("adopt legacy uv tool: %w", err)
	}
	return nil
}

func verifyRegisteredEngineAtPath(entry *RegistryEntry, binaryPath string) bool {
	if entry == nil || strings.TrimSpace(binaryPath) == "" {
		return false
	}
	candidate := cloneRegistryEntry(entry)
	candidate.BinaryPath = binaryPath
	switch entry.Engine {
	case EngineLlama:
		preferredAsset, err := preferredLlamaAssetNameForCurrentHost(entry.Version)
		if err != nil {
			return false
		}
		return verifyLlamaRegistryEntryWithCache(nil, candidate, preferredAsset) == nil
	case EngineAudioCPP:
		if len(entry.AudioCppFileSHA256) > 0 {
			identity, err := AudioCppPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
			if err != nil {
				return false
			}
			_, err = verifyAudioCppRecordedFiles(candidate, identity)
			return err == nil
		}
	case EngineONNXRuntime:
		if len(entry.PackageFileSHA256) > 0 {
			identity, err := ONNXRuntimePackageForPlatform(currentGOOS() + "/" + currentGOARCH())
			if err != nil {
				return false
			}
			_, err = verifyONNXRuntimeRecordedFiles(candidate, identity)
			return err == nil
		}
	case EngineSherpaONNX:
		if len(entry.SherpaFileSHA256) > 0 {
			identity, err := SherpaPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
			if err != nil {
				return false
			}
			_, _, err = verifySherpaONNXRecordedFiles(candidate, identity, true)
			return err == nil
		}
	}
	info, err := os.Lstat(binaryPath)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return false
	}
	digest := strings.TrimSpace(entry.BinarySHA256)
	if digest == "" {
		digest = strings.TrimSpace(entry.SHA256)
	}
	if digest != "" {
		actual, hashErr := sha256File(binaryPath)
		if hashErr != nil || !strings.EqualFold(actual, digest) {
			return false
		}
	}
	return true
}

func adoptLegacyChildDirectories(srcFamilyDir, dstFamilyDir string) error {
	srcInfo, err := os.Lstat(srcFamilyDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !srcInfo.IsDir() || srcInfo.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return nil
	}
	entries, err := os.ReadDir(srcFamilyDir)
	if err != nil {
		return err
	}
	var errs []error
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") || entry.Type()&os.ModeSymlink != 0 || !entry.IsDir() {
			continue
		}
		dstDir := filepath.Join(dstFamilyDir, name)
		if _, dstErr := os.Lstat(dstDir); dstErr == nil {
			continue
		} else if !errors.Is(dstErr, fs.ErrNotExist) {
			errs = append(errs, dstErr)
			continue
		}
		srcDir := filepath.Join(srcFamilyDir, name)
		if err := publishLegacyDirectoryToShared(srcDir, dstDir); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func publishLegacyDirectoryToShared(srcDir, dstDir string) error {
	parent := filepath.Dir(dstDir)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return err
	}
	if err := ensureSharedOwnedDirMode(parent); err != nil {
		return err
	}
	if currentGOOS() == "windows" {
		// Copy into a fresh staged dir under environments/dependencies on Windows
		// so inherited shared DACLs apply instead of preserving core's protected DACL.
		return installManagedBinaryPayload(dstDir, srcDir)
	}
	if err := os.Rename(srcDir, dstDir); err != nil {
		if installErr := installManagedBinaryPayload(dstDir, srcDir); installErr != nil {
			return fmt.Errorf("move legacy dir %s -> %s: %w (copy fallback: %v)", srcDir, dstDir, err, installErr)
		}
	}
	return normalizeSharedTreePermissions(dstDir)
}

// reclaimLegacyPrivateEngines removes pre-upgrade duplicate engine, dependency,
// and uv-cache directories from <dataRoot>/core once all supervised engines
// have stopped and every adoptable installation has been verified in shared
// roots. It never follows symlinks, never touches core DB/state/job files, and
// retains any legacy directory whose adoption has not completed cleanly.
// @nimi-authority: rule.nimi.runtime.local-compute.r037
func (m *Manager) reclaimLegacyPrivateEngines() error {
	if m == nil || !m.fixedService || strings.TrimSpace(m.privateState) == "" {
		return nil
	}
	incomplete, adoptErr := m.adoptLegacyPrivateEngines()
	root, err := os.OpenRoot(m.privateState)
	if errors.Is(err, fs.ErrNotExist) {
		return adoptErr
	}
	if err != nil {
		return errors.Join(adoptErr, err)
	}
	defer func() { _ = root.Close() }()
	var errs []error
	if adoptErr != nil {
		errs = append(errs, adoptErr)
	}
	for _, name := range legacyPrivateEngineDirs {
		if incomplete[name] {
			continue
		}
		trash := ".legacy-retired-" + name
		if err := removeLegacyPrivateTree(root, m.privateState, trash); err != nil {
			errs = append(errs, err)
		}
		info, err := root.Lstat(name)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
			continue
		}
		if err := root.Rename(name, trash); err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				errs = append(errs, err)
			}
			continue
		}
		if err := removeLegacyPrivateTree(root, m.privateState, trash); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func removeLegacyPrivateTree(root *os.Root, basePath, name string) error {
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return nil
	}
	if err := root.RemoveAll(name); err == nil {
		return nil
	} else if currentGOOS() != "windows" {
		return err
	}
	// On Windows, legacy Python profiles contain 0444 read-only manifests/inputs
	// that must be made writable before removal.
	return removePythonDependencyProfileTree(filepath.Join(basePath, name))
}

// Shutdown drains engine users before withdrawing a superseded, owner-recorded
// version. Keep the receipt until deletion succeeds so a lock is retryable.
func (m *Manager) retirePrivateNativeVersions() error {
	if !m.fixedService {
		return nil
	}
	for _, entry := range m.registry.List() {
		var version string
		switch entry.Engine {
		case EngineLlama:
			version = defaultLlamaVersion
		case EngineAudioCPP:
			version = AudioCppPackageVersion
		case EngineONNXRuntime:
			version = ONNXRuntimePackageVersion
		case EngineSherpaONNX:
			version = SherpaPackageVersion
		case EngineMLX:
			version = MLXPackageVersion
		default:
			continue
		}
		if entry.Version == version || m.registry.Get(entry.Engine, version) == nil {
			continue
		}
		expected, ok, err := registryBinaryPathForOwnerIdentity(m.baseDir, entry.Engine, entry.Version)
		if err != nil || !ok || !sameManagedPath(entry.BinaryPath, expected) {
			return fmt.Errorf("invalid engine retirement record %s/%s", entry.Engine, entry.Version)
		}
		parent := filepath.Dir(filepath.Dir(expected))
		family, err := os.OpenRoot(parent)
		if err != nil {
			return err
		}
		trash := ".retired-" + entry.Version
		err = family.Rename(entry.Version, trash)
		if errors.Is(err, fs.ErrNotExist) {
			err = nil
		}
		if err == nil {
			err = family.RemoveAll(trash)
		}
		if err = errors.Join(err, family.Close()); err != nil {
			return err
		}
		if err = m.registry.Remove(entry.Engine, entry.Version); err != nil {
			return err
		}
	}
	return errors.Join(m.retirePrivateImageVersions(), m.retirePrivateAccelerators())
}

// All currently admitted variants remain usable, including an explicitly
// selected non-default variant. Remove an old payload only when an installed
// replacement exists for that backend.
func (m *Manager) retirePrivateImageVersions() error {
	root, err := os.OpenRoot(m.managedImageBackendsPath)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	specs, err := managedImageBackendPackageSpecsFromAuthority()
	if err != nil {
		return err
	}
	admitted := make(map[string]bool)
	ready := make(map[string]bool)
	for _, spec := range specs {
		if !spec.Supported || spec.OS != currentGOOS() || spec.Arch != currentGOARCH() || spec.InstallDirName == "" {
			continue
		}
		admitted[spec.InstallDirName] = true
		receipt, err := readManagedImageBackendMetadata(filepath.Join(root.Name(), spec.InstallDirName, "metadata.json"))
		if err != nil {
			return err
		}
		if receipt != nil && receipt.Name == spec.InstallDirName && receipt.Alias == spec.BackendName && receipt.ArchiveSHA256 == spec.ArchiveSHA256 {
			_, _, err := discoverInstalledManagedImageBackendExecutablePath(root.Name(), spec.BackendName, spec)
			if err == nil {
				ready[spec.BackendName] = true
			}
		}
	}
	return retirePrivateTrees(root, func(name string) (bool, error) {
		if admitted[name] {
			return false, nil
		}
		record, err := readManagedImageBackendMetadata(filepath.Join(root.Name(), name, "metadata.json"))
		return record != nil && record.Name == name && ready[record.Alias], err
	})
}

func (m *Manager) retirePrivateAccelerators() error {
	root, err := os.OpenRoot(m.sharedAcceleratorDependenciesPath)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	return retirePrivateTrees(root, func(name string) (bool, error) {
		data, err := root.ReadFile(filepath.Join(name, ".nimi-accelerator-family"))
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		id := string(data)
		spec, known := sharedAcceleratorDependencySpecForID(id)
		if !known || name == spec.ManagedSource.InstallDirName {
			return false, nil
		}
		replacement := m.ResolveSharedAcceleratorDependency(id, "")
		return replacement.State == SharedAcceleratorDependencyReadyManaged || replacement.State == SharedAcceleratorDependencyReadySystem, nil
	})
}

func retirePrivateTrees(root *os.Root, obsolete func(string) (bool, error)) error {
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasPrefix(name, ".retired-") {
			ready, err := obsolete(name)
			if err != nil {
				return err
			}
			if !ready {
				continue
			}
			trash := ".retired-" + name
			if err := root.Rename(name, trash); err != nil {
				return err
			}
			name = trash
		}
		if err := root.RemoveAll(name); err != nil {
			return err
		}
	}
	return nil
}
