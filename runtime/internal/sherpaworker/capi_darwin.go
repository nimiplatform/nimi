//go:build darwin && arm64

package sherpaworker

import (
	"fmt"
	"strings"

	"github.com/ebitengine/purego"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

const (
	// DarwinPrimaryLibraryName is the Sherpa-ONNX C API dylib filename on Apple Silicon.
	DarwinPrimaryLibraryName = "libsherpa-onnx-c-api.dylib"
	// DarwinPairedORTLibraryName is the isolated paired ONNX Runtime dylib filename expected
	// beside libsherpa-onnx-c-api.dylib (matching its @rpath/libonnxruntime.dylib LC_LOAD_DYLIB
	// with @loader_path LC_RPATH).
	DarwinPairedORTLibraryName = "libonnxruntime.dylib"
)

type platformLibraryHandles struct {
	ortHandle    uintptr
	sherpaHandle uintptr
}

func (h *platformLibraryHandles) isOpen() bool {
	return h != nil && h.sherpaHandle != 0
}

func (h *platformLibraryHandles) findSherpaSymbol(symbol string) (uintptr, error) {
	return purego.Dlsym(h.sherpaHandle, symbol)
}

func (h *platformLibraryHandles) close() error {
	if h == nil {
		return nil
	}
	var firstErr error
	if h.sherpaHandle != 0 {
		if err := purego.Dlclose(h.sherpaHandle); err != nil && firstErr == nil {
			firstErr = fmt.Errorf("dlclose %s: %w", DarwinPrimaryLibraryName, err)
		}
		h.sherpaHandle = 0
	}
	if h.ortHandle != 0 {
		if err := purego.Dlclose(h.ortHandle); err != nil && firstErr == nil {
			firstErr = fmt.Errorf("dlclose sherpa %s: %w", DarwinPairedORTLibraryName, err)
		}
		h.ortHandle = 0
	}
	return firstErr
}

// OpenLibrary loads Sherpa-ONNX's paired libonnxruntime.dylib and libsherpa-onnx-c-api.dylib
// exclusively from packageDir via purego.Dlopen(RTLD_NOW|RTLD_LOCAL|RTLD_FIRST).
// Because libsherpa-onnx-c-api.dylib links @rpath/libonnxruntime.dylib with LC_RPATH=@loader_path,
// preloading packageDir/libonnxruntime.dylib first binds Sherpa to the exact isolated ORT image.
func OpenLibrary(packageDir string) (*Library, error) {
	const rtldFirst = 0x100

	cleaned, ortPath, sherpaPath, err := validatePackageDirAndFiles(packageDir, DarwinPairedORTLibraryName, DarwinPrimaryLibraryName)
	if err != nil {
		return nil, err
	}
	if err := verifyDarwinSherpaPackageTrust(cleaned); err != nil {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("verify darwin sherpa package trust: %w", err))
	}

	ortHandle, err := purego.Dlopen(ortPath, purego.RTLD_NOW|purego.RTLD_LOCAL|rtldFirst)
	if err != nil {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("dlopen sherpa paired %s: %w", DarwinPairedORTLibraryName, err))
	}
	ortRuntimeVersion, err := verifyPairedORTAPI(func(symbol string) (uintptr, error) {
		return purego.Dlsym(ortHandle, symbol)
	})
	if err != nil {
		_ = purego.Dlclose(ortHandle)
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("verify sherpa paired %s ABI: %w", DarwinPairedORTLibraryName, err))
	}

	sherpaHandle, err := purego.Dlopen(sherpaPath, purego.RTLD_NOW|purego.RTLD_LOCAL|rtldFirst)
	if err != nil {
		_ = purego.Dlclose(ortHandle)
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("dlopen %s: %w", DarwinPrimaryLibraryName, err))
	}

	lib, err := initSherpaLibrary(cleaned, platformLibraryHandles{
		ortHandle:    ortHandle,
		sherpaHandle: sherpaHandle,
	}, ortRuntimeVersion)
	if err != nil {
		return nil, err
	}

	// Confirm libsherpa-onnx-c-api.dylib actually resolved to our isolated paired ORT version
	// rather than an ambient system or framework ONNX Runtime image.
	boundORTVersion := strings.TrimSpace(goCString(lib.api.getORTVersionStr(), 256))
	if boundORTVersion != PairedORTVersion && !strings.HasPrefix(boundORTVersion, PairedORTVersion+".") {
		_ = lib.Close()
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("sherpa bound onnxruntime version mismatch: expected %s got %q", PairedORTVersion, boundORTVersion))
	}
	return lib, nil
}

// RequiredWindowsCRTDLLs lists the MSVC /MD runtime DLLs imported on Windows.
var RequiredWindowsCRTDLLs = []string{
	"msvcp140.dll",
	"msvcp140_1.dll",
	"vcruntime140.dll",
	"vcruntime140_1.dll",
}

// CheckWindowsCRTRuntime is a no-op on macOS.
func CheckWindowsCRTRuntime(_, _ string) []string { return nil }
