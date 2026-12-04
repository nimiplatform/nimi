package engine

import (
	"archive/tar"
	"archive/zip"
	"compress/bzip2"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	_ "embed"

	"github.com/nimiplatform/nimi/runtime/internal/sherpaworker"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

//go:embed assets/sherpa-onnx-v1.13.8-LICENSE.txt
var embeddedSherpaV1138License []byte

const (
	sherpaORTWheelLicenseEntry = "onnxruntime/LICENSE"
	sherpaORTWheelNoticesEntry = "onnxruntime/ThirdPartyNotices.txt"
)

func (m *Manager) ensureSherpaONNXBinaryDependency(ctx context.Context, cfg EngineConfig) (EngineBinaryDependencyStatus, error) {
	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = SherpaPackageVersion
	}
	if cfg.Version != SherpaPackageVersion {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("unsupported sherpa-onnx package version %q", cfg.Version)
	}
	identity, err := SherpaPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	if m.registry.PendingRebase(EngineSherpaONNX, cfg.Version) {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("%w: engine=%s version=%s", ErrEngineRegistryReconciliationRequired, EngineSherpaONNX, cfg.Version)
	}
	if reason := m.registry.ConflictReason(EngineSherpaONNX, cfg.Version); reason != "" {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("%w: engine=%s version=%s reason=%s", ErrEngineRegistryReconciliationRequired, EngineSherpaONNX, cfg.Version, reason)
	}
	if entry := m.registry.Get(EngineSherpaONNX, cfg.Version); entry != nil {
		if status, err := m.sherpaONNXStatusFromRegistryEntry(entry); err == nil {
			return status, nil
		}
		// Preserve durable owner record until verified replacement is promoted.
	}

	targetDir := engineVersionDir(m.baseDir, EngineSherpaONNX, cfg.Version)
	tmpDir, err := os.MkdirTemp(m.baseDir, ".sherpa-onnx-package-*")
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("create sherpa-onnx package staging: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	sherpaArchivePath := filepath.Join(tmpDir, identity.AssetName)
	sherpaArchiveHash, err := acquireReleaseArchive(m.archiveContext(ctx), identity.ArchiveURL, identity.ArchiveSHA256, sherpaArchivePath, downloadProgressFromContext(ctx))
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("download sherpa-onnx package: %w", err)
	}
	if err := verifyArchiveSizeAndDigest(sherpaArchivePath, identity.ArchiveBytes, sherpaArchiveHash, identity.ArchiveSHA256, "sherpa-onnx"); err != nil {
		return EngineBinaryDependencyStatus{}, err
	}

	ortArchivePath := filepath.Join(tmpDir, identity.ORTAssetName)
	ortArchiveHash, err := acquireReleaseArchive(m.archiveContext(ctx), identity.ORTArchiveURL, identity.ORTArchiveSHA256, ortArchivePath, downloadProgressFromContext(ctx))
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("download sherpa-onnx paired onnxruntime package: %w", err)
	}
	if err := verifyArchiveSizeAndDigest(ortArchivePath, identity.ORTArchiveBytes, ortArchiveHash, identity.ORTArchiveSHA256, "sherpa-onnx paired onnxruntime"); err != nil {
		return EngineBinaryDependencyStatus{}, err
	}

	admittedDir := filepath.Join(tmpDir, "admitted")
	if err := os.MkdirAll(admittedDir, 0o755); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("create sherpa-onnx admitted root: %w", err)
	}
	if err := stageSherpaONNXPackagePayload(sherpaArchivePath, ortArchivePath, admittedDir, identity); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("stage sherpa-onnx package payload: %w", err)
	}
	if err := installManagedBinaryPayload(targetDir, admittedDir); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("promote sherpa-onnx package: %w", err)
	}

	primaryPath := filepath.Join(targetDir, identity.PrimaryLibraryName)
	primarySHA256, err := sha256File(primaryPath)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("hash promoted sherpa-onnx primary library: %w", err)
	}
	fileDigests, err := sherpaPackageFilesSHA256(targetDir, identity.AdmittedFiles)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("hash promoted sherpa-onnx package: %w", err)
	}
	if err := m.registry.Put(&RegistryEntry{
		Engine:           EngineSherpaONNX,
		Version:          cfg.Version,
		BinaryPath:       primaryPath,
		SHA256:           identity.ArchiveSHA256,
		BinarySHA256:     primarySHA256,
		SherpaFileSHA256: fileDigests,
		Platform:         identity.Platform,
		AssetName:        identity.AssetName,
		AcceleratorPlane: identity.AcceleratorPlane,
		InstalledAt:      time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("persist sherpa-onnx package registry entry: %w", err)
	}
	entry := m.registry.Get(EngineSherpaONNX, cfg.Version)
	return m.sherpaONNXStatusFromRegistryEntry(entry)
}

