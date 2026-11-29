//go:build darwin && arm64 && cgo

package ortworker

import (
	"fmt"
	"path/filepath"

	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

func BundledORTLibraryPath() string {
	if protectedlocal.MacOSTeamID == "" {
		return ""
	}
	return filepath.Join(protectedlocal.MacOSDesktopApplicationPath, "Contents", "Frameworks", platformORTLibraryName)
}

func resolvePlatformORTLibraryPath(path string, cfg ServerConfig) (string, error) {
	if installed := BundledORTLibraryPath(); installed != "" {
		if path != installed || cfg.ExpectedArchiveSHA256 != DarwinArchiveSHA256 || cfg.ExpectedLibrarySHA256 != DarwinRawLibrarySHA256 {
			return "", fmt.Errorf("ORT package differs from the installed product source")
		}
		return path, VerifyBundledORTLibrary()
	}
	return verifyManagedORTLibrary(path, cfg)
}

func VerifyBundledORTLibrary() error {
	return protectedlocal.VerifyMacOSEmbeddedCode(BundledORTLibraryPath(), "ai.nimi.runtime.onnxruntime")
}
