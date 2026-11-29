//go:build windows && amd64

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package ortworker

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const platformORTLibraryName = "onnxruntime.dll"

// Required MSVC 14.x runtime DLLs imported by onnxruntime.dll 1.31.0 (verified via PE import table).
var windowsORTRequiredCRTDLLs = []string{
	"msvcp140.dll",
	"msvcp140_1.dll",
	"vcruntime140.dll",
	"vcruntime140_1.dll",
}

func resolvePlatformORTLibraryPath(path string, cfg ServerConfig) (string, error) {
	return verifyManagedORTLibrary(path, cfg)
}

func openPlatformORTLibrary(libPath string) (ortLibraryHandle, error) {
	// LOAD_WITH_ALTERED_SEARCH_PATH resolves any sibling dependencies from the
	// managed ORT directory first, then Windows System32 (for OS/VC++ CRT DLLs),
	// never loading onnxruntime.dll from ambient PATH.
	dll, err := windows.LoadLibraryEx(libPath, 0, windows.LOAD_WITH_ALTERED_SEARCH_PATH)
	if err != nil {
		if missing := detectMissingWindowsCRTDLLs(filepath.Dir(libPath)); len(missing) > 0 {
			return ortLibraryHandle{}, fmt.Errorf("load %s (missing Microsoft Visual C++ Redistributable x64 DLLs: %s): %w", libPath, strings.Join(missing, ", "), err)
		}
		return ortLibraryHandle{}, fmt.Errorf("load %s: %w", libPath, err)
	}
	closeFn := func() { _ = windows.FreeLibrary(dll) }

	getAPIBase, err := windows.GetProcAddress(dll, "OrtGetApiBase")
	if err != nil {
		closeFn()
		return ortLibraryHandle{}, fmt.Errorf("resolve OrtGetApiBase: %w", err)
	}
	appendCPU, err := windows.GetProcAddress(dll, "OrtSessionOptionsAppendExecutionProvider_CPU")
	if err != nil {
		closeFn()
		return ortLibraryHandle{}, fmt.Errorf("resolve OrtSessionOptionsAppendExecutionProvider_CPU: %w", err)
	}
	return ortLibraryHandle{
		close:           closeFn,
		getAPIBase:      getAPIBase,
		appendCPUHandle: appendCPU,
	}, nil
}

func createPlatformSession(api *ortAPI, env uintptr, modelPath string, opts uintptr) (uintptr, error) {
	// Windows ONNX Runtime ORTCHAR_T is wchar_t (UTF-16LE), preserving Chinese
	// and arbitrary non-ASCII file paths regardless of active ANSI code page.
	utf16, err := windows.UTF16FromString(modelPath)
	if err != nil {
		return 0, fmt.Errorf("encode Windows UTF-16 model path: %w", err)
	}
	var pinner runtime.Pinner
	pinner.Pin(&utf16[0])
	defer pinner.Unpin()
	var session uintptr
	status := api.createSession(env, unsafe.Pointer(&utf16[0]), opts, &session)
	if err := api.checkStatus("CreateSession", status); err != nil {
		return 0, err
	}
	return session, nil
}

func detectMissingWindowsCRTDLLs(managedDir string) []string {
	systemDir, err := windows.GetSystemDirectory()
	if err != nil {
		systemDir = ""
	}
	var missing []string
	for _, dll := range windowsORTRequiredCRTDLLs {
		if fileIsRegular(filepath.Join(managedDir, dll)) {
			continue
		}
		if systemDir != "" && fileIsRegular(filepath.Join(systemDir, dll)) {
			continue
		}
		missing = append(missing, dll)
	}
	return missing
}

func fileIsRegular(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}
