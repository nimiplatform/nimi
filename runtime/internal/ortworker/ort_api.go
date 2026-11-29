//go:build (windows && amd64) || (darwin && arm64)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package ortworker

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

// Exact OrtApi v31 function-pointer table indices verified against
// Microsoft.ML.OnnxRuntime 1.31.0 build/native/include/onnxruntime_c_api.h
// (#define ORT_API_VERSION 31, struct OrtApi has 428 pointer slots with zero
// preprocessor conditionals).
const (
	ortSlotGetErrorCode                     = 1
	ortSlotGetErrorMessage                  = 2
	ortSlotCreateEnv                        = 3
	ortSlotDisableTelemetryEvents           = 6
	ortSlotCreateSession                    = 7
	ortSlotRun                              = 9
	ortSlotCreateSessionOptions             = 10
	ortSlotSetSessionGraphOptimizationLevel = 23
	ortSlotSetIntraOpNumThreads             = 24
	ortSlotSetInterOpNumThreads             = 25
	ortSlotSessionGetInputCount             = 30
	ortSlotSessionGetOutputCount            = 31
	ortSlotSessionGetInputTypeInfo          = 33
	ortSlotSessionGetOutputTypeInfo         = 34
	ortSlotSessionGetInputName              = 36
	ortSlotSessionGetOutputName             = 37
	ortSlotCreateTensorWithDataAsOrtValue   = 49
	ortSlotIsTensor                         = 50
	ortSlotGetTensorMutableData             = 51
	ortSlotCastTypeInfoToTensorInfo         = 55
	ortSlotGetTensorElementType             = 60
	ortSlotGetDimensionsCount               = 61
	ortSlotGetDimensions                    = 62
	ortSlotGetTensorShapeElementCount       = 64
	ortSlotGetTensorTypeAndShape            = 65
	ortSlotCreateCpuMemoryInfo              = 69
	ortSlotAllocatorFree                    = 76
	ortSlotGetAllocatorWithDefaultOptions   = 78
	ortSlotReleaseEnv                       = 92
	ortSlotReleaseStatus                    = 93
	ortSlotReleaseMemoryInfo                = 94
	ortSlotReleaseSession                   = 95
	ortSlotReleaseValue                     = 96
	ortSlotReleaseTypeInfo                  = 98
	ortSlotReleaseTensorTypeAndShapeInfo    = 99
	ortSlotReleaseSessionOptions            = 100
	ortSlotGetAvailableProviders            = 125
	ortSlotReleaseAvailableProviders        = 126
)

// Enum values verified against Microsoft.ML.OnnxRuntime 1.31.0 onnxruntime_c_api.h.
const (
	ortLoggingLevelError   int32 = 3  // ORT_LOGGING_LEVEL_ERROR
	ortGraphOptEnableAll   int32 = 99 // ORT_ENABLE_ALL
	ortArenaAllocator      int32 = 1  // OrtArenaAllocator
	ortMemTypeDefault      int32 = 0  // OrtMemTypeDefault
	ortProviderCPUUseArena int32 = 1
)

