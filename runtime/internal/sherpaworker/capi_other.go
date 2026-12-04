//go:build !(windows && amd64) && !(darwin && arm64)

package sherpaworker

import "fmt"

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

// Library is unavailable on unsupported host platforms.
type Library struct{}

// OpenLibrary returns ErrUnsupportedPlatform on unsupported host platforms.
func OpenLibrary(_ string) (*Library, error) {
	return nil, wrapError(ErrorKindLoad, fmt.Errorf("open sherpa library: %w", ErrUnsupportedPlatform))
}

func (*Library) SherpaVersion() string      { return "" }
func (*Library) OnnxRuntimeVersion() string { return "" }
func (*Library) FileExists(string) bool     { return false }
func (*Library) Close() error               { return nil }

// SpeakerEmbeddingExtractor is unavailable on unsupported host platforms.
type SpeakerEmbeddingExtractor struct{}

func (*Library) NewSpeakerEmbeddingExtractor(string, int32, string) (*SpeakerEmbeddingExtractor, error) {
	return nil, wrapError(ErrorKindLoad, fmt.Errorf("create speaker embedding extractor: %w", ErrUnsupportedPlatform))
}

func (*SpeakerEmbeddingExtractor) Dim() int { return 0 }
func (*SpeakerEmbeddingExtractor) Compute(int32, []float32) ([]float64, error) {
	return nil, wrapError(ErrorKindLoad, fmt.Errorf("compute speaker embedding: %w", ErrUnsupportedPlatform))
}
func (*SpeakerEmbeddingExtractor) Close() {}

// OfflineSpeakerDiarizer is unavailable on unsupported host platforms.
type OfflineSpeakerDiarizer struct{}

func (*Library) NewOfflineSpeakerDiarizer(DiarizerConfig) (*OfflineSpeakerDiarizer, error) {
	return nil, wrapError(ErrorKindLoad, fmt.Errorf("create offline speaker diarizer: %w", ErrUnsupportedPlatform))
}

func (*OfflineSpeakerDiarizer) SampleRate() int32            { return 0 }
func (*OfflineSpeakerDiarizer) SetClustering(int32, float32) {}
func (*OfflineSpeakerDiarizer) Process([]float32) ([]RawSegment, error) {
	return nil, wrapError(ErrorKindLoad, fmt.Errorf("diarize audio: %w", ErrUnsupportedPlatform))
}
func (*OfflineSpeakerDiarizer) Close() {}

// RequiredWindowsCRTDLLs lists the MSVC /MD runtime DLLs imported on Windows.
var RequiredWindowsCRTDLLs = []string{
	"msvcp140.dll",
	"msvcp140_1.dll",
	"vcruntime140.dll",
	"vcruntime140_1.dll",
}

// CheckWindowsCRTRuntime is a no-op on non-Windows platforms.
func CheckWindowsCRTRuntime(_, _ string) []string { return nil }
