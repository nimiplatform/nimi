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

	"github.com/nimiplatform/nimi/runtime/internal/filedownload"
)

type releaseArchiveDirectoryKey struct{}

func (m *Manager) archiveContext(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if m.depsDir == "" {
		return ctx
	}
	return context.WithValue(ctx, releaseArchiveDirectoryKey{}, filepath.Join(m.depsDir, "release-archives"))
}

// The extractor always consumes its own staged file. A pre-seeded or existing
// release archive is reusable only when the copied bytes match the publisher's
// pinned digest. Fresh downloads go straight to the caller's staging file
// without retaining a duplicate archive copy in dependencies/release-archives.
func acquireReleaseArchive(ctx context.Context, url, expected, dest string, progress filedownload.ProgressFunc) (string, error) {
	expected = strings.ToLower(strings.TrimSpace(expected))
	dir, _ := ctx.Value(releaseArchiveDirectoryKey{}).(string)
	if dir == "" {
		return downloadURLToFileWithProgress(ctx, url, dest, progress)
	}
	if !isLowerHexSHA256(expected) {
		return "", ErrEngineBinaryHashMismatch
	}
	root, err := os.OpenRoot(dir)
	if err == nil {
		defer func() { _ = root.Close() }()
		source, openErr := root.Open(expected)
		if openErr == nil {
			defer func() { _ = source.Close() }()
			output, createErr := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
			if createErr != nil {
				return "", createErr
			}
			copyErr := copyReleaseArchive(ctx, source, output, expected)
			if copyErr = errors.Join(copyErr, output.Close()); copyErr != nil {
				return "", errors.Join(copyErr, os.Remove(dest))
			}
			return expected, nil
		}
		if !errors.Is(openErr, os.ErrNotExist) {
			return "", openErr
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	observed, err := downloadURLToFileWithProgress(ctx, url, dest, progress)
	if err != nil {
		return "", err
	}
	if !strings.EqualFold(observed, expected) {
		return "", fmt.Errorf("%w: %s", ErrEngineBinaryHashMismatch, filepath.Base(dest))
	}
	return strings.ToLower(strings.TrimSpace(observed)), nil
}

// reclaimConsumedReleaseArchive removes consumed release archives from
// dependencies/release-archives immediately after their extracted target has
// been verified and atomically promoted into environments/ or dependencies/.
// Symlinks and non-64-hex entries are never removed.
// @nimi-authority: rule.nimi.runtime.local-compute.r037
func reclaimConsumedReleaseArchive(ctx context.Context, digests ...string) {
	dir, _ := ctx.Value(releaseArchiveDirectoryKey{}).(string)
	if dir == "" || len(digests) == 0 {
		return
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return
	}
	defer func() { _ = root.Close() }()
	for _, raw := range digests {
		digest := strings.ToLower(strings.TrimSpace(raw))
		if !isLowerHexSHA256(digest) {
			continue
		}
		entryInfo, statErr := root.Lstat(digest)
		if statErr != nil || !entryInfo.Mode().IsRegular() || entryInfo.Mode()&os.ModeSymlink != 0 {
			continue
		}
		_ = root.Remove(digest)
	}
}

// sweepReleaseArchives removes stale `.archive-*` temporary files, retired
// (non-admitted) 64-hex archives, and admitted 64-hex archives whose target
// package is already promoted on this host. It never follows symlinks and
// preserves non-64-hex unknown user files (p-mig-007d).
// @nimi-authority: rule.nimi.runtime.local-compute.r037
func (m *Manager) sweepReleaseArchives() error {
	if m == nil || strings.TrimSpace(m.depsDir) == "" {
		return nil
	}
	dir := filepath.Join(m.depsDir, "release-archives")
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	defer func() { _ = root.Close() }()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return err
	}
	if len(entries) == 0 {
		return nil
	}
	var admitted map[string]bool
	var installed map[string]bool
	var sweepErr error
	for _, entry := range entries {
		name := entry.Name()
		isTemp := strings.HasPrefix(name, ".archive-")
		isDigest := isLowerHexSHA256(name)
		if !isTemp && !isDigest {
			continue
		}
		if isDigest {
			if admitted == nil {
				admitted = admittedReleaseArchiveDigests()
			}
			if admitted[name] {
				if installed == nil {
					installed = m.installedAdmittedArchiveDigests()
				}
				if !installed[name] {
					continue
				}
			}
		}
		entryInfo, statErr := root.Lstat(name)
		if errors.Is(statErr, os.ErrNotExist) {
			continue
		}
		if statErr != nil {
			sweepErr = errors.Join(sweepErr, statErr)
			continue
		}
		if !entryInfo.Mode().IsRegular() || entryInfo.Mode()&os.ModeSymlink != 0 {
			continue
		}
		if removeErr := root.Remove(name); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
			sweepErr = errors.Join(sweepErr, removeErr)
		}
	}
	return sweepErr
}

func isLowerHexSHA256(name string) bool {
	if len(name) != sha256.Size*2 || name != strings.ToLower(name) {
		return false
	}
	decoded, err := hex.DecodeString(name)
	return err == nil && len(decoded) == sha256.Size
}