type ortAPI struct {
	getErrorCode                     func(status uintptr) int32
	getErrorMessage                  func(status uintptr) unsafe.Pointer
	createEnv                        func(logLevel int32, logID *byte, out *uintptr) uintptr
	disableTelemetryEvents           func(env uintptr) uintptr
	createSession                    func(env uintptr, modelPath unsafe.Pointer, options uintptr, out *uintptr) uintptr
	run                              func(session uintptr, runOptions uintptr, inputNames unsafe.Pointer, inputs unsafe.Pointer, inputLen uintptr, outputNames unsafe.Pointer, outputNamesLen uintptr, outputs unsafe.Pointer) uintptr
	createSessionOptions             func(out *uintptr) uintptr
	setSessionGraphOptimizationLevel func(options uintptr, level int32) uintptr
	setIntraOpNumThreads             func(options uintptr, threads int32) uintptr
	setInterOpNumThreads             func(options uintptr, threads int32) uintptr
	sessionGetInputCount             func(session uintptr, out *uintptr) uintptr
	sessionGetOutputCount            func(session uintptr, out *uintptr) uintptr
	sessionGetInputTypeInfo          func(session uintptr, index uintptr, out *uintptr) uintptr
	sessionGetOutputTypeInfo         func(session uintptr, index uintptr, out *uintptr) uintptr
	sessionGetInputName              func(session uintptr, index uintptr, allocator uintptr, out *unsafe.Pointer) uintptr
	sessionGetOutputName             func(session uintptr, index uintptr, allocator uintptr, out *unsafe.Pointer) uintptr
	createTensorWithDataAsOrtValue   func(info uintptr, data unsafe.Pointer, dataLen uintptr, shape unsafe.Pointer, shapeLen uintptr, elemType int32, out *uintptr) uintptr
	isTensor                         func(value uintptr, out *int32) uintptr
	getTensorMutableData             func(value uintptr, out *unsafe.Pointer) uintptr
	castTypeInfoToTensorInfo         func(typeInfo uintptr, out *uintptr) uintptr
	getTensorElementType             func(info uintptr, out *int32) uintptr
	getDimensionsCount               func(info uintptr, out *uintptr) uintptr
	getDimensions                    func(info uintptr, dimValues unsafe.Pointer, dimValuesLen uintptr) uintptr
	getTensorShapeElementCount       func(info uintptr, out *uintptr) uintptr
	getTensorTypeAndShape            func(value uintptr, out *uintptr) uintptr
	createCPUMemoryInfo              func(allocType int32, memType int32, out *uintptr) uintptr
	allocatorFree                    func(allocator uintptr, ptr unsafe.Pointer) uintptr
	getAllocatorWithDefaultOptions   func(out *uintptr) uintptr
	releaseEnv                       func(env uintptr)
	releaseStatus                    func(status uintptr)
	releaseMemoryInfo                func(info uintptr)
	releaseSession                   func(session uintptr)
	releaseValue                     func(value uintptr)
	releaseTypeInfo                  func(info uintptr)
	releaseTensorTypeAndShapeInfo    func(info uintptr)
	releaseSessionOptions            func(options uintptr)
	getAvailableProviders            func(outPtr *unsafe.Pointer, providerLen *int32) uintptr
	releaseAvailableProviders        func(ptr unsafe.Pointer, providerLen int32) uintptr
	appendCPUExecutionProvider       func(options uintptr, useArena int32) uintptr
}

type ortLibraryHandle struct {
	close           func()
	getAPIBase      uintptr
	appendCPUHandle uintptr
}

