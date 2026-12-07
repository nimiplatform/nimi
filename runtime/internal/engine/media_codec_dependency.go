package engine

import (
	"archive/zip"
	"context"
	_ "embed"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/videomedia"
)

const MediaCodecDependencyID = "ffmpeg.codec"

//go:embed assets/media-codec-LICENSE.txt
var mediaCodecLicense string

type mediaCodecArchive struct {
	url, sha256 string
	bytes       int64
	files       map[string]string
}
type mediaCodecSpec struct {
	version, directory, suffix string
	archives                   []mediaCodecArchive
	hashes                     map[string]string
}
type MediaCodecDependencyStatus struct {
	Version, CanonicalRoot string
	VerifiedArtifacts      []string
	Hashes                 map[string]string
}

type verifiedMediaCodecRun struct {
	version         string
	ffmpegIdentity  engineFileIdentity
	ffprobeIdentity engineFileIdentity
}

type mediaCodecHotCache struct {
	mu         sync.RWMutex
	fileProofs map[string]verifiedEngineFileProof
	runProofs  map[string]verifiedMediaCodecRun
}

const maxMediaCodecHotCacheEntries = 32

func (c *mediaCodecHotCache) getFile(path string) (verifiedEngineFileProof, bool) {
	if c == nil {
		return verifiedEngineFileProof{}, false
	}
	clean := filepath.Clean(strings.TrimSpace(path))
	c.mu.RLock()
	proof, ok := c.fileProofs[clean]
	c.mu.RUnlock()
	return proof, ok
}

func (c *mediaCodecHotCache) recordFile(path string, identity engineFileIdentity, hash string) {
	if c == nil {
		return
	}
	clean := filepath.Clean(strings.TrimSpace(path))
	normalized := strings.ToLower(strings.TrimSpace(hash))
	if clean == "" || normalized == "" {
		return
	}
	c.mu.Lock()
	if c.fileProofs == nil || len(c.fileProofs) >= maxMediaCodecHotCacheEntries {
		c.fileProofs = make(map[string]verifiedEngineFileProof)
	}
	c.fileProofs[clean] = verifiedEngineFileProof{identity: identity, sha256: normalized}
	c.mu.Unlock()
}

func (c *mediaCodecHotCache) evictFile(path string) {
	if c == nil {
		return
	}
	clean := filepath.Clean(strings.TrimSpace(path))
	c.mu.Lock()
	delete(c.fileProofs, clean)
	c.mu.Unlock()
}

func (c *mediaCodecHotCache) hasRunProof(root, version string, ffmpegID, ffprobeID engineFileIdentity) bool {
	if c == nil {
		return false
	}
	clean := filepath.Clean(strings.TrimSpace(root))
	c.mu.RLock()
	proof, ok := c.runProofs[clean]
	c.mu.RUnlock()
	return ok && proof.version == version && proof.ffmpegIdentity == ffmpegID && proof.ffprobeIdentity == ffprobeID
}

func (c *mediaCodecHotCache) recordRunProof(root, version string, ffmpegID, ffprobeID engineFileIdentity) {
	if c == nil {
		return
	}
	clean := filepath.Clean(strings.TrimSpace(root))
	if clean == "" {
		return
	}
	c.mu.Lock()
	if c.runProofs == nil || len(c.runProofs) >= maxMediaCodecHotCacheEntries {
		c.runProofs = make(map[string]verifiedMediaCodecRun)
	}
	c.runProofs[clean] = verifiedMediaCodecRun{
		version:         version,
		ffmpegIdentity:  ffmpegID,
		ffprobeIdentity: ffprobeID,
	}
	c.mu.Unlock()
}

func (c *mediaCodecHotCache) evictRoot(root string) {
	if c == nil {
		return
	}
	clean := filepath.Clean(strings.TrimSpace(root))
	prefix := clean + string(filepath.Separator)
	c.mu.Lock()
	delete(c.runProofs, clean)
	for path := range c.fileProofs {
		if path == clean || strings.HasPrefix(path, prefix) {
			delete(c.fileProofs, path)
		}
	}
	c.mu.Unlock()
}

