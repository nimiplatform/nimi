package engine

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Shutdown drains engine users before withdrawing a superseded, owner-recorded
// version. Keep the receipt until deletion succeeds so a lock is retryable.
// A non-blocking exclusive cross-slot lock on environments/.environments-active.lock
// guarantees stopping core never deletes an engine, image backend, or accelerator
// version while a concurrent dev/* slot is active.
func (m *Manager) retirePrivateNativeVersions() error {
	if !m.fixedService {
		return nil
	}
	hadShared := m.releaseSlotUseLock()
	if hadShared {
		defer m.reacquireSlotUseLockIfRunning()
	}
	if strings.TrimSpace(m.baseDir) != "" {
		unlock, acquired, err := tryAcquireEnvironmentSlotExclusiveLock(m.baseDir)
		if err != nil {
			return err
		}
		if !acquired {
			if m.logger != nil {
				m.logger.Info("skipping retired engine/backend/accelerator cleanup while another runtime slot is active")
			}
			return nil
		}
		defer unlock()
	}

	var errs []error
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
			errs = append(errs, fmt.Errorf("invalid engine retirement record %s/%s", entry.Engine, entry.Version))
			continue
		}
		parent := filepath.Dir(filepath.Dir(expected))
		family, err := os.OpenRoot(parent)
		if err != nil {
			errs = append(errs, err)
			continue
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
			errs = append(errs, err)
			continue
		}
		if err = m.registry.Remove(entry.Engine, entry.Version); err != nil {
			errs = append(errs, err)
			continue
		}
	}
	errs = append(errs, m.retirePrivateImageVersions(), m.retirePrivateAccelerators())
	return errors.Join(errs...)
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
	var errs []error
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasPrefix(name, ".retired-") {
			ready, err := obsolete(name)
			if err != nil {
				errs = append(errs, err)
				continue
			}
			if !ready {
				continue
			}
			trash := ".retired-" + name
			if err := root.Rename(name, trash); err != nil {
				errs = append(errs, err)
				continue
			}
			name = trash
		}
		if err := root.RemoveAll(name); err != nil {
			errs = append(errs, err)
			continue
		}
	}
	return errors.Join(errs...)
}