func (api *ortAPI) bind(basePtr unsafe.Pointer, appendCPUHandle uintptr) (string, error) {
	if basePtr == nil {
		return "", fmt.Errorf("OrtGetApiBase returned null")
	}
	if appendCPUHandle == 0 {
		return "", fmt.Errorf("OrtSessionOptionsAppendExecutionProvider_CPU symbol is null")
	}
	// struct OrtApiBase { GetApi (slot 0); GetVersionString (slot 1); }
	getAPIPtr := readPointerSlot(basePtr, 0)
	getVersionPtr := readPointerSlot(basePtr, 1)
	if getAPIPtr == 0 || getVersionPtr == 0 {
		return "", fmt.Errorf("OrtApiBase function table is incomplete")
	}
	var getAPI func(version uint32) unsafe.Pointer
	var getVersionString func() unsafe.Pointer
	purego.RegisterFunc(&getAPI, getAPIPtr)
	purego.RegisterFunc(&getVersionString, getVersionPtr)

	version := cStringToGo(getVersionString())
	if version != ExpectedORTVersion {
		return "", fmt.Errorf("loaded ONNX Runtime version %q does not match expected %q", version, ExpectedORTVersion)
	}
	tablePtr := getAPI(ORTAPIVersion)
	if tablePtr == nil {
		return "", fmt.Errorf("ONNX Runtime %s does not expose ORT_API_VERSION %d", version, ORTAPIVersion)
	}

	bindings := []struct {
		name string
		slot uintptr
		fn   any
	}{
		{"GetErrorCode", ortSlotGetErrorCode, &api.getErrorCode},
		{"GetErrorMessage", ortSlotGetErrorMessage, &api.getErrorMessage},
		{"CreateEnv", ortSlotCreateEnv, &api.createEnv},
		{"DisableTelemetryEvents", ortSlotDisableTelemetryEvents, &api.disableTelemetryEvents},
		{"CreateSession", ortSlotCreateSession, &api.createSession},
		{"Run", ortSlotRun, &api.run},
		{"CreateSessionOptions", ortSlotCreateSessionOptions, &api.createSessionOptions},
		{"SetSessionGraphOptimizationLevel", ortSlotSetSessionGraphOptimizationLevel, &api.setSessionGraphOptimizationLevel},
		{"SetIntraOpNumThreads", ortSlotSetIntraOpNumThreads, &api.setIntraOpNumThreads},
		{"SetInterOpNumThreads", ortSlotSetInterOpNumThreads, &api.setInterOpNumThreads},
		{"SessionGetInputCount", ortSlotSessionGetInputCount, &api.sessionGetInputCount},
		{"SessionGetOutputCount", ortSlotSessionGetOutputCount, &api.sessionGetOutputCount},
		{"SessionGetInputTypeInfo", ortSlotSessionGetInputTypeInfo, &api.sessionGetInputTypeInfo},
		{"SessionGetOutputTypeInfo", ortSlotSessionGetOutputTypeInfo, &api.sessionGetOutputTypeInfo},
		{"SessionGetInputName", ortSlotSessionGetInputName, &api.sessionGetInputName},
		{"SessionGetOutputName", ortSlotSessionGetOutputName, &api.sessionGetOutputName},
		{"CreateTensorWithDataAsOrtValue", ortSlotCreateTensorWithDataAsOrtValue, &api.createTensorWithDataAsOrtValue},
		{"IsTensor", ortSlotIsTensor, &api.isTensor},
		{"GetTensorMutableData", ortSlotGetTensorMutableData, &api.getTensorMutableData},
		{"CastTypeInfoToTensorInfo", ortSlotCastTypeInfoToTensorInfo, &api.castTypeInfoToTensorInfo},
		{"GetTensorElementType", ortSlotGetTensorElementType, &api.getTensorElementType},
		{"GetDimensionsCount", ortSlotGetDimensionsCount, &api.getDimensionsCount},
		{"GetDimensions", ortSlotGetDimensions, &api.getDimensions},
		{"GetTensorShapeElementCount", ortSlotGetTensorShapeElementCount, &api.getTensorShapeElementCount},
		{"GetTensorTypeAndShape", ortSlotGetTensorTypeAndShape, &api.getTensorTypeAndShape},
		{"CreateCpuMemoryInfo", ortSlotCreateCpuMemoryInfo, &api.createCPUMemoryInfo},
		{"AllocatorFree", ortSlotAllocatorFree, &api.allocatorFree},
		{"GetAllocatorWithDefaultOptions", ortSlotGetAllocatorWithDefaultOptions, &api.getAllocatorWithDefaultOptions},
		{"ReleaseEnv", ortSlotReleaseEnv, &api.releaseEnv},
		{"ReleaseStatus", ortSlotReleaseStatus, &api.releaseStatus},
		{"ReleaseMemoryInfo", ortSlotReleaseMemoryInfo, &api.releaseMemoryInfo},
		{"ReleaseSession", ortSlotReleaseSession, &api.releaseSession},
		{"ReleaseValue", ortSlotReleaseValue, &api.releaseValue},
		{"ReleaseTypeInfo", ortSlotReleaseTypeInfo, &api.releaseTypeInfo},
		{"ReleaseTensorTypeAndShapeInfo", ortSlotReleaseTensorTypeAndShapeInfo, &api.releaseTensorTypeAndShapeInfo},
		{"ReleaseSessionOptions", ortSlotReleaseSessionOptions, &api.releaseSessionOptions},
		{"GetAvailableProviders", ortSlotGetAvailableProviders, &api.getAvailableProviders},
		{"ReleaseAvailableProviders", ortSlotReleaseAvailableProviders, &api.releaseAvailableProviders},
	}
	for _, b := range bindings {
		ptr := readPointerSlot(tablePtr, b.slot)
		if ptr == 0 {
			return "", fmt.Errorf("OrtApi v%d slot %d (%s) is null", ORTAPIVersion, b.slot, b.name)
		}
		purego.RegisterFunc(b.fn, ptr)
	}
	purego.RegisterFunc(&api.appendCPUExecutionProvider, appendCPUHandle)
	return version, nil
}

func (api *ortAPI) checkStatus(op string, status uintptr) error {
	if status == 0 {
		return nil
	}
	code := api.getErrorCode(status)
	msg := cStringToGo(api.getErrorMessage(status))
	api.releaseStatus(status)
	if msg == "" {
		return fmt.Errorf("%s failed (ort code %d)", op, code)
	}
	return fmt.Errorf("%s failed (ort code %d): %s", op, code, msg)
}

// Engine holds a single loaded ONNX Runtime native library and at most one
// active model session. All operations are serialized for single-active-call
// isolation; no global mutable state is used.
type Engine struct {
	mu           sync.Mutex
	closed       bool
	closeLibrary func()
	api          ortAPI
	ortVersion   string
	providers    []string
	env          uintptr
	memInfo      uintptr
	allocator    uintptr

	session        uintptr
	loadedPath     string
	loadedIntra    int
	loadedInter    int
	loadedInputs   []TensorSpec
	loadedOutputs  []TensorSpec
	loadedInputMap map[string]TensorSpec
	loadedOutMap   map[string]TensorSpec
}