func verifyArchiveSizeAndDigest(path string, expectedBytes int64, observedHash, expectedHash, label string) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("stat %s archive: %w", label, err)
	}
	if info.Size() != expectedBytes {
		return fmt.Errorf("%s archive size mismatch: expected=%d actual=%d", label, expectedBytes, info.Size())
	}
	if !strings.EqualFold(strings.TrimSpace(observedHash), strings.TrimSpace(expectedHash)) {
		return fmt.Errorf("%w: expected=%s actual=%s", ErrEngineBinaryHashMismatch, expectedHash, observedHash)
	}
	return nil
}

func stageSherpaONNXPackagePayload(sherpaArchivePath, ortWheelPath, destination string, identity SherpaPackageIdentity) error {
	if err := extractSherpaPrimaryFromTarBz2(sherpaArchivePath, identity.TarPrimaryLibraryEntry, filepath.Join(destination, identity.PrimaryLibraryName)); err != nil {
		return err
	}
	if err := extractSherpaPairedORTFromWheel(ortWheelPath, destination, identity); err != nil {
		return err
	}
	// Materialize verified upstream Sherpa v1.13.8 LICENSE (absent from upstream tar.bz2) and deterministic NOTICE.txt.
	licenseSum := sha256.Sum256(embeddedSherpaV1138License)
	if !strings.EqualFold(hex.EncodeToString(licenseSum[:]), SherpaUpstreamLicenseSHA256) {
		return fmt.Errorf("embedded sherpa-onnx v%s LICENSE digest mismatch", identity.Version)
	}
	if err := os.WriteFile(filepath.Join(destination, "LICENSE"), embeddedSherpaV1138License, 0o644); err != nil {
		return fmt.Errorf("write sherpa-onnx LICENSE: %w", err)
	}
	if err := os.WriteFile(filepath.Join(destination, "NOTICE.txt"), sherpaPackageNoticeBytes(identity), 0o644); err != nil {
		return fmt.Errorf("write sherpa-onnx NOTICE.txt: %w", err)
	}
	for _, name := range identity.AdmittedFiles {
		expectedDigest, ok := identity.PinnedFileSHA256[name]
		if !ok || strings.TrimSpace(expectedDigest) == "" {
			return fmt.Errorf("missing pinned digest for sherpa-onnx artifact %s", name)
		}
		actualDigest, err := sha256File(filepath.Join(destination, name))
		if err != nil {
			return fmt.Errorf("hash staged sherpa-onnx artifact %s: %w", name, err)
		}
		if !strings.EqualFold(actualDigest, expectedDigest) {
			return fmt.Errorf("%w: sherpa-onnx artifact %s expected=%s actual=%s", ErrEngineBinaryHashMismatch, name, expectedDigest, actualDigest)
		}
	}
	return nil
}

func extractSherpaPrimaryFromTarBz2(archivePath, tarEntryName, destPath string) error {
	file, err := os.Open(archivePath)
	if err != nil {
		return fmt.Errorf("open sherpa-onnx archive: %w", err)
	}
	defer func() { _ = file.Close() }()

	tr := tar.NewReader(bzip2.NewReader(file))
	found := false
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("read sherpa-onnx tar.bz2: %w", err)
		}
		normalized := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(hdr.Name)), "./")
		if normalized != tarEntryName {
			continue
		}
		if found {
			return fmt.Errorf("duplicate sherpa-onnx primary library entry in archive")
		}
		if hdr.Typeflag != tar.TypeReg {
			return fmt.Errorf("sherpa-onnx primary library entry must be a regular file")
		}
		out, err := os.OpenFile(destPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o755)
		if err != nil {
			return fmt.Errorf("create sherpa-onnx primary library: %w", err)
		}
		_, copyErr := io.Copy(out, tr)
		closeErr := out.Close()
		if copyErr != nil || closeErr != nil {
			return fmt.Errorf("copy sherpa-onnx primary library: %w", errors.Join(copyErr, closeErr))
		}
		found = true
	}
	if !found {
		return fmt.Errorf("sherpa-onnx archive missing %s", tarEntryName)
	}
	return nil
}

