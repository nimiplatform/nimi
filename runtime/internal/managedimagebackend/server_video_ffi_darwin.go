//go:build darwin && arm64 && cgo

package managedimagebackend

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/ebitengine/purego"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

const macOSVideoLibraryName = "libstable-diffusion.dylib"

// The signed macOS release build supplies the exact library and source archive
// identities before it signs the Runtime executable.
var macOSProductVideoLibrarySHA256 string
var macOSProductVideoArchiveSHA256 string

// @nimi-authority: rule.nimi.runtime.local-compute.r067
func newStableDiffusionVideoEngine(executablePath string, identity videoPackageIdentity) (videoEngine, error) {
	return &opaqueVideoEngine{backend: "metal", open: func(api *sdVideoAPI) (func(), error) {
		if identity.ArchiveSHA256 != stableDiffusionVideoDarwinArchiveSHA256 && identity.ArchiveSHA256 != stableDiffusionVideoDarwinMetalArchiveSHA256 {
			return nil, fmt.Errorf("video package does not match the Apple Silicon ABI")
		}
		path, err := macOSVideoLibraryPath(executablePath, identity.ArchiveSHA256)
		if err != nil {
			return nil, err
		}
		const rtldFirst = 0x100
		handle, err := purego.Dlopen(path, purego.RTLD_NOW|purego.RTLD_LOCAL|rtldFirst)
		if err != nil {
			return nil, fmt.Errorf("load stable-diffusion video dylib: %w", err)
		}
		closeLibrary := func() { _ = purego.Dlclose(handle) }
		if err := api.bind(func(symbol string) (uintptr, error) {
			return purego.Dlsym(handle, symbol)
		}); err != nil {
			closeLibrary()
			return nil, err
		}
		return closeLibrary, nil
	}}, nil
}

func macOSVideoLibraryPath(executablePath, archiveSHA256 string) (string, error) {
	if protectedlocal.MacOSTeamID == "" && macOSProductVideoLibrarySHA256 == "" && macOSProductVideoArchiveSHA256 == "" {
		return filepath.Join(filepath.Dir(executablePath), macOSVideoLibraryName), nil
	}
	if macOSProductVideoArchiveSHA256 == "" || archiveSHA256 != macOSProductVideoArchiveSHA256 {
		return "", fmt.Errorf("managed video archive does not match the bundled macOS dylib")
	}
	executable, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("resolve installed Runtime executable: %w", err)
	}
	if executable != protectedlocal.MacOSRuntimeExecutablePath {
		return "", fmt.Errorf("bundled video dylib requires the installed macOS Runtime")
	}
	library := filepath.Join(filepath.Dir(executable), "..", "..", "Frameworks", macOSVideoLibraryName)
	if err := verifyMacOSProductVideoLibrary(library, macOSProductVideoLibrarySHA256); err != nil {
		return "", err
	}
	return library, nil
}

func verifyMacOSProductVideoLibrary(path, expectedSHA256 string) error {
	if len(expectedSHA256) != sha256.Size*2 {
		return fmt.Errorf("bundled macOS video dylib identity is missing")
	}
	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("inspect bundled macOS video dylib: %w", err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("bundled macOS video dylib is not a regular file")
	}
	file, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("open bundled macOS video dylib: %w", err)
	}
	defer func() { _ = file.Close() }()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return fmt.Errorf("hash bundled macOS video dylib: %w", err)
	}
	if fmt.Sprintf("%x", hash.Sum(nil)) != expectedSHA256 {
		return fmt.Errorf("bundled macOS video dylib SHA-256 mismatch")
	}
	return nil
}
