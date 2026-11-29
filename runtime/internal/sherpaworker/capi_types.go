package sherpaworker

import "errors"

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

const (
	// PackageVersion is the exact upstream Sherpa-ONNX release version bound by this ABI.
	PackageVersion = "1.13.8"
	// PairedORTVersion is the exact pinned ONNX Runtime version isolated inside Sherpa's own package directory.
	PairedORTVersion = "1.31.0"
	// RequiredORTAPIVersion is the minimum ONNX Runtime C API version required by sherpa-onnx v1.13.8.
	RequiredORTAPIVersion uint32 = 28
	// WorkerProtocol identifies the bounded stdio JSON-line framing protocol.
	WorkerProtocol = "nimi-sherpa-worker/1"

	SampleRateHz           = 16000
	MaxSpeakerEmbedSeconds = 30
	MaxSpeakerEmbedFrames  = MaxSpeakerEmbedSeconds * SampleRateHz
	MaxDiarizationSeconds  = 300
	MaxDiarizationFrames   = MaxDiarizationSeconds * SampleRateHz
	MaxSpeakerCount        = 32
	MaxEmbeddingDimension  = 4096
	MaxDiarizationSegments = 16384

	DefaultWindowShiftRatio = float32(0.1)
	DefaultClusterThreshold = float32(0.5)
	DefaultMinDurationOn    = float32(0.3)
	DefaultMinDurationOff   = float32(0.5)
)

// ErrorKind classifies worker failures across the stdio boundary so callers preserve
// input-invalid vs unsupported-option vs load vs inference semantics without string scraping.
type ErrorKind string

const (
	ErrorKindInputInvalid ErrorKind = "input_invalid"
	ErrorKindUnsupported  ErrorKind = "unsupported"
	ErrorKindLoad         ErrorKind = "load"
	ErrorKindInference    ErrorKind = "inference"
	ErrorKindProcessCrash ErrorKind = "process_crash"
)

// WorkerError wraps a failure with a typed ErrorKind.
type WorkerError struct {
	Kind ErrorKind
	Err  error
}

func (e *WorkerError) Error() string {
	if e == nil {
		return ""
	}
	if e.Err == nil {
		return string(e.Kind)
	}
	return e.Err.Error()
}

func (e *WorkerError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

// KindOf returns the typed ErrorKind if err wraps a *WorkerError.
func KindOf(err error) ErrorKind {
	var target *WorkerError
	if errors.As(err, &target) && target != nil {
		return target.Kind
	}
	return ""
}

func wrapError(kind ErrorKind, err error) error {
	if err == nil {
		return nil
	}
	return &WorkerError{Kind: kind, Err: err}
}

// ErrUnsupportedPlatform is returned on platforms where native Sherpa-ONNX C API loading is not admitted.
var ErrUnsupportedPlatform = errors.New("sherpa-onnx native worker is unsupported on this platform")

// C ABI struct layouts verified directly against sherpa-onnx v1.13.8 sherpa-c-api.h (LP64 / LLP64 64-bit).
// Every field order, type, and size must match sherpa-c-api.h exactly; see capi_types_test.go.

// SherpaSpeakerEmbeddingExtractorConfig mirrors SherpaOnnxSpeakerEmbeddingExtractorConfig (24 bytes).
type SherpaSpeakerEmbeddingExtractorConfig struct {
	Model      *byte
	NumThreads int32
	Debug      int32
	Provider   *byte
}

// SherpaOfflineSpeakerSegmentationPyannoteModelConfig mirrors
// SherpaOnnxOfflineSpeakerSegmentationPyannoteModelConfig (16 bytes).
type SherpaOfflineSpeakerSegmentationPyannoteModelConfig struct {
	Model            *byte
	WindowShiftRatio float32
	_                uint32
}

// SherpaOfflineSpeakerSegmentationModelConfig mirrors
// SherpaOnnxOfflineSpeakerSegmentationModelConfig (32 bytes).
type SherpaOfflineSpeakerSegmentationModelConfig struct {
	Pyannote   SherpaOfflineSpeakerSegmentationPyannoteModelConfig
	NumThreads int32
	Debug      int32
	Provider   *byte
}

// SherpaFastClusteringConfig mirrors SherpaOnnxFastClusteringConfig (12 bytes, align 4).
type SherpaFastClusteringConfig struct {
	NumClusters       int32
	Threshold         float32
	ComputeConfidence int32
}

// SherpaOfflineSpeakerDiarizationConfig mirrors
// SherpaOnnxOfflineSpeakerDiarizationConfig (80 bytes, align 8).
type SherpaOfflineSpeakerDiarizationConfig struct {
	Segmentation   SherpaOfflineSpeakerSegmentationModelConfig
	Embedding      SherpaSpeakerEmbeddingExtractorConfig
	Clustering     SherpaFastClusteringConfig
	MinDurationOn  float32
	MinDurationOff float32
	_              uint32
}

// SherpaOfflineSpeakerDiarizationSegment mirrors
// SherpaOnnxOfflineSpeakerDiarizationSegment (16 bytes, align 4).
// Including Confidence is mandatory so array element stride is 16 bytes, not 12.
type SherpaOfflineSpeakerDiarizationSegment struct {
	Start      float32
	End        float32
	Speaker    int32
	Confidence float32
}

// DiarizerConfig configures an offline speaker diarizer instance.
type DiarizerConfig struct {
	SegmenterModelPath string
	EncoderModelPath   string
	Provider           string
	NumThreads         int32
	WindowShiftRatio   float32
	NumClusters        int32
	Threshold          float32
	MinDurationOn      float32
	MinDurationOff     float32
}

// RawSegment is one raw segment copied from SherpaOnnxOfflineSpeakerDiarizationSegment.
type RawSegment struct {
	Start      float64 `json:"start"`
	End        float64 `json:"end"`
	Speaker    int     `json:"speaker"`
	Confidence float64 `json:"confidence,omitempty"`
}
