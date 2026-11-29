package sherpaworker

import (
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"

	"google.golang.org/protobuf/encoding/protowire"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.faster-whisper-sherpa-diarization

// PyannoteMetadata holds the validated segmentation timing metadata read directly
// from the Pyannote ONNX ModelProto metadata_props (field 14) without loading weights.
type PyannoteMetadata struct {
	ModelType           string `json:"model_type"`
	Version             string `json:"version"`
	SampleRate          int    `json:"sample_rate"`
	WindowSize          int    `json:"window_size"`
	ReceptiveFieldSize  int    `json:"receptive_field_size"`
	ReceptiveFieldShift int    `json:"receptive_field_shift"`
}

// DiarizationInterval is one source-time speaker interval produced after
// padded-window support intersection.
type DiarizationInterval struct {
	SpeakerID    string  `json:"speaker_id"`
	StartSeconds float64 `json:"start_seconds"`
	EndSeconds   float64 `json:"end_seconds"`
}

// DiarizationOutput is the normalized offline diarization output matching
// speech_diarization.py's contract.
type DiarizationOutput struct {
	Status          string                `json:"status"`
	DurationSeconds float64               `json:"duration_seconds"`
	Intervals       []DiarizationInterval `json:"intervals"`
}

// ReadPyannoteMetadata parses and validates Pyannote segmentation metadata from
// an ONNX file using bounded protobuf wire walking (without loading tensor weights).
func ReadPyannoteMetadata(modelPath string) (PyannoteMetadata, error) {
	trimmed := strings.TrimSpace(modelPath)
	if trimmed == "" || !filepath.IsAbs(trimmed) || filepath.Clean(trimmed) != trimmed {
		return PyannoteMetadata{}, wrapError(ErrorKindLoad, fmt.Errorf("read pyannote metadata: path must be canonical absolute"))
	}
	info, err := os.Lstat(trimmed)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Size() <= 0 {
		return PyannoteMetadata{}, wrapError(ErrorKindLoad, fmt.Errorf("read pyannote metadata: model file is unavailable"))
	}
	file, err := os.Open(trimmed)
	if err != nil {
		return PyannoteMetadata{}, wrapError(ErrorKindLoad, fmt.Errorf("open pyannote model: %w", err))
	}
	defer func() { _ = file.Close() }()

	raw, err := readONNXModelMetadataProps(file, info.Size())
	if err != nil {
		return PyannoteMetadata{}, wrapError(ErrorKindLoad, fmt.Errorf("parse pyannote ONNX metadata: %w", err))
	}
	return ParsePyannoteMetadata(raw)
}

// ParsePyannoteMetadata validates a raw ONNX custom_metadata_map for Pyannote 3.0 segmentation.
func ParsePyannoteMetadata(raw map[string]string) (PyannoteMetadata, error) {
	if raw["model_type"] != "pyannote-segmentation-3.0" || raw["version"] != "1" {
		return PyannoteMetadata{}, wrapError(ErrorKindLoad, fmt.Errorf("captured segmentation dialect is unsupported"))
	}
	parsePositiveInt := func(key string) (int, error) {
		val, err := strconv.Atoi(strings.TrimSpace(raw[key]))
		if err != nil || val <= 0 {
			return 0, wrapError(ErrorKindInputInvalid, fmt.Errorf("invalid captured segmentation metadata %s", key))
		}
		return val, nil
	}
	sampleRate, err := parsePositiveInt("sample_rate")
	if err != nil {
		return PyannoteMetadata{}, err
	}
	windowSize, err := parsePositiveInt("window_size")
	if err != nil {
		return PyannoteMetadata{}, err
	}
	receptiveFieldSize, err := parsePositiveInt("receptive_field_size")
	if err != nil {
		return PyannoteMetadata{}, err
	}
	receptiveFieldShift, err := parsePositiveInt("receptive_field_shift")
	if err != nil {
		return PyannoteMetadata{}, err
	}
	meta := PyannoteMetadata{
		ModelType:           raw["model_type"],
		Version:             raw["version"],
		SampleRate:          sampleRate,
		WindowSize:          windowSize,
		ReceptiveFieldSize:  receptiveFieldSize,
		ReceptiveFieldShift: receptiveFieldShift,
	}
	if err := validatePyannoteMetadataGrid(meta); err != nil {
		return PyannoteMetadata{}, err
	}
	return meta, nil
}

func validatePyannoteMetadataGrid(meta PyannoteMetadata) error {
	if meta.SampleRate != SampleRateHz ||
		meta.WindowSize <= 0 ||
		meta.ReceptiveFieldSize <= 0 || meta.ReceptiveFieldSize > meta.WindowSize ||
		meta.ReceptiveFieldShift <= 0 || meta.ReceptiveFieldShift > meta.WindowSize {
		return wrapError(ErrorKindInputInvalid, fmt.Errorf("invalid captured segmentation time grid"))
	}
	if int(float64(meta.WindowSize)*0.1) <= 0 {
		return wrapError(ErrorKindInputInvalid, fmt.Errorf("invalid captured segmentation window shift"))
	}
	return nil
}

// ValidateDiarizationRequest enforces speaker_count bounds and the pinned short-window
// explicit speaker_count rejection (matching speech_diarization.py).
func ValidateDiarizationRequest(frameCount int, speakerCount int, meta PyannoteMetadata) error {
	if err := validatePyannoteMetadataGrid(meta); err != nil {
		return err
	}
	if frameCount <= 0 || frameCount > MaxDiarizationFrames {
		return wrapError(ErrorKindInputInvalid, fmt.Errorf("diarization audio frame count %d is invalid", frameCount))
	}
	if speakerCount < 0 || speakerCount > MaxSpeakerCount {
		return wrapError(ErrorKindInputInvalid, fmt.Errorf("speaker count %d is invalid", speakerCount))
	}
	if speakerCount > 0 && frameCount <= meta.WindowSize {
		// This pinned one-chunk path returns before global clustering.
		return wrapError(ErrorKindUnsupported, fmt.Errorf("short-window explicit speaker count is unsupported"))
	}
	return nil
}

// NormalizeIntervals is the exact Go port of speech_diarization.py's normalize_intervals.
// It validates monotone ordering and padded-window support bounds, intersects valid model
// spans with the decoded source duration, and omits padding-only spans.
func NormalizeIntervals(raw []RawSegment, frameCount int, meta PyannoteMetadata) (DiarizationOutput, error) {
	if err := validatePyannoteMetadataGrid(meta); err != nil {
		return DiarizationOutput{}, err
	}
	if frameCount <= 0 {
		return DiarizationOutput{}, wrapError(ErrorKindInputInvalid, fmt.Errorf("invalid captured segmentation time grid"))
	}
	rate := float64(meta.SampleRate)
	window := meta.WindowSize
	field := meta.ReceptiveFieldSize
	duration := float64(frameCount) / rate
	windowShift := int(float64(window) * 0.1)
	if windowShift <= 0 {
		return DiarizationOutput{}, wrapError(ErrorKindInputInvalid, fmt.Errorf("invalid captured segmentation window shift"))
	}
	extra := frameCount - window
	if extra < 0 {
		extra = 0
	}
	chunks := 1 + int(math.Ceil(float64(extra)/float64(windowShift)))
	// Pinned native inference pads only its final admitted model window; its
	// frame-centre conversion adds half the captured receptive field.
	supportEnd := (float64((chunks-1)*windowShift+window) + float64(field)*0.5) / rate
	if len(raw) > MaxDiarizationSegments {
		return DiarizationOutput{}, wrapError(ErrorKindInference, fmt.Errorf("diarization interval bound exceeded"))
	}

	intervals := make([]DiarizationInterval, 0, len(raw))
	previous := 0.0
	for _, value := range raw {
		start, end, speaker := value.Start, value.End, value.Speaker
		if math.IsNaN(start) || math.IsInf(start, 0) ||
			math.IsNaN(end) || math.IsInf(end, 0) ||
			start < previous || end <= start || end > supportEnd ||
			speaker < 0 || speaker >= MaxDiarizationSegments {
			return DiarizationOutput{}, wrapError(ErrorKindInference, fmt.Errorf("invalid model speaker interval or padded-window support"))
		}
		previous = start
		if start >= duration {
			continue // Pure known padding has no recorded-source person.
		}
		sourceEnd := math.Min(end, duration)
		if sourceEnd > start {
			intervals = append(intervals, DiarizationInterval{
				SpeakerID:    fmt.Sprintf("speaker_%d", speaker),
				StartSeconds: start,
				EndSeconds:   sourceEnd,
			})
		}
	}
	status := "no_speakers"
	if len(intervals) > 0 {
		status = "diarized"
	}
	return DiarizationOutput{
		Status:          status,
		DurationSeconds: duration,
		Intervals:       intervals,
	}, nil
}

// readONNXModelMetadataProps extracts top-level ModelProto.metadata_props (field 14)
// by skipping large length-delimited fields (like graph field 7) without reading them into memory.
func readONNXModelMetadataProps(source io.ReaderAt, size int64) (map[string]string, error) {
	if size <= 0 {
		return nil, fmt.Errorf("empty ONNX model")
	}
	metadata := make(map[string]string)
	position := int64(0)
	readVarint := func() (uint64, error) {
		var data [10]byte
		for i := range data {
			if position >= size {
				return 0, io.ErrUnexpectedEOF
			}
			if _, err := source.ReadAt(data[i:i+1], position); err != nil {
				return 0, err
			}
			position++
			if data[i] < 128 {
				value, n := protowire.ConsumeVarint(data[:i+1])
				if n < 0 {
					return 0, fmt.Errorf("invalid ONNX varint")
				}
				return value, nil
			}
		}
		return 0, fmt.Errorf("invalid ONNX varint")
	}
	for fields := 0; position < size; fields++ {
		if fields >= 100000 {
			return nil, fmt.Errorf("ONNX structure exceeds its field bound")
		}
		tag, err := readVarint()
		if err != nil {
			return nil, err
		}
		number, wire := protowire.DecodeTag(tag)
		if number <= 0 {
			return nil, fmt.Errorf("invalid ONNX field")
		}
		var count int64
		switch wire {
		case protowire.VarintType:
			if _, err := readVarint(); err != nil {
				return nil, err
			}
		case protowire.Fixed32Type:
			count = 4
		case protowire.Fixed64Type:
			count = 8
		case protowire.BytesType:
			encoded, err := readVarint()
			if err != nil {
				return nil, err
			}
			if encoded > uint64(size-position) {
				return nil, io.ErrUnexpectedEOF
			}
			count = int64(encoded)
		default:
			return nil, fmt.Errorf("unsupported ONNX wire type")
		}
		if count > size-position {
			return nil, io.ErrUnexpectedEOF
		}
		if number == 14 && wire == protowire.BytesType {
			if len(metadata) >= 64 {
				return nil, fmt.Errorf("ONNX model metadata exceeds its bound")
			}
			if count < 0 || count > 65536 {
				return nil, fmt.Errorf("ONNX metadata entry exceeds its bound")
			}
			body := make([]byte, count)
			if _, err := source.ReadAt(body, position); err != nil {
				return nil, err
			}
			key, val, err := decodeONNXMetadataEntry(body)
			if err != nil {
				return nil, err
			}
			if _, exists := metadata[key]; exists {
				return nil, fmt.Errorf("repeated ONNX metadata key %q", key)
			}
			metadata[key] = val
		}
		position += count
	}
	return metadata, nil
}

func decodeONNXMetadataEntry(body []byte) (string, string, error) {
	var key string
	var val string
	keyCount, valCount := 0, 0
	for len(body) > 0 {
		number, kind, n := protowire.ConsumeTag(body)
		if n < 0 {
			return "", "", fmt.Errorf("invalid ONNX metadata tag")
		}
		body = body[n:]
		consumed := protowire.ConsumeFieldValue(number, kind, body)
		if consumed < 0 {
			return "", "", fmt.Errorf("invalid ONNX metadata value")
		}
		if kind == protowire.BytesType {
			raw, m := protowire.ConsumeBytes(body)
			if m < 0 {
				return "", "", fmt.Errorf("invalid ONNX metadata bytes")
			}
			switch number {
			case 1:
				if len(raw) == 0 || len(raw) > 256 || !utf8.Valid(raw) {
					return "", "", fmt.Errorf("invalid ONNX metadata key")
				}
				key = string(raw)
				keyCount++
			case 2:
				if len(raw) > 4096 || !utf8.Valid(raw) {
					return "", "", fmt.Errorf("invalid ONNX metadata value")
				}
				val = string(raw)
				valCount++
			}
		}
		body = body[consumed:]
	}
	if keyCount != 1 || valCount > 1 {
		return "", "", fmt.Errorf("invalid ONNX metadata key/value multiplicity")
	}
	return key, val, nil
}
