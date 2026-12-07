// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package engine

import (
	"archive/zip"
	"context"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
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
	if (cfg.Version == "" || cfg.Version == ONNXRuntimePackageVersion) && ortworker.BundledORTLibraryPath() != "" {
		return InspectBundledInferencePackage(EngineONNXRuntime)
	}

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
	if reason := m.registry.ConflictReason(EngineONNXRuntime, cfg.Version); reason != "" {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("%w: engine=%s version=%s reason=%s", ErrEngineRegistryReconciliationRequired, EngineONNXRuntime, cfg.Version, reason)
	}
	if entry := m.registry.Get(EngineONNXRuntime, cfg.Version); entry != nil {
		if status, err := m.onnxRuntimeStatusFromRegistryEntryStrict(entry); err == nil {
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
	fileDigests := identity.ExpectedFileSHA256
	fileIdentities, fileProofs, err := onnxRuntimePackageIdentities(targetDir, identity, fileDigests)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("capture promoted ONNX Runtime file identities: %w", err)
	}
	if err := m.registry.Put(&RegistryEntry{
		Engine:                EngineONNXRuntime,
		Version:               cfg.Version,
		BinaryPath:            libraryPath,
		SHA256:                identity.ArchiveSHA256,
		BinarySHA256:          fileDigests[identity.LibraryName],
		PackageFileSHA256:     fileDigests,
		PackageFileIdentities: fileIdentities,
		Platform:              identity.Platform,
		AssetName:             identity.AssetName,
		AcceleratorPlane:      identity.AcceleratorPlane,
		InstalledAt:           time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("persist ONNX Runtime registry entry: %w", err)
	}
	m.fileProofCache().setAll(fileProofs)
	reclaimConsumedReleaseArchive(m.archiveContext(ctx), identity.ArchiveSHA256)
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
	if (cfg.Version == "" || cfg.Version == ONNXRuntimePackageVersion) && ortworker.BundledORTLibraryPath() != "" {
		status, err := InspectBundledInferencePackage(EngineONNXRuntime)
		cfg.BinaryPath = status.BinaryPath
		return cfg, err
	}

	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = ONNXRuntimePackageVersion
	}
	if m.registry == nil {
		return cfg, fmt.Errorf("%w: onnxruntime package registry unavailable", ErrEngineBinaryDependencyNotReady)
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
	return m.onnxRuntimeStatusFromRegistryEntryMode(entry, false)
}

func (m *Manager) onnxRuntimeStatusFromRegistryEntryStrict(entry *RegistryEntry) (EngineBinaryDependencyStatus, error) {
	return m.onnxRuntimeStatusFromRegistryEntryMode(entry, true)
}

func (m *Manager) onnxRuntimeStatusFromRegistryEntryMode(entry *RegistryEntry, forceFullHash bool) (EngineBinaryDependencyStatus, error) {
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
	size, err := verifyONNXRuntimeRecordedFilesWithProofs(entry, identity, m.fileProofCache(), forceFullHash)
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
	return verifyONNXRuntimeRecordedFilesWithProofs(entry, identity, nil, true)
}

func verifyONNXRuntimeRecordedFilesWithProofs(
	entry *RegistryEntry,
	identity ONNXRuntimePackageIdentity,
	proofs *verifiedFileProofCache,
	forceFullHash bool,
) (int64, error) {
	libraryPath := filepath.Clean(strings.TrimSpace(entry.BinaryPath))
	if libraryPath == "" || filepath.Base(libraryPath) != identity.LibraryName {
		return 0, fmt.Errorf("ONNX Runtime library path is missing or invalid")
	}
	root := filepath.Dir(libraryPath)
	if len(entry.PackageFileSHA256) != len(identity.AdmittedFiles) {
		return 0, fmt.Errorf("ONNX Runtime package file evidence is incomplete")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.PackageFileSHA256[identity.LibraryName]), strings.TrimSpace(entry.BinarySHA256)) {
		return 0, fmt.Errorf("ONNX Runtime library evidence is inconsistent")
	}
	if err := verifyONNXRuntimeDirectoryFilesWithProofs(root, identity, entry.PackageFileSHA256, entry.PackageFileIdentities, proofs, forceFullHash); err != nil {
		return 0, err
	}
	info, err := os.Lstat(libraryPath)
	if err != nil {
		return 0, fmt.Errorf("stat ONNX Runtime library: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return 0, fmt.Errorf("ONNX Runtime library must be a regular non-symlink file")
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
	return verifyONNXRuntimeDirectoryFilesWithProofs(root, identity, recorded, nil, nil, true)
}

func verifyONNXRuntimeDirectoryFilesWithProofs(
	root string,
	identity ONNXRuntimePackageIdentity,
	recorded map[string]string,
	recordedIdentities map[string]SherpaFileIdentity,
	proofs *verifiedFileProofCache,
	forceFullHash bool,
) error {
	newProofs := make(map[string]verifiedEngineFileProof)
	for _, name := range identity.AdmittedFiles {
		artifactPath := filepath.Clean(filepath.Join(root, name))
		info, err := os.Lstat(artifactPath)
		if err != nil {
			proofs.evictPaths([]string{artifactPath})
			return fmt.Errorf("ONNX Runtime package artifact %s is missing: %w", name, err)
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			proofs.evictPaths([]string{artifactPath})
			return fmt.Errorf("ONNX Runtime package artifact %s must be a regular non-symlink file", name)
		}
		pinned := strings.ToLower(strings.TrimSpace(identity.ExpectedFileSHA256[name]))
		expectedDigest := pinned
		if recorded != nil {
			rec := strings.ToLower(strings.TrimSpace(recorded[name]))
			if !isLowerHexSHA256(rec) {
				proofs.evictPaths([]string{artifactPath})
				return fmt.Errorf("ONNX Runtime package artifact %s SHA-256 evidence mismatch", name)
			}
			if pinned != "" && !strings.EqualFold(rec, pinned) {
				proofs.evictPaths([]string{artifactPath})
				return fmt.Errorf("ONNX Runtime package artifact %s SHA-256 mismatch", name)
			}
			expectedDigest = rec
		}

		observedIdentity, idErr := engineFileIdentityOf(artifactPath)
		if !forceFullHash && idErr == nil && isLowerHexSHA256(expectedDigest) {
			if cached, ok := proofs.get(artifactPath); ok && cached.identity == observedIdentity && strings.EqualFold(cached.sha256, expectedDigest) {
				continue
			}
			if recID, ok := recordedIdentities[name]; ok && persistedFileIdentityMatches(recID, observedIdentity) {
				newProofs[artifactPath] = verifiedEngineFileProof{
					identity: observedIdentity,
					sha256:   expectedDigest,
				}
				continue
			}
		}

		var digest string
		var hashErr error
		if proofs != nil {
			digest, hashErr = proofs.hash(context.Background(), artifactPath)
		} else {
			digest, hashErr = sha256File(artifactPath)
		}
		if hashErr != nil {
			proofs.evictPaths([]string{artifactPath})
			return fmt.Errorf("hash ONNX Runtime package artifact %s: %w", name, hashErr)
		}
		if pinned != "" && !strings.EqualFold(digest, pinned) {
			proofs.evictPaths([]string{artifactPath})
			return fmt.Errorf("ONNX Runtime package artifact %s SHA-256 mismatch", name)
		}
		if recorded != nil {
			if !strings.EqualFold(digest, expectedDigest) {
				proofs.evictPaths([]string{artifactPath})
				return fmt.Errorf("ONNX Runtime package artifact %s SHA-256 evidence mismatch", name)
			}
		}
		if idErr == nil && isLowerHexSHA256(strings.ToLower(strings.TrimSpace(digest))) {
			if afterIdentity, afterErr := engineFileIdentityOf(artifactPath); afterErr == nil && afterIdentity == observedIdentity {
				newProofs[artifactPath] = verifiedEngineFileProof{
					identity: afterIdentity,
					sha256:   strings.ToLower(strings.TrimSpace(digest)),
				}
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
	if len(newProofs) > 0 {
		proofs.setAll(newProofs)
	}
	return nil
}

func onnxRuntimePackageIdentities(
	root string,
	identity ONNXRuntimePackageIdentity,
	digests map[string]string,
) (map[string]SherpaFileIdentity, map[string]verifiedEngineFileProof, error) {
	identities := make(map[string]SherpaFileIdentity, len(identity.AdmittedFiles))
	proofs := make(map[string]verifiedEngineFileProof, len(identity.AdmittedFiles))
	for _, name := range identity.AdmittedFiles {
		artifactPath := filepath.Clean(filepath.Join(root, name))
		id, err := engineFileIdentityOf(artifactPath)
		if err != nil {
			return nil, nil, err
		}
		digest := strings.ToLower(strings.TrimSpace(digests[name]))
		if !isLowerHexSHA256(digest) {
			return nil, nil, fmt.Errorf("ONNX Runtime package artifact %s digest is missing", name)
		}
		identities[name] = persistedFileIdentityFromEngine(id)
		proofs[artifactPath] = verifiedEngineFileProof{
			identity: id,
			sha256:   digest,
		}
	}
	return identities, proofs, nil
}
