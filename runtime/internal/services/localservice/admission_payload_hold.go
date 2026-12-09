package localservice

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/fileio"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/modelassetintegrity"
)

// Proofs distinguish separate file generations even if the filesystem recycles an inode.
// Deletion and link accounting use only the physical modelFileIdentity.
type proofFileIdentity struct {
	modelFileIdentity
	stamp string
}

func (s *Service) proofFileIdentityOf(path string) (proofFileIdentity, os.FileInfo, error) {
	id, info, err := modelFileIdentityOf(path)
	if err != nil {
		return proofFileIdentity{}, nil, err
	}
	stamp := modelassetintegrity.FileStamp(path, info)
	if stamp == "" {
		stamp, err = s.proofPins.Observe(path, info)
	}
	return proofFileIdentity{modelFileIdentity: id, stamp: stamp}, info, err
}

// admissionPayloadProof binds a strong SHA-256 verification made at ingestion,
// download, import, Check & Sync, or first admission to one canonical regular
// file's physical identity (dev/ino on Unix, volume/index on Windows), size,
// modification time, and verification generation. Managed ModelAsset mutations
// clear all proofs and advance admissionProofGen immediately.
type admissionPayloadProof struct {
	identity        proofFileIdentity
	size            int64
	modTimeUnixNano int64
	generation      string
	sha256          string
	modelAssetID    string
}

// admittedPayload is one payload verification produced for a Job admission.
// When fromCache is true, proofGen records the service's admissionProofGen at
// lookup time so any intervening managed ModelAsset mutation invalidates reuse
// before the locked capture accepts it.
type admittedPayload struct {
	identity        proofFileIdentity
	size            int64
	modTimeUnixNano int64
	generation      string
	sha256          string
	fromCache       bool
	proofGen        uint64
}

// admissionPass carries the verifications one admission made before it took
// the mutation locks. The locked capture accepts one only when the canonical
// path still matches the same file identity, size, mtime, and generation (and
// no managed mutation invalidated a cached lookup).
type admissionPass map[string]admittedPayload

func (pass admissionPass) close() {
	for key := range pass {
		delete(pass, key)
	}
}

func admissionPayloadKey(path string) string {
	return filepath.Clean(strings.TrimSpace(path))
}

// @nimi-authority: rule.nimi.runtime.local-compute.r100
// verifyAdmissionPayload verifies one bound payload for Local Job admission and
// returns its digest with the file identity it verified. Across macOS, Linux,
// and Windows, a prior strong SHA-256 verification (from import, download,
// Check & Sync, startup restore, or earlier admission) is reused on the hot
// path when the canonical non-symlink path still matches the same physical file
// identity (dev/ino or volume/index), size, mtime, and verification generation.
// Uncached, invalidated, or changed files are hashed cleanly.
func (s *Service) verifyAdmissionPayload(ctx context.Context, path string, _ os.FileInfo, generationDigest string) (admittedPayload, error) {
	if err := ctx.Err(); err != nil {
		return admittedPayload{}, err
	}
	key := admissionPayloadKey(path)
	if !filepath.IsAbs(key) || filepath.Clean(key) != key {
		return admittedPayload{}, fmt.Errorf("payload path is not canonical and absolute: %s", key)
	}
	generation := strings.TrimSpace(generationDigest)
	identity, currentInfo, err := s.proofFileIdentityOf(key)
	if err != nil {
		return admittedPayload{}, err
	}
	if !currentInfo.Mode().IsRegular() || currentInfo.Mode()&os.ModeSymlink != 0 {
		return admittedPayload{}, fmt.Errorf("payload is not a direct regular file: %s", key)
	}
	size := currentInfo.Size()
	modTimeUnixNano := currentInfo.ModTime().UnixNano()
	if reused, ok := s.reuseAdmissionProof(key, identity, size, modTimeUnixNano, generation); ok {
		return reused, nil
	}
	verified, err := s.hashFileGeneration(ctx, key, currentInfo, generation)
	if err != nil {
		return admittedPayload{}, err
	}
	afterIdentity, afterInfo, err := s.proofFileIdentityOf(key)
	if err != nil {
		return admittedPayload{}, err
	}
	if afterIdentity != identity || !afterInfo.Mode().IsRegular() || afterInfo.Mode()&os.ModeSymlink != 0 ||
		afterInfo.Size() != size || afterInfo.ModTime().UnixNano() != modTimeUnixNano {
		return admittedPayload{}, fmt.Errorf("file changed during sha256 verification: %s", key)
	}
	return admittedPayload{
		identity:        identity,
		size:            size,
		modTimeUnixNano: modTimeUnixNano,
		generation:      generation,
		sha256:          verified.sha256,
	}, nil
}

