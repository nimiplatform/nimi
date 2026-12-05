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

var (
	errSherpaFileIdentityMissing  = errors.New("sherpa-onnx package file identity snapshot is missing")
	errSherpaFileIdentityMismatch = errors.New("sherpa-onnx package file identity changed since verification")
)

type sherpaBundledAccess struct {
	dir    string
	verify func() error
}

func defaultSherpaBundledAccess() sherpaBundledAccess {
	return sherpaBundledAccess{
		dir:    sherpaworker.BundledSherpaPackageDir(),
		verify: sherpaworker.VerifyBundledSherpaLibraries,
	}
}

func inspectBundledSherpaPackage(bundledDir string, verifySignatures func() error) (EngineBinaryDependencyStatus, error) {
	identity, err := SherpaPackageForPlatform("darwin/arm64")
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	cleaned := filepath.Clean(strings.TrimSpace(bundledDir))
	primarySize, err := verifyBundledSherpaPackageDir(cleaned, identity, verifySignatures)
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	return EngineBinaryDependencyStatus{
		Engine:           string(EngineSherpaONNX),
		Version:          SherpaPackageVersion,
		BinaryPath:       filepath.Join(cleaned, identity.PrimaryLibraryName),
		BinarySizeBytes:  primarySize,
		SHA256:           identity.ArchiveSHA256,
		Platform:         identity.Platform,
		AssetName:        identity.AssetName,
		AcceleratorPlane: identity.AcceleratorPlane,
		Detail:           "Bundled sherpa-onnx v" + SherpaPackageVersion + " (paired isolated onnxruntime v" + SherpaPackagePairedORTVersion + ") CPU libraries verified",
	}, nil
}

func verifyBundledSherpaPackageDir(root string, identity SherpaPackageIdentity, verifySignatures func() error) (int64, error) {
	trimmed := strings.TrimSpace(root)
	cleaned := filepath.Clean(trimmed)
	if cleaned == "" || !filepath.IsAbs(cleaned) || cleaned != trimmed {
		return 0, fmt.Errorf("bundled sherpa-onnx package root must be a canonical absolute path")
	}
	dirInfo, err := os.Lstat(cleaned)
	if err != nil || !dirInfo.IsDir() || dirInfo.Mode()&os.ModeSymlink != 0 {
		return 0, fmt.Errorf("bundled sherpa-onnx package root must be a regular non-symlink directory")
	}
	declaredBundledFiles := []string{
		identity.PrimaryLibraryName,
		identity.PairedORTName,
	}
	admittedSet := make(map[string]struct{}, len(declaredBundledFiles))
	var primarySize int64
	for _, name := range declaredBundledFiles {
		admittedSet[strings.ToLower(name)] = struct{}{}
		artifactPath := filepath.Join(cleaned, name)
		info, statErr := os.Lstat(artifactPath)
		if statErr != nil {
			return 0, fmt.Errorf("bundled sherpa-onnx artifact %s is missing: %w", name, statErr)
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return 0, fmt.Errorf("bundled sherpa-onnx artifact %s must be a regular non-symlink file", name)
		}
		if info.Size() <= 0 {
			return 0, fmt.Errorf("bundled sherpa-onnx artifact %s is empty", name)
		}
		if name == identity.PrimaryLibraryName {
			primarySize = info.Size()
		}
	}
	entries, err := os.ReadDir(cleaned)
	if err != nil {
		return 0, fmt.Errorf("read bundled sherpa-onnx package directory: %w", err)
	}
	for _, item := range entries {
		if _, ok := admittedSet[strings.ToLower(item.Name())]; !ok {
			return 0, fmt.Errorf("bundled sherpa-onnx package contains unadmitted entry %s", item.Name())
		}
	}
	if verifySignatures == nil {
		return 0, fmt.Errorf("bundled sherpa-onnx signature verifier is unavailable")
	}
	if err := verifySignatures(); err != nil {
		return 0, fmt.Errorf("verify bundled sherpa-onnx signatures: %w", err)
	}
	return primarySize, nil
}

