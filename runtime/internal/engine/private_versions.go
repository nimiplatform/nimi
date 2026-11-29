package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// A preexisting expanded llama bundle has independent release pins for the
// loader inputs. Adopt it once even if its original archive was not retained.
// @nimi-authority: rule.nimi.runtime.local-compute.r037
func (m *Manager) adoptSharedLlama(ctx context.Context, version string, asset managedBinaryReleaseAsset) (string, error) {
	source, err := os.OpenRoot(filepath.Join(m.sharedBaseDir, string(EngineLlama), version))
	if err != nil {
		return "", err
	}
	defer func() { _ = source.Close() }()
	parent := filepath.Join(m.baseDir, string(EngineLlama))
	if err = os.MkdirAll(parent, 0700); err != nil {
		return "", err
	}
	staged, err := os.MkdirTemp(parent, ".prepare-")
	if err != nil {
		return "", err
	}
	defer func() { _ = os.RemoveAll(staged) }()
	entries, err := fs.ReadDir(source.FS(), ".")
	if err != nil {
		return "", err
	}
	bundle := sha256.New()
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		name := entry.Name()
		if !llamaLoaderFile(name) {
			continue
		}
		dest := filepath.Join(staged, name)
		var record string
		if entry.Type()&os.ModeSymlink != 0 {
			link, err := source.Readlink(name)
			if err != nil || filepath.Base(link) != link || !llamaLoaderFile(link) {
				return "", fmt.Errorf("invalid llama library link %s", name)
			}
			if err = os.Symlink(link, dest); err != nil {
				return "", err
			}
			record = "l:" + link
		} else {
			if !entry.Type().IsRegular() {
				return "", ErrEngineBinaryHashMismatch
			}
			input, err := source.Open(name)
			if err != nil {
				return "", err
			}
			output, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
			if err != nil {
				return "", errors.Join(err, input.Close())
			}
			sum := sha256.New()
			_, copyErr := io.Copy(io.MultiWriter(output, sum), input)
			if err = errors.Join(copyErr, output.Close(), input.Close()); err != nil {
				return "", err
			}
			record = "f:" + hex.EncodeToString(sum.Sum(nil))
		}
		_, _ = fmt.Fprintf(bundle, "%s\x00%s\x00", name, record)
	}
	if hex.EncodeToString(bundle.Sum(nil)) != asset.ExecutionSHA256 {
		return "", ErrEngineBinaryHashMismatch
	}
	dir := filepath.Join(parent, version)
	if err = promoteManagedBinaryDirectory(dir, staged); err != nil {
		return "", err
	}
	return filepath.Join(dir, llamaBinaryName()), nil
}

func llamaLoaderFile(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".dll", ".dylib", ".metal", ".metallib":
		return true
	}
	return name == llamaBinaryName()
}

// Shutdown drains engine users before withdrawing a superseded, owner-recorded
// private version. Keep the receipt until deletion succeeds so a lock is retryable.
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
			return fmt.Errorf("invalid private engine retirement record %s/%s", entry.Engine, entry.Version)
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
// selected non-default variant. Remove an old private payload only when an
// installed replacement exists for that backend.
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