func extractSherpaPairedORTFromWheel(wheelPath, destination string, identity SherpaPackageIdentity) error {
	zr, err := zip.OpenReader(wheelPath)
	if err != nil {
		return fmt.Errorf("open sherpa paired onnxruntime wheel: %w", err)
	}
	defer func() { _ = zr.Close() }()

	wanted := map[string]string{
		identity.ORTWheelLibraryEntry: identity.PairedORTName,
		sherpaORTWheelLicenseEntry:    "ORT-LICENSE",
		sherpaORTWheelNoticesEntry:    "ORT-ThirdPartyNotices.txt",
	}
	seen := make(map[string]bool, len(wanted))
	for _, entry := range zr.File {
		normalized := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(entry.Name)), "./")
		targetName, ok := wanted[normalized]
		if !ok {
			continue
		}
		if seen[targetName] || entry.FileInfo().IsDir() || entry.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("sherpa paired onnxruntime wheel artifact %s is duplicated or invalid", targetName)
		}
		rc, err := entry.Open()
		if err != nil {
			return fmt.Errorf("open sherpa paired onnxruntime wheel artifact %s: %w", targetName, err)
		}
		perm := os.FileMode(0o644)
		if targetName == identity.PairedORTName {
			perm = 0o755
		}
		out, err := os.OpenFile(filepath.Join(destination, targetName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm)
		if err != nil {
			_ = rc.Close()
			return fmt.Errorf("create sherpa paired onnxruntime artifact %s: %w", targetName, err)
		}
		_, copyErr := io.Copy(out, rc)
		closeOutErr := out.Close()
		closeInErr := rc.Close()
		if copyErr != nil || closeOutErr != nil || closeInErr != nil {
			return fmt.Errorf("copy sherpa paired onnxruntime artifact %s: %w", targetName, errors.Join(copyErr, closeOutErr, closeInErr))
		}
		seen[targetName] = true
	}
	for _, targetName := range wanted {
		if !seen[targetName] {
			return fmt.Errorf("sherpa paired onnxruntime wheel missing %s", targetName)
		}
	}
	return nil
}

// requireSherpaONNXBinaryDependency validates the managed Sherpa-ONNX package on the
// execution admission hot path using fast canonical-path, registry identity, and stat checks
// without re-hashing all 6 package files on every inference call. Strong SHA-256 verification
// runs at install/promote (ensureSherpaONNXBinaryDependency) and Check & Sync boundaries.
func (m *Manager) requireSherpaONNXBinaryDependency(cfg EngineConfig) (EngineConfig, error) {
	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = SherpaPackageVersion
	}
	if m.registry == nil {
		return cfg, fmt.Errorf("%w: sherpa-onnx package registry unavailable", ErrEngineBinaryDependencyNotReady)
	}
	if m.registry.PendingRebase(EngineSherpaONNX, cfg.Version) {
		return cfg, fmt.Errorf("%w: state=reconciliation_required; dependency_family=native-engine-package.sherpa-onnx; dependency_id=sherpa-onnx.package", ErrEngineRegistryReconciliationRequired)
	}
	if reason := m.registry.ConflictReason(EngineSherpaONNX, cfg.Version); reason != "" {
		return cfg, fmt.Errorf("%w: state=conflict; dependency_family=native-engine-package.sherpa-onnx; dependency_id=sherpa-onnx.package; reason=%s", ErrEngineRegistryReconciliationRequired, reason)
	}
	entry := m.registry.Get(EngineSherpaONNX, cfg.Version)
	if entry == nil {
		return cfg, fmt.Errorf("%w: state=needs_confirmation; dependency_family=native-engine-package.sherpa-onnx; dependency_id=sherpa-onnx.package", ErrEngineBinaryDependencyNotReady)
	}
	if _, err := m.sherpaONNXHotPathStatusFromRegistryEntry(entry); err != nil {
		return cfg, fmt.Errorf("%w: state=repair_required; dependency_family=native-engine-package.sherpa-onnx; dependency_id=sherpa-onnx.package; %v", ErrEngineBinaryDependencyNotReady, err)
	}
	cfg.BinaryPath = strings.TrimSpace(entry.BinaryPath)
	return cfg, nil
}