func NewEngine(cfg ServerConfig) (*Engine, error) {
	libPath, err := validateManagedLibraryPath(cfg.LibraryPath, platformORTLibraryName)
	if err != nil {
		return nil, workerError(ErrCodeLibraryLoad, err)
	}
	resolvedPath, err := resolvePlatformORTLibraryPath(libPath, cfg)
	if err != nil {
		return nil, workerError(ErrCodeLibraryLoad, err)
	}
	handle, err := openPlatformORTLibrary(resolvedPath)
	if err != nil {
		return nil, workerError(ErrCodeLibraryLoad, err)
	}
	cleanup := func() {
		if handle.close != nil {
			handle.close()
		}
	}

	var getAPIBase func() unsafe.Pointer
	purego.RegisterFunc(&getAPIBase, handle.getAPIBase)

	var api ortAPI
	version, err := api.bind(getAPIBase(), handle.appendCPUHandle)
	if err != nil {
		cleanup()
		return nil, workerError(ErrCodeLibraryLoad, err)
	}

	providers, err := queryAvailableProviders(&api)
	if err != nil {
		cleanup()
		return nil, workerError(ErrCodeLibraryLoad, err)
	}
	hasCPU := false
	for _, provider := range providers {
		if provider == "CPUExecutionProvider" {
			hasCPU = true
			break
		}
	}
	if !hasCPU {
		cleanup()
		return nil, workerError(ErrCodeLibraryLoad, fmt.Errorf("ONNX Runtime %s does not expose CPUExecutionProvider", version))
	}

	logID := append([]byte("nimi-ort-worker"), 0)
	var pinner runtime.Pinner
	pinner.Pin(&logID[0])
	var env uintptr
	status := api.createEnv(ortLoggingLevelError, &logID[0], &env)
	pinner.Unpin()
	if err := api.checkStatus("CreateEnv", status); err != nil {
		cleanup()
		return nil, workerError(ErrCodeLibraryLoad, err)
	}
	if err := api.checkStatus("DisableTelemetryEvents", api.disableTelemetryEvents(env)); err != nil {
		api.releaseEnv(env)
		cleanup()
		return nil, workerError(ErrCodeLibraryLoad, err)
	}

	var memInfo uintptr
	if err := api.checkStatus("CreateCpuMemoryInfo", api.createCPUMemoryInfo(ortArenaAllocator, ortMemTypeDefault, &memInfo)); err != nil {
		api.releaseEnv(env)
		cleanup()
		return nil, workerError(ErrCodeLibraryLoad, err)
	}
	var allocator uintptr
	if err := api.checkStatus("GetAllocatorWithDefaultOptions", api.getAllocatorWithDefaultOptions(&allocator)); err != nil {
		api.releaseMemoryInfo(memInfo)
		api.releaseEnv(env)
		cleanup()
		return nil, workerError(ErrCodeLibraryLoad, err)
	}

	return &Engine{
		closeLibrary: handle.close,
		api:          api,
		ortVersion:   version,
		providers:    providers,
		env:          env,
		memInfo:      memInfo,
		allocator:    allocator,
	}, nil
}

func (e *Engine) Probe() (ProbeResult, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return ProbeResult{}, workerError(ErrCodeLibraryLoad, fmt.Errorf("ort engine is closed"))
	}
	return ProbeResult{
		ORTVersion: e.ortVersion,
		APIVersion: ORTAPIVersion,
		Providers:  append([]string(nil), e.providers...),
	}, nil
}

func (e *Engine) Load(req LoadRequest) (LoadResult, error) {
	modelPath, err := validateModelPath(req.ModelPath)
	if err != nil {
		return LoadResult{}, workerError(ErrCodeInvalidRequest, err)
	}
	intra, inter, err := normalizeThreadBounds(req.IntraOpThreads, req.InterOpThreads)
	if err != nil {
		return LoadResult{}, workerError(ErrCodeInvalidRequest, err)
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return LoadResult{}, workerError(ErrCodeModelLoad, fmt.Errorf("ort engine is closed"))
	}
	if e.session != 0 && e.loadedPath == modelPath && e.loadedIntra == intra && e.loadedInter == inter {
		return LoadResult{
			Reused:  true,
			Inputs:  cloneTensorSpecs(e.loadedInputs),
			Outputs: cloneTensorSpecs(e.loadedOutputs),
		}, nil
	}
	e.releaseSessionLocked()

	var opts uintptr
	if err := e.api.checkStatus("CreateSessionOptions", e.api.createSessionOptions(&opts)); err != nil {
		return LoadResult{}, workerError(ErrCodeModelLoad, err)
	}
	defer e.api.releaseSessionOptions(opts)

	if err := e.api.checkStatus("SetIntraOpNumThreads", e.api.setIntraOpNumThreads(opts, int32(intra))); err != nil {
		return LoadResult{}, workerError(ErrCodeModelLoad, err)
	}
	if err := e.api.checkStatus("SetInterOpNumThreads", e.api.setInterOpNumThreads(opts, int32(inter))); err != nil {
		return LoadResult{}, workerError(ErrCodeModelLoad, err)
	}
	if err := e.api.checkStatus("SetSessionGraphOptimizationLevel", e.api.setSessionGraphOptimizationLevel(opts, ortGraphOptEnableAll)); err != nil {
		return LoadResult{}, workerError(ErrCodeModelLoad, err)
	}
	// Explicit CPUExecutionProvider only: never register CUDA, DirectML, or CoreML.
	if err := e.api.checkStatus("AppendExecutionProvider_CPU", e.api.appendCPUExecutionProvider(opts, ortProviderCPUUseArena)); err != nil {
		return LoadResult{}, workerError(ErrCodeModelLoad, err)
	}

	session, err := createPlatformSession(&e.api, e.env, modelPath, opts)
	if err != nil {
		return LoadResult{}, workerError(ErrCodeModelLoad, err)
	}

	inputs, outputs, err := inspectSessionIO(&e.api, session, e.allocator)
	if err != nil {
		e.api.releaseSession(session)
		return LoadResult{}, workerError(ErrCodeModelLoad, err)
	}

	e.session = session
	e.loadedPath = modelPath
	e.loadedIntra = intra
	e.loadedInter = inter
	e.loadedInputs = inputs
	e.loadedOutputs = outputs
	e.loadedInputMap = make(map[string]TensorSpec, len(inputs))
	for _, spec := range inputs {
		e.loadedInputMap[spec.Name] = spec
	}
	e.loadedOutMap = make(map[string]TensorSpec, len(outputs))
	for _, spec := range outputs {
		e.loadedOutMap[spec.Name] = spec
	}

	return LoadResult{
		Reused:  false,
		Inputs:  cloneTensorSpecs(inputs),
		Outputs: cloneTensorSpecs(outputs),
	}, nil
}

