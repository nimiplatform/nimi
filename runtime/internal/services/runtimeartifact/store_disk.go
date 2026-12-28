package runtimeartifact

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/fileio"
	"hash"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	diskStoreDirName     = "runtime-artifacts"
	diskStoreRecordsDir  = "records"
	diskStorePayloadsDir = "payloads"
)

// DiskStore is the Runtime daemon artifact store. It persists bytes and
// metadata under the local runtime state directory so generated agent voice can
// survive process restarts until the Runtime-owned cleanup RPC deletes it.
type DiskStore struct {
	mu                 sync.RWMutex
	root               string
	recordsDir         string
	payloadsDir        string
	bodyReads          map[string]*diskArtifactReads
	activeJobBodies    map[string]bool
	usage              diskUsageIndex
	jobStagingRoots    []string
	publishedJobBodies map[string]bool
}

type diskArtifactRecord struct {
	JobCandidate           *JobBodyCandidate                       `json:"job_candidate,omitempty"`
	ArtifactID             string                                  `json:"artifact_id"`
	PayloadFile            string                                  `json:"payload_file"`
	MimeType               string                                  `json:"mime_type"`
	ProducerJobID          string                                  `json:"producer_job_id,omitempty"`
	SizeBytes              int64                                   `json:"size_bytes"`
	ContentSHA256          string                                  `json:"content_sha256"`
	MimeInferred           bool                                    `json:"mime_inferred"`
	CreatedAt              time.Time                               `json:"created_at"`
	GeneratedVoice         *GeneratedVoiceArtifactMetadata         `json:"generated_voice,omitempty"`
	ConversationAttachment *ConversationAttachmentArtifactMetadata `json:"conversation_attachment,omitempty"`
	MusicRecoveryUntil     time.Time                               `json:"music_recovery_until,omitzero"`
	CanonicalAudio         *CanonicalAudioInfo                     `json:"canonical_audio,omitempty"`
	Owner                  *diskArtifactOwner                      `json:"owner,omitempty"`
}

// diskArtifactOwner persists the PutArtifact uploader identity. It is absent
// on records written before the user attachment plane existed; such records
// load with a nil owner and keep their historical behavior.
type diskArtifactOwner struct {
	SubjectUserID        string `json:"subject_user_id"`
	RegisteredAppSubject string `json:"registered_app_subject,omitempty"`
	AppID                string `json:"app_id"`
}

// NewDiskStoreForLocalStatePath places the artifact store next to
// local-state.json, keeping Runtime's local execution state under one durable
// root without adding another user-facing config key.
func NewDiskStoreForLocalStatePath(localStatePath string) (*DiskStore, error) {
	localStatePath = strings.TrimSpace(localStatePath)
	if localStatePath == "" {
		return nil, ErrInvalidArtifactRecord
	}
	return NewDiskStore(filepath.Join(filepath.Dir(localStatePath), diskStoreDirName))
}

// NewDiskStore opens or creates a disk-backed artifact store rooted at root.
func NewDiskStore(root string) (*DiskStore, error) {
	root = strings.TrimSpace(root)
	if root == "" {
		return nil, ErrInvalidArtifactRecord
	}
	store := &DiskStore{
		root:        root,
		recordsDir:  filepath.Join(root, diskStoreRecordsDir),
		payloadsDir: filepath.Join(root, diskStorePayloadsDir),
	}
	if err := store.ensureDirs(); err != nil {
		return nil, err
	}
	if err := store.indexExistingBodies(); err != nil {
		return nil, err
	}
	return store, nil
}

