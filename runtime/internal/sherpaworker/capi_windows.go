//go:build windows && amd64

package sherpaworker

import (
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"github.com/ebitengine/purego"
	"golang.org/x/sys/windows"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

type sherpaCAPI struct {
	getVersionStr    func() *byte
	getORTVersionStr func() *byte
	fileExists       func(*byte) int32
	destroyOnlineStm func(uintptr)
	acceptWaveform   func(uintptr, int32, *float32, int32)
	inputFinished    func(uintptr)

	createEmbedder    func(*SherpaSpeakerEmbeddingExtractorConfig) uintptr
	destroyEmbedder   func(uintptr)
	embedderDim       func(uintptr) int32
	createEmbedStream func(uintptr) uintptr
	embedderIsReady   func(uintptr, uintptr) int32
	computeEmbedding  func(uintptr, uintptr) *float32
	destroyEmbedding  func(*float32)

	createDiarizer        func(*SherpaOfflineSpeakerDiarizationConfig) uintptr
	destroyDiarizer       func(uintptr)
	diarizerSampleRate    func(uintptr) int32
	diarizerSetConfig     func(uintptr, *SherpaOfflineSpeakerDiarizationConfig)
	diarizerProcess       func(uintptr, *float32, int32) uintptr
	diarizerNumSpeakers   func(uintptr) int32
	diarizerNumSegments   func(uintptr) int32
	diarizerSortByStart   func(uintptr) *SherpaOfflineSpeakerDiarizationSegment
	diarizerDestroySeg    func(*SherpaOfflineSpeakerDiarizationSegment)
	diarizerDestroyResult func(uintptr)
}

// Library owns loaded handles for a verified managed Sherpa-ONNX package directory.
// It keeps Sherpa's paired onnxruntime.dll completely isolated inside packageDir.
type Library struct {
	packageDir    string
	ortHandle     windows.Handle
	sherpaHandle  windows.Handle
	api           sherpaCAPI
	sherpaVersion string
	ortVersion    string
}

// OpenLibrary loads Sherpa-ONNX's paired onnxruntime.dll and sherpa-onnx-c-api.dll
// exclusively from packageDir via LoadLibraryEx(LOAD_WITH_ALTERED_SEARCH_PATH).
func OpenLibrary(packageDir string) (*Library, error) {
	cleaned := filepath.Clean(strings.TrimSpace(packageDir))
	if cleaned == "" || !filepath.IsAbs(cleaned) || cleaned != strings.TrimSpace(packageDir) || strings.ContainsRune(cleaned, 0) {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("open sherpa library: package directory must be a canonical absolute path"))
	}
	dirInfo, err := os.Lstat(cleaned)
	if err != nil || !dirInfo.IsDir() || dirInfo.Mode()&os.ModeSymlink != 0 {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("open sherpa library: package directory is unavailable"))
	}

	ortPath := filepath.Join(cleaned, "onnxruntime.dll")
	sherpaPath := filepath.Join(cleaned, "sherpa-onnx-c-api.dll")
	for _, candidate := range []struct {
		name string
		path string
	}{
		{"onnxruntime.dll", ortPath},
		{"sherpa-onnx-c-api.dll", sherpaPath},
	} {
		info, statErr := os.Lstat(candidate.path)
		if statErr != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return nil, wrapError(ErrorKindLoad, fmt.Errorf("open sherpa library: managed %s is unavailable in package directory", candidate.name))
		}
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
	ortRuntimeVersion, err := verifyPairedORTAPI(ortHandle)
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

	lib := &Library{
		packageDir:   cleaned,
		ortHandle:    ortHandle,
		sherpaHandle: sherpaHandle,
		ortVersion:   ortRuntimeVersion,
	}
	if err := lib.api.bind(func(symbol string) (uintptr, error) {
		return windows.GetProcAddress(sherpaHandle, symbol)
	}); err != nil {
		_ = lib.Close()
		return nil, wrapError(ErrorKindLoad, err)
	}

	lib.sherpaVersion = strings.TrimSpace(goCString(lib.api.getVersionStr(), 256))
	if lib.sherpaVersion != PackageVersion {
		_ = lib.Close()
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("sherpa-onnx version mismatch: expected %s got %q", PackageVersion, lib.sherpaVersion))
	}
	return lib, nil
}

type ortApiBase struct {
	GetApi           uintptr
	GetVersionString uintptr
}