func (m *Manager) ensureSherpaONNXBinaryDependency(ctx context.Context, cfg EngineConfig) (EngineBinaryDependencyStatus, error) {
	return m.ensureSherpaONNXBinaryDependencyWithBundled(ctx, cfg, defaultSherpaBundledAccess())
}

func (m *Manager) ensureSherpaONNXBinaryDependencyWithBundled(ctx context.Context, cfg EngineConfig, bundled sherpaBundledAccess) (EngineBinaryDependencyStatus, error) {
	if (strings.TrimSpace(cfg.Version) == "" || strings.TrimSpace(cfg.Version) == SherpaPackageVersion) && bundled.dir != "" {
		return inspectBundledSherpaPackage(bundled.dir, bundled.verify)
	}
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
	fileDigests, fileIdentities, err := sherpaPackageFilesSHA256AndIdentities(targetDir, identity.AdmittedFiles)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("hash promoted sherpa-onnx package: %w", err)
	}
	primarySHA256 := fileDigests[identity.PrimaryLibraryName]
	if primarySHA256 == "" {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("promoted sherpa-onnx primary library digest missing")
	}
	if err := m.registry.Put(&RegistryEntry{
		Engine:               EngineSherpaONNX,
		Version:              cfg.Version,
		BinaryPath:           primaryPath,
		SHA256:               identity.ArchiveSHA256,
		BinarySHA256:         primarySHA256,
		SherpaFileSHA256:     fileDigests,
		SherpaFileIdentities: fileIdentities,
		Platform:             identity.Platform,
		AssetName:            identity.AssetName,
		AcceleratorPlane:     identity.AcceleratorPlane,
		InstalledAt:          time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("persist sherpa-onnx package registry entry: %w", err)
	}
	reclaimConsumedReleaseArchive(m.archiveContext(ctx), identity.ArchiveSHA256, identity.ORTArchiveSHA256)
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

// requireSherpaONNXBinaryDependency validates the Sherpa-ONNX package on the
// execution admission hot path. Signed production macOS builds select and
// signature-verify the bundled app directory; dev/Windows managed installs use
// fast canonical-path, registry identity, and recorded file-identity checks
// without re-hashing all 6 package files on every inference call.
func (m *Manager) requireSherpaONNXBinaryDependency(cfg EngineConfig) (EngineConfig, error) {
	return m.requireSherpaONNXBinaryDependencyWithBundled(cfg, defaultSherpaBundledAccess())
}

func (m *Manager) requireSherpaONNXBinaryDependencyWithBundled(cfg EngineConfig, bundled sherpaBundledAccess) (EngineConfig, error) {
	if (strings.TrimSpace(cfg.Version) == "" || strings.TrimSpace(cfg.Version) == SherpaPackageVersion) && bundled.dir != "" {
		status, err := inspectBundledSherpaPackage(bundled.dir, bundled.verify)
		if err != nil {
			return cfg, err
		}
		cfg.BinaryPath = status.BinaryPath
		return cfg, nil
	}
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
	identity, err := SherpaPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("sherpa-onnx package platform does not match the current host")
	}
	return m.sherpaONNXStatusFromRegistryEntryForIdentity(entry, identity, verifyFullSHA256)
}