// admitPayloadLocked verifies one payload inside the locked capture. It accepts
// this admission's earlier verification only while its canonical file identity,
// size, mtime, generation, and mutation epoch still stand, and retains any new
// proof for later hot-path admissions; otherwise it verifies again. Callers
// hold modelAssetMutationMu, so proofs are never retained during a ModelAsset
// change.
func (s *Service) admitPayloadLocked(ctx context.Context, pass admissionPass, path string, info os.FileInfo, generationDigest string) (string, error) {
	key := admissionPayloadKey(path)
	generation := strings.TrimSpace(generationDigest)
	if earlier, ok := pass[key]; ok {
		if s.admittedPayloadStands(key, generation, earlier) {
			if !earlier.fromCache {
				s.retainAdmissionProof(key, earlier)
			}
			return earlier.sha256, nil
		}
		delete(pass, key)
	}
	payload, err := s.verifyAdmissionPayload(ctx, key, info, generation)
	if err != nil {
		return "", err
	}
	if !payload.fromCache {
		s.retainAdmissionProof(key, payload)
	}
	if pass != nil {
		pass[key] = payload
	}
	return payload.sha256, nil
}

// admittedPayloadStands reports whether an earlier pre-lock verification of
// this admission still holds under the mutation locks.
func (s *Service) admittedPayloadStands(key string, generation string, earlier admittedPayload) bool {
	if earlier.generation != generation || strings.TrimSpace(earlier.sha256) == "" {
		return false
	}
	currentIdentity, currentInfo, err := s.proofFileIdentityOf(key)
	if err != nil || !currentInfo.Mode().IsRegular() || currentInfo.Mode()&os.ModeSymlink != 0 {
		return false
	}
	if currentIdentity != earlier.identity ||
		currentInfo.Size() != earlier.size ||
		currentInfo.ModTime().UnixNano() != earlier.modTimeUnixNano {
		return false
	}
	if !earlier.fromCache {
		return true
	}
	s.mu.RLock()
	currentGen := s.admissionProofGen
	proof, ok := s.admissionPayloadProofs[key]
	s.mu.RUnlock()
	return ok &&
		currentGen == earlier.proofGen &&
		proof.identity == earlier.identity &&
		proof.size == earlier.size &&
		proof.modTimeUnixNano == earlier.modTimeUnixNano &&
		proof.generation == generation &&
		proof.sha256 == earlier.sha256
}

// reuseAdmissionProof returns a cached strong SHA-256 verification when the
// canonical path still matches the exact verified file identity, size, mtime,
// and verification generation. Stale proofs are evicted on mismatch.
func (s *Service) reuseAdmissionProof(key string, identity proofFileIdentity, size int64, modTimeUnixNano int64, generation string) (admittedPayload, bool) {
	s.mu.RLock()
	proof, ok := s.admissionPayloadProofs[key]
	proofGen := s.admissionProofGen
	s.mu.RUnlock()
	if !ok || strings.TrimSpace(proof.sha256) == "" {
		return admittedPayload{}, false
	}
	if proof.generation == generation &&
		proof.identity == identity &&
		proof.size == size &&
		proof.modTimeUnixNano == modTimeUnixNano {
		return admittedPayload{
			identity:        proof.identity,
			size:            proof.size,
			modTimeUnixNano: proof.modTimeUnixNano,
			generation:      generation,
			sha256:          proof.sha256,
			fromCache:       true,
			proofGen:        proofGen,
		}, true
	}
	s.mu.Lock()
	if current, exists := s.admissionPayloadProofs[key]; exists && current == proof {
		delete(s.admissionPayloadProofs, key)
	}
	s.mu.Unlock()
	return admittedPayload{}, false
}

