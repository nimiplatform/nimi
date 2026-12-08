package localservice

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

const (
	verifiedFileProofStoreFileName      = "verified-file-proofs.json"
	verifiedFileProofStoreSchemaVersion = 1
)

// persistedVerifiedFileProof records the exact physical file identity observed
// when localservice completed a strong SHA-256 verification of a managed model
// file. Startup restoration trusts a cached proof only when the current on-disk
// (volume, index, size, modTimeUnixNano) matches this persisted fact.
type persistedVerifiedFileProof struct {
	Volume          uint64 `json:"volume"`
	Index           uint64 `json:"index"`
	Size            int64  `json:"size"`
	ModTimeUnixNano int64  `json:"modTimeUnixNano"`
	SHA256          string `json:"sha256"`
	Generation      string `json:"generation"`
	ModelAssetID    string `json:"modelAssetId,omitempty"`
	displayOnly     bool
}

type verifiedFileProofStoreDocument struct {
	SchemaVersion int                                   `json:"schemaVersion"`
	Files         map[string]persistedVerifiedFileProof `json:"files"`
	// Older readers only hydrate Files for execution. Display reads never enter that map.
	DisplayFiles map[string]persistedVerifiedFileProof `json:"displayFiles,omitempty"`
}

type verifiedFileProofEngineStore interface {
	SeedVerifiedFileProofs(proofs ...engine.VerifiedFileProof)
	InvalidateVerifiedFileProofs(modelAssetID string)
}

func (s *Service) verifiedFileProofStorePath() string {
	if s == nil {
		return ""
	}
	storePath := strings.TrimSpace(s.modelAssetStorePath)
	if storePath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(filepath.Clean(storePath)), verifiedFileProofStoreFileName)
}

func isValidPersistedVerifiedFileProof(path string, proof persistedVerifiedFileProof) bool {
	cleanPath := filepath.Clean(strings.TrimSpace(path))
	if cleanPath == "" || !filepath.IsAbs(cleanPath) || cleanPath != path {
		return false
	}
	if proof.Volume == 0 && proof.Index == 0 {
		return false
	}
	if proof.Size < 0 {
		return false
	}
	digest := strings.ToLower(strings.TrimSpace(proof.SHA256))
	if len(digest) != 64 {
		return false
	}
	if _, err := hex.DecodeString(digest); err != nil {
		return false
	}
	generation := strings.TrimSpace(proof.Generation)
	return generation != "" && strings.HasSuffix(generation, "/"+digest)
}

func loadVerifiedFileProofStore(path string) map[string]persistedVerifiedFileProof {
	result := make(map[string]persistedVerifiedFileProof)
	if strings.TrimSpace(path) == "" {
		return result
	}
	payload, err := os.ReadFile(path)
	if err != nil || len(payload) == 0 {
		return result
	}
	var doc verifiedFileProofStoreDocument
	if err := json.Unmarshal(payload, &doc); err != nil || doc.SchemaVersion != verifiedFileProofStoreSchemaVersion {
		return result
	}
	read := func(records map[string]persistedVerifiedFileProof, displayOnly bool) {
		for rawPath, proof := range records {
			cleanPath := filepath.Clean(strings.TrimSpace(rawPath))
			proof.SHA256 = strings.ToLower(strings.TrimSpace(proof.SHA256))
			proof.Generation = strings.TrimSpace(proof.Generation)
			proof.ModelAssetID = strings.TrimSpace(proof.ModelAssetID)
			if !isValidPersistedVerifiedFileProof(cleanPath, proof) {
				continue
			}
			proof.displayOnly = displayOnly
			result[cleanPath] = proof
		}
	}
	read(doc.DisplayFiles, true)
	read(doc.Files, false)
	return result
}

func (s *Service) flushPersistedFileProofs() {
	path := s.verifiedFileProofStorePath()
	if path == "" {
		return
	}
	s.verifiedFileProofWriteMu.Lock()
	defer s.verifiedFileProofWriteMu.Unlock()
	s.mu.RLock()
	files := make(map[string]persistedVerifiedFileProof, len(s.persistedFileProofs))
	displayFiles := make(map[string]persistedVerifiedFileProof)
	for key, value := range s.persistedFileProofs {
		if value.displayOnly {
			displayFiles[key] = value
		} else {
			files[key] = value
		}
	}
	s.mu.RUnlock()
	doc := verifiedFileProofStoreDocument{
		SchemaVersion: verifiedFileProofStoreSchemaVersion,
		Files:         files,
		DisplayFiles:  displayFiles,
	}
	payload, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return
	}
	_ = writeFileAtomically(path, payload, 0o600)
}