func (e *Engine) Run(req RunRequest) (RunResult, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return RunResult{}, workerError(ErrCodeInference, fmt.Errorf("ort engine is closed"))
	}
	if e.session == 0 {
		return RunResult{}, workerError(ErrCodeModelLoad, fmt.Errorf("no ONNX model session is loaded"))
	}
	if len(req.Inputs) == 0 || len(req.Inputs) > MaxTensorCount {
		return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("input tensor count %d is outside 1..%d", len(req.Inputs), MaxTensorCount))
	}
	outputNames := req.OutputNames
	if len(outputNames) == 0 {
		outputNames = make([]string, len(e.loadedOutputs))
		for i, spec := range e.loadedOutputs {
			outputNames[i] = spec.Name
		}
	}
	if len(outputNames) == 0 || len(outputNames) > MaxTensorCount {
		return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("output tensor count %d is outside 1..%d", len(outputNames), MaxTensorCount))
	}

	var pinner runtime.Pinner
	defer pinner.Unpin()

	// Pin zero-length fallback byte so C API never sees a NULL data pointer for 0-element tensors.
	var emptyBacking [1]byte
	pinner.Pin(&emptyBacking[0])

	inNameBufs := make([][]byte, len(req.Inputs))
	inNamePtrs := make([]unsafe.Pointer, len(req.Inputs))
	inValues := make([]uintptr, len(req.Inputs))
	defer func() {
		for _, v := range inValues {
			if v != 0 {
				e.api.releaseValue(v)
			}
		}
	}()

	seenInputs := make(map[string]bool, len(req.Inputs))
	for i, input := range req.Inputs {
		if input.Name == "" || strings.ContainsRune(input.Name, 0) {
			return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("input tensor name %q is invalid", input.Name))
		}
		if seenInputs[input.Name] {
			return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("duplicate input tensor %q", input.Name))
		}
		seenInputs[input.Name] = true
		if _, known := e.loadedInputMap[input.Name]; !known {
			return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("unknown input tensor %q", input.Name))
		}
		expectedBytes, err := checkedTensorByteLength(input.DType, input.Shape)
		if err != nil {
			return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("input tensor %q: %w", input.Name, err))
		}
		if int64(len(input.Data)) != expectedBytes {
			return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("input tensor %q byte length %d does not match expected %d", input.Name, len(input.Data), expectedBytes))
		}
		onnxType, err := input.DType.onnxType()
		if err != nil {
			return RunResult{}, workerError(ErrCodeInvalidRequest, err)
		}

		nameBuf := append([]byte(input.Name), 0)
		pinner.Pin(&nameBuf[0])
		inNameBufs[i] = nameBuf
		inNamePtrs[i] = unsafe.Pointer(&nameBuf[0])

		var dataPtr unsafe.Pointer
		if len(input.Data) > 0 {
			pinner.Pin(&input.Data[0])
			dataPtr = unsafe.Pointer(&input.Data[0])
		} else {
			dataPtr = unsafe.Pointer(&emptyBacking[0])
		}

		var shapePtr unsafe.Pointer
		if len(input.Shape) > 0 {
			shapeCopy := append([]int64(nil), input.Shape...)
			pinner.Pin(&shapeCopy[0])
			shapePtr = unsafe.Pointer(&shapeCopy[0])
		}

		var val uintptr
		status := e.api.createTensorWithDataAsOrtValue(
			e.memInfo,
			dataPtr,
			uintptr(len(input.Data)),
			shapePtr,
			uintptr(len(input.Shape)),
			onnxType,
			&val,
		)
		if err := e.api.checkStatus("CreateTensorWithDataAsOrtValue", status); err != nil {
			return RunResult{}, workerError(ErrCodeInference, err)
		}
		inValues[i] = val
	}

	outNameBufs := make([][]byte, len(outputNames))
	outNamePtrs := make([]unsafe.Pointer, len(outputNames))
	for i, name := range outputNames {
		if name == "" || strings.ContainsRune(name, 0) {
			return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("output tensor name %q is invalid", name))
		}
		if _, known := e.loadedOutMap[name]; !known {
			return RunResult{}, workerError(ErrCodeInvalidRequest, fmt.Errorf("unknown output tensor %q", name))
		}
		nameBuf := append([]byte(name), 0)
		pinner.Pin(&nameBuf[0])
		outNameBufs[i] = nameBuf
		outNamePtrs[i] = unsafe.Pointer(&nameBuf[0])
	}

	outValues := make([]uintptr, len(outputNames))
	defer func() {
		for _, v := range outValues {
			if v != 0 {
				e.api.releaseValue(v)
			}
		}
	}()

	pinner.Pin(&inNamePtrs[0])
	pinner.Pin(&inValues[0])
	pinner.Pin(&outNamePtrs[0])
	pinner.Pin(&outValues[0])

	status := e.api.run(
		e.session,
		0,
		unsafe.Pointer(&inNamePtrs[0]),
		unsafe.Pointer(&inValues[0]),
		uintptr(len(inValues)),
		unsafe.Pointer(&outNamePtrs[0]),
		uintptr(len(outNamePtrs)),
		unsafe.Pointer(&outValues[0]),
	)
	runtime.KeepAlive(inNameBufs)
	runtime.KeepAlive(outNameBufs)
	if err := e.api.checkStatus("Run", status); err != nil {
		return RunResult{}, workerError(ErrCodeInference, err)
	}

	outputs := make([]TensorValue, len(outputNames))
	var totalOutputBytes int64
	for i, name := range outputNames {
		tensor, err := extractOutputTensor(&e.api, name, outValues[i])
		if err != nil {
			return RunResult{}, workerError(ErrCodeInference, err)
		}
		totalOutputBytes += int64(len(tensor.Data))
		if totalOutputBytes > MaxFramePayloadBytes {
			return RunResult{}, workerError(ErrCodeInference, fmt.Errorf("combined output tensor payload exceeds %d byte bound", MaxFramePayloadBytes))
		}
		outputs[i] = tensor
	}
	return RunResult{Outputs: outputs}, nil
}