func (s *DiskStore) Put(artifactID string, record ArtifactRecord) error {
	artifactID = strings.TrimSpace(artifactID)
	if artifactID == "" {
		return ErrInvalidArtifactID
	}
	normalized, err := normalizeArtifactRecord(record)
	if err != nil {
		return err
	}
	key := diskArtifactKey(artifactID)
	payloadFile := key + ".bin"
	diskRecord := diskArtifactRecord{
		ArtifactID:             artifactID,
		PayloadFile:            payloadFile,
		MimeType:               normalized.MimeType,
		ProducerJobID:          normalized.ProducerJobID,
		SizeBytes:              normalized.SizeBytes,
		ContentSHA256:          normalized.ContentSHA256,
		MimeInferred:           normalized.MimeInferred,
		CreatedAt:              normalized.CreatedAt,
		GeneratedVoice:         normalized.GeneratedVoice,
		ConversationAttachment: normalized.ConversationAttachment,
		MusicRecoveryUntil:     normalized.MusicRecoveryUntil,
		CanonicalAudio:         normalized.CanonicalAudio,
		Owner:                  diskArtifactOwnerFromRecord(normalized.Owner),
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureDirs(); err != nil {
		return err
	}
	if existingDisk, ok := s.readDiskRecordLocked(artifactID); ok {
		existing, ok := artifactMetadataFromDiskRecord(existingDisk)
		if !ok {
			return ErrInvalidArtifactRecord
		}
		merged, changed, valid := mergeArtifactRecords(existing, normalized)
		if !valid {
			return ErrInvalidArtifactRecord
		}
		if !changed {
			return nil
		}
		mergedDisk := diskArtifactRecord{
			ArtifactID:             artifactID,
			PayloadFile:            existingDisk.PayloadFile,
			MimeType:               merged.MimeType,
			ProducerJobID:          merged.ProducerJobID,
			SizeBytes:              merged.SizeBytes,
			ContentSHA256:          merged.ContentSHA256,
			MimeInferred:           merged.MimeInferred,
			CreatedAt:              existing.CreatedAt,
			GeneratedVoice:         merged.GeneratedVoice,
			ConversationAttachment: merged.ConversationAttachment,
			MusicRecoveryUntil:     merged.MusicRecoveryUntil,
			CanonicalAudio:         merged.CanonicalAudio,
			Owner:                  diskArtifactOwnerFromRecord(merged.Owner),
		}
		return s.writeRecordLocked(mergedDisk)
	}
	if s.bodyInUseLocked(artifactID) {
		return ErrJobBodyInUse
	}
	if err := writeFileAtomic(filepath.Join(s.payloadsDir, payloadFile), normalized.Bytes, 0o600); err != nil {
		return fmt.Errorf("write artifact payload: %w", err)
	}
	if err := s.writeRecordLocked(diskRecord); err != nil {
		_ = os.Remove(filepath.Join(s.payloadsDir, payloadFile))
		return fmt.Errorf("write artifact metadata: %w", err)
	}
	return nil
}

// PutStream writes an accepted body incrementally to an uncommitted candidate,
// then publishes payload and metadata under one store lock. The source is
// closed exactly once by this method after acceptance.
func (s *DiskStore) PutStream(ctx context.Context, artifactID string, record ArtifactRecord, source io.ReadCloser) error {
	artifactID = strings.TrimSpace(artifactID)
	if ctx == nil || artifactID == "" || source == nil {
		return ErrInvalidArtifactRecord
	}
	defer func() { _ = source.Close() }()
	if err := s.ensureDirs(); err != nil {
		return err
	}
	candidate, err := os.CreateTemp(s.payloadsDir, ".artifact-candidate-*")
	if err != nil {
		return fmt.Errorf("create artifact candidate: %w", err)
	}
	candidatePath := candidate.Name()
	defer func() { _ = os.Remove(candidatePath) }()
	if err := candidate.Chmod(0o600); err != nil {
		_ = candidate.Close()
		return fmt.Errorf("chmod artifact candidate: %w", err)
	}
	hasher := sha256.New()
	observedSize, err := copyArtifactStream(ctx, candidate, hasher, source)
	closeErr := candidate.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return fmt.Errorf("close artifact candidate: %w", closeErr)
	}
	observedDigest := "sha256:" + hex.EncodeToString(hasher.Sum(nil))
	normalized, err := normalizeStreamedArtifactRecord(record, observedSize, observedDigest)
	if err != nil {
		return err
	}

	key := diskArtifactKey(artifactID)
	payloadFile := key + ".bin"
	diskRecord := diskArtifactRecord{
		ArtifactID:             artifactID,
		PayloadFile:            payloadFile,
		MimeType:               normalized.MimeType,
		ProducerJobID:          normalized.ProducerJobID,
		SizeBytes:              normalized.SizeBytes,
		ContentSHA256:          normalized.ContentSHA256,
		MimeInferred:           normalized.MimeInferred,
		CreatedAt:              normalized.CreatedAt,
		GeneratedVoice:         normalized.GeneratedVoice,
		ConversationAttachment: normalized.ConversationAttachment,
		MusicRecoveryUntil:     normalized.MusicRecoveryUntil,
		CanonicalAudio:         normalized.CanonicalAudio,
		Owner:                  diskArtifactOwnerFromRecord(normalized.Owner),
	}
	return publishArtifactStream(ctx, func() error {
		return s.publishDiskStream(ctx, candidatePath, diskRecord, normalized)
	})
}