func verifyPairedORTAPI(ortHandle windows.Handle) (string, error) {
	addr, err := windows.GetProcAddress(ortHandle, "OrtGetApiBase")
	if err != nil {
		return "", fmt.Errorf("resolve OrtGetApiBase: %w", err)
	}
	var getApiBase func() *ortApiBase
	purego.RegisterFunc(&getApiBase, addr)
	base := getApiBase()
	if base == nil {
		return "", fmt.Errorf("OrtGetApiBase returned null")
	}
	if base.GetApi == 0 || base.GetVersionString == 0 {
		return "", fmt.Errorf("OrtApiBase missing required function pointers")
	}
	var getVersion func() *byte
	purego.RegisterFunc(&getVersion, base.GetVersionString)
	version := strings.TrimSpace(goCString(getVersion(), 256))
	if version != PairedORTVersion && !strings.HasPrefix(version, PairedORTVersion+".") {
		return "", fmt.Errorf("paired onnxruntime version mismatch: expected %s got %q", PairedORTVersion, version)
	}
	var getApi func(uint32) uintptr
	purego.RegisterFunc(&getApi, base.GetApi)
	if getApi(RequiredORTAPIVersion) == 0 {
		return "", fmt.Errorf("paired onnxruntime %q does not support required ORT API version %d", version, RequiredORTAPIVersion)
	}
	return version, nil
}

func (api *sherpaCAPI) bind(find func(string) (uintptr, error)) error {
	exports := []struct {
		name string
		fn   any
	}{
		{"SherpaOnnxGetVersionStr", &api.getVersionStr},
		{"SherpaOnnxGetOnnxruntimeVersionStr", &api.getORTVersionStr},
		{"SherpaOnnxFileExists", &api.fileExists},
		{"SherpaOnnxDestroyOnlineStream", &api.destroyOnlineStm},
		{"SherpaOnnxOnlineStreamAcceptWaveform", &api.acceptWaveform},
		{"SherpaOnnxOnlineStreamInputFinished", &api.inputFinished},

		{"SherpaOnnxCreateSpeakerEmbeddingExtractor", &api.createEmbedder},
		{"SherpaOnnxDestroySpeakerEmbeddingExtractor", &api.destroyEmbedder},
		{"SherpaOnnxSpeakerEmbeddingExtractorDim", &api.embedderDim},
		{"SherpaOnnxSpeakerEmbeddingExtractorCreateStream", &api.createEmbedStream},
		{"SherpaOnnxSpeakerEmbeddingExtractorIsReady", &api.embedderIsReady},
		{"SherpaOnnxSpeakerEmbeddingExtractorComputeEmbedding", &api.computeEmbedding},
		{"SherpaOnnxSpeakerEmbeddingExtractorDestroyEmbedding", &api.destroyEmbedding},

		{"SherpaOnnxCreateOfflineSpeakerDiarization", &api.createDiarizer},
		{"SherpaOnnxDestroyOfflineSpeakerDiarization", &api.destroyDiarizer},
		{"SherpaOnnxOfflineSpeakerDiarizationGetSampleRate", &api.diarizerSampleRate},
		{"SherpaOnnxOfflineSpeakerDiarizationSetConfig", &api.diarizerSetConfig},
		{"SherpaOnnxOfflineSpeakerDiarizationProcess", &api.diarizerProcess},
		{"SherpaOnnxOfflineSpeakerDiarizationResultGetNumSpeakers", &api.diarizerNumSpeakers},
		{"SherpaOnnxOfflineSpeakerDiarizationResultGetNumSegments", &api.diarizerNumSegments},
		{"SherpaOnnxOfflineSpeakerDiarizationResultSortByStartTime", &api.diarizerSortByStart},
		{"SherpaOnnxOfflineSpeakerDiarizationDestroySegment", &api.diarizerDestroySeg},
		{"SherpaOnnxOfflineSpeakerDiarizationDestroyResult", &api.diarizerDestroyResult},
	}
	for _, export := range exports {
		addr, err := find(export.name)
		if err != nil {
			return fmt.Errorf("bind sherpa export %s: %w", export.name, err)
		}
		purego.RegisterFunc(export.fn, addr)
	}
	return nil
}

// SherpaVersion returns the version string reported by SherpaOnnxGetVersionStr.
func (l *Library) SherpaVersion() string {
	if l == nil {
		return ""
	}
	return l.sherpaVersion
}

// OnnxRuntimeVersion returns the paired ORT version string reported by SherpaOnnxGetOnnxruntimeVersionStr.
func (l *Library) OnnxRuntimeVersion() string {
	if l == nil {
		return ""
	}
	return l.ortVersion
}

