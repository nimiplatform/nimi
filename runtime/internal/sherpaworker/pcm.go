package sherpaworker

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

// ReadMono16kFloat32PCM loads a complete 16 kHz mono float32 PCM waveform from a
// Runtime-owned canonical float32 WAV file or a raw float32le PCM file (when rawFormat is true).
// If expectedSamples > 0, the file must contain exactly that many samples.
// Every sample is checked for finiteness and maxSamples bounds memory and duration.
func ReadMono16kFloat32PCM(ctx context.Context, path string, rawFormat bool, expectedSamples int, maxSamples int) ([]float32, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	trimmed := strings.TrimSpace(path)
	if trimmed == "" || !filepath.IsAbs(trimmed) || filepath.Clean(trimmed) != trimmed || strings.ContainsRune(trimmed, 0) {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: path must be canonical absolute"))
	}
	info, err := os.Lstat(trimmed)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: audio file is unavailable"))
	}
	if maxSamples <= 0 || maxSamples > MaxDiarizationFrames {
		maxSamples = MaxDiarizationFrames
	}

	var dataOffset int64
	var sampleCount int

	if rawFormat {
		if info.Size() == 0 || info.Size()%4 != 0 {
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: raw float32 file length is invalid"))
		}
		if info.Size() > int64(maxSamples)*4 {
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: audio exceeds maximum duration"))
		}
		sampleCount = int(info.Size() / 4)
	} else {
		facts, err := audiomedia.InspectCanonical(ctx, trimmed)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: %w", err))
		}
		if facts.SampleRateHz != SampleRateHz || facts.Channels != 1 {
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: expected %d Hz mono float32 WAV, got %d Hz %d ch", SampleRateHz, facts.SampleRateHz, facts.Channels))
		}
		if facts.FrameCount == 0 || facts.FrameCount > uint64(maxSamples) {
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: audio duration out of bounds"))
		}
		dataOffset = facts.DataOffset
		sampleCount = int(facts.FrameCount)
	}

	if expectedSamples > 0 && sampleCount != expectedSamples {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: expected %d samples, got %d", expectedSamples, sampleCount))
	}

	file, err := os.Open(trimmed)
	if err != nil {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("open mono PCM file: %w", err))
	}
	defer func() { _ = file.Close() }()

	if dataOffset > 0 {
		if _, err := file.Seek(dataOffset, io.SeekStart); err != nil {
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("seek mono PCM data: %w", err))
		}
	}

	raw := make([]byte, sampleCount*4)
	if _, err := io.ReadFull(file, raw); err != nil {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM samples: %w", err))
	}
	samples := make([]float32, sampleCount)
	for i := range samples {
		bits := binary.LittleEndian.Uint32(raw[i*4 : i*4+4])
		val := math.Float32frombits(bits)
		if math.IsNaN(float64(val)) || math.IsInf(float64(val), 0) {
			return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("read mono PCM: audio contains non-finite sample"))
		}
		samples[i] = val
	}
	return samples, nil
}
