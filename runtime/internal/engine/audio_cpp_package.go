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

const (
	AudioCppPackageVersion        = "0.9.6"
	AudioCppPackageCommit         = "04a37f2e80ff2dbcdd84cc67848a970bd02a73e0" // pragma: allowlist secret -- public source commit
	AudioCppPackageAssetName      = "audio-v0.9.6-bin-windows-x64-cuda13.3.zip"
	AudioCppPackageArchiveURL     = "https://github.com/0xShug0/audio.cpp/releases/download/v0.9.6/audio-v0.9.6-bin-windows-x64-cuda13.3.zip"
	AudioCppPackageArchiveSHA256  = "05e3f7ac7753992e57caeeb223af45669a85e4cd56a539f16453cdb3e78ef494" // pragma: allowlist secret -- public archive checksum
	AudioCppPackageArchiveBytes   = int64(282519671)
	AudioCppSelectedSourceVersion = "release-" + AudioCppPackageVersion + "@" + AudioCppPackageCommit
	AudioCppCLIExecutableName     = "audiocpp_cli.exe"
)

// Admit the exact dynamic CLI runtime, excluding the upstream server and tools.
var audioCppPackageAdmittedFiles = []string{
	AudioCppCLIExecutableName, "LICENSE",
	"msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll", "msvcp140_atomic_wait.dll", "msvcp140_codecvt_ids.dll",
	"vcruntime140.dll", "vcruntime140_1.dll", "vcruntime140_threads.dll",
	"ggml.dll", "ggml-base.dll", "ggml-cuda.dll", "ggml-cpu-x64.dll", "ggml-cpu-sse42.dll",
	"ggml-cpu-sandybridge.dll", "ggml-cpu-haswell.dll", "ggml-cpu-skylakex.dll", "ggml-cpu-cascadelake.dll",
	"ggml-cpu-cannonlake.dll", "ggml-cpu-icelake.dll", "ggml-cpu-alderlake.dll",
}

func (m *Manager) ensureAudioCppBinaryDependency(ctx context.Context, cfg EngineConfig) (EngineBinaryDependencyStatus, error) {
	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = AudioCppPackageVersion
	}
	if cfg.Version != AudioCppPackageVersion {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("unsupported audio.cpp package version %q", cfg.Version)
	}
	identity, err := AudioCppPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	if reason := m.registry.ConflictReason(EngineAudioCPP, cfg.Version); reason != "" {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("%w: engine=%s version=%s reason=%s", ErrEngineRegistryReconciliationRequired, EngineAudioCPP, cfg.Version, reason)
	}
	if entry := m.registry.Get(EngineAudioCPP, cfg.Version); entry != nil {
		if status, err := m.audioCppStatusFromRegistryEntryStrict(entry); err == nil {
			return status, nil
		}
		// Preserve the durable record until a verified replacement is ready to be
		// committed. Failed acquisition must not erase owner intent.
	}

	targetDir := engineVersionDir(m.baseDir, EngineAudioCPP, cfg.Version)
	tmpDir, err := os.MkdirTemp(m.baseDir, ".audio-cpp-package-*")
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("create audio.cpp package staging: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	archivePath := filepath.Join(tmpDir, identity.AssetName)
	archiveHash, err := acquireReleaseArchive(m.archiveContext(ctx), identity.ArchiveURL, identity.ArchiveSHA256, archivePath, downloadProgressFromContext(ctx))
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("download audio.cpp package: %w", err)
	}
	archiveInfo, err := os.Stat(archivePath)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("stat audio.cpp package archive: %w", err)
	}
	if archiveInfo.Size() != identity.ArchiveBytes {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("audio.cpp package archive size mismatch: expected=%d actual=%d", identity.ArchiveBytes, archiveInfo.Size())
	}
	if !strings.EqualFold(archiveHash, identity.ArchiveSHA256) {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("%w: expected=%s actual=%s", ErrEngineBinaryHashMismatch, identity.ArchiveSHA256, archiveHash)
	}

	admittedDir := filepath.Join(tmpDir, "admitted")
	if err := os.MkdirAll(admittedDir, 0o755); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("create audio.cpp admitted root: %w", err)
	}
	if err := extractAudioCppPackageFiles(archivePath, admittedDir, identity); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("extract admitted audio.cpp package files: %w", err)
	}
	for _, name := range identity.AdmittedFiles {
		if _, err := os.Stat(filepath.Join(admittedDir, name)); err != nil {
			return EngineBinaryDependencyStatus{}, fmt.Errorf("verify audio.cpp package artifact %s: %w", name, err)
		}
	}
	if err := installManagedBinaryPayload(targetDir, admittedDir); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("promote audio.cpp package: %w", err)
	}
	binaryPath := filepath.Join(targetDir, identity.ExecutableName)
	packageFileSHA256, packageFileIdentities, fileProofs, err := audioCppFilesSHA256AndIdentities(targetDir, identity.AdmittedFiles)
	if err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("hash promoted audio.cpp package: %w", err)
	}
	binarySHA256 := strings.TrimSpace(packageFileSHA256[identity.ExecutableName])
	if binarySHA256 == "" {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("promoted audio.cpp CLI digest missing")
	}
	if err := m.registry.Put(&RegistryEntry{
		Engine:                 EngineAudioCPP,
		Version:                cfg.Version,
		BinaryPath:             binaryPath,
		SHA256:                 identity.ArchiveSHA256,
		BinarySHA256:           binarySHA256,
		AudioCppFileSHA256:     packageFileSHA256,
		AudioCppFileIdentities: packageFileIdentities,
		Platform:               identity.Platform,
		AssetName:              identity.AssetName,
		AcceleratorPlane:       identity.AcceleratorPlane,
		InstalledAt:            time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("persist audio.cpp package registry entry: %w", err)
	}
	m.fileProofCache().setAll(fileProofs)
	reclaimConsumedReleaseArchive(m.archiveContext(ctx), identity.ArchiveSHA256)
	entry := m.registry.Get(EngineAudioCPP, cfg.Version)
	return m.audioCppStatusFromRegistryEntry(entry)
}

