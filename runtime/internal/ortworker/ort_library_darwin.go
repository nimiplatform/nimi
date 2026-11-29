//go:build darwin && arm64

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package ortworker

import (
	"fmt"
	"runtime"
	"unsafe"

	"github.com/ebitengine/purego"
)

const platformORTLibraryName = "libonnxruntime.1.31.0.dylib"

// The signed macOS release build supplies the exact signed dylib and upstream
// wheel SHA-256 digests before signing the Runtime executable so Library
// Validation loads only the Team-ID-signed bundled Frameworks dylib.
var macOSProductORTLibrarySHA256 string
var macOSProductORTArchiveSHA256 string

func openPlatformORTLibrary(libPath string) (ortLibraryHandle, error) {
	const rtldFirst = 0x100
	handle, err := purego.Dlopen(libPath, purego.RTLD_NOW|purego.RTLD_LOCAL|rtldFirst)
	if err != nil {
		return ortLibraryHandle{}, fmt.Errorf("dlopen %s: %w", libPath, err)
	}
	closeFn := func() { _ = purego.Dlclose(handle) }

	getAPIBase, err := purego.Dlsym(handle, "OrtGetApiBase")
	if err != nil {
		closeFn()
		return ortLibraryHandle{}, fmt.Errorf("resolve OrtGetApiBase: %w", err)
	}
	appendCPU, err := purego.Dlsym(handle, "OrtSessionOptionsAppendExecutionProvider_CPU")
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
	// macOS ONNX Runtime ORTCHAR_T is UTF-8 char.
	utf8Path := append([]byte(modelPath), 0)
	var pinner runtime.Pinner
	pinner.Pin(&utf8Path[0])
	defer pinner.Unpin()
	var session uintptr
	status := api.createSession(env, unsafe.Pointer(&utf8Path[0]), opts, &session)
	if err := api.checkStatus("CreateSession", status); err != nil {
		return 0, err
	}
	return session, nil
}
