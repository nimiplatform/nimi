package runtimeartifact

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
)

type MusicRecoveryRecord struct {
	ProducerJobID string
	SizeBytes     int64
	ExpiresAt     time.Time
}

// MusicRecoveryStore uses the existing immutable body/metadata store. It does
// not introduce a quota ledger. Admission combines this actual resident set
// with reservations in the existing Job snapshots.
// @nimi-authority: rule.nimi.runtime.ai-provider.music-recovery
type MusicRecoveryStore interface {
	Store
	MusicRecoverySnapshot(time.Time) (map[string]MusicRecoveryRecord, int64, error)
	ExtendMusicRecovery(jobID string, artifactIDs []string, until time.Time) error
}

func (s *MemoryStore) MusicRecoverySnapshot(now time.Time) (map[string]MusicRecoveryRecord, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := map[string]MusicRecoveryRecord{}
	for id, record := range s.records {
		if record.MusicRecoveryUntil.IsZero() {
			continue
		}
		if !now.Before(record.MusicRecoveryUntil) && (record.JobCandidate == nil || record.JobCandidate.Published) && !s.activeJobBodies[id] {
			delete(s.records, id)
			continue
		}
		result[id] = MusicRecoveryRecord{ProducerJobID: record.ProducerJobID, SizeBytes: record.SizeBytes, ExpiresAt: record.MusicRecoveryUntil}
	}
	return result, math.MaxInt64, nil
}

func (s *MemoryStore) ExtendMusicRecovery(jobID string, artifactIDs []string, until time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range artifactIDs {
		record, ok := s.records[id]
		if !ok || record.ProducerJobID != jobID || (record.MusicRecoveryUntil.IsZero() && (record.JobCandidate == nil || !record.JobCandidate.Complete || record.JobCandidate.Published)) || until.Before(record.MusicRecoveryUntil) {
			return ErrInvalidArtifactRecord
		}
	}
	for _, id := range artifactIDs {
		record := s.records[id]
		record.MusicRecoveryUntil = until.UTC()
		s.records[id] = record
	}
	return nil
}

func (s *DiskStore) MusicRecoverySnapshot(now time.Time) (map[string]MusicRecoveryRecord, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := make(map[string]MusicRecoveryRecord, len(s.usage.music))
	for id := range s.usage.music {
		record, ok := s.readDiskRecordLocked(id)
		if !ok || record.MusicRecoveryUntil.IsZero() {
			delete(s.usage.music, id)
			continue
		}
		metadata, ok := artifactMetadataFromDiskRecord(record)
		if !ok {
			delete(s.usage.music, id)
			continue
		}
		if !now.Before(metadata.MusicRecoveryUntil) && (record.JobCandidate == nil || s.jobBodyVisibleLocked(record)) && !s.bodyInUseLocked(record.ArtifactID) {
			if err := s.deleteDiskRecordByRecordLocked(record); err != nil {
				return nil, 0, fmt.Errorf("expire music recovery body: %w", err)
			}
			continue
		}
		info, err := os.Stat(filepath.Join(s.payloadsDir, record.PayloadFile))
		if err != nil || !info.Mode().IsRegular() || info.Size() != record.SizeBytes {
			delete(s.usage.music, id)
			continue
		}
		result[record.ArtifactID] = MusicRecoveryRecord{ProducerJobID: record.ProducerJobID, SizeBytes: record.SizeBytes, ExpiresAt: record.MusicRecoveryUntil}
	}
	available, err := appstorage.AvailableDiskBytes(s.root)
	if err != nil {
		return nil, 0, fmt.Errorf("inspect music recovery disk headroom: %w", err)
	}
	return result, available, nil
}

func (s *DiskStore) ExtendMusicRecovery(jobID string, artifactIDs []string, until time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	records := make([]diskArtifactRecord, 0, len(artifactIDs))
	for _, id := range artifactIDs {
		record, ok := s.readDiskRecordLocked(id)
		if !ok || record.ProducerJobID != jobID || (record.MusicRecoveryUntil.IsZero() && (record.JobCandidate == nil || !record.JobCandidate.Complete || record.JobCandidate.Published)) || until.Before(record.MusicRecoveryUntil) {
			return ErrInvalidArtifactRecord
		}
		record.MusicRecoveryUntil = until.UTC()
		records = append(records, record)
	}
	for _, record := range records {
		if err := s.writeRecordLocked(record); err != nil {
			return fmt.Errorf("retain music recovery body: %w", err)
		}
	}
	return nil
}