// FileExists calls SherpaOnnxFileExists for path (UTF-8).
func (l *Library) FileExists(path string) bool {
	if l == nil || l.sherpaHandle == 0 || strings.ContainsRune(path, 0) {
		return false
	}
	ptr, buf := cStringBytes(path)
	res := l.api.fileExists(ptr)
	runtime.KeepAlive(buf)
	return res != 0
}

// Close releases the loaded DLL handles.
func (l *Library) Close() error {
	if l == nil {
		return nil
	}
	var firstErr error
	if l.sherpaHandle != 0 {
		if err := windows.FreeLibrary(l.sherpaHandle); err != nil && firstErr == nil {
			firstErr = fmt.Errorf("free sherpa-onnx-c-api.dll: %w", err)
		}
		l.sherpaHandle = 0
	}
	if l.ortHandle != 0 {
		if err := windows.FreeLibrary(l.ortHandle); err != nil && firstErr == nil {
			firstErr = fmt.Errorf("free sherpa onnxruntime.dll: %w", err)
		}
		l.ortHandle = 0
	}
	return firstErr
}

// SpeakerEmbeddingExtractor wraps an owned SherpaOnnxSpeakerEmbeddingExtractor handle.
type SpeakerEmbeddingExtractor struct {
	lib    *Library
	handle uintptr
	dim    int
}

// NewSpeakerEmbeddingExtractor creates a native Sherpa speaker embedding extractor.
func (l *Library) NewSpeakerEmbeddingExtractor(modelPath string, numThreads int32, provider string) (*SpeakerEmbeddingExtractor, error) {
	if l == nil || l.sherpaHandle == 0 {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create speaker embedding extractor: sherpa library is closed"))
	}
	if err := validateModelFilePath(modelPath); err != nil {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create speaker embedding extractor: %w", err))
	}
	if numThreads <= 0 {
		numThreads = 1
	}
	if strings.TrimSpace(provider) == "" {
		provider = "cpu"
	}
	if provider != "cpu" {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create speaker embedding extractor: provider %q is not admitted", provider))
	}

	modelPtr, modelBuf := cStringBytes(modelPath)
	providerPtr, providerBuf := cStringBytes(provider)
	cfg := SherpaSpeakerEmbeddingExtractorConfig{
		Model:      modelPtr,
		NumThreads: numThreads,
		Debug:      0,
		Provider:   providerPtr,
	}
	handle := l.api.createEmbedder(&cfg)
	runtime.KeepAlive(modelBuf)
	runtime.KeepAlive(providerBuf)
	if handle == 0 {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create speaker embedding extractor: sherpa returned null handle"))
	}
	dim := int(l.api.embedderDim(handle))
	if dim < 1 || dim > MaxEmbeddingDimension {
		l.api.destroyEmbedder(handle)
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create speaker embedding extractor: invalid native dimension %d", dim))
	}
	return &SpeakerEmbeddingExtractor{lib: l, handle: handle, dim: dim}, nil
}

// Dim returns the native embedding dimension reported by Sherpa.
func (e *SpeakerEmbeddingExtractor) Dim() int {
	if e == nil {
		return 0
	}
	return e.dim
}

// Compute runs speaker embedding extraction on mono float32 samples at sampleRate Hz.
func (e *SpeakerEmbeddingExtractor) Compute(sampleRate int32, samples []float32) ([]float64, error) {
	if e == nil || e.lib == nil || e.handle == 0 {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("compute speaker embedding: extractor is closed"))
	}
	if sampleRate != SampleRateHz {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("compute speaker embedding: sample rate must be %d Hz", SampleRateHz))
	}
	if len(samples) == 0 {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("compute speaker embedding: audio is empty"))
	}
	if len(samples) > MaxSpeakerEmbedFrames {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("compute speaker embedding: speaker input exceeds %d seconds", MaxSpeakerEmbedSeconds))
	}
	for _, sample := range samples {
		if math.IsNaN(float64(sample)) || math.IsInf(float64(sample), 0) {
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("compute speaker embedding: audio samples are non-finite"))
		}
	}

	api := &e.lib.api
	stream := api.createEmbedStream(e.handle)
	if stream == 0 {
		return nil, wrapError(ErrorKindInference, fmt.Errorf("compute speaker embedding: failed to create stream"))
	}
	defer api.destroyOnlineStm(stream)

	api.acceptWaveform(stream, sampleRate, &samples[0], int32(len(samples)))
	runtime.KeepAlive(samples)
	api.inputFinished(stream)

	if api.embedderIsReady(e.handle, stream) == 0 {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("compute speaker embedding: audio contains no computable speaker features"))
	}

	vecPtr := api.computeEmbedding(e.handle, stream)
	if vecPtr == nil {
		return nil, wrapError(ErrorKindInference, fmt.Errorf("compute speaker embedding: native compute returned null"))
	}
	defer api.destroyEmbedding(vecPtr)

	raw := unsafe.Slice(vecPtr, e.dim)
	vector := make([]float64, e.dim)
	nonzero := false
	for i, v := range raw {
		val := float64(v)
		if math.IsNaN(val) || math.IsInf(val, 0) {
			return nil, wrapError(ErrorKindInference, fmt.Errorf("compute speaker embedding: extractor returned non-finite value"))
		}
		if val != 0 {
			nonzero = true
		}
		vector[i] = val
	}
	if !nonzero {
		return nil, wrapError(ErrorKindInference, fmt.Errorf("compute speaker embedding: extractor returned zero vector"))
	}
	return vector, nil
}

