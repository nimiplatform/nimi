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

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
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
	s.recordVerifiedFileSHA256WithAsset(path, info, digest, generationDigest, "", true)
}

func (s *Service) recordVerifiedFileSHA256WithAsset(path string, info os.FileInfo, digest string, generationDigest string, modelAssetID string, persist bool) (persistedVerifiedFileProof, bool) {
	if s == nil || info == nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || strings.TrimSpace(digest) == "" {
		return persistedVerifiedFileProof{}, false
	}
	cleanPath := filepath.Clean(path)
	identity, statInfo, err := modelFileIdentityOf(cleanPath)
	if err != nil || !statInfo.Mode().IsRegular() || statInfo.Mode()&os.ModeSymlink != 0 ||
		statInfo.Size() != info.Size() || !statInfo.ModTime().Equal(info.ModTime()) {
		return persistedVerifiedFileProof{}, false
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
	trimmedAssetID := strings.TrimSpace(modelAssetID)
	s.mu.Lock()
	if trimmedAssetID == "" {
		trimmedAssetID = s.modelAssetIDForPathLocked(cleanPath)
	}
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
			modelAssetID:    trimmedAssetID,
		}
	}
	s.mu.Unlock()
	if generation == "" {
		return persistedVerifiedFileProof{}, false
	}
	s.seedEngineVerifiedFileProofs(engine.VerifiedFileProof{
		Path:            cleanPath,
		Volume:          identity.Volume,
		Index:           identity.Index,
		Size:            statInfo.Size(),
		ModTimeUnixNano: statInfo.ModTime().UnixNano(),
		SHA256:          normalizedDigest,
		ModelAssetID:    trimmedAssetID,
	})
	persisted := persistedVerifiedFileProof{
		Volume:          identity.Volume,
		Index:           identity.Index,
		Size:            statInfo.Size(),
		ModTimeUnixNano: statInfo.ModTime().UnixNano(),
		SHA256:          normalizedDigest,
		Generation:      generation,
		ModelAssetID:    trimmedAssetID,
	}
	if persist {
		s.recordPersistedFileProofs(map[string]persistedVerifiedFileProof{cleanPath: persisted})
	}
	return persisted, true
}

// cacheVerifiedModelAssetGeneration carries a digest proof produced by the
// confirmation/import flow into later Loadout resolution. verificationRoot is
// the pre-promotion directory when an atomic rename changed only the paths.
func (s *Service) cacheVerifiedModelAssetGeneration(asset *runtimev1.ModelAssetRecord, directory string, verificationRoot ...string) {
	if s == nil || asset == nil || strings.TrimSpace(asset.GetContentId()) == "" {
		return
	}
	assetID := strings.TrimSpace(asset.GetModelAssetId())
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
	engineProofs := make([]engine.VerifiedFileProof, 0, len(verified))
	persistedUpdates := make(map[string]persistedVerifiedFileProof, len(verified))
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
			modelAssetID:    assetID,
		}
		engineProofs = append(engineProofs, engine.VerifiedFileProof{
			Path:            file.path,
			Volume:          file.state.identity.Volume,
			Index:           file.state.identity.Index,
			Size:            file.state.size,
			ModTimeUnixNano: file.state.modTimeUnixNano,
			SHA256:          file.state.sha256,
			ModelAssetID:    assetID,
		})
		persistedUpdates[file.path] = persistedVerifiedFileProof{
			Volume:          file.state.identity.Volume,
			Index:           file.state.identity.Index,
			Size:            file.state.size,
			ModTimeUnixNano: file.state.modTimeUnixNano,
			SHA256:          file.state.sha256,
			Generation:      file.state.generationDigest,
			ModelAssetID:    assetID,
		}
	}
	s.mu.Unlock()
	s.seedEngineVerifiedFileProofs(engineProofs...)
	s.recordPersistedFileProofs(persistedUpdates)
}

// restoreVerifiedModelAssetGeneration rehydrates cached strong-verification
// proofs on startup ONLY when each file's current on-disk physical identity
// (volume/index, size, modTimeUnixNano) matches the persisted strong proof
// recorded by this environment. Legacy records without persisted file identity
// are left uncached so their first use runs one strong SHA-256 pass and
// backfills the persisted proof.
func (s *Service) restoreVerifiedModelAssetGeneration(asset *runtimev1.ModelAssetRecord, directory string) {
	if s == nil || asset == nil {
		return
	}
	assetID := strings.TrimSpace(asset.GetModelAssetId())
	s.mu.RLock()
	persistedMap := s.persistedFileProofs
	s.mu.RUnlock()
	if len(persistedMap) == 0 {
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
		path := filepath.Clean(filepath.Join(directory, filepath.FromSlash(file.GetRelativePath())))
		persisted, ok := persistedMap[path]
		if !ok {
			return
		}
		expectedGeneration := modelAssetFileVerificationGeneration(asset, file)
		expectedDigest := strings.ToLower(strings.TrimSpace(file.GetSha256()))
		if expectedGeneration == "" || expectedDigest == "" ||
			persisted.Generation != expectedGeneration ||
			!strings.EqualFold(persisted.SHA256, expectedDigest) ||
			persisted.Size != file.GetSizeBytes() {
			return
		}
		identity, info, err := modelFileIdentityOf(path)
		if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return
		}
		if !identity.valid() ||
			identity.Volume != persisted.Volume ||
			identity.Index != persisted.Index ||
			info.Size() != persisted.Size ||
			info.ModTime().UnixNano() != persisted.ModTimeUnixNano {
			return
		}
		verified = append(verified, verifiedFile{
			path: path,
			state: entryHashCacheState{
				identity:         identity,
				size:             info.Size(),
				modTimeUnixNano:  info.ModTime().UnixNano(),
				generationDigest: expectedGeneration,
				sha256:           expectedDigest,
			},
		})
	}
	engineProofs := make([]engine.VerifiedFileProof, 0, len(verified))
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
			modelAssetID:    assetID,
		}
		engineProofs = append(engineProofs, engine.VerifiedFileProof{
			Path:            file.path,
			Volume:          file.state.identity.Volume,
			Index:           file.state.identity.Index,
			Size:            file.state.size,
			ModTimeUnixNano: file.state.modTimeUnixNano,
			SHA256:          file.state.sha256,
			ModelAssetID:    assetID,
		})
	}
	s.mu.Unlock()
	s.seedEngineVerifiedFileProofs(engineProofs...)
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