func admittedReleaseArchiveDigests() map[string]bool {
	admitted := make(map[string]bool)
	add := func(raw string) {
		digest := strings.ToLower(strings.TrimSpace(raw))
		if isLowerHexSHA256(digest) {
			admitted[digest] = true
		}
	}
	for _, assetName := range []string{
		"llama-b12823-bin-win-cuda-12.4-x64.zip",
		"llama-b12823-bin-macos-arm64.tar.gz",
	} {
		if asset, err := llamaReleaseAssetByName(defaultLlamaVersion, assetName); err == nil {
			add(asset.SHA256)
		}
	}
	for _, platform := range []string{"windows/amd64", "darwin/arm64"} {
		if identity, err := AudioCppPackageForPlatform(platform); err == nil {
			add(identity.ArchiveSHA256)
		}
		if identity, err := ONNXRuntimePackageForPlatform(platform); err == nil {
			add(identity.ArchiveSHA256)
		}
		if identity, err := SherpaPackageForPlatform(platform); err == nil {
			add(identity.ArchiveSHA256)
			add(identity.ORTArchiveSHA256)
		}
	}
	for _, tuple := range [][2]string{{"windows", "amd64"}, {"darwin", "arm64"}} {
		if spec, err := mediaCodecSpecFor(tuple[0], tuple[1]); err == nil {
			for _, archive := range spec.archives {
				add(archive.sha256)
			}
		}
	}
	for _, spec := range managedUVArchiveSpecs {
		add(spec.SHA256)
	}
	add(nvidiaCUDAUserSpaceRuntimeManagedSource.ArchiveSHA256)
	add(nvidiaCUDA13UserSpaceRuntimeManagedSource.ArchiveSHA256)
	if specs, err := managedImageBackendPackageSpecsFromAuthority(); err == nil {
		for _, spec := range specs {
			add(spec.ArchiveSHA256)
		}
	}
	add(ESpeakNGWheelSHA256)
	return admitted
}

func (m *Manager) installedAdmittedArchiveDigests() map[string]bool {
	installed := make(map[string]bool)
	if m == nil {
		return installed
	}
	add := func(raw string) {
		digest := strings.ToLower(strings.TrimSpace(raw))
		if isLowerHexSHA256(digest) {
			installed[digest] = true
		}
	}
	platform := currentGOOS() + "/" + currentGOARCH()
	if m.registry != nil {
		if asset, err := llamaReleaseAsset(defaultLlamaVersion); err == nil {
			if entry := m.registry.Get(EngineLlama, defaultLlamaVersion); entry != nil &&
				verifyLlamaRegistryEntryWithCache(&m.llamaBundleCache, entry, asset.Name) == nil {
				add(asset.SHA256)
			}
		}
		if identity, err := AudioCppPackageForPlatform(platform); err == nil {
			if entry := m.registry.Get(EngineAudioCPP, AudioCppPackageVersion); entry != nil {
				if _, err := m.audioCppStatusFromRegistryEntry(entry); err == nil {
					add(identity.ArchiveSHA256)
				}
			}
		}
		if identity, err := ONNXRuntimePackageForPlatform(platform); err == nil {
			if entry := m.registry.Get(EngineONNXRuntime, ONNXRuntimePackageVersion); entry != nil {
				if _, err := m.onnxRuntimeStatusFromRegistryEntry(entry); err == nil {
					add(identity.ArchiveSHA256)
				}
			}
		}
		if identity, err := SherpaPackageForPlatform(platform); err == nil {
			if entry := m.registry.Get(EngineSherpaONNX, SherpaPackageVersion); entry != nil {
				if _, err := m.sherpaONNXStatusFromRegistryEntry(entry); err == nil {
					add(identity.ArchiveSHA256)
					add(identity.ORTArchiveSHA256)
				}
			}
		}
	}
	if m.depsDir != "" {
		if spec, ok := managedUVArchiveSpecForCurrentHost(); ok {
			if _, ok := verifiedManagedUVToolStatus(filepath.Join(m.depsDir, "uv"), spec); ok {
				add(spec.SHA256)
			}
		}
		if spec, err := mediaCodecSpecFor(currentGOOS(), currentGOARCH()); err == nil {
			target := filepath.Join(m.depsDir, "media-codec", spec.directory)
			if _, err := verifyHotMediaCodecStatus(target, spec, m.mediaCodecHotCache()); err == nil {
				for _, archive := range spec.archives {
					add(archive.sha256)
				}
			}
		}
		if currentGOOS() == "windows" && currentGOARCH() == "amd64" {
			if _, err := espeakNGStatus(filepath.Join(m.depsDir, "espeak-ng", ESpeakNGDependencyVersion)); err == nil {
				add(ESpeakNGWheelSHA256)
			}
		}
		for _, id := range []string{NVIDIACUDAUserSpaceRuntimeDependencyID, NVIDIACUDA13UserSpaceRuntimeDependencyID} {
			if spec, ok := sharedAcceleratorDependencySpecForID(id); ok {
				if _, ready, _ := verifiedManagedNVIDIACUDARuntimeRootForSpec(m.sharedAcceleratorDependenciesPath, spec); ready {
					add(spec.ManagedSource.ArchiveSHA256)
				}
			}
		}
	}
	if m.managedImageBackendsPath != "" {
		if specs, err := managedImageBackendPackageSpecsFromAuthority(); err == nil {
			for _, spec := range specs {
				if !spec.Supported || spec.OS != currentGOOS() || spec.Arch != currentGOARCH() || spec.InstallDirName == "" {
					continue
				}
				if _, _, err := verifyManagedImageBackendPackage(m.managedImageBackendsPath, spec.BackendName, spec); err == nil {
					add(spec.ArchiveSHA256)
				}
			}
		}
	}
	return installed
}

func copyReleaseArchive(ctx context.Context, source io.Reader, dest io.Writer, expected string) error {
	digest := sha256.New()
	target := io.MultiWriter(dest, digest)
	buffer := make([]byte, 256*1024)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, err := source.Read(buffer)
		if n > 0 {
			if _, writeErr := target.Write(buffer[:n]); writeErr != nil {
				return writeErr
			}
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
	}
	if hex.EncodeToString(digest.Sum(nil)) != expected {
		return ErrEngineBinaryHashMismatch
	}
	return nil
}