// Close destroys the native speaker embedding extractor.
func (e *SpeakerEmbeddingExtractor) Close() {
	if e == nil || e.lib == nil || e.handle == 0 {
		return
	}
	e.lib.api.destroyEmbedder(e.handle)
	e.handle = 0
}

// OfflineSpeakerDiarizer wraps an owned SherpaOnnxOfflineSpeakerDiarization handle.
type OfflineSpeakerDiarizer struct {
	lib        *Library
	handle     uintptr
	sampleRate int32
}

// NewOfflineSpeakerDiarizer creates a native Sherpa offline speaker diarizer.
func (l *Library) NewOfflineSpeakerDiarizer(cfg DiarizerConfig) (*OfflineSpeakerDiarizer, error) {
	if l == nil || l.sherpaHandle == 0 {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create offline speaker diarizer: sherpa library is closed"))
	}
	if err := validateModelFilePath(cfg.SegmenterModelPath); err != nil {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create offline speaker diarizer segmenter: %w", err))
	}
	if err := validateModelFilePath(cfg.EncoderModelPath); err != nil {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create offline speaker diarizer encoder: %w", err))
	}
	if cfg.NumThreads <= 0 {
		cfg.NumThreads = 1
	}
	if strings.TrimSpace(cfg.Provider) == "" {
		cfg.Provider = "cpu"
	}
	if cfg.Provider != "cpu" {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create offline speaker diarizer: provider %q is not admitted", cfg.Provider))
	}
	if cfg.WindowShiftRatio <= 0 || cfg.WindowShiftRatio > 1 {
		cfg.WindowShiftRatio = DefaultWindowShiftRatio
	}
	if cfg.Threshold <= 0 {
		cfg.Threshold = DefaultClusterThreshold
	}
	if cfg.MinDurationOn < 0 {
		cfg.MinDurationOn = DefaultMinDurationOn
	}
	if cfg.MinDurationOff < 0 {
		cfg.MinDurationOff = DefaultMinDurationOff
	}
	if cfg.NumClusters == 0 {
		cfg.NumClusters = -1
	}

	segPtr, segBuf := cStringBytes(cfg.SegmenterModelPath)
	encPtr, encBuf := cStringBytes(cfg.EncoderModelPath)
	provPtr, provBuf := cStringBytes(cfg.Provider)
	nativeCfg := SherpaOfflineSpeakerDiarizationConfig{
		Segmentation: SherpaOfflineSpeakerSegmentationModelConfig{
			Pyannote: SherpaOfflineSpeakerSegmentationPyannoteModelConfig{
				Model:            segPtr,
				WindowShiftRatio: cfg.WindowShiftRatio,
			},
			NumThreads: cfg.NumThreads,
			Debug:      0,
			Provider:   provPtr,
		},
		Embedding: SherpaSpeakerEmbeddingExtractorConfig{
			Model:      encPtr,
			NumThreads: cfg.NumThreads,
			Debug:      0,
			Provider:   provPtr,
		},
		Clustering: SherpaFastClusteringConfig{
			NumClusters:       cfg.NumClusters,
			Threshold:         cfg.Threshold,
			ComputeConfidence: 0,
		},
		MinDurationOn:  cfg.MinDurationOn,
		MinDurationOff: cfg.MinDurationOff,
	}
	handle := l.api.createDiarizer(&nativeCfg)
	runtime.KeepAlive(segBuf)
	runtime.KeepAlive(encBuf)
	runtime.KeepAlive(provBuf)
	if handle == 0 {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create offline speaker diarizer: sherpa returned null handle"))
	}
	sr := l.api.diarizerSampleRate(handle)
	if sr != SampleRateHz {
		l.api.destroyDiarizer(handle)
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("create offline speaker diarizer: unexpected native sample rate %d", sr))
	}
	return &OfflineSpeakerDiarizer{lib: l, handle: handle, sampleRate: sr}, nil
}