func (m *Manager) sherpaONNXStatusFromRegistryEntry(entry *RegistryEntry) (EngineBinaryDependencyStatus, error) {
	return m.sherpaONNXStatusFromRegistryEntryMode(entry, true)
}

func (m *Manager) sherpaONNXHotPathStatusFromRegistryEntry(entry *RegistryEntry) (EngineBinaryDependencyStatus, error) {
	return m.sherpaONNXStatusFromRegistryEntryMode(entry, false)
}

func (m *Manager) sherpaONNXStatusFromRegistryEntryMode(entry *RegistryEntry, verifyFullSHA256 bool) (EngineBinaryDependencyStatus, error) {
	if entry == nil || entry.Engine != EngineSherpaONNX || strings.TrimSpace(entry.Version) != SherpaPackageVersion {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("sherpa-onnx package registry entry is missing")
	}
	identity, err := SherpaPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil || entry.Platform != identity.Platform {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("sherpa-onnx package platform does not match the current host")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.SHA256), identity.ArchiveSHA256) ||
		strings.TrimSpace(entry.AssetName) != identity.AssetName ||
		strings.TrimSpace(entry.AcceleratorPlane) != identity.AcceleratorPlane {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("sherpa-onnx package source identity mismatch")
	}
	var size int64
	if verifyFullSHA256 {
		size, err = verifySherpaONNXRecordedFiles(entry, identity, true)
	} else {
		size, err = verifySherpaONNXRecordedFilesFast(entry, identity)
	}
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	return EngineBinaryDependencyStatus{
		Engine:           string(EngineSherpaONNX),
		Version:          SherpaPackageVersion,
		BinaryPath:       strings.TrimSpace(entry.BinaryPath),
		BinarySizeBytes:  size,
		SHA256:           identity.ArchiveSHA256,
		Platform:         identity.Platform,
		AssetName:        identity.AssetName,
		AcceleratorPlane: identity.AcceleratorPlane,
		Detail:           "sherpa-onnx v" + SherpaPackageVersion + " (paired isolated onnxruntime v" + SherpaPackagePairedORTVersion + ") " + identity.Platform + " supervised package verified and promoted",
	}, nil
}

// VerifySherpaONNXPackageRoot performs a standalone strong SHA-256 integrity verification
// of a promoted Sherpa-ONNX package directory against the current platform's pinned digests.
func VerifySherpaONNXPackageRoot(packageRoot string) error {
	cleaned, identity, err := resolveSherpaPackageRootForCurrentHost(packageRoot)
	if err != nil {
		return err
	}
	if bundled := sherpaworker.BundledSherpaPackageDir(); bundled != "" && sameManagedPath(cleaned, bundled) {
		return sherpaworker.VerifyBundledSherpaLibraries()
	}
	entry := &RegistryEntry{
		Engine:           EngineSherpaONNX,
		Version:          identity.Version,
		BinaryPath:       filepath.Join(cleaned, identity.PrimaryLibraryName),
		SHA256:           identity.ArchiveSHA256,
		BinarySHA256:     identity.PinnedFileSHA256[identity.PrimaryLibraryName],
		SherpaFileSHA256: identity.PinnedFileSHA256,
		Platform:         identity.Platform,
		AssetName:        identity.AssetName,
		AcceleratorPlane: identity.AcceleratorPlane,
	}
	_, err = verifySherpaONNXRecordedFiles(entry, identity, true)
	return err
}

// VerifySherpaONNXPackageRootFast performs fast hot-path canonical-path, directory layout,
// non-symlink regular-file, and pinned-byte-size verification without re-hashing package files.
func VerifySherpaONNXPackageRootFast(packageRoot string) error {
	cleaned, identity, err := resolveSherpaPackageRootForCurrentHost(packageRoot)
	if err != nil {
		return err
	}
	if bundled := sherpaworker.BundledSherpaPackageDir(); bundled != "" && sameManagedPath(cleaned, bundled) {
		return sherpaworker.VerifyBundledSherpaLibraries()
	}
	_, err = verifySherpaONNXDirectoryFast(cleaned, identity)
	return err
}