func (s *DiskStore) publishDiskStream(ctx context.Context, candidatePath string, diskRecord diskArtifactRecord, normalized ArtifactRecord) error {
	artifactID, payloadFile := diskRecord.ArtifactID, diskRecord.PayloadFile
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if existingDisk, ok := s.readDiskRecordLocked(artifactID); ok {
		existing, ok := artifactMetadataFromDiskRecord(existingDisk)
		if !ok {
			return ErrInvalidArtifactRecord
		}
		merged, changed, valid := mergeArtifactRecords(existing, normalized)
		if !valid {
			return ErrInvalidArtifactRecord
		}
		if !changed {
			return nil
		}
		mergedDisk := diskArtifactRecord{
			ArtifactID: existingDisk.ArtifactID, PayloadFile: existingDisk.PayloadFile,
			MimeType: merged.MimeType, ProducerJobID: merged.ProducerJobID,
			SizeBytes: merged.SizeBytes, ContentSHA256: merged.ContentSHA256,
			MimeInferred: merged.MimeInferred, CreatedAt: existing.CreatedAt,
			GeneratedVoice:         merged.GeneratedVoice,
			ConversationAttachment: merged.ConversationAttachment,
			MusicRecoveryUntil:     merged.MusicRecoveryUntil,
			CanonicalAudio:         merged.CanonicalAudio,
			Owner:                  diskArtifactOwnerFromRecord(merged.Owner),
		}
		return s.writeRecordLocked(mergedDisk)
	}
	if s.bodyInUseLocked(artifactID) {
		return ErrJobBodyInUse
	}
	finalPayloadPath := filepath.Join(s.payloadsDir, payloadFile)
	if err := os.Rename(candidatePath, finalPayloadPath); err != nil {
		return fmt.Errorf("commit artifact payload: %w", err)
	}
	if err := s.writeRecordLocked(diskRecord); err != nil {
		_ = os.Remove(finalPayloadPath)
		return fmt.Errorf("commit artifact metadata: %w", err)
	}
	return nil
}

func (s *DiskStore) Get(artifactID string) (ArtifactRecord, bool) {
	diskRecord, release, ok := s.pinBody(strings.TrimSpace(artifactID), "")
	if !ok {
		return ArtifactRecord{}, false
	}
	defer release()
	return s.artifactFromDiskRecord(diskRecord)
}

