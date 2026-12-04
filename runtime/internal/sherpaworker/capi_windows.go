//go:build windows && amd64

package sherpaworker

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

type platformLibraryHandles struct {
	ortHandle    windows.Handle
	sherpaHandle windows.Handle
}

func (h *platformLibraryHandles) isOpen() bool {
	return h != nil && h.sherpaHandle != 0
}

func (h *platformLibraryHandles) findSherpaSymbol(symbol string) (uintptr, error) {
	return windows.GetProcAddress(h.sherpaHandle, symbol)
}

func (h *platformLibraryHandles) close() error {
	if h == nil {
		return nil
	}
	var firstErr error
	if h.sherpaHandle != 0 {
		if err := windows.FreeLibrary(h.sherpaHandle); err != nil && firstErr == nil {
			firstErr = fmt.Errorf("free sherpa-onnx-c-api.dll: %w", err)
		}
		h.sherpaHandle = 0
	}
	if h.ortHandle != 0 {
		if err := windows.FreeLibrary(h.ortHandle); err != nil && firstErr == nil {
			firstErr = fmt.Errorf("free sherpa onnxruntime.dll: %w", err)
		}
		h.ortHandle = 0
	}
	return firstErr
}

// OpenLibrary loads Sherpa-ONNX's paired onnxruntime.dll and sherpa-onnx-c-api.dll
// exclusively from packageDir via LoadLibraryEx(LOAD_WITH_ALTERED_SEARCH_PATH).
func OpenLibrary(packageDir string) (*Library, error) {
	cleaned, ortPath, sherpaPath, err := validatePackageDirAndFiles(packageDir, "onnxruntime.dll", "sherpa-onnx-c-api.dll")
	if err != nil {
		return nil, err
	}

	// Preload Sherpa's paired onnxruntime.dll from packageDir first so sherpa-onnx-c-api.dll
	// binds to this exact module and never resolves an ambient or ORT-engine onnxruntime.dll.
	ortHandle, err := windows.LoadLibraryEx(ortPath, 0, windows.LOAD_WITH_ALTERED_SEARCH_PATH)
	if err != nil {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("load sherpa paired onnxruntime.dll: %w%s", err, windowsCRTHint(cleaned, err)))
	}
	if err := verifyLoadedModulePath(ortHandle, ortPath); err != nil {
		_ = windows.FreeLibrary(ortHandle)
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("verify loaded sherpa onnxruntime.dll path: %w", err))
	}
	ortRuntimeVersion, err := verifyPairedORTAPI(func(symbol string) (uintptr, error) {
		return windows.GetProcAddress(ortHandle, symbol)
	})
	if err != nil {
		_ = windows.FreeLibrary(ortHandle)
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("verify sherpa paired onnxruntime.dll ABI: %w", err))
	}

	sherpaHandle, err := windows.LoadLibraryEx(sherpaPath, 0, windows.LOAD_WITH_ALTERED_SEARCH_PATH)
	if err != nil {
		_ = windows.FreeLibrary(ortHandle)
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("load sherpa-onnx-c-api.dll: %w%s", err, windowsCRTHint(cleaned, err)))
	}
	if err := verifyLoadedModulePath(sherpaHandle, sherpaPath); err != nil {
		_ = windows.FreeLibrary(sherpaHandle)
		_ = windows.FreeLibrary(ortHandle)
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("verify loaded sherpa-onnx-c-api.dll path: %w", err))
	}

	return initSherpaLibrary(cleaned, platformLibraryHandles{
		ortHandle:    ortHandle,
		sherpaHandle: sherpaHandle,
	}, ortRuntimeVersion)
}

func verifyLoadedModulePath(handle windows.Handle, expectedPath string) error {
	buf := make([]uint16, 4096)
	n, err := windows.GetModuleFileName(handle, &buf[0], uint32(len(buf)))
	if err != nil || n == 0 || int(n) >= len(buf) {
		return fmt.Errorf("query loaded module path: %w", err)
	}
	actualPath := windows.UTF16ToString(buf[:n])
	actualInfo, err := os.Stat(actualPath)
	if err != nil {
		return fmt.Errorf("stat loaded module %q: %w", actualPath, err)
	}
	expectedInfo, err := os.Stat(expectedPath)
	if err != nil {
		return fmt.Errorf("stat expected module %q: %w", expectedPath, err)
	}
	if !os.SameFile(actualInfo, expectedInfo) {
		return fmt.Errorf("loaded module %q does not match expected managed module %q", actualPath, expectedPath)
	}
	return nil
}

func windowsCRTHint(packageDir string, loadErr error) string {
	if !errors.Is(loadErr, windows.ERROR_MOD_NOT_FOUND) {
		return ""
	}
	sysDir, err := windows.GetSystemDirectory()
	if err != nil {
		return ""
	}
	missing := CheckWindowsCRTRuntime(packageDir, sysDir)
	if len(missing) == 0 {
		return ""
	}
	return fmt.Sprintf(" (missing Windows x64 VC++ Redistributable runtime DLLs: %s)", strings.Join(missing, ", "))
}

// RequiredWindowsCRTDLLs lists the MSVC /MD runtime DLLs imported by sherpa-onnx-c-api.dll and paired onnxruntime.dll.
var RequiredWindowsCRTDLLs = []string{
	"msvcp140.dll",
	"msvcp140_1.dll",
	"vcruntime140.dll",
	"vcruntime140_1.dll",
}

// CheckWindowsCRTRuntime checks whether each required MSVC CRT DLL exists in either
// packageDir or systemDir, returning the names of any missing DLLs.
func CheckWindowsCRTRuntime(packageDir, systemDir string) []string {
	var missing []string
	for _, name := range RequiredWindowsCRTDLLs {
		found := false
		for _, dir := range []string{packageDir, systemDir} {
			if strings.TrimSpace(dir) == "" {
				continue
			}
			if info, err := os.Stat(filepath.Join(dir, name)); err == nil && info.Mode().IsRegular() {
				found = true
				break
			}
		}
		if !found {
			missing = append(missing, name)
		}
	}
	return missing
}
