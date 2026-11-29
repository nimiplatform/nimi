//go:build darwin && arm64 && !cgo

package ortworker

import "fmt"

func resolvePlatformORTLibraryPath(developmentLibPath string, _ ServerConfig) (string, error) {
	if macOSProductORTLibrarySHA256 != "" || macOSProductORTArchiveSHA256 != "" {
		return "", fmt.Errorf("signed macOS product ORT bundle verification requires a cgo macOS build")
	}
	return developmentLibPath, nil
}
