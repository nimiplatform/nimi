// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package engine

import (
	"archive/zip"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Rejected entries that must never be materialized into the managed ORT native
// package directory (matching the pure native C API supply boundary).
var ortPackageRejectedEntries = []string{
	"onnxruntime_pybind11_state.pyd",
	"onnxruntime_pybind11_state.so",
	"onnxruntime_providers_shared.dll",
	"onnxruntime",
}

func (m *Manager) ensureONNXRuntimeBinaryDependency(ctx context.Context, cfg EngineConfig) (EngineBinaryDependencyStatus, error) {
	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = ONNXRuntimePackageVersion
	}
	if cfg.Version != ONNXRuntimePackageVersion {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("unsupported ONNX Runtime package version %q", cfg.Version)
	}
	identity, err := ONNXRuntimePackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	if m.registry.PendingRebase(EngineONNXRuntime, cfg.Version) {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("%w: engine=%s version=%s", ErrEngineRegistryReconciliationRequired, EngineONNXRuntime, cfg.Version)
	}
	if reason := m.registry.ConflictReason(EngineONNXRuntime, cfg.Version); reason != "" {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("%w: engine=%s version=%s reason=%s", ErrEngineRegistryReconciliationRequired, EngineONNXRuntime, cfg.Version, reason)
	}
	if entry := m.registry.Get(EngineONNXRuntime, cfg.Version); entry != nil {
		if status, err := m.onnxRuntimeStatusFromRegistryEntry(entry); err == nil {
			return status, nil
		}
	}

	targetDir := engineVersionDir(m.baseDir, EngineONNXRuntime, cfg.Version)
	tmpDir, err := os.MkdirTemp(m.baseDir, ".onnxruntime-package-*")
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("create ONNX Runtime package staging: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	archivePath := filepath.Join(tmpDir, identity.AssetName)
	archiveHash, err := acquireReleaseArchive(m.archiveContext(ctx), identity.ArchiveURL, identity.ArchiveSHA256, archivePath, downloadProgressFromContext(ctx))
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("download ONNX Runtime package: %w", err)
	}
	archiveInfo, err := os.Stat(archivePath)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("stat ONNX Runtime package archive: %w", err)
	}
	if archiveInfo.Size() != identity.ArchiveBytes {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("ONNX Runtime package archive size mismatch: expected=%d actual=%d", identity.ArchiveBytes, archiveInfo.Size())
	}
	if !strings.EqualFold(archiveHash, identity.ArchiveSHA256) {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("%w: expected=%s actual=%s", ErrEngineBinaryHashMismatch, identity.ArchiveSHA256, archiveHash)
	}

	admittedDir := filepath.Join(tmpDir, "admitted")
	if err := os.MkdirAll(admittedDir, 0o755); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("create ONNX Runtime admitted root: %w", err)
	}
	if err := extractONNXRuntimeWheelFiles(archivePath, admittedDir, identity); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("extract admitted ONNX Runtime files: %w", err)
	}
	if err := verifyONNXRuntimeDirectoryFiles(admittedDir, identity, nil); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("verify staged ONNX Runtime package: %w", err)
	}
	if err := installManagedBinaryPayload(targetDir, admittedDir); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("promote ONNX Runtime package: %w", err)
	}

	libraryPath := filepath.Join(targetDir, identity.LibraryName)
	librarySHA256, err := sha256File(libraryPath)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("hash promoted ONNX Runtime library: %w", err)
	}
	fileDigests, err := ortPackageFilesSHA256(targetDir, identity.AdmittedFiles)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("hash promoted ONNX Runtime files: %w", err)
	}
	if err := m.registry.Put(&RegistryEntry{
		Engine:            EngineONNXRuntime,
		Version:           cfg.Version,
		BinaryPath:        libraryPath,
		SHA256:            identity.ArchiveSHA256,
		BinarySHA256:      librarySHA256,
		PackageFileSHA256: fileDigests,
		Platform:          identity.Platform,
		AssetName:         identity.AssetName,
		AcceleratorPlane:  identity.AcceleratorPlane,
		InstalledAt:       time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("persist ONNX Runtime registry entry: %w", err)
	}
	entry := m.registry.Get(EngineONNXRuntime, cfg.Version)
	return m.onnxRuntimeStatusFromRegistryEntry(entry)
}