// Release URLs are immutable build identities, never a rolling latest alias.
// Sources: https://www.gyan.dev/ffmpeg/builds/ and https://ffmpeg.martin-riedl.de/.
// Both selected builds identify as GPLv3+; notices accompany the managed tools.
func mediaCodecSpecFor(goos, goarch string) (mediaCodecSpec, error) {
	switch goos + "/" + goarch {
	case "windows/amd64":
		return mediaCodecSpec{version: "9.0.2-gyan", directory: "ffmpeg-9.0.2-windows-amd64", suffix: ".exe", archives: []mediaCodecArchive{{
			url: "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.zip", sha256: "60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba", bytes: 114768076, // pragma: allowlist secret -- public archive checksum
			files: map[string]string{"ffmpeg-9.0.2-essentials_build/bin/ffmpeg.exe": "bin/ffmpeg.exe", "ffmpeg-9.0.2-essentials_build/bin/ffprobe.exe": "bin/ffprobe.exe", "ffmpeg-9.0.2-essentials_build/README.txt": "upstream-README.txt"},
		}}, hashes: map[string]string{"bin/ffmpeg.exe": "3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec", "bin/ffprobe.exe": "f0d36ecbbdd3bcfac3efa078c96c7271c2e68b3810595552ac3b7f17e9a65c52"}}, nil
	case "darwin/arm64":
		return mediaCodecSpec{version: "9.0.2-martin-riedl-1789931890", directory: "ffmpeg-9.0.2-darwin-arm64", archives: []mediaCodecArchive{
			{url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1789931890_9.0.2/ffmpeg.zip", sha256: "c8ed4c4e6978a03c485edbfe4e0a5dc2380f8a30bba5150531b31b094492d924", bytes: 28395699, files: map[string]string{"ffmpeg": "bin/ffmpeg"}},
			{url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1789931890_9.0.2/ffprobe.zip", sha256: "fcbe839537485eaee7a7a8bc5cbc0f90d53617e80943e8a5b2e31cb851197ea6", bytes: 28317701, files: map[string]string{"ffprobe": "bin/ffprobe"}},
		}, hashes: map[string]string{"bin/ffmpeg": "2e11c6f90993cdb79fff84d3f90044d28316b310e75b3e030cfc9a54f2c9d384", "bin/ffprobe": "2738aa46a7f9acbc8ab09a6715554c90f7de603171ac403726765685df6a0059"}}, nil
	default:
		return mediaCodecSpec{}, fmt.Errorf("managed media codec unsupported on %s/%s", goos, goarch)
	}
}

func MediaCodecVersionMatches(goos, goarch, version string) bool {
	spec, err := mediaCodecSpecFor(goos, goarch)
	return err == nil && version == spec.version
}

func MediaCodecSupported(goos, goarch string) bool {
	_, err := mediaCodecSpecFor(goos, goarch)
	return err == nil
}

// ResolveMediaCodecDependency is read-only: ordinary requests never download.
// Strong SHA-256 verification and codec execution checks run at install,
// Check & Sync, or whenever a binary's canonical file identity changes; warm
// hot-path calls verify canonical path + (dev/ino, size, mtime) without
// rehashing the 80-115 MB binaries on every request.
func (m *Manager) ResolveMediaCodecDependency(ctx context.Context) (string, string, error) {
	if err := m.verifyExecutionState(); err != nil {
		return "", "", err
	}
	spec, err := mediaCodecSpecFor(currentGOOS(), currentGOARCH())
	if err != nil {
		return "", "", err
	}
	root := filepath.Join(m.depsDir, "media-codec", spec.directory)
	cache := m.mediaCodecHotCache()
	if _, err := verifyHotMediaCodecStatus(root, spec, cache); err != nil {
		return "", "", err
	}
	ffmpeg, probe := filepath.Join(root, "bin", "ffmpeg"+spec.suffix), filepath.Join(root, "bin", "ffprobe"+spec.suffix)
	ffmpegID, ffmpegErr := engineFileIdentityOf(ffmpeg)
	probeID, probeErr := engineFileIdentityOf(probe)
	if ffmpegErr == nil && probeErr == nil && cache.hasRunProof(root, spec.version, ffmpegID, probeID) {
		return ffmpeg, probe, nil
	}
	if err := videomedia.VerifyCodecRuns(ctx, ffmpeg, probe); err != nil {
		cache.evictRoot(root)
		return "", "", err
	}
	if ffmpegErr == nil && probeErr == nil {
		cache.recordRunProof(root, spec.version, ffmpegID, probeID)
	}
	return ffmpeg, probe, nil
}

// The captured PCM consumers decode with ffmpeg. Canonical rate/channel
// conversion and speech PCM decoding do not run ffprobe.
// Strong SHA-256 verification runs at install, Check & Sync, or whenever the
// captured ffmpeg binary has not yet been verified or its canonical file
// identity (dev/ino or volume/index, size, mtime) changed.
func verifyCapturedMediaCodecProcessor(ctx context.Context, codec *capabilitydriver.MediaCodecInvocationPlan, cache *mediaCodecHotCache) (*audiomedia.Processor, error) {
	return verifyCapturedMediaCodecProcessorWithHasher(ctx, codec, cache, hashInvocationContentFileContext)
}

func verifyCapturedMediaCodecProcessorWithHasher(
	ctx context.Context,
	codec *capabilitydriver.MediaCodecInvocationPlan,
	cache *mediaCodecHotCache,
	hasher func(context.Context, string) (string, error),
) (*audiomedia.Processor, error) {
	if err := capabilitydriver.ValidateMediaCodecInvocationPlan(codec); err != nil {
		return nil, err
	}
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	identity, err := engineFileIdentityOf(codec.FFmpegPath)
	if err != nil {
		return nil, fmt.Errorf("verify captured ffmpeg: %w", err)
	}
	verified := false
	if cache != nil {
		if proof, ok := cache.getFile(codec.FFmpegPath); ok && proof.identity == identity && strings.EqualFold(proof.sha256, codec.FFmpegSHA256) {
			verified = true
		}
	}
	if !verified {
		digest, err := hasher(ctx, codec.FFmpegPath)
		if err != nil {
			return nil, fmt.Errorf("verify captured ffmpeg: %w", err)
		}
		if !strings.EqualFold(digest, codec.FFmpegSHA256) {
			if cache != nil {
				cache.evictFile(codec.FFmpegPath)
			}
			return nil, fmt.Errorf("captured ffmpeg content mismatch")
		}
		afterIdentity, err := engineFileIdentityOf(codec.FFmpegPath)
		if err != nil {
			return nil, fmt.Errorf("verify captured ffmpeg: %w", err)
		}
		if afterIdentity != identity {
			if cache != nil {
				cache.evictFile(codec.FFmpegPath)
			}
			return nil, fmt.Errorf("captured ffmpeg changed during verification")
		}
		if cache != nil {
			cache.recordFile(codec.FFmpegPath, afterIdentity, digest)
		}
	}
	processor, err := audiomedia.New(codec.FFmpegPath, codec.FFprobePath)
	if err != nil {
		return nil, fmt.Errorf("construct captured media codec processor: %w", err)
	}
	return processor, nil
}

// @nimi-authority: rule.nimi.runtime.local-compute.media-codec-dependency
// Called only by the explicit RuntimeLocalService dependency job executor.
func (m *Manager) EnsureMediaCodecDependency(ctx context.Context) (MediaCodecDependencyStatus, error) {
	if err := m.verifyExecutionState(); err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	spec, err := mediaCodecSpecFor(currentGOOS(), currentGOARCH())
	if err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	m.mediaCodecMu.Lock()
	defer m.mediaCodecMu.Unlock()
	if err := ctx.Err(); err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	target := filepath.Join(m.depsDir, "media-codec", spec.directory)
	cache := m.mediaCodecHotCache()
	if status, err := mediaCodecStatus(target, spec, cache); err == nil {
		ffmpeg, probe := filepath.Join(target, "bin", "ffmpeg"+spec.suffix), filepath.Join(target, "bin", "ffprobe"+spec.suffix)
		if err := videomedia.VerifyCodecRuns(ctx, ffmpeg, probe); err == nil {
			if fID, fErr := engineFileIdentityOf(ffmpeg); fErr == nil {
				if pID, pErr := engineFileIdentityOf(probe); pErr == nil {
					cache.recordRunProof(target, spec.version, fID, pID)
				}
			}
			return status, nil
		}
	}
	cache.evictRoot(target)
	stage, err := os.MkdirTemp(m.depsDir, ".media-codec-*")
	if err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	defer func() { _ = os.RemoveAll(stage) }()
	payload := filepath.Join(stage, "payload")
	for index, archive := range spec.archives {
		file := filepath.Join(stage, fmt.Sprintf("%d.zip", index))
		hash, err := acquireReleaseArchive(m.archiveContext(ctx), archive.url, archive.sha256, file, downloadProgressFromContext(ctx))
		if err != nil {
			return MediaCodecDependencyStatus{}, err
		}
		stat, err := os.Stat(file)
		if err != nil || stat.Size() != archive.bytes || hash != archive.sha256 {
			return MediaCodecDependencyStatus{}, fmt.Errorf("media codec archive identity mismatch")
		}
		if err := extractMediaCodecArchive(file, payload, archive.files); err != nil {
			return MediaCodecDependencyStatus{}, err
		}
	}
	if err := os.WriteFile(filepath.Join(payload, "LICENSE.txt"), []byte(mediaCodecLicense), 0644); err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	notices := "FFmpeg " + spec.version + " — GPL-3.0-or-later\nFFmpeg source: https://github.com/FFmpeg/FFmpeg\nBuild sources: https://git.martin-riedl.de/ffmpeg/build-script and https://www.gyan.dev/ffmpeg/builds/\n"
	for _, a := range spec.archives {
		notices += "Source: " + a.url + "\nSHA256: " + a.sha256 + "\n"
	}
	if err := os.WriteFile(filepath.Join(payload, "NOTICE.txt"), []byte(notices), 0644); err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	if _, err := mediaCodecStatus(payload, spec, nil); err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	if err := videomedia.VerifyCodecRuns(ctx, filepath.Join(payload, "bin", "ffmpeg"+spec.suffix), filepath.Join(payload, "bin", "ffprobe"+spec.suffix)); err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	if err := installManagedBinaryPayload(target, payload); err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	status, err := mediaCodecStatus(target, spec, cache)
	if err != nil {
		return MediaCodecDependencyStatus{}, err
	}
	archiveCtx := m.archiveContext(ctx)
	for _, archive := range spec.archives {
		reclaimConsumedReleaseArchive(archiveCtx, archive.sha256)
	}
	ffmpeg, probe := filepath.Join(target, "bin", "ffmpeg"+spec.suffix), filepath.Join(target, "bin", "ffprobe"+spec.suffix)
	if fID, fErr := engineFileIdentityOf(ffmpeg); fErr == nil {
		if pID, pErr := engineFileIdentityOf(probe); pErr == nil {
			cache.recordRunProof(target, spec.version, fID, pID)
		}
	}
	return status, nil
}

// mediaCodecStatus performs strong SHA-256 verification of every managed media
// codec binary at install, repair, and explicit Check & Sync boundaries,
// refreshing the hot-path identity cache on success and evicting it on mismatch.
func mediaCodecStatus(root string, spec mediaCodecSpec, cache *mediaCodecHotCache) (MediaCodecDependencyStatus, error) {
	status := MediaCodecDependencyStatus{Version: spec.version, CanonicalRoot: root, Hashes: map[string]string{}}
	for relative, expected := range spec.hashes {
		path := filepath.Join(root, filepath.FromSlash(relative))
		identity, err := engineFileIdentityOf(path)
		if err != nil {
			cache.evictRoot(root)
			return MediaCodecDependencyStatus{}, fmt.Errorf("managed media codec artifact unavailable: %s", relative)
		}
		hash, err := sha256File(path)
		if err != nil || !strings.EqualFold(hash, expected) {
			cache.evictRoot(root)
			return MediaCodecDependencyStatus{}, fmt.Errorf("managed media codec artifact identity mismatch: %s", relative)
		}
		afterIdentity, err := engineFileIdentityOf(path)
		if err != nil || afterIdentity != identity {
			cache.evictRoot(root)
			return MediaCodecDependencyStatus{}, fmt.Errorf("managed media codec artifact changed during verification: %s", relative)
		}
		cache.recordFile(path, afterIdentity, hash)
		status.VerifiedArtifacts = append(status.VerifiedArtifacts, path)
		status.Hashes[relative] = hash
	}
	return status, nil
}

// verifyHotMediaCodecStatus verifies managed media codec artifacts on the hot
// path using canonical path + file identity (dev/ino or volume/index, size,
// mtime), falling back to strong SHA-256 verification whenever an artifact is
// uncached or its file identity changed.
func verifyHotMediaCodecStatus(root string, spec mediaCodecSpec, cache *mediaCodecHotCache) (MediaCodecDependencyStatus, error) {
	return verifyHotMediaCodecStatusWithHasher(root, spec, cache, sha256File)
}

func verifyHotMediaCodecStatusWithHasher(
	root string,
	spec mediaCodecSpec,
	cache *mediaCodecHotCache,
	hasher func(string) (string, error),
) (MediaCodecDependencyStatus, error) {
	status := MediaCodecDependencyStatus{Version: spec.version, CanonicalRoot: root, Hashes: map[string]string{}}
	for relative, expected := range spec.hashes {
		path := filepath.Join(root, filepath.FromSlash(relative))
		identity, err := engineFileIdentityOf(path)
		if err != nil {
			if cache != nil {
				cache.evictRoot(root)
			}
			return MediaCodecDependencyStatus{}, fmt.Errorf("managed media codec artifact unavailable: %s", relative)
		}
		if cache != nil {
			if proof, ok := cache.getFile(path); ok && proof.identity == identity && strings.EqualFold(proof.sha256, expected) {
				status.VerifiedArtifacts = append(status.VerifiedArtifacts, path)
				status.Hashes[relative] = proof.sha256
				continue
			}
		}
		hash, err := hasher(path)
		if err != nil || !strings.EqualFold(hash, expected) {
			if cache != nil {
				cache.evictRoot(root)
			}
			return MediaCodecDependencyStatus{}, fmt.Errorf("managed media codec artifact identity mismatch: %s", relative)
		}
		afterIdentity, err := engineFileIdentityOf(path)
		if err != nil || afterIdentity != identity {
			if cache != nil {
				cache.evictRoot(root)
			}
			return MediaCodecDependencyStatus{}, fmt.Errorf("managed media codec artifact changed during verification: %s", relative)
		}
		if cache != nil {
			cache.recordFile(path, afterIdentity, hash)
		}
		status.VerifiedArtifacts = append(status.VerifiedArtifacts, path)
		status.Hashes[relative] = hash
	}
	return status, nil
}

func extractMediaCodecArchive(file, root string, files map[string]string) error {
	archive, err := zip.OpenReader(file)
	if err != nil {
		return err
	}
	defer func() { _ = archive.Close() }()
	found := map[string]bool{}
	for _, entry := range archive.File {
		relative, ok := files[entry.Name]
		if !ok {
			continue
		}
		if found[relative] || !entry.Mode().IsRegular() || entry.UncompressedSize64 > 256<<20 || strings.Contains(relative, "..") || filepath.IsAbs(relative) {
			return fmt.Errorf("invalid media codec archive entry")
		}
		found[relative] = true
		target := filepath.Join(root, filepath.FromSlash(relative))
		if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
			return err
		}
		input, err := entry.Open()
		if err != nil {
			return err
		}
		output, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0755)
		if err != nil {
			_ = input.Close()
			return err
		}
		_, copyErr := io.Copy(output, input)
		_ = input.Close()
		closeErr := output.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	if len(found) != len(files) {
		return fmt.Errorf("media codec archive missing required files")
	}
	return nil
}
