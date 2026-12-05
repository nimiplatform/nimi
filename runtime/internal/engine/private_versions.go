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

// reclaimLegacyPrivateEngines removes pre-upgrade duplicate engine, dependency,
// and uv-cache directories from <dataRoot>/core once all supervised engines
// have stopped and no active selection or process needs them. It never follows
// symlinks and never touches core DB/state/job files.
// @nimi-authority: rule.nimi.runtime.local-compute.r037
func (m *Manager) reclaimLegacyPrivateEngines() error {
	if m == nil || !m.fixedService || strings.TrimSpace(m.privateState) == "" {
		return nil
	}
	root, err := os.OpenRoot(m.privateState)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	var errs []error
	for _, name := range legacyPrivateEngineDirs {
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