// retainAdmissionProof records a fresh strong verification for subsequent
// hot-path admissions. Callers hold modelAssetMutationMu (or record directly
// after a completed import/download/Check & Sync/startup restore).
func (s *Service) retainAdmissionProof(key string, payload admittedPayload) {
	if s == nil || !payload.identity.valid() || strings.TrimSpace(payload.sha256) == "" {
		return
	}
	normalizedDigest := strings.ToLower(strings.TrimSpace(payload.sha256))
	s.mu.Lock()
	if s.admissionPayloadProofs == nil {
		s.admissionPayloadProofs = make(map[string]admissionPayloadProof)
	}
	assetID := s.modelAssetIDForPathLocked(key)
	s.admissionPayloadProofs[key] = admissionPayloadProof{
		identity:        payload.identity,
		size:            payload.size,
		modTimeUnixNano: payload.modTimeUnixNano,
		generation:      payload.generation,
		sha256:          normalizedDigest,
		modelAssetID:    assetID,
	}
	s.mu.Unlock()
	s.seedEngineVerifiedFileProofs(engine.VerifiedFileProof{
		Path:            key,
		Volume:          payload.identity.Volume,
		Index:           payload.identity.Index,
		FileStamp:       payload.identity.stamp,
		Size:            payload.size,
		ModTimeUnixNano: payload.modTimeUnixNano,
		SHA256:          normalizedDigest,
		ModelAssetID:    assetID,
	})
	if payload.generation != "" && strings.HasSuffix(payload.generation, "/"+normalizedDigest) {
		s.recordPersistedFileProofs(map[string]persistedVerifiedFileProof{
			key: {
				Purpose:         "admission",
				Volume:          payload.identity.Volume,
				Index:           payload.identity.Index,
				FileStamp:       modelassetintegrity.PersistentStamp(payload.identity.stamp),
				Size:            payload.size,
				ModTimeUnixNano: payload.modTimeUnixNano,
				SHA256:          normalizedDigest,
				Generation:      payload.generation,
				ModelAssetID:    assetID,
			},
		})
	}
}

// releaseAdmissionHolds invalidates every cached hot-path admission proof and
// advances the proof epoch, so subsequent admissions perform fresh strong
// verification.
func (s *Service) releaseAdmissionHolds() {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.admissionProofGen++
	s.admissionPayloadProofs = make(map[string]admissionPayloadProof)
	s.mu.Unlock()
	s.invalidateEngineVerifiedFileProofs("")
}

// lockModelAssetMutation takes modelAssetMutationMu for a ModelAsset change and
// first invalidates every cached admission proof and Host verification token,
// so managed mutations immediately force fresh strong verification.
func (s *Service) lockModelAssetMutation() {
	s.modelAssetMutationMu.Lock()
	s.releaseAdmissionHolds()
	s.invalidateHostModelAssetVerificationsLocked()
}

// computeFileSHA256Context hashes one payload file and stops when ctx ends.
// The file stays deletable by Runtime reclamation while it is read.
func computeFileSHA256Context(ctx context.Context, path string) (string, error) {
	file, err := fileio.OpenSharedRead(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = file.Close() }()
	return hashFileContext(ctx, file)
}

// hashFileContext hashes a freshly opened file to its end in 4 MiB reads and
// stops when ctx ends.
func hashFileContext(ctx context.Context, file *os.File) (string, error) {
	hasher := sha256.New()
	buffer := make([]byte, 4<<20)
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		read, readErr := file.Read(buffer)
		if read > 0 {
			_, _ = hasher.Write(buffer[:read])
		}
		if readErr == io.EOF {
			return hex.EncodeToString(hasher.Sum(nil)), nil
		}
		if readErr != nil {
			return "", readErr
		}
	}
}