func (e *Engine) Unload() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.releaseSessionLocked()
	return nil
}

func (e *Engine) Close() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return nil
	}
	e.closed = true
	e.releaseSessionLocked()
	if e.memInfo != 0 {
		e.api.releaseMemoryInfo(e.memInfo)
		e.memInfo = 0
	}
	if e.env != 0 {
		e.api.releaseEnv(e.env)
		e.env = 0
	}
	e.allocator = 0
	if e.closeLibrary != nil {
		e.closeLibrary()
		e.closeLibrary = nil
	}
	return nil
}

func (e *Engine) releaseSessionLocked() {
	if e.session != 0 {
		e.api.releaseSession(e.session)
		e.session = 0
	}
	e.loadedPath = ""
	e.loadedIntra = 0
	e.loadedInter = 0
	e.loadedInputs = nil
	e.loadedOutputs = nil
	e.loadedInputMap = nil
	e.loadedOutMap = nil
}

func queryAvailableProviders(api *ortAPI) ([]string, error) {
	var listPtr unsafe.Pointer
	var count int32
	if err := api.checkStatus("GetAvailableProviders", api.getAvailableProviders(&listPtr, &count)); err != nil {
		return nil, err
	}
	if listPtr == nil || count <= 0 {
		return nil, fmt.Errorf("GetAvailableProviders returned empty provider list")
	}
	defer func() {
		_ = api.checkStatus("ReleaseAvailableProviders", api.releaseAvailableProviders(listPtr, count))
	}()
	ptrs := unsafe.Slice((*unsafe.Pointer)(listPtr), int(count))
	providers := make([]string, 0, len(ptrs))
	for _, ptr := range ptrs {
		providers = append(providers, cStringToGo(ptr))
	}
	return providers, nil
}

