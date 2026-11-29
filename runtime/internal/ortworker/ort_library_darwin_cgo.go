//go:build darwin && arm64 && cgo

package ortworker

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

func resolvePlatformORTLibraryPath(developmentLibPath string, cfg ServerConfig) (string, error) {
	if protectedlocal.MacOSTeamID == "" && macOSProductORTLibrarySHA256 == "" && macOSProductORTArchiveSHA256 == "" {
		return developmentLibPath, nil
	}
	if macOSProductORTArchiveSHA256 == "" || !strings.EqualFold(strings.TrimSpace(cfg.ExpectedArchiveSHA256), macOSProductORTArchiveSHA256) {
		return "", fmt.Errorf("managed ORT archive does not match the bundled macOS dylib")
	}
	executable, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("resolve installed Runtime executable: %w", err)
	}
	if executable != protectedlocal.MacOSRuntimeExecutablePath {
		return "", fmt.Errorf("bundled ORT dylib requires the installed macOS Runtime")
	}
	library := filepath.Join(filepath.Dir(executable), "..", "..", "Frameworks", platformORTLibraryName)
	info, err := os.Lstat(library)
	if err != nil {
		return "", fmt.Errorf("inspect bundled macOS ORT dylib: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("bundled macOS ORT dylib must be a regular non-symlink file")
	}
	if err := verifyFileSHA256(library, macOSProductORTLibrarySHA256); err != nil {
		return "", fmt.Errorf("verify bundled macOS ORT dylib: %w", err)
	}
	return library, nil
}