// Stat returns committed metadata without reading the payload body.
func (s *DiskStore) Stat(artifactID string) (ArtifactRecord, bool) {
	artifactID = strings.TrimSpace(artifactID)
	if artifactID == "" {
		return ArtifactRecord{}, false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	diskRecord, ok := s.readDiskRecordLocked(artifactID)
	if !ok || !s.jobBodyVisibleLocked(diskRecord) {
		return ArtifactRecord{}, false
	}
	return artifactMetadataFromDiskRecord(diskRecord)
}

// Open validates and pins one committed payload for the life of the returned
// body. Other artifacts can be read and written while the caller holds it.
func (s *DiskStore) Open(ctx context.Context, artifactID string) (*ArtifactSource, bool) {
	source, err := s.OpenChecked(ctx, artifactID, nil)
	return source, err == nil
}

func (s *DiskStore) OpenChecked(ctx context.Context, artifactID string, check func(ArtifactRecord) error) (*ArtifactSource, error) {
	return s.openBody(ctx, artifactID, "", check)
}

func (s *DiskStore) OpenJobBody(ctx context.Context, jobID, artifactID string) (*ArtifactSource, bool) {
	if strings.TrimSpace(jobID) == "" {
		return nil, false
	}
	source, err := s.openBody(ctx, artifactID, jobID, nil)
	return source, err == nil
}

func (s *DiskStore) openBody(ctx context.Context, artifactID, jobID string, check func(ArtifactRecord) error) (*ArtifactSource, error) {
	artifactID = strings.TrimSpace(artifactID)
	if ctx == nil {
		return nil, errArtifactUnavailable
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	diskRecord, release, ok := s.pinBody(artifactID, jobID)
	if !ok {
		return nil, errArtifactUnavailable
	}
	handedOff := false
	defer func() {
		if !handedOff {
			release()
		}
	}()
	metadata, ok := artifactMetadataFromDiskRecord(diskRecord)
	if !ok {
		return nil, errArtifactUnavailable
	}
	if check != nil {
		if err := check(metadata); err != nil {
			return nil, err
		}
	}
	if metadata.SizeBytes > MaxCustodyBytes {
		return nil, errArtifactUnavailable
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	file, err := os.Open(filepath.Join(s.payloadsDir, diskRecord.PayloadFile))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrArtifactRead, err)
	}
	defer func() {
		if !handedOff {
			_ = file.Close()
		}
	}()
	hasher := sha256.New()
	observedSize, err := copyArtifactStream(ctx, io.Discard, hasher, io.LimitReader(file, metadata.SizeBytes+1))
	if ctxErr := ctx.Err(); ctxErr != nil {
		return nil, ctxErr
	}
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrArtifactRead, err)
	}
	if observedSize != metadata.SizeBytes ||
		!strings.EqualFold(metadata.ContentSHA256, "sha256:"+hex.EncodeToString(hasher.Sum(nil))) {
		return nil, ErrInvalidArtifactRecord
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrArtifactRead, err)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	handedOff = true
	return &ArtifactSource{
		Record:   metadata,
		filePath: file.Name(),
		Body: &pinnedDiskArtifactBody{
			File:    file,
			release: release,
		},
	}, nil
}

type diskArtifactReads struct {
	count   int
	drained chan struct{}
}

func (s *DiskStore) pinBody(artifactID, jobID string) (diskArtifactRecord, func(), bool) {
	if artifactID == "" {
		return diskArtifactRecord{}, nil, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.readDiskRecordLocked(artifactID)
	privateAllowed := jobID != "" && record.ProducerJobID == jobID && record.JobCandidate != nil && record.JobCandidate.Complete
	if !ok || (!s.jobBodyVisibleLocked(record) && !privateAllowed) {
		return diskArtifactRecord{}, nil, false
	}
	reads := s.bodyReads[artifactID]
	if reads == nil {
		if s.bodyReads == nil {
			s.bodyReads = make(map[string]*diskArtifactReads)
		}
		reads = &diskArtifactReads{}
		s.bodyReads[artifactID] = reads
	}
	reads.count++
	return record, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		reads.count--
		if reads.count == 0 {
			delete(s.bodyReads, artifactID)
			if reads.drained != nil {
				close(reads.drained)
			}
		}
	}, true
}

func (s *DiskStore) bodyInUseLocked(artifactID string) bool {
	return s.activeJobBodies[artifactID] || s.bodyReads[artifactID] != nil
}