func inspectSessionIO(api *ortAPI, session uintptr, allocator uintptr) ([]TensorSpec, []TensorSpec, error) {
	var inCount, outCount uintptr
	if err := api.checkStatus("SessionGetInputCount", api.sessionGetInputCount(session, &inCount)); err != nil {
		return nil, nil, err
	}
	if err := api.checkStatus("SessionGetOutputCount", api.sessionGetOutputCount(session, &outCount)); err != nil {
		return nil, nil, err
	}
	if inCount == 0 || inCount > MaxTensorCount || outCount == 0 || outCount > MaxTensorCount {
		return nil, nil, fmt.Errorf("ONNX model input/output counts (%d/%d) exceed supported bounds", inCount, outCount)
	}
	inputs := make([]TensorSpec, 0, inCount)
	for i := uintptr(0); i < inCount; i++ {
		spec, err := inspectPortSpec(api, session, allocator, i, true)
		if err != nil {
			return nil, nil, fmt.Errorf("inspect model input %d: %w", i, err)
		}
		inputs = append(inputs, spec)
	}
	outputs := make([]TensorSpec, 0, outCount)
	for i := uintptr(0); i < outCount; i++ {
		spec, err := inspectPortSpec(api, session, allocator, i, false)
		if err != nil {
			return nil, nil, fmt.Errorf("inspect model output %d: %w", i, err)
		}
		outputs = append(outputs, spec)
	}
	return inputs, outputs, nil
}

func inspectPortSpec(api *ortAPI, session uintptr, allocator uintptr, index uintptr, isInput bool) (TensorSpec, error) {
	var namePtr unsafe.Pointer
	var status uintptr
	if isInput {
		status = api.sessionGetInputName(session, index, allocator, &namePtr)
	} else {
		status = api.sessionGetOutputName(session, index, allocator, &namePtr)
	}
	if err := api.checkStatus("SessionGetPortName", status); err != nil {
		return TensorSpec{}, err
	}
	name := cStringToGo(namePtr)
	if namePtr != nil {
		_ = api.checkStatus("AllocatorFree", api.allocatorFree(allocator, namePtr))
	}

	var typeInfo uintptr
	if isInput {
		status = api.sessionGetInputTypeInfo(session, index, &typeInfo)
	} else {
		status = api.sessionGetOutputTypeInfo(session, index, &typeInfo)
	}
	if err := api.checkStatus("SessionGetPortTypeInfo", status); err != nil {
		return TensorSpec{}, err
	}
	defer api.releaseTypeInfo(typeInfo)

	// CastTypeInfoToTensorInfo returns a borrowed non-owning pointer owned by typeInfo.
	var tensorInfo uintptr
	if err := api.checkStatus("CastTypeInfoToTensorInfo", api.castTypeInfoToTensorInfo(typeInfo, &tensorInfo)); err != nil {
		return TensorSpec{}, err
	}
	if tensorInfo == 0 {
		return TensorSpec{}, fmt.Errorf("port %q is not a tensor", name)
	}
	dtype, shape, err := readTensorTypeAndShape(api, tensorInfo)
	if err != nil {
		return TensorSpec{}, fmt.Errorf("port %q: %w", name, err)
	}
	return TensorSpec{Name: name, DType: dtype, Shape: shape}, nil
}

func readTensorTypeAndShape(api *ortAPI, tensorInfo uintptr) (TensorDType, []int64, error) {
	var elemCode int32
	if err := api.checkStatus("GetTensorElementType", api.getTensorElementType(tensorInfo, &elemCode)); err != nil {
		return "", nil, err
	}
	dtype, err := dtypeFromONNX(elemCode)
	if err != nil {
		return "", nil, err
	}
	var rank uintptr
	if err := api.checkStatus("GetDimensionsCount", api.getDimensionsCount(tensorInfo, &rank)); err != nil {
		return "", nil, err
	}
	if rank > MaxTensorRank {
		return "", nil, fmt.Errorf("tensor rank %d exceeds limit %d", rank, MaxTensorRank)
	}
	shape := make([]int64, int(rank))
	if rank > 0 {
		var pinner runtime.Pinner
		pinner.Pin(&shape[0])
		status := api.getDimensions(tensorInfo, unsafe.Pointer(&shape[0]), rank)
		pinner.Unpin()
		if err := api.checkStatus("GetDimensions", status); err != nil {
			return "", nil, err
		}
	}
	return dtype, shape, nil
}