func (s *Service) recordPersistedFileProofs(entries map[string]persistedVerifiedFileProof) {
	if s == nil || len(entries) == 0 {
		return
	}
	changed := false
	s.mu.Lock()
	if s.persistedFileProofs == nil {
		s.persistedFileProofs = make(map[string]persistedVerifiedFileProof, len(entries))
	}
	for rawPath, proof := range entries {
		cleanPath := filepath.Clean(strings.TrimSpace(rawPath))
		proof.SHA256 = strings.ToLower(strings.TrimSpace(proof.SHA256))
		proof.Generation = strings.TrimSpace(proof.Generation)
		proof.ModelAssetID = strings.TrimSpace(proof.ModelAssetID)
		if !isValidPersistedVerifiedFileProof(cleanPath, proof) {
			continue
		}
		if existing, ok := s.persistedFileProofs[cleanPath]; ok {
			if proof.displayOnly {
				existing.displayOnly = true
			}
			if existing == proof {
				continue
			}
		}
		s.persistedFileProofs[cleanPath] = proof
		changed = true
	}
	s.mu.Unlock()
	if changed {
		s.flushPersistedFileProofs()
	}
}

func (s *Service) evictPersistedFileProofsForAsset(modelAssetID string, directory string) {
	if s == nil {
		return
	}
	trimmedID := strings.TrimSpace(modelAssetID)
	cleanDir := ""
	if strings.TrimSpace(directory) != "" {
		cleanDir = filepath.Clean(strings.TrimSpace(directory))
	}
	changed := false
	s.mu.Lock()
	for path, proof := range s.persistedFileProofs {
		matchID := trimmedID != "" && proof.ModelAssetID == trimmedID
		matchDir := cleanDir != "" && pathWithinBase(cleanDir, path, false)
		if matchID || matchDir {
			delete(s.persistedFileProofs, path)
			changed = true
		}
	}
	s.mu.Unlock()
	if changed {
		s.flushPersistedFileProofs()
	}
}

func (s *Service) evictPersistedFileProofsForDigest(digest string) {
	if s == nil {
		return
	}
	normalized := strings.ToLower(strings.TrimSpace(digest))
	if normalized == "" {
		return
	}
	changed := false
	s.mu.Lock()
	for path, proof := range s.persistedFileProofs {
		if strings.EqualFold(proof.SHA256, normalized) {
			delete(s.persistedFileProofs, path)
			changed = true
		}
	}
	s.mu.Unlock()
	if changed {
		s.flushPersistedFileProofs()
	}
}

func (s *Service) modelAssetIDForPathLocked(cleanPath string) string {
	if cleanPath == "" {
		return ""
	}
	for id, directory := range s.modelAssetDirectories {
		if strings.TrimSpace(directory) != "" && pathWithinBase(filepath.Clean(directory), cleanPath, false) {
			return id
		}
	}
	return ""
}

func (s *Service) seedEngineVerifiedFileProofs(proofs ...engine.VerifiedFileProof) {
	if s == nil || len(proofs) == 0 {
		return
	}
	s.mu.RLock()
	mgr := s.engineMgr
	s.mu.RUnlock()
	if store, ok := mgr.(verifiedFileProofEngineStore); ok && store != nil {
		store.SeedVerifiedFileProofs(proofs...)
	}
}

func (s *Service) invalidateEngineVerifiedFileProofs(modelAssetID string) {
	if s == nil {
		return
	}
	s.mu.RLock()
	mgr := s.engineMgr
	s.mu.RUnlock()
	if store, ok := mgr.(verifiedFileProofEngineStore); ok && store != nil {
		store.InvalidateVerifiedFileProofs(modelAssetID)
	}
}

func (s *Service) syncAllAdmissionProofsToEngine() {
	if s == nil {
		return
	}
	s.mu.RLock()
	mgr := s.engineMgr
	proofs := make([]engine.VerifiedFileProof, 0, len(s.admissionPayloadProofs))
	for path, proof := range s.admissionPayloadProofs {
		if !proof.identity.valid() || strings.TrimSpace(proof.sha256) == "" {
			continue
		}
		proofs = append(proofs, engine.VerifiedFileProof{
			Path:            path,
			Volume:          proof.identity.Volume,
			Index:           proof.identity.Index,
			Size:            proof.size,
			ModTimeUnixNano: proof.modTimeUnixNano,
			SHA256:          proof.sha256,
			ModelAssetID:    proof.modelAssetID,
		})
	}
	s.mu.RUnlock()
	if len(proofs) == 0 {
		return
	}
	if store, ok := mgr.(verifiedFileProofEngineStore); ok && store != nil {
		store.SeedVerifiedFileProofs(proofs...)
	}
}