func (s *DiskStore) artifactFromDiskRecord(diskRecord diskArtifactRecord) (ArtifactRecord, bool) {
	payload, err := os.ReadFile(filepath.Join(s.payloadsDir, diskRecord.PayloadFile))
	if err != nil {
		return ArtifactRecord{}, false
	}
	record, err := normalizeArtifactRecord(ArtifactRecord{
		Bytes:                  payload,
		MimeType:               diskRecord.MimeType,
		ProducerJobID:          diskRecord.ProducerJobID,
		SizeBytes:              diskRecord.SizeBytes,
		ContentSHA256:          diskRecord.ContentSHA256,
		MimeInferred:           diskRecord.MimeInferred,
		CreatedAt:              diskRecord.CreatedAt,
		GeneratedVoice:         diskRecord.GeneratedVoice,
		ConversationAttachment: diskRecord.ConversationAttachment,
		MusicRecoveryUntil:     diskRecord.MusicRecoveryUntil,
		CanonicalAudio:         diskRecord.CanonicalAudio,
		Owner:                  artifactOwnerFromDisk(diskRecord.Owner),
	})
	if err != nil {
		return ArtifactRecord{}, false
	}
	return cloneArtifactRecord(record), true
}

func (s *DiskStore) Delete(artifactID string) error {
	artifactID = strings.TrimSpace(artifactID)
	if artifactID == "" {
		return ErrInvalidArtifactID
	}
	path := filepath.Join(s.recordsDir, diskArtifactKey(artifactID)+".json")
	_, err := s.deleteMatchingRecord(path, func(record diskArtifactRecord) bool {
		return record.ArtifactID == artifactID
	})
	return err
}

func (s *DiskStore) CleanupGeneratedVoiceArtifacts(selector GeneratedVoiceArtifactSelector) ([]string, error) {
	agentID := strings.TrimSpace(selector.AgentID)
	conversationAnchorID := strings.TrimSpace(selector.ConversationAnchorID)
	if agentID == "" && conversationAnchorID == "" {
		return nil, ErrInvalidArtifactID
	}
	entries, err := os.ReadDir(s.recordsDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	matches := func(record diskArtifactRecord) bool {
		metadata := record.GeneratedVoice
		return metadata != nil &&
			(agentID == "" || strings.TrimSpace(metadata.AgentID) == agentID) &&
			(conversationAnchorID == "" || strings.TrimSpace(metadata.ConversationAnchorID) == conversationAnchorID)
	}
	deleted := make([]string, 0)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		id, err := s.deleteMatchingRecord(filepath.Join(s.recordsDir, entry.Name()), matches)
		if err != nil {
			return deleted, err
		}
		if id != "" {
			deleted = append(deleted, id)
		}
	}
	return deleted, nil
}

func (s *DiskStore) Len() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	entries, err := os.ReadDir(s.recordsDir)
	if err != nil {
		return 0
	}
	count := 0
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".json") {
			count++
		}
	}
	return count
}

func (s *DiskStore) ensureDirs() error {
	if err := os.MkdirAll(s.recordsDir, 0o700); err != nil {
		return fmt.Errorf("create artifact records dir: %w", err)
	}
	if err := os.MkdirAll(s.payloadsDir, 0o700); err != nil {
		return fmt.Errorf("create artifact payloads dir: %w", err)
	}
	return nil
}

func (s *DiskStore) readDiskRecordLocked(artifactID string) (diskArtifactRecord, bool) {
	path := filepath.Join(s.recordsDir, diskArtifactKey(artifactID)+".json")
	diskRecord, ok := s.readDiskRecordFileLocked(path)
	if !ok || strings.TrimSpace(diskRecord.ArtifactID) != artifactID {
		return diskArtifactRecord{}, false
	}
	return diskRecord, true
}

func (s *DiskStore) readDiskRecordFileLocked(path string) (diskArtifactRecord, bool) {
	record, err := s.loadDiskRecordFileLocked(path)
	return record, err == nil
}

func (s *DiskStore) loadDiskRecordFileLocked(path string) (diskArtifactRecord, error) {
	data, err := fileio.ReadFile(path)
	if err != nil {
		return diskArtifactRecord{}, err
	}
	var diskRecord diskArtifactRecord
	if err := json.Unmarshal(data, &diskRecord); err != nil {
		return diskArtifactRecord{}, ErrInvalidArtifactRecord
	}
	key := diskArtifactKey(diskRecord.ArtifactID)
	if strings.TrimSpace(diskRecord.ArtifactID) == "" || filepath.Base(path) != key+".json" || diskRecord.PayloadFile != key+".bin" {
		return diskArtifactRecord{}, ErrInvalidArtifactRecord
	}
	if diskRecord.GeneratedVoice != nil {
		metadata := normalizeGeneratedVoiceArtifactMetadata(*diskRecord.GeneratedVoice, nil)
		diskRecord.GeneratedVoice = &metadata
	}
	return diskRecord, nil
}

