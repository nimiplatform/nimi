//go:build darwin && arm64 && !cgo

package ortworker

func resolvePlatformORTLibraryPath(path string, cfg ServerConfig) (string, error) {
	return verifyManagedORTLibrary(path, cfg)
}