// extractONNXRuntimeWheelFiles extracts ONLY the admitted native library and
// license/notice files from the pinned wheel, skipping pybind11_state and all
// Python modules.
func extractONNXRuntimeWheelFiles(archivePath string, destination string, identity ONNXRuntimePackageIdentity) error {
	reader, err := zip.OpenReader(archivePath)
	if err != nil {
		return fmt.Errorf("open ONNX Runtime wheel: %w", err)
	}
	defer func() { _ = reader.Close() }()

	seen := make(map[string]bool, len(identity.WheelEntries))
	for _, file := range reader.File {
		entryName := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(file.Name)), "./")
		targetName, admitted := identity.WheelEntries[entryName]
		if !admitted {
			continue
		}
		if seen[targetName] || file.FileInfo().IsDir() || file.Mode()&os.ModeSymlink != 0 ||
			filepath.Base(targetName) != targetName || strings.ContainsAny(targetName, `/\:`) {
			return fmt.Errorf("ONNX Runtime wheel artifact %s is duplicated, irregular, or unsafe", targetName)
		}
		if file.UncompressedSize64 == 0 || file.UncompressedSize64 > 256<<20 {
			return fmt.Errorf("ONNX Runtime wheel artifact %s size %d is outside bounds", targetName, file.UncompressedSize64)
		}
		source, err := file.Open()
		if err != nil {
			return fmt.Errorf("open ONNX Runtime wheel artifact %s: %w", targetName, err)
		}
		mode := os.FileMode(0o644)
		if targetName == identity.LibraryName {
			mode = 0o755
		}
		target, err := os.OpenFile(filepath.Join(destination, targetName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
		if err != nil {
			_ = source.Close()
			return fmt.Errorf("create ONNX Runtime artifact %s: %w", targetName, err)
		}
		_, copyErr := io.Copy(target, io.LimitReader(source, int64(file.UncompressedSize64)+1))
		closeTargetErr := target.Close()
		closeSourceErr := source.Close()
		if copyErr != nil || closeTargetErr != nil || closeSourceErr != nil {
			return fmt.Errorf("copy ONNX Runtime artifact %s", targetName)
		}
		seen[targetName] = true
	}
	for _, name := range identity.AdmittedFiles {
		if !seen[name] {
			return fmt.Errorf("ONNX Runtime wheel artifact %s is missing", name)
		}
	}
	return nil
}

func (m *Manager) requireONNXRuntimeBinaryDependency(cfg EngineConfig) (EngineConfig, error) {
	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = ONNXRuntimePackageVersion
	}
	if m.registry == nil {
		return cfg, fmt.Errorf("%w: onnxruntime package registry unavailable", ErrEngineBinaryDependencyNotReady)
	}
	if m.registry.PendingRebase(EngineONNXRuntime, cfg.Version) {
		return cfg, fmt.Errorf("%w: state=reconciliation_required; dependency_family=native-engine-package.onnxruntime; dependency_id=%s", ErrEngineRegistryReconciliationRequired, ONNXRuntimeDependencyID)
	}
	if reason := m.registry.ConflictReason(EngineONNXRuntime, cfg.Version); reason != "" {
		return cfg, fmt.Errorf("%w: state=conflict; dependency_family=native-engine-package.onnxruntime; dependency_id=%s; reason=%s", ErrEngineRegistryReconciliationRequired, ONNXRuntimeDependencyID, reason)
	}
	entry := m.registry.Get(EngineONNXRuntime, cfg.Version)
	if entry == nil {
		return cfg, fmt.Errorf("%w: state=needs_confirmation; dependency_family=native-engine-package.onnxruntime; dependency_id=%s", ErrEngineBinaryDependencyNotReady, ONNXRuntimeDependencyID)
	}
	if _, err := m.onnxRuntimeStatusFromRegistryEntry(entry); err != nil {
		return cfg, fmt.Errorf("%w: state=repair_required; dependency_family=native-engine-package.onnxruntime; dependency_id=%s; %v", ErrEngineBinaryDependencyNotReady, ONNXRuntimeDependencyID, err)
	}
	cfg.BinaryPath = strings.TrimSpace(entry.BinaryPath)
	return cfg, nil
}

func (m *Manager) onnxRuntimeStatusFromRegistryEntry(entry *RegistryEntry) (EngineBinaryDependencyStatus, error) {
	if entry == nil || entry.Engine != EngineONNXRuntime || strings.TrimSpace(entry.Version) != ONNXRuntimePackageVersion {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("ONNX Runtime package registry entry is missing")
	}
	identity, err := ONNXRuntimePackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil || entry.Platform != identity.Platform {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("ONNX Runtime package platform does not match the current host")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.SHA256), identity.ArchiveSHA256) ||
		strings.TrimSpace(entry.AssetName) != identity.AssetName ||
		strings.TrimSpace(entry.AcceleratorPlane) != identity.AcceleratorPlane {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("ONNX Runtime package source identity mismatch")
	}
	size, err := verifyONNXRuntimeRecordedFiles(entry, identity)
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	return EngineBinaryDependencyStatus{
		Engine:           string(EngineONNXRuntime),
		Version:          ONNXRuntimePackageVersion,
		BinaryPath:       strings.TrimSpace(entry.BinaryPath),
		BinarySizeBytes:  size,
		SHA256:           identity.ArchiveSHA256,
		Platform:         identity.Platform,
		AssetName:        identity.AssetName,
		AcceleratorPlane: identity.AcceleratorPlane,
		Detail:           "ONNX Runtime v" + ONNXRuntimePackageVersion + " official " + identity.Platform + " CPU native library verified and promoted",
	}, nil
}

