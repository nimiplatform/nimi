package localservice

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const ggufMagicHeader = "GGUF"
const minManagedGGUFSizeBytes = 4 * 1024

// @nimi-authority: rule.nimi.runtime.local-compute.r029
func validateDownloadedModelFile(filePath, relativePath string) error {
	if !ggufmeta.IsGGUFExtension(relativePath) {
		return nil
	}
	file, err := os.Open(filePath)
	if err != nil {
		return fmt.Errorf("open downloaded GGUF: %w", err)
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil {
		return fmt.Errorf("inspect downloaded GGUF: %w", err)
	}
	if info.Mode().IsRegular() && info.Size() >= minManagedGGUFSizeBytes {
		var prefix [256]byte
		if _, err := io.ReadFull(file, prefix[:]); err != nil {
			return fmt.Errorf("read downloaded GGUF header: %w", err)
		}
		if bytes.HasPrefix(prefix[:], []byte(ggufMagicHeader)) && len(bytes.Trim(prefix[len(ggufMagicHeader):], "\x00")) > 0 {
			return nil
		}
	}
	return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOCAL_MANIFEST_INVALID,
		grpcerr.ReasonOptions{Message: "downloaded GGUF file has an invalid size or header"})
}

func computeFileSHA256(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = file.Close() }()
	hasher := sha256.New()
	if _, err := io.Copy(hasher, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hasher.Sum(nil)), nil
}

func modelAssetFileVerificationGeneration(asset *runtimev1.ModelAssetRecord, file *runtimev1.ModelAssetFile) string {
	if asset == nil || file == nil {
		return ""
	}
	return strings.TrimSpace(asset.GetContentId()) + "/" + strings.ToLower(strings.TrimSpace(file.GetSha256()))
}

func (s *Service) recordVerifiedFileSHA256(path string, info os.FileInfo, digest string, generationDigest string) {
	if s == nil || info == nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || strings.TrimSpace(digest) == "" {
		return
	}
	cleanPath := filepath.Clean(path)
	identity, statInfo, err := modelFileIdentityOf(cleanPath)
	if err != nil || !statInfo.Mode().IsRegular() || statInfo.Mode()&os.ModeSymlink != 0 ||
		statInfo.Size() != info.Size() || !statInfo.ModTime().Equal(info.ModTime()) {
		return
	}
	generation := strings.TrimSpace(generationDigest)
	normalizedDigest := strings.ToLower(strings.TrimSpace(digest))
	state := entryHashCacheState{
		identity:         identity,
		size:             statInfo.Size(),
		modTimeUnixNano:  statInfo.ModTime().UnixNano(),
		generationDigest: generation,
		sha256:           normalizedDigest,
	}
	s.mu.Lock()
	if s.entryHashCache == nil {
		s.entryHashCache = make(map[string]entryHashCacheState)
	}
	s.entryHashCache[cleanPath] = state
	if generation != "" {
		if s.admissionPayloadProofs == nil {
			s.admissionPayloadProofs = make(map[string]admissionPayloadProof)
		}
		s.admissionPayloadProofs[cleanPath] = admissionPayloadProof{
			identity:        identity,
			size:            statInfo.Size(),
			modTimeUnixNano: statInfo.ModTime().UnixNano(),
			generation:      generation,
			sha256:          normalizedDigest,
		}
	}
	s.mu.Unlock()
}

// cacheVerifiedModelAssetGeneration carries a digest proof produced by the
// confirmation/import flow into later Loadout resolution. verificationRoot is
// the pre-promotion directory when an atomic rename changed only the paths.
func (s *Service) cacheVerifiedModelAssetGeneration(asset *runtimev1.ModelAssetRecord, directory string, verificationRoot ...string) {
	if s == nil || asset == nil || strings.TrimSpace(asset.GetContentId()) == "" {
		return
	}
	proofRoot := directory
	if len(verificationRoot) > 0 && strings.TrimSpace(verificationRoot[0]) != "" {
		proofRoot = verificationRoot[0]
	}
	type verifiedFile struct {
		path  string
		state entryHashCacheState
	}
	verified := make([]verifiedFile, 0, len(asset.GetFiles()))
	for _, file := range asset.GetFiles() {
		if file == nil || !safeModelAssetRelativePath(file.GetRelativePath()) {
			return
		}
		relative := filepath.FromSlash(file.GetRelativePath())
		path := filepath.Join(directory, relative)
		proofPath := filepath.Clean(filepath.Join(proofRoot, relative))
		identity, info, err := modelFileIdentityOf(path)
		if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Size() != file.GetSizeBytes() {
			return
		}
		s.mu.RLock()
		proof, ok := s.entryHashCache[proofPath]
		s.mu.RUnlock()
		declaredDigest := strings.ToLower(strings.TrimSpace(file.GetSha256()))
		if !ok || proof.size != info.Size() || proof.modTimeUnixNano != info.ModTime().UnixNano() || proof.sha256 != declaredDigest {
			return
		}
		proof.identity = identity
		proof.generationDigest = modelAssetFileVerificationGeneration(asset, file)
		verified = append(verified, verifiedFile{path: filepath.Clean(path), state: proof})
	}
	s.mu.Lock()
	if s.entryHashCache == nil {
		s.entryHashCache = make(map[string]entryHashCacheState)
	}
	if s.admissionPayloadProofs == nil {
		s.admissionPayloadProofs = make(map[string]admissionPayloadProof)
	}
	for _, file := range verified {
		s.entryHashCache[file.path] = file.state
		s.admissionPayloadProofs[file.path] = admissionPayloadProof{
			identity:        file.state.identity,
			size:            file.state.size,
			modTimeUnixNano: file.state.modTimeUnixNano,
			generation:      file.state.generationDigest,
			sha256:          file.state.sha256,
		}
	}
	s.mu.Unlock()
}