func resolveSherpaPackageRootForCurrentHost(packageRoot string) (string, SherpaPackageIdentity, error) {
	trimmed := strings.TrimSpace(packageRoot)
	cleaned := filepath.Clean(trimmed)
	if cleaned == "" || !filepath.IsAbs(cleaned) || cleaned != trimmed {
		return "", SherpaPackageIdentity{}, fmt.Errorf("sherpa-onnx package root must be a canonical absolute path")
	}
	dirInfo, err := os.Lstat(cleaned)
	if err != nil || !dirInfo.IsDir() || dirInfo.Mode()&os.ModeSymlink != 0 {
		return "", SherpaPackageIdentity{}, fmt.Errorf("sherpa-onnx package root must be a regular non-symlink directory")
	}
	identity, err := SherpaPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil {
		return "", SherpaPackageIdentity{}, err
	}
	return cleaned, identity, nil
}

func verifySherpaONNXRecordedFilesFast(entry *RegistryEntry, identity SherpaPackageIdentity) (int64, error) {
	binaryPath := strings.TrimSpace(entry.BinaryPath)
	if binaryPath == "" || filepath.Base(binaryPath) != identity.PrimaryLibraryName {
		return 0, fmt.Errorf("sherpa-onnx package primary library path is missing")
	}
	if len(entry.SherpaFileSHA256) != len(identity.AdmittedFiles) {
		return 0, fmt.Errorf("sherpa-onnx package file evidence is incomplete")
	}
	for _, name := range identity.AdmittedFiles {
		recordedDigest := strings.TrimSpace(entry.SherpaFileSHA256[name])
		pinnedDigest := strings.TrimSpace(identity.PinnedFileSHA256[name])
		if recordedDigest == "" || pinnedDigest == "" || !strings.EqualFold(recordedDigest, pinnedDigest) {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s recorded SHA-256 does not match pinned release", name)
		}
	}
	if !strings.EqualFold(strings.TrimSpace(entry.SherpaFileSHA256[identity.PrimaryLibraryName]), strings.TrimSpace(entry.BinarySHA256)) {
		return 0, fmt.Errorf("sherpa-onnx package primary library evidence is inconsistent")
	}
	root := filepath.Dir(binaryPath)
	dirInfo, err := os.Lstat(root)
	if err != nil || !dirInfo.IsDir() || dirInfo.Mode()&os.ModeSymlink != 0 {
		return 0, fmt.Errorf("sherpa-onnx package root must be a regular non-symlink directory")
	}
	return verifySherpaONNXDirectoryFast(root, identity)
}

func verifySherpaONNXDirectoryFast(root string, identity SherpaPackageIdentity) (int64, error) {
	admittedSet := make(map[string]struct{}, len(identity.AdmittedFiles))
	var primarySize int64
	for _, name := range identity.AdmittedFiles {
		admittedSet[strings.ToLower(name)] = struct{}{}
		artifactPath := filepath.Join(root, name)
		info, err := os.Lstat(artifactPath)
		if err != nil {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s is missing: %w", name, err)
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s must be a regular non-symlink file", name)
		}
		if info.Size() <= 0 {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s is empty", name)
		}
		if expectedBytes := identity.PinnedFileBytes[name]; expectedBytes > 0 && info.Size() != expectedBytes {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s size mismatch: expected=%d actual=%d", name, expectedBytes, info.Size())
		}
		if name == identity.PrimaryLibraryName {
			primarySize = info.Size()
		}
	}
	// Reject any stray/unadmitted binaries or Python extensions in the package directory.
	entries, err := os.ReadDir(root)
	if err != nil {
		return 0, fmt.Errorf("read sherpa-onnx package directory: %w", err)
	}
	for _, item := range entries {
		if _, ok := admittedSet[strings.ToLower(item.Name())]; !ok {
			return 0, fmt.Errorf("sherpa-onnx package contains unadmitted entry %s", item.Name())
		}
	}
	return primarySize, nil
}