func verifyONNXRuntimeRecordedFiles(entry *RegistryEntry, identity ONNXRuntimePackageIdentity) (int64, error) {
	libraryPath := strings.TrimSpace(entry.BinaryPath)
	if libraryPath == "" || filepath.Base(libraryPath) != identity.LibraryName {
		return 0, fmt.Errorf("ONNX Runtime library path is missing or invalid")
	}
	root := filepath.Dir(libraryPath)
	if len(entry.PackageFileSHA256) != len(identity.AdmittedFiles) {
		return 0, fmt.Errorf("ONNX Runtime package file evidence is incomplete")
	}
	if err := verifyONNXRuntimeDirectoryFiles(root, identity, entry.PackageFileSHA256); err != nil {
		return 0, err
	}
	info, err := os.Lstat(libraryPath)
	if err != nil {
		return 0, fmt.Errorf("stat ONNX Runtime library: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return 0, fmt.Errorf("ONNX Runtime library must be a regular non-symlink file")
	}
	libraryDigest, err := sha256File(libraryPath)
	if err != nil || strings.TrimSpace(entry.BinarySHA256) == "" || !strings.EqualFold(libraryDigest, strings.TrimSpace(entry.BinarySHA256)) {
		return 0, fmt.Errorf("ONNX Runtime library SHA-256 evidence mismatch")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.PackageFileSHA256[identity.LibraryName]), strings.TrimSpace(entry.BinarySHA256)) {
		return 0, fmt.Errorf("ONNX Runtime library evidence is inconsistent")
	}
	return info.Size(), nil
}

// VerifyONNXRuntimePackageDir validates an installed ONNX Runtime package
// directory on the given host tuple and returns the verified native library path.
func VerifyONNXRuntimePackageDir(root string, platform string) (string, ONNXRuntimePackageIdentity, error) {
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		return "", ONNXRuntimePackageIdentity{}, err
	}
	cleaned := filepath.Clean(strings.TrimSpace(root))
	if !filepath.IsAbs(cleaned) {
		return "", ONNXRuntimePackageIdentity{}, fmt.Errorf("ONNX Runtime package root must be absolute")
	}
	if err := verifyONNXRuntimeDirectoryFiles(cleaned, identity, nil); err != nil {
		return "", ONNXRuntimePackageIdentity{}, err
	}
	return filepath.Join(cleaned, identity.LibraryName), identity, nil
}

func verifyONNXRuntimeDirectoryFiles(root string, identity ONNXRuntimePackageIdentity, recorded map[string]string) error {
	for _, name := range identity.AdmittedFiles {
		artifactPath := filepath.Join(root, name)
		info, err := os.Lstat(artifactPath)
		if err != nil {
			return fmt.Errorf("ONNX Runtime package artifact %s is missing: %w", name, err)
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("ONNX Runtime package artifact %s must be a regular non-symlink file", name)
		}
		digest, err := sha256File(artifactPath)
		if err != nil {
			return fmt.Errorf("hash ONNX Runtime package artifact %s: %w", name, err)
		}
		if pinned := strings.TrimSpace(identity.ExpectedFileSHA256[name]); pinned != "" && !strings.EqualFold(digest, pinned) {
			return fmt.Errorf("ONNX Runtime package artifact %s SHA-256 mismatch", name)
		}
		if recorded != nil {
			expectedDigest := strings.TrimSpace(recorded[name])
			if expectedDigest == "" || !strings.EqualFold(digest, expectedDigest) {
				return fmt.Errorf("ONNX Runtime package artifact %s SHA-256 evidence mismatch", name)
			}
		}
	}
	for _, rejected := range ortPackageRejectedEntries {
		if _, err := os.Stat(filepath.Join(root, rejected)); err == nil {
			return fmt.Errorf("ONNX Runtime package contains rejected entry %s", rejected)
		} else if !os.IsNotExist(err) {
			return fmt.Errorf("verify rejected ONNX Runtime entry %s: %w", rejected, err)
		}
	}
	return nil
}

func ortPackageFilesSHA256(root string, files []string) (map[string]string, error) {
	result := make(map[string]string, len(files))
	for _, name := range files {
		digest, err := sha256File(filepath.Join(root, name))
		if err != nil {
			return nil, fmt.Errorf("hash ONNX Runtime file %s: %w", name, err)
		}
		result[name] = digest
	}
	return result, nil
}