// Explicit deletion waits for readers of just this payload. Recheck the
// record and selector after dropping the store lock.
func (s *DiskStore) deleteMatchingRecord(path string, matches func(diskArtifactRecord) bool) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for {
		// A missing record is already deleted. A read failure must leave
		// the caller's cleanup operation pending.
		record, err := s.loadDiskRecordFileLocked(path)
		if os.IsNotExist(err) {
			return "", nil
		}
		if err != nil {
			return "", fmt.Errorf("read artifact for deletion: %w", err)
		}
		if !matches(record) {
			return "", nil
		}
		id := record.ArtifactID
		if s.activeJobBodies[id] {
			return "", ErrJobBodyInUse
		}
		reads := s.bodyReads[id]
		if reads == nil {
			return id, s.deleteDiskRecordByRecordLocked(record)
		}
		if reads.drained == nil {
			reads.drained = make(chan struct{})
		}
		drained := reads.drained
		s.mu.Unlock()
		<-drained
		s.mu.Lock()
	}
}

func (s *DiskStore) deleteDiskRecordByRecordLocked(diskRecord diskArtifactRecord) error {
	if s.bodyInUseLocked(diskRecord.ArtifactID) {
		return ErrJobBodyInUse
	}
	if err := s.removeJobStagingLinksLocked(diskRecord); err != nil {
		return err
	}
	if diskRecord.JobCandidate != nil {
		if err := removeFileIfPresent(filepath.Join(s.recordsDir, ".job-body-"+diskArtifactKey(diskRecord.ArtifactID)+".tmp")); err != nil {
			return err
		}
	}
	payloadPath := filepath.Join(s.payloadsDir, diskRecord.PayloadFile)
	recordPath := filepath.Join(s.recordsDir, diskArtifactKey(diskRecord.ArtifactID)+".json")
	if err := removeFileIfPresent(payloadPath); err != nil {
		return err
	}
	if err := removeFileIfPresent(recordPath); err != nil {
		return err
	}
	s.usage.remove(diskArtifactKey(diskRecord.ArtifactID))
	delete(s.usage.music, diskRecord.ArtifactID)
	return nil
}