func verifySherpaONNXRecordedFiles(entry *RegistryEntry, identity SherpaPackageIdentity, enforcePinned bool) (int64, error) {
	binaryPath := strings.TrimSpace(entry.BinaryPath)
	if binaryPath == "" || filepath.Base(binaryPath) != identity.PrimaryLibraryName {
		return 0, fmt.Errorf("sherpa-onnx package primary library path is missing")
	}
	root := filepath.Dir(binaryPath)
	if len(entry.SherpaFileSHA256) != len(identity.AdmittedFiles) {
		return 0, fmt.Errorf("sherpa-onnx package file evidence is incomplete")
	}
	admittedSet := make(map[string]struct{}, len(identity.AdmittedFiles))
	for _, name := range identity.AdmittedFiles {
		admittedSet[strings.ToLower(name)] = struct{}{}
		artifactPath := filepath.Join(root, name)
		info, err := os.Lstat(artifactPath)
		if err != nil {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s is missing: %w", name, err)
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s must be a regular non-symlink file", name)
		}
		digest, digestErr := sha256File(artifactPath)
		expectedDigest := strings.TrimSpace(entry.SherpaFileSHA256[name])
		if digestErr != nil || expectedDigest == "" || !strings.EqualFold(digest, expectedDigest) {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s SHA-256 evidence mismatch", name)
		}
		if enforcePinned {
			pinnedDigest := strings.TrimSpace(identity.PinnedFileSHA256[name])
			if pinnedDigest == "" || !strings.EqualFold(digest, pinnedDigest) {
				return 0, fmt.Errorf("sherpa-onnx package artifact %s does not match pinned release SHA-256", name)
			}
		}
	}
	// Reject any stray/unadmitted binaries or Python extensions in the package directory.
	entries, err := os.ReadDir(root)
	if err != nil {
		return 0, fmt.Errorf("read sherpa-onnx package directory: %w", err)
	}
	for _, item := range entries {
		if _, ok := admittedSet[strings.ToLower(item.Name())]; !ok {
			return 0, fmt.Errorf("sherpa-onnx package contains unadmitted entry %s", item.Name())
		}
	}
	info, err := os.Lstat(binaryPath)
	if err != nil {
		return 0, fmt.Errorf("stat sherpa-onnx primary library: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return 0, fmt.Errorf("sherpa-onnx primary library must be a regular non-symlink file")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.SherpaFileSHA256[identity.PrimaryLibraryName]), strings.TrimSpace(entry.BinarySHA256)) {
		return 0, fmt.Errorf("sherpa-onnx package primary library evidence is inconsistent")
	}
	return info.Size(), nil
}

func (m *Manager) checkSyncSherpaONNXRelease(entry *RegistryEntry) (bool, error) {
	if entry.Version == SherpaPackageVersion {
		_, err := m.sherpaONNXStatusFromRegistryEntry(entry)
		return false, err
	}
	identity, err := SherpaPackageForPlatform(entry.Platform)
	if err != nil {
		return true, err
	}
	archiveHash, err := hex.DecodeString(entry.SHA256)
	if err != nil || len(archiveHash) != sha256.Size || !filepath.IsLocal(entry.AssetName) || filepath.Base(entry.AssetName) != entry.AssetName || entry.AcceleratorPlane == "" {
		return true, errors.New("incomplete retired sherpa-onnx release identity")
	}
	if entry.SherpaFileSHA256[identity.PrimaryLibraryName] == "" {
		return true, errors.New("missing retired sherpa-onnx primary library digest")
	}
	identity.AdmittedFiles = nil
	for name := range entry.SherpaFileSHA256 {
		if !filepath.IsLocal(name) || name == "." || filepath.Base(name) != name || strings.ContainsAny(name, `\/:`) {
			return true, errors.New("invalid retired sherpa-onnx file locator")
		}
		identity.AdmittedFiles = append(identity.AdmittedFiles, name)
	}
	sort.Strings(identity.AdmittedFiles)
	_, err = verifySherpaONNXRecordedFiles(entry, identity, false)
	return true, err
}

func sherpaPackageFilesSHA256(root string, files []string) (map[string]string, error) {
	result := make(map[string]string, len(files))
	for _, name := range files {
		digest, err := sha256File(filepath.Join(root, name))
		if err != nil {
			return nil, err
		}
		result[name] = digest
	}
	return result, nil
}
