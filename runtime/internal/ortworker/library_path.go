package ortworker

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func validateManagedLibraryPath(path string, expectedBase string) (string, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" || strings.ContainsRune(trimmed, 0) {
		return "", fmt.Errorf("managed ORT library path is required")
	}
	cleaned := filepath.Clean(trimmed)
	if !filepath.IsAbs(cleaned) || cleaned != trimmed {
		return "", fmt.Errorf("managed ORT library path must be canonical absolute")
	}
	if filepath.Base(cleaned) != expectedBase {
		return "", fmt.Errorf("managed ORT library base %q does not match expected %q", filepath.Base(cleaned), expectedBase)
	}
	info, err := os.Lstat(cleaned)
	if err != nil {
		return "", fmt.Errorf("stat managed ORT library: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("managed ORT library must be a regular non-symlink file")
	}
	return cleaned, nil
}
