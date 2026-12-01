package localservice

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// @nimi-authority: rule.nimi.runtime.local-compute.r029
// managedModelDownloadStageDir is owned by exactly one transfer: its prefix
// files are that transfer's resumable material and nothing else. Which
// content the prefix carries is coordinated per digest through the object
// writer grant, never through directory naming.
func managedModelDownloadStageDir(modelsRoot string, transferID string) string {
	return filepath.Join(modelsRoot, "quarantine", "downloads", strings.ToLower(strings.TrimSpace(transferID)))
}

func prepareManagedModelDownloadStageDir(modelsRoot string, transferID string) (string, error) {
	stageDir := managedModelDownloadStageDir(modelsRoot, transferID)
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		return "", fmt.Errorf("create managed model download stage dir: %w", err)
	}
	return stageDir, nil
}