func extractAudioCppAdmittedPackageFiles(archivePath string, destination string) error {
	reader, err := zip.OpenReader(archivePath)
	if err != nil {
		return fmt.Errorf("open audio.cpp package archive: %w", err)
	}
	defer func() { _ = reader.Close() }()
	wanted := make(map[string]string, len(audioCppPackageAdmittedFiles))
	for _, name := range audioCppPackageAdmittedFiles {
		wanted[strings.ToLower(filepath.ToSlash(name))] = name
	}
	seen := make(map[string]bool, len(wanted))
	for _, file := range reader.File {
		archiveName := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(file.Name)), "./")
		targetName, admitted := wanted[strings.ToLower(archiveName)]
		if !admitted {
			continue
		}
		if seen[targetName] || file.FileInfo().IsDir() || file.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("audio.cpp package artifact %s is duplicated or not a regular file", targetName)
		}
		source, err := file.Open()
		if err != nil {
			return fmt.Errorf("open audio.cpp package artifact %s: %w", targetName, err)
		}
		target, err := os.OpenFile(filepath.Join(destination, targetName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, file.Mode().Perm())
		if err != nil {
			_ = source.Close()
			return fmt.Errorf("create audio.cpp package artifact %s: %w", targetName, err)
		}
		_, copyErr := io.Copy(target, source)
		closeTargetErr := target.Close()
		closeSourceErr := source.Close()
		if copyErr != nil || closeTargetErr != nil || closeSourceErr != nil {
			return fmt.Errorf("copy audio.cpp package artifact %s", targetName)
		}
		seen[targetName] = true
	}
	for _, name := range audioCppPackageAdmittedFiles {
		if !seen[name] {
			return fmt.Errorf("audio.cpp package artifact %s is missing", name)
		}
	}
	return nil
}

func (m *Manager) requireAudioCppBinaryDependency(cfg EngineConfig) (EngineConfig, error) {
	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = AudioCppPackageVersion
	}
	if m.registry == nil {
		return cfg, fmt.Errorf("%w: audio.cpp package registry unavailable", ErrEngineBinaryDependencyNotReady)
	}
	if reason := m.registry.ConflictReason(EngineAudioCPP, cfg.Version); reason != "" {
		return cfg, fmt.Errorf("%w: state=conflict; dependency_family=native-engine-package.audio-cpp; dependency_id=audio.cpp.package; reason=%s", ErrEngineRegistryReconciliationRequired, reason)
	}
	entry := m.registry.Get(EngineAudioCPP, cfg.Version)
	if entry == nil {
		return cfg, fmt.Errorf("%w: state=needs_confirmation; dependency_family=native-engine-package.audio-cpp; dependency_id=audio.cpp.package", ErrEngineBinaryDependencyNotReady)
	}
	if _, err := m.audioCppStatusFromRegistryEntry(entry); err != nil {
		return cfg, fmt.Errorf("%w: state=repair_required; dependency_family=native-engine-package.audio-cpp; dependency_id=audio.cpp.package; %v", ErrEngineBinaryDependencyNotReady, err)
	}
	cfg.BinaryPath = strings.TrimSpace(entry.BinaryPath)
	return cfg, nil
}