// SampleRate returns the expected sample rate reported by Sherpa.
func (d *OfflineSpeakerDiarizer) SampleRate() int32 {
	if d == nil {
		return 0
	}
	return d.sampleRate
}

// SetClustering updates the clustering parameters on an existing diarizer handle.
func (d *OfflineSpeakerDiarizer) SetClustering(numClusters int32, threshold float32) {
	if d == nil || d.lib == nil || d.handle == 0 {
		return
	}
	if numClusters == 0 {
		numClusters = -1
	}
	if threshold <= 0 {
		threshold = DefaultClusterThreshold
	}
	cfg := SherpaOfflineSpeakerDiarizationConfig{
		Clustering: SherpaFastClusteringConfig{
			NumClusters:       numClusters,
			Threshold:         threshold,
			ComputeConfidence: 0,
		},
	}
	d.lib.api.diarizerSetConfig(d.handle, &cfg)
}

// Process runs offline speaker diarization on mono 16 kHz float32 PCM samples and
// returns raw segments sorted by start time.
func (d *OfflineSpeakerDiarizer) Process(samples []float32) ([]RawSegment, error) {
	if d == nil || d.lib == nil || d.handle == 0 {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("diarize audio: diarizer is closed"))
	}
	if len(samples) == 0 {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("diarize audio: audio is empty"))
	}
	if len(samples) > MaxDiarizationFrames {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("diarize audio: audio exceeds %d seconds", MaxDiarizationSeconds))
	}
	for _, sample := range samples {
		if math.IsNaN(float64(sample)) || math.IsInf(float64(sample), 0) {
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("diarize audio: audio samples are non-finite"))
		}
	}

	api := &d.lib.api
	result := api.diarizerProcess(d.handle, &samples[0], int32(len(samples)))
	runtime.KeepAlive(samples)
	if result == 0 {
		return nil, wrapError(ErrorKindInference, fmt.Errorf("diarize audio: sherpa returned null result"))
	}
	defer api.diarizerDestroyResult(result)

	numSegments := int(api.diarizerNumSegments(result))
	if numSegments < 0 || numSegments > MaxDiarizationSegments {
		return nil, wrapError(ErrorKindInference, fmt.Errorf("diarize audio: segment count %d out of bounds", numSegments))
	}
	if numSegments == 0 {
		return []RawSegment{}, nil
	}

	segPtr := api.diarizerSortByStart(result)
	if segPtr == nil {
		return nil, wrapError(ErrorKindInference, fmt.Errorf("diarize audio: sort_by_start_time returned null for %d segments", numSegments))
	}
	defer api.diarizerDestroySeg(segPtr)

	nativeSegs := unsafe.Slice(segPtr, numSegments)
	out := make([]RawSegment, numSegments)
	for i, seg := range nativeSegs {
		out[i] = RawSegment{
			Start:      float64(seg.Start),
			End:        float64(seg.End),
			Speaker:    int(seg.Speaker),
			Confidence: float64(seg.Confidence),
		}
	}
	return out, nil
}

// Close destroys the native offline speaker diarizer.
func (d *OfflineSpeakerDiarizer) Close() {
	if d == nil || d.lib == nil || d.handle == 0 {
		return
	}
	d.lib.api.destroyDiarizer(d.handle)
	d.handle = 0
}

func validateModelFilePath(path string) error {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" || !filepath.IsAbs(trimmed) || filepath.Clean(trimmed) != trimmed || strings.ContainsRune(trimmed, 0) {
		return fmt.Errorf("model path must be a canonical absolute path")
	}
	info, err := os.Lstat(trimmed)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("model file is unavailable")
	}
	return nil
}

func cStringBytes(s string) (*byte, []byte) {
	buf := make([]byte, len(s)+1)
	copy(buf, s)
	return &buf[0], buf
}

func goCString(ptr *byte, maxBytes int) string {
	if ptr == nil || maxBytes <= 0 {
		return ""
	}
	raw := unsafe.Slice(ptr, maxBytes)
	for i, b := range raw {
		if b == 0 {
			return string(raw[:i])
		}
	}
	return string(raw)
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
