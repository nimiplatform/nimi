package runtimeartifact

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type diskBodyCharge struct {
	owner jobBodyOwner
	size  int64
}

// The sole disk-store writer updates these totals with each successful metadata
// commit. Current imports reserve capacity before writing any payload bytes.
type diskUsageIndex struct {
	total   int64
	byKey   map[string]diskBodyCharge
	byOwner map[jobBodyOwner]int64
	music   map[string]struct{}
}

func (index *diskUsageIndex) remove(key string) {
	charge, ok := index.byKey[key]
	if !ok {
		return
	}
	index.total -= charge.size
	index.byOwner[charge.owner] -= charge.size
	if index.byOwner[charge.owner] == 0 {
		delete(index.byOwner, charge.owner)
	}
	delete(index.byKey, key)
}

func (index *diskUsageIndex) setCharge(key string, owner jobBodyOwner, size int64) {
	index.remove(key)
	index.byKey[key] = diskBodyCharge{owner: owner, size: size}
	index.total += size
	index.byOwner[owner] += size
}

func (index *diskUsageIndex) record(record diskArtifactRecord, size int64) {
	index.setCharge(diskArtifactKey(record.ArtifactID), jobBodyOwnerOf(artifactOwnerFromDisk(record.Owner)), size)
	if record.MusicRecoveryUntil.IsZero() {
		delete(index.music, record.ArtifactID)
	} else {
		index.music[record.ArtifactID] = struct{}{}
	}
}

func (s *DiskStore) indexExistingBodies() error {
	s.usage = diskUsageIndex{byKey: map[string]diskBodyCharge{}, byOwner: map[jobBodyOwner]int64{}, music: map[string]struct{}{}}
	entries, err := os.ReadDir(s.payloadsDir)
	if err != nil {
		return fmt.Errorf("index artifact payloads: %w", err)
	}
	for _, entry := range entries {
		key, ok := strings.CutSuffix(entry.Name(), ".bin")
		if !ok || !entry.Type().IsRegular() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			return fmt.Errorf("measure stored artifact: %w", err)
		}
		record, ok := s.readDiskRecordFileLocked(filepath.Join(s.recordsDir, key+".json"))
		if !ok {
			// Unreadable metadata grants no owner access. Its bytes still
			// count against the machine budget, and other owners stay usable.
			s.usage.setCharge(key, jobBodyOwner{}, info.Size())
			continue
		}
		s.usage.record(record, info.Size())
	}
	return nil
}