func (m *Manager) audioCppStatusFromRegistryEntry(entry *RegistryEntry) (EngineBinaryDependencyStatus, error) {
	return m.audioCppStatusFromRegistryEntryMode(entry, false)
}

func (m *Manager) audioCppStatusFromRegistryEntryStrict(entry *RegistryEntry) (EngineBinaryDependencyStatus, error) {
	return m.audioCppStatusFromRegistryEntryMode(entry, true)
}

func (m *Manager) audioCppStatusFromRegistryEntryMode(entry *RegistryEntry, forceFullHash bool) (EngineBinaryDependencyStatus, error) {
	if entry == nil || entry.Engine != EngineAudioCPP || strings.TrimSpace(entry.Version) != AudioCppPackageVersion {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("audio.cpp package registry entry is missing")
	}
	identity, err := AudioCppPackageForPlatform(currentGOOS() + "/" + currentGOARCH())
	if err != nil || entry.Platform != identity.Platform {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("audio.cpp package platform does not match the current host")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.SHA256), identity.ArchiveSHA256) || strings.TrimSpace(entry.AssetName) != identity.AssetName || strings.TrimSpace(entry.AcceleratorPlane) != identity.AcceleratorPlane {
		return EngineBinaryDependencyStatus{}, fmt.Errorf("audio.cpp package source identity mismatch")
	}
	size, err := verifyAudioCppRecordedFilesWithProofs(entry, identity, m.fileProofCache(), forceFullHash)
	if err != nil {
		return EngineBinaryDependencyStatus{}, err
	}
	return EngineBinaryDependencyStatus{
		Engine:           string(EngineAudioCPP),
		Version:          AudioCppPackageVersion,
		BinaryPath:       strings.TrimSpace(entry.BinaryPath),
		BinarySizeBytes:  size,
		SHA256:           identity.ArchiveSHA256,
		Platform:         identity.Platform,
		AssetName:        identity.AssetName,
		AcceleratorPlane: identity.AcceleratorPlane,
		Detail:           "audio.cpp v" + AudioCppPackageVersion + " official " + identity.Platform + " CLI package verified and promoted",
	}, nil
}

// verifyAudioCppRecordedFiles checks the installed payload strongly (full SHA-256)
// without granting execution to its version.
func verifyAudioCppRecordedFiles(entry *RegistryEntry, identity AudioCppPackageIdentity) (int64, error) {
	return verifyAudioCppRecordedFilesWithProofs(entry, identity, nil, true)
}