func diskArtifactKey(artifactID string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(artifactID)))
	return hex.EncodeToString(sum[:])
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmpPath := fmt.Sprintf("%s.tmp.%d.%d", path, os.Getpid(), time.Now().UnixNano())
	if err := os.WriteFile(tmpPath, data, perm); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func removeFileIfPresent(path string) error {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func diskArtifactOwnerFromRecord(owner *ArtifactOwner) *diskArtifactOwner {
	if owner == nil {
		return nil
	}
	return &diskArtifactOwner{
		SubjectUserID:        owner.SubjectUserID,
		RegisteredAppSubject: owner.RegisteredAppSubject,
		AppID:                owner.AppID,
	}
}

func artifactOwnerFromDisk(owner *diskArtifactOwner) *ArtifactOwner {
	if owner == nil {
		return nil
	}
	return &ArtifactOwner{
		SubjectUserID:        owner.SubjectUserID,
		RegisteredAppSubject: owner.RegisteredAppSubject,
		AppID:                owner.AppID,
	}
}

func normalizeStreamedArtifactRecord(record ArtifactRecord, observedSize int64, observedDigest string) (ArtifactRecord, error) {
	if observedSize < 0 || observedSize > MaxCustodyBytes ||
		(record.SizeBytes != 0 && record.SizeBytes != observedSize) ||
		(strings.TrimSpace(record.ContentSHA256) != "" && !strings.EqualFold(strings.TrimSpace(record.ContentSHA256), observedDigest)) {
		return ArtifactRecord{}, ErrInvalidArtifactRecord
	}
	record.Bytes = nil
	record.SizeBytes = observedSize
	record.ContentSHA256 = observedDigest
	record.ProducerJobID = strings.TrimSpace(record.ProducerJobID)
	record.MimeType = strings.ToLower(strings.TrimSpace(record.MimeType))
	if record.MimeType == "" {
		record.MimeType = "application/octet-stream"
		record.MimeInferred = true
	}
	if record.CreatedAt.IsZero() {
		record.CreatedAt = time.Now().UTC()
	} else {
		record.CreatedAt = record.CreatedAt.UTC()
	}
	if record.GeneratedVoice != nil {
		metadata := normalizeGeneratedVoiceArtifactMetadata(*record.GeneratedVoice, nil)
		record.GeneratedVoice = &metadata
	}
	if record.Owner != nil {
		owner, err := normalizeArtifactOwner(*record.Owner)
		if err != nil {
			return ArtifactRecord{}, err
		}
		record.Owner = &owner
	}
	if !record.MusicRecoveryUntil.IsZero() {
		if record.Owner == nil {
			return ArtifactRecord{}, ErrInvalidArtifactRecord
		}
		record.MusicRecoveryUntil = record.MusicRecoveryUntil.UTC()
	}
	if !validCanonicalAudioMetadata(record) {
		return ArtifactRecord{}, ErrInvalidArtifactRecord
	}
	if record.CanonicalAudio != nil {
		facts := *record.CanonicalAudio
		record.CanonicalAudio = &facts
	}
	return record, nil
}

func artifactMetadataFromDiskRecord(record diskArtifactRecord) (ArtifactRecord, bool) {
	if strings.TrimSpace(record.ArtifactID) == "" || strings.TrimSpace(record.PayloadFile) == "" ||
		record.SizeBytes < 0 || strings.TrimSpace(record.ContentSHA256) == "" || strings.TrimSpace(record.MimeType) == "" {
		return ArtifactRecord{}, false
	}
	metadata := ArtifactRecord{
		JobCandidate: cloneJobBodyCandidate(record.JobCandidate),
		MimeType:     record.MimeType, ProducerJobID: record.ProducerJobID,
		SizeBytes: record.SizeBytes, ContentSHA256: record.ContentSHA256,
		MimeInferred: record.MimeInferred, CreatedAt: record.CreatedAt,
		GeneratedVoice: record.GeneratedVoice, ConversationAttachment: record.ConversationAttachment,
		MusicRecoveryUntil: record.MusicRecoveryUntil,
		CanonicalAudio:     record.CanonicalAudio,
		Owner:              artifactOwnerFromDisk(record.Owner),
	}
	if !validJobBodyCandidate(metadata) {
		return ArtifactRecord{}, false
	}
	if metadata.Owner != nil {
		owner, err := normalizeArtifactOwner(*metadata.Owner)
		if err != nil {
			return ArtifactRecord{}, false
		}
		metadata.Owner = &owner
	}
	if !metadata.MusicRecoveryUntil.IsZero() && metadata.Owner == nil {
		return ArtifactRecord{}, false
	}
	if !validCanonicalAudioMetadata(metadata) {
		return ArtifactRecord{}, false
	}
	return metadata, true
}

func copyArtifactStream(ctx context.Context, destination io.Writer, hasher hash.Hash, source io.Reader) (int64, error) {
	buffer := make([]byte, 1024*1024)
	var total int64
	for {
		if err := ctx.Err(); err != nil {
			return total, err
		}
		read, err := source.Read(buffer)
		if read > 0 {
			total += int64(read)
			if total > MaxCustodyBytes {
				return total, ErrArtifactTooLarge
			}
			if _, writeErr := destination.Write(buffer[:read]); writeErr != nil {
				return total, writeErr
			}
			if _, hashErr := hasher.Write(buffer[:read]); hashErr != nil {
				return total, hashErr
			}
		}
		if err != nil {
			if err == io.EOF {
				return total, nil
			}
			return total, err
		}
	}
}

type pinnedDiskArtifactBody struct {
	*os.File
	once    sync.Once
	release func()
	err     error
}

func (body *pinnedDiskArtifactBody) Close() error {
	body.once.Do(func() {
		body.err = body.File.Close()
		body.release()
	})
	return body.err
}
