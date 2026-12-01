package localservice

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func loadLocalStateSnapshot(path string) (localStateSnapshot, error) {
	snapshot, _, _, err := loadLocalStateSnapshotIsolated(path)
	return snapshot, err
}

func saveLocalStateSnapshot(path string, snapshot localStateSnapshot) error {
	if strings.TrimSpace(path) == "" {
		return nil
	}
	payload, err := marshalStateSnapshotWithRetainedRecords(snapshot, snapshot.retainedRecords)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmpPath := path + ".tmp." + strconv.FormatInt(time.Now().UTC().UnixNano(), 10)
	if err := os.WriteFile(tmpPath, payload, 0o600); err != nil {
		return err
	}
	return os.Rename(tmpPath, path)
}