func verifyAudioCppRecordedFilesWithProofs(
	entry *RegistryEntry,
	identity AudioCppPackageIdentity,
	proofs *verifiedFileProofCache,
	forceFullHash bool,
) (int64, error) {
	binaryPath := filepath.Clean(strings.TrimSpace(entry.BinaryPath))
	if binaryPath == "" || filepath.Base(binaryPath) != identity.ExecutableName {
		return 0, fmt.Errorf("audio.cpp package binary path is missing")
	}
	root := filepath.Dir(binaryPath)
	if len(entry.AudioCppFileSHA256) != len(identity.AdmittedFiles) {
		return 0, fmt.Errorf("audio.cpp package file evidence is incomplete")
	}
	expectedBinarySHA := strings.TrimSpace(entry.BinarySHA256)
	if expectedBinarySHA == "" {
		return 0, fmt.Errorf("audio.cpp package binary SHA-256 evidence mismatch")
	}
	if !strings.EqualFold(strings.TrimSpace(entry.AudioCppFileSHA256[identity.ExecutableName]), expectedBinarySHA) {
		return 0, fmt.Errorf("audio.cpp package CLI evidence is inconsistent")
	}

	var binarySize int64
	newProofs := make(map[string]verifiedEngineFileProof)
	for _, name := range identity.AdmittedFiles {
		artifactPath := filepath.Clean(filepath.Join(root, name))
		info, err := os.Lstat(artifactPath)
		if err != nil {
			proofs.evictPaths([]string{artifactPath})
			return 0, fmt.Errorf("audio.cpp package artifact %s is missing: %w", name, err)
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			proofs.evictPaths([]string{artifactPath})
			return 0, fmt.Errorf("audio.cpp package artifact %s must be a regular non-symlink file", name)
		}
		if name == identity.ExecutableName {
			if identity.Platform == "darwin/arm64" && info.Mode().Perm()&0111 == 0 {
				proofs.evictPaths([]string{artifactPath})
				return 0, fmt.Errorf("audio.cpp CLI must be a regular executable non-symlink file")
			}
			binarySize = info.Size()
		}
		expectedDigest := strings.ToLower(strings.TrimSpace(entry.AudioCppFileSHA256[name]))
		if !isLowerHexSHA256(expectedDigest) {
			proofs.evictPaths([]string{artifactPath})
			return 0, fmt.Errorf("audio.cpp package artifact %s SHA-256 evidence mismatch", name)
		}

		observedIdentity, idErr := engineFileIdentityOf(artifactPath)
		if !forceFullHash && idErr == nil {
			if cached, ok := proofs.get(artifactPath); ok && cached.identity == observedIdentity && strings.EqualFold(cached.sha256, expectedDigest) {
				continue
			}
			if recorded, ok := entry.AudioCppFileIdentities[name]; ok && persistedFileIdentityMatches(recorded, observedIdentity) {
				newProofs[artifactPath] = verifiedEngineFileProof{
					identity: observedIdentity,
					sha256:   expectedDigest,
				}
				continue
			}
		}

		var digest string
		var digestErr error
		if proofs != nil {
			digest, digestErr = proofs.hash(context.Background(), artifactPath)
		} else {
			digest, digestErr = sha256File(artifactPath)
		}
		if digestErr != nil || !strings.EqualFold(digest, expectedDigest) {
			proofs.evictPaths([]string{artifactPath})
			return 0, fmt.Errorf("audio.cpp package artifact %s SHA-256 evidence mismatch", name)
		}
		if idErr == nil {
			if afterIdentity, afterErr := engineFileIdentityOf(artifactPath); afterErr == nil && afterIdentity == observedIdentity {
				newProofs[artifactPath] = verifiedEngineFileProof{
					identity: afterIdentity,
					sha256:   expectedDigest,
				}
			}
		}
	}
	for _, rejected := range []string{"audiocpp_server.exe", "audiocpp_server", "audiocpp_gguf", "tools", "model_specs"} {
		if _, err := os.Stat(filepath.Join(root, rejected)); err == nil {
			return 0, fmt.Errorf("audio.cpp package contains rejected product entrypoint %s", rejected)
		} else if !os.IsNotExist(err) {
			return 0, fmt.Errorf("verify rejected audio.cpp package entrypoint %s: %w", rejected, err)
		}
	}
	if len(newProofs) > 0 {
		proofs.setAll(newProofs)
	}
	return binarySize, nil
}

func persistedFileIdentityFromEngine(id engineFileIdentity) SherpaFileIdentity {
	return SherpaFileIdentity{
		Size:            id.size,
		ModTimeUnixNano: id.modTimeUnixNano,
		FileIdentity:    fmt.Sprintf("%x:%x", id.volume, id.index),
	}
}

func persistedFileIdentityMatches(recorded SherpaFileIdentity, observed engineFileIdentity) bool {
	if recorded.Size <= 0 || recorded.ModTimeUnixNano == 0 || strings.TrimSpace(recorded.FileIdentity) == "" {
		return false
	}
	return recorded.Size == observed.size &&
		recorded.ModTimeUnixNano == observed.modTimeUnixNano &&
		recorded.FileIdentity == fmt.Sprintf("%x:%x", observed.volume, observed.index)
}

func audioCppFilesSHA256AndIdentities(root string, files []string) (map[string]string, map[string]SherpaFileIdentity, map[string]verifiedEngineFileProof, error) {
	digests := make(map[string]string, len(files))
	identities := make(map[string]SherpaFileIdentity, len(files))
	proofs := make(map[string]verifiedEngineFileProof, len(files))
	for _, name := range files {
		artifactPath := filepath.Clean(filepath.Join(root, name))
		before, err := engineFileIdentityOf(artifactPath)
		if err != nil {
			return nil, nil, nil, err
		}
		digest, err := sha256File(artifactPath)
		if err != nil {
			return nil, nil, nil, err
		}
		after, err := engineFileIdentityOf(artifactPath)
		if err != nil || after != before {
			return nil, nil, nil, fmt.Errorf("audio.cpp package artifact %s changed during verification", name)
		}
		normalized := strings.ToLower(strings.TrimSpace(digest))
		digests[name] = normalized
		identities[name] = persistedFileIdentityFromEngine(after)
		proofs[artifactPath] = verifiedEngineFileProof{
			identity: after,
			sha256:   normalized,
		}
	}
	return digests, identities, proofs, nil
}

func audioCppPackageFileSHA256(root string) (map[string]string, error) {
	return audioCppFilesSHA256(root, audioCppPackageAdmittedFiles)
}

func audioCppFilesSHA256(root string, files []string) (map[string]string, error) {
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