// restoreVerifiedModelAssetGeneration rehydrates the persisted verification
// fact recorded after import/adoption. A file modified after that fact has an
// mtime newer than LatestIntegrityCheckedAt and is deliberately not cached.
func (s *Service) restoreVerifiedModelAssetGeneration(asset *runtimev1.ModelAssetRecord, directory string) {
	if s == nil || asset == nil {
		return
	}
	verifiedAt, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(asset.GetLatestIntegrityCheckedAt()))
	if err != nil {
		return
	}
	type verifiedFile struct {
		path  string
		state entryHashCacheState
	}
	verified := make([]verifiedFile, 0, len(asset.GetFiles()))
	for _, file := range asset.GetFiles() {
		if file == nil || !safeModelAssetRelativePath(file.GetRelativePath()) {
			return
		}
		path := filepath.Join(directory, filepath.FromSlash(file.GetRelativePath()))
		identity, info, err := modelFileIdentityOf(path)
		if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 ||
			info.Size() != file.GetSizeBytes() || info.ModTime().After(verifiedAt) {
			return
		}
		verified = append(verified, verifiedFile{
			path: filepath.Clean(path),
			state: entryHashCacheState{
				identity:         identity,
				size:             info.Size(),
				modTimeUnixNano:  info.ModTime().UnixNano(),
				generationDigest: modelAssetFileVerificationGeneration(asset, file),
				sha256:           strings.ToLower(strings.TrimSpace(file.GetSha256())),
			},
		})
	}
	s.mu.Lock()
	if s.entryHashCache == nil {
		s.entryHashCache = make(map[string]entryHashCacheState)
	}
	if s.admissionPayloadProofs == nil {
		s.admissionPayloadProofs = make(map[string]admissionPayloadProof)
	}
	for _, file := range verified {
		s.entryHashCache[file.path] = file.state
		s.admissionPayloadProofs[file.path] = admissionPayloadProof{
			identity:        file.state.identity,
			size:            file.state.size,
			modTimeUnixNano: file.state.modTimeUnixNano,
			generation:      file.state.generationDigest,
			sha256:          file.state.sha256,
		}
	}
	s.mu.Unlock()
}

func (s *Service) cachedFileSHA256(ctx context.Context, path string, info os.FileInfo, generationDigest string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	cacheKey := filepath.Clean(strings.TrimSpace(path))
	identity, statInfo, err := modelFileIdentityOf(cacheKey)
	if err != nil {
		return "", err
	}
	if !statInfo.Mode().IsRegular() || statInfo.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("file is not a direct regular file: %s", cacheKey)
	}
	if info == nil {
		info = statInfo
	}
	generation := strings.TrimSpace(generationDigest)
	modTimeUnixNano := statInfo.ModTime().UnixNano()
	size := statInfo.Size()
	s.mu.RLock()
	cached, ok := s.entryHashCache[cacheKey]
	s.mu.RUnlock()
	if ok && cached.identity == identity && cached.size == size && cached.modTimeUnixNano == modTimeUnixNano &&
		cached.generationDigest == generation && strings.TrimSpace(cached.sha256) != "" {
		return cached.sha256, nil
	}
	return s.freshFileSHA256Context(ctx, cacheKey, statInfo, generation)
}

// freshFileSHA256 deliberately bypasses entryHashCache: it rereads the payload
// even when file identity, size, and mtime match a previously verified
// generation.
func (s *Service) freshFileSHA256(path string, info os.FileInfo, generationDigest string) (string, error) {
	return s.freshFileSHA256Context(context.Background(), path, info, generationDigest)
}

// freshFileSHA256Context computes a fresh strong SHA-256 digest and updates
// entryHashCache only after confirming the file identity, size, mode, and mtime
// stayed stable across the read.
func (s *Service) freshFileSHA256Context(ctx context.Context, path string, info os.FileInfo, generationDigest string) (string, error) {
	cacheKey := filepath.Clean(strings.TrimSpace(path))
	identity, statInfo, err := modelFileIdentityOf(cacheKey)
	if err != nil {
		return "", err
	}
	if info == nil {
		info = statInfo
	}
	generation := strings.TrimSpace(generationDigest)
	modTimeUnixNano := info.ModTime().UnixNano()
	size := info.Size()
	s.mu.RLock()
	hasher := s.entryFileSHA256
	s.mu.RUnlock()
	var sum string
	if hasher != nil {
		sum, err = hasher(cacheKey)
	} else {
		sum, err = computeFileSHA256Context(ctx, cacheKey)
	}
	if err != nil {
		return "", err
	}
	verifiedIdentity, verifiedInfo, err := modelFileIdentityOf(cacheKey)
	if err != nil {
		return "", err
	}
	if verifiedIdentity != identity || verifiedInfo.Size() != size || verifiedInfo.ModTime().UnixNano() != modTimeUnixNano || verifiedInfo.Mode() != info.Mode() {
		return "", fmt.Errorf("file changed during sha256 verification: %s", cacheKey)
	}
	s.mu.Lock()
	if s.entryHashCache == nil {
		s.entryHashCache = make(map[string]entryHashCacheState)
	}
	s.entryHashCache[cacheKey] = entryHashCacheState{
		identity:         verifiedIdentity,
		size:             size,
		modTimeUnixNano:  modTimeUnixNano,
		generationDigest: generation,
		sha256:           sum,
	}
	s.mu.Unlock()
	return sum, nil
}