func extractOutputTensor(api *ortAPI, name string, value uintptr) (TensorValue, error) {
	if value == 0 {
		return TensorValue{}, fmt.Errorf("output tensor %q is null", name)
	}
	var isTensor int32
	if err := api.checkStatus("IsTensor", api.isTensor(value, &isTensor)); err != nil {
		return TensorValue{}, err
	}
	if isTensor == 0 {
		return TensorValue{}, fmt.Errorf("output %q is not a tensor", name)
	}
	var info uintptr
	if err := api.checkStatus("GetTensorTypeAndShape", api.getTensorTypeAndShape(value, &info)); err != nil {
		return TensorValue{}, err
	}
	defer api.releaseTensorTypeAndShapeInfo(info)

	dtype, shape, err := readTensorTypeAndShape(api, info)
	if err != nil {
		return TensorValue{}, fmt.Errorf("output tensor %q: %w", name, err)
	}
	var elemCount uintptr
	if err := api.checkStatus("GetTensorShapeElementCount", api.getTensorShapeElementCount(info, &elemCount)); err != nil {
		return TensorValue{}, err
	}
	expectedBytes, err := checkedTensorByteLength(dtype, shape)
	if err != nil {
		return TensorValue{}, fmt.Errorf("output tensor %q: %w", name, err)
	}
	elemSize, _ := dtype.ByteSize()
	if int64(elemCount)*int64(elemSize) != expectedBytes {
		return TensorValue{}, fmt.Errorf("output tensor %q element count %d disagrees with shape %v", name, elemCount, shape)
	}
	outBytes := make([]byte, int(expectedBytes))
	if expectedBytes > 0 {
		var dataPtr unsafe.Pointer
		if err := api.checkStatus("GetTensorMutableData", api.getTensorMutableData(value, &dataPtr)); err != nil {
			return TensorValue{}, err
		}
		if dataPtr == nil {
			return TensorValue{}, fmt.Errorf("output tensor %q data pointer is null", name)
		}
		src := unsafe.Slice((*byte)(dataPtr), int(expectedBytes))
		copy(outBytes, src)
	}
	return TensorValue{
		Name:  name,
		DType: dtype,
		Shape: shape,
		Data:  outBytes,
	}, nil
}

func readPointerSlot(table unsafe.Pointer, index uintptr) uintptr {
	return *(*uintptr)(unsafe.Add(table, index*unsafe.Sizeof(uintptr(0))))
}

func cStringToGo(ptr unsafe.Pointer) string {
	if ptr == nil {
		return ""
	}
	const maxLen = 64 << 10
	n := 0
	for n < maxLen {
		if *(*byte)(unsafe.Add(ptr, n)) == 0 {
			break
		}
		n++
	}
	if n == 0 {
		return ""
	}
	return string(unsafe.Slice((*byte)(ptr), n))
}

func verifyManagedORTLibrary(path string, cfg ServerConfig) (string, error) {
	if expected := strings.TrimSpace(cfg.ExpectedLibrarySHA256); expected != "" {
		if err := verifyFileSHA256(path, expected); err != nil {
			return "", err
		}
	}
	return path, nil
}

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

func validateModelPath(path string) (string, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" || strings.ContainsRune(trimmed, 0) {
		return "", fmt.Errorf("ONNX model path is required")
	}
	cleaned := filepath.Clean(trimmed)
	if !filepath.IsAbs(cleaned) {
		return "", fmt.Errorf("ONNX model path must be absolute")
	}
	info, err := os.Stat(cleaned)
	if err != nil {
		return "", fmt.Errorf("stat ONNX model path: %w", err)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("ONNX model path is not a regular file")
	}
	return cleaned, nil
}

func normalizeThreadBounds(intra, inter int) (int, int, error) {
	if intra == 0 {
		intra = DefaultIntraOpThreads
	}
	if inter == 0 {
		inter = DefaultInterOpThreads
	}
	if intra < 1 || intra > MaxBoundedThreads || inter < 1 || inter > MaxBoundedThreads {
		return 0, 0, fmt.Errorf("ORT thread counts intra=%d inter=%d must be within 1..%d", intra, inter, MaxBoundedThreads)
	}
	return intra, inter, nil
}

func verifyFileSHA256(path string, expected string) error {
	expected = strings.ToLower(strings.TrimSpace(expected))
	if len(expected) != sha256.Size*2 {
		return fmt.Errorf("expected SHA-256 digest is invalid")
	}
	f, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("open file for SHA-256 verification: %w", err)
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return fmt.Errorf("hash file: %w", err)
	}
	actual := hex.EncodeToString(h.Sum(nil))
	if actual != expected {
		return fmt.Errorf("file SHA-256 mismatch: expected=%s actual=%s", expected, actual)
	}
	return nil
}

func cloneTensorSpecs(in []TensorSpec) []TensorSpec {
	out := make([]TensorSpec, len(in))
	for i, s := range in {
		out[i] = TensorSpec{
			Name:  s.Name,
			DType: s.DType,
			Shape: append([]int64(nil), s.Shape...),
		}
	}
	return out
}