func (m *Manager) sherpaONNXStatusFromRegistryEntryForIdentity(entry *RegistryEntry, identity SherpaPackageIdentity, verifyFullSHA256 bool) (EngineBinaryDependencyStatus, error) {
	if entry == nil || entry.Engine != EngineSherpaONNX || strings.TrimSpace(entry.Version) != SherpaPackageVersion {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("sherpa-onnx package registry entry is missing")
	}
	if entry.Platform != identity.Platform {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("sherpa-onnx package platform does not match the current host")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.SHA256), identity.ArchiveSHA256) ||
		strings.TrimSpace(entry.AssetName) != identity.AssetName ||
		strings.TrimSpace(entry.AcceleratorPlane) != identity.AcceleratorPlane {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("sherpa-onnx package source identity mismatch")
	}
	var size int64
	var err error
	if verifyFullSHA256 {
		var observed map[string]SherpaFileIdentity
		size, observed, err = verifySherpaONNXRecordedFiles(entry, identity, true)
		if err == nil {
			m.persistSherpaFileIdentities(entry, observed)
		}
	} else {
		size, err = verifySherpaONNXRecordedFilesFast(entry, identity)
		if errors.Is(err, errSherpaFileIdentityMissing) || errors.Is(err, errSherpaFileIdentityMismatch) {
			var observed map[string]SherpaFileIdentity
			size, observed, err = verifySherpaONNXRecordedFiles(entry, identity, true)
			if err == nil {
				m.persistSherpaFileIdentities(entry, observed)
			}
		}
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

// VerifySherpaONNXPackageRoot performs a standalone strong verification of a
// Sherpa-ONNX package directory: Developer ID signature + bundled layout on
// signed macOS builds, or full pinned SHA-256 verification on managed installs.
func VerifySherpaONNXPackageRoot(packageRoot string) error {
	return verifySherpaONNXPackageRootWithBundled(packageRoot, defaultSherpaBundledAccess(), true)
}

// VerifySherpaONNXPackageRootFast performs fast hot-path verification of a
// Sherpa-ONNX package directory: Developer ID signature + bundled layout on
// signed macOS builds, or canonical-path, regular-file, and pinned-byte-size
// checks without re-hashing on managed installs.
func VerifySherpaONNXPackageRootFast(packageRoot string) error {
	return verifySherpaONNXPackageRootWithBundled(packageRoot, defaultSherpaBundledAccess(), false)
}

func verifySherpaONNXPackageRootWithBundled(packageRoot string, bundled sherpaBundledAccess, verifyFullSHA256 bool) error {
	cleaned, identity, err := resolveSherpaPackageRootForCurrentHost(packageRoot)
	if err != nil {
		return err
	}
	if bundled.dir != "" {
		if !sameManagedPath(cleaned, bundled.dir) {
			return fmt.Errorf("sherpa-onnx package root differs from the installed signed product bundle")
		}
		_, err := verifyBundledSherpaPackageDir(cleaned, identity, bundled.verify)
		return err
	}
	if verifyFullSHA256 {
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
		_, _, err = verifySherpaONNXRecordedFiles(entry, identity, true)
		return err
	}
	_, err = verifySherpaONNXDirectoryFast(cleaned, identity, nil)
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
	if !hasCompleteSherpaFileIdentities(entry.SherpaFileIdentities, identity.AdmittedFiles) {
		return 0, errSherpaFileIdentityMissing
	}
	return verifySherpaONNXDirectoryFast(root, identity, entry.SherpaFileIdentities)
}

func verifySherpaONNXDirectoryFast(root string, identity SherpaPackageIdentity, expectedIdentities map[string]SherpaFileIdentity) (int64, error) {
	admittedSet := make(map[string]struct{}, len(identity.AdmittedFiles))
	var primarySize int64
	for _, name := range identity.AdmittedFiles {
		admittedSet[strings.ToLower(name)] = struct{}{}
		artifactPath := filepath.Join(root, name)
		observed, err := sherpaFileIdentityOf(artifactPath)
		if err != nil {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s is invalid or missing: %w", name, err)
		}
		if observed.Size <= 0 {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s is empty", name)
		}
		if expectedBytes := identity.PinnedFileBytes[name]; expectedBytes > 0 && observed.Size != expectedBytes {
			return 0, fmt.Errorf("sherpa-onnx package artifact %s size mismatch: expected=%d actual=%d", name, expectedBytes, observed.Size)
		}
		if expectedIdentities != nil {
			recorded, ok := expectedIdentities[name]
			if !ok || recorded.Size <= 0 || recorded.ModTimeUnixNano == 0 || strings.TrimSpace(recorded.FileIdentity) == "" {
				return 0, fmt.Errorf("%w: missing snapshot for %s", errSherpaFileIdentityMissing, name)
			}
			if observed.Size != recorded.Size {
				return 0, fmt.Errorf("%w: sherpa-onnx package artifact %s size changed", errSherpaFileIdentityMismatch, name)
			}
			if observed.ModTimeUnixNano != recorded.ModTimeUnixNano {
				return 0, fmt.Errorf("%w: sherpa-onnx package artifact %s mtime changed", errSherpaFileIdentityMismatch, name)
			}
			if observed.FileIdentity != recorded.FileIdentity {
				return 0, fmt.Errorf("%w: sherpa-onnx package artifact %s file identity changed", errSherpaFileIdentityMismatch, name)
			}
		}
		if name == identity.PrimaryLibraryName {
			primarySize = observed.Size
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

func verifySherpaONNXRecordedFiles(entry *RegistryEntry, identity SherpaPackageIdentity, enforcePinned bool) (int64, map[string]SherpaFileIdentity, error) {
	binaryPath := strings.TrimSpace(entry.BinaryPath)
	if binaryPath == "" || filepath.Base(binaryPath) != identity.PrimaryLibraryName {
		return 0, nil, fmt.Errorf("sherpa-onnx package primary library path is missing")
	}
	root := filepath.Dir(binaryPath)
	if len(entry.SherpaFileSHA256) != len(identity.AdmittedFiles) {
		return 0, nil, fmt.Errorf("sherpa-onnx package file evidence is incomplete")
	}
	admittedSet := make(map[string]struct{}, len(identity.AdmittedFiles))
	observedIdentities := make(map[string]SherpaFileIdentity, len(identity.AdmittedFiles))
	for _, name := range identity.AdmittedFiles {
		admittedSet[strings.ToLower(name)] = struct{}{}
		artifactPath := filepath.Join(root, name)
		before, err := sherpaFileIdentityOf(artifactPath)
		if err != nil {
			return 0, nil, fmt.Errorf("sherpa-onnx package artifact %s is invalid or missing: %w", name, err)
		}
		digest, digestErr := sha256File(artifactPath)
		after, afterErr := sherpaFileIdentityOf(artifactPath)
		if afterErr != nil || before != after {
			return 0, nil, fmt.Errorf("sherpa-onnx package artifact %s changed during verification", name)
		}
		expectedDigest := strings.TrimSpace(entry.SherpaFileSHA256[name])
		if digestErr != nil || expectedDigest == "" || !strings.EqualFold(digest, expectedDigest) {
			return 0, nil, fmt.Errorf("sherpa-onnx package artifact %s SHA-256 evidence mismatch", name)
		}
		if enforcePinned {
			pinnedDigest := strings.TrimSpace(identity.PinnedFileSHA256[name])
			if pinnedDigest == "" || !strings.EqualFold(digest, pinnedDigest) {
				return 0, nil, fmt.Errorf("sherpa-onnx package artifact %s does not match pinned release SHA-256", name)
			}
		}
		observedIdentities[name] = after
	}
	// Reject any stray/unadmitted binaries or Python extensions in the package directory.
	entries, err := os.ReadDir(root)
	if err != nil {
		return 0, nil, fmt.Errorf("read sherpa-onnx package directory: %w", err)
	}
	for _, item := range entries {
		if _, ok := admittedSet[strings.ToLower(item.Name())]; !ok {
			return 0, nil, fmt.Errorf("sherpa-onnx package contains unadmitted entry %s", item.Name())
		}
	}
	primaryIdentity, ok := observedIdentities[identity.PrimaryLibraryName]
	if !ok {
		return 0, nil, fmt.Errorf("sherpa-onnx primary library identity missing")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.SherpaFileSHA256[identity.PrimaryLibraryName]), strings.TrimSpace(entry.BinarySHA256)) {
		return 0, nil, fmt.Errorf("sherpa-onnx package primary library evidence is inconsistent")
	}
	return primaryIdentity.Size, observedIdentities, nil
}

func (m *Manager) checkSyncSherpaONNXRelease(entry *RegistryEntry) (bool, error) {
	return m.checkSyncSherpaONNXReleaseWithBundled(entry, defaultSherpaBundledAccess())
}

func (m *Manager) checkSyncSherpaONNXReleaseWithBundled(entry *RegistryEntry, bundled sherpaBundledAccess) (bool, error) {
	if bundled.dir != "" {
		_, err := inspectBundledSherpaPackage(bundled.dir, bundled.verify)
		return entry.Version != SherpaPackageVersion, err
	}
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
	_, _, err = verifySherpaONNXRecordedFiles(entry, identity, false)
	return true, err
}

func sherpaFileIdentityOf(path string) (SherpaFileIdentity, error) {
	id, err := engineFileIdentityOf(filepath.Clean(strings.TrimSpace(path)))
	if err != nil {
		return SherpaFileIdentity{}, err
	}
	return SherpaFileIdentity{
		Size:            id.size,
		ModTimeUnixNano: id.modTimeUnixNano,
		FileIdentity:    fmt.Sprintf("%x:%x", id.volume, id.index),
	}, nil
}

func hasCompleteSherpaFileIdentities(identities map[string]SherpaFileIdentity, admittedFiles []string) bool {
	if len(identities) != len(admittedFiles) {
		return false
	}
	for _, name := range admittedFiles {
		recorded, ok := identities[name]
		if !ok || recorded.Size <= 0 || recorded.ModTimeUnixNano == 0 || strings.TrimSpace(recorded.FileIdentity) == "" {
			return false
		}
	}
	return true
}

func sherpaFileIdentitiesEqual(left, right map[string]SherpaFileIdentity) bool {
	if len(left) != len(right) {
		return false
	}
	for name, leftID := range left {
		if rightID, ok := right[name]; !ok || leftID != rightID {
			return false
		}
	}
	return true
}

func cloneSherpaFileIdentities(src map[string]SherpaFileIdentity) map[string]SherpaFileIdentity {
	if src == nil {
		return nil
	}
	cloned := make(map[string]SherpaFileIdentity, len(src))
	for name, id := range src {
		cloned[name] = id
	}
	return cloned
}

func (m *Manager) persistSherpaFileIdentities(entry *RegistryEntry, observed map[string]SherpaFileIdentity) {
	if m == nil || entry == nil || len(observed) == 0 {
		return
	}
	if sherpaFileIdentitiesEqual(entry.SherpaFileIdentities, observed) {
		return
	}
	if m.registry == nil {
		return
	}
	existing := m.registry.Get(entry.Engine, entry.Version)
	if existing == nil || !sameManagedPath(existing.BinaryPath, entry.BinaryPath) {
		return
	}
	if sherpaFileIdentitiesEqual(existing.SherpaFileIdentities, observed) {
		return
	}
	updated := cloneRegistryEntry(existing)
	updated.SherpaFileIdentities = cloneSherpaFileIdentities(observed)
	_ = m.registry.Put(updated)
}

func sherpaPackageFilesSHA256AndIdentities(root string, files []string) (map[string]string, map[string]SherpaFileIdentity, error) {
	digests := make(map[string]string, len(files))
	identities := make(map[string]SherpaFileIdentity, len(files))
	for _, name := range files {
		artifactPath := filepath.Join(root, name)
		before, err := sherpaFileIdentityOf(artifactPath)
		if err != nil {
			return nil, nil, err
		}
		digest, err := sha256File(artifactPath)
		if err != nil {
			return nil, nil, err
		}
		after, err := sherpaFileIdentityOf(artifactPath)
		if err != nil || before != after {
			return nil, nil, fmt.Errorf("sherpa-onnx package artifact %s changed during hashing", name)
		}
		digests[name] = digest
		identities[name] = after
	}
	return digests, identities, nil
}

func sherpaPackageFilesSHA256(root string, files []string) (map[string]string, error) {
	digests, _, err := sherpaPackageFilesSHA256AndIdentities(root, files)
	return digests, err
}
