// @nimi-authority: rule.nimi.runtime.ai-provider.basic-pitch-onnx-note-events
package engine

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"os"

	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

const (
	basicPitchInputTensorName   = "serving_default_input_2:0"
	basicPitchNoteOutputName    = "StatefulPartitionedCall:1"
	basicPitchOnsetOutputName   = "StatefulPartitionedCall:2"
	basicPitchContourOutputName = "StatefulPartitionedCall:0"
)

// prepareBasicPitchMono22050 converts a captured canonical float32 WAV (already
// sliced to the requested recording frame range) into 22050 Hz mono float32 PCM.
// When the canonical source is already 22050 Hz, it reads float32 samples directly
// (averaging stereo channels 0.5*(L+R)). For non-22050 Hz sources, it uses the
// Runtime-managed audiomedia/ffmpeg pipeline with exact pan=mono|c0=0.5*c0+0.5*c1
// and -ar 22050, matching librosa/soxr note decoding on verified 44.1/48 kHz stereo.
func prepareBasicPitchMono22050(ctx context.Context, sourcePath string, processor *audiomedia.Processor) ([]float32, error) {
	facts, err := audiomedia.InspectCanonical(ctx, sourcePath)
	if err != nil {
		return nil, fmt.Errorf("inspect Basic Pitch canonical source: %w", err)
	}
	return basicPitchSamplesFromCanonical(ctx, sourcePath, facts, processor)
}

func basicPitchSamplesFromCanonical(ctx context.Context, sourcePath string, facts audiomedia.Facts, processor *audiomedia.Processor) ([]float32, error) {
	if facts.SampleRateHz < audiomedia.MinSampleRate || facts.SampleRateHz > audiomedia.MaxSampleRate ||
		(facts.Channels != 1 && facts.Channels != 2) ||
		facts.FrameCount == 0 || facts.FrameCount > uint64(facts.SampleRateHz)*audiomedia.MaxSeconds {
		return nil, fmt.Errorf("Basic Pitch requires captured canonical float32 WAV within admitted bounds")
	}

	if facts.SampleRateHz == basicPitchSampleRate {
		return readCanonicalFloat32Mono(ctx, sourcePath, facts)
	}

	if processor == nil {
		return nil, fmt.Errorf("managed audio codec processor is required to resample %d Hz source to 22050 Hz", facts.SampleRateHz)
	}
	channelMode := audiomedia.ChannelPreserve
	if facts.Channels == 2 {
		channelMode = audiomedia.ChannelStereoToMono
	}
	var out memCanonicalOutput
	resampledFacts, err := processor.PrepareInto(ctx, audiomedia.Input{
		Path:               sourcePath,
		MIMEType:           "audio/wav",
		TargetSampleRateHz: basicPitchSampleRate,
		ChannelMode:        channelMode,
	}, &out)
	if err != nil {
		return nil, fmt.Errorf("resample Basic Pitch audio to 22050 Hz mono: %w", err)
	}
	if resampledFacts.SampleRateHz != basicPitchSampleRate || resampledFacts.Channels != 1 || resampledFacts.FrameCount == 0 {
		return nil, fmt.Errorf("Basic Pitch resampled audio facts invalid: rate=%d channels=%d frames=%d", resampledFacts.SampleRateHz, resampledFacts.Channels, resampledFacts.FrameCount)
	}
	pcmOffset := int(resampledFacts.DataOffset)
	pcmBytes := int(resampledFacts.FrameCount) * 4
	if pcmOffset < 0 || pcmOffset+pcmBytes > len(out.buf) {
		return nil, fmt.Errorf("Basic Pitch resampled WAV buffer is truncated")
	}
	samples := make([]float32, int(resampledFacts.FrameCount))
	raw := out.buf[pcmOffset : pcmOffset+pcmBytes]
	for i := range samples {
		v := math.Float32frombits(binary.LittleEndian.Uint32(raw[i*4:]))
		if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
			return nil, fmt.Errorf("Basic Pitch resampled audio contains non-finite sample")
		}
		samples[i] = v
	}
	return samples, nil
}

func readCanonicalFloat32Mono(ctx context.Context, sourcePath string, facts audiomedia.Facts) ([]float32, error) {
	f, err := os.Open(sourcePath)
	if err != nil {
		return nil, fmt.Errorf("open canonical WAV: %w", err)
	}
	defer func() { _ = f.Close() }()
	if _, err := f.Seek(facts.DataOffset, io.SeekStart); err != nil {
		return nil, fmt.Errorf("seek canonical WAV data: %w", err)
	}
	samples := make([]float32, int(facts.FrameCount))
	frameStride := int(facts.Channels) * 4
	chunkFrames := 16384
	buf := make([]byte, chunkFrames*frameStride)
	written := 0
	for written < len(samples) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		need := len(samples) - written
		if need > chunkFrames {
			need = chunkFrames
		}
		chunk := buf[:need*frameStride]
		if _, err := io.ReadFull(f, chunk); err != nil {
			return nil, fmt.Errorf("read canonical WAV PCM: %w", err)
		}
		if facts.Channels == 1 {
			for i := 0; i < need; i++ {
				v := math.Float32frombits(binary.LittleEndian.Uint32(chunk[i*4:]))
				if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
					return nil, fmt.Errorf("Basic Pitch decoded audio is not finite float32")
				}
				samples[written+i] = v
			}
		} else {
			for i := 0; i < need; i++ {
				l := math.Float32frombits(binary.LittleEndian.Uint32(chunk[i*8:]))
				r := math.Float32frombits(binary.LittleEndian.Uint32(chunk[i*8+4:]))
				v := 0.5 * (l + r)
				if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
					return nil, fmt.Errorf("Basic Pitch decoded audio is not finite float32")
				}
				samples[written+i] = v
			}
		}
		written += need
	}
	return samples, nil
}

// inferBasicPitchWithClient executes the Basic Pitch ONNX graph over a
// Runtime-owned ortworker.Client using exact v0.4.0 windowing, overlap trim,
// length truncation, and pure-Go polyphonic note decoding.
func inferBasicPitchWithClient(ctx context.Context, client *ortworker.Client, modelPath string, audio []float32) ([]byte, error) {
	if client == nil {
		return nil, fmt.Errorf("ort worker client is unavailable")
	}
	if len(audio) == 0 {
		return nil, fmt.Errorf("Basic Pitch audio buffer is empty")
	}
	for _, s := range audio {
		if math.IsNaN(float64(s)) || math.IsInf(float64(s), 0) {
			return nil, fmt.Errorf("Basic Pitch audio contains non-finite float32")
		}
	}

	loaded, err := client.Load(ctx, ortworker.LoadRequest{
		ModelPath:      modelPath,
		IntraOpThreads: ortworker.DefaultIntraOpThreads,
		InterOpThreads: ortworker.DefaultInterOpThreads,
	})
	if err != nil {
		return nil, fmt.Errorf("load Basic Pitch ONNX session: %w", err)
	}
	if err := validateBasicPitchSessionIO(loaded); err != nil {
		return nil, err
	}

	originalLength := len(audio)
	overlap := basicPitchOverlapFrames * basicPitchFFTHop // 7680
	halfOverlap := overlap / 2                            // 3840
	padded := make([]float32, halfOverlap+originalLength)
	copy(padded[halfOverlap:], audio)

	step := basicPitchWindowSamples - overlap // 36164
	halfTrim := basicPitchOverlapFrames / 2   // 15
	keepStart := halfTrim
	keepEnd := basicPitchAnnotNFrames - halfTrim // 157 (142 kept frames per window)
	keptPerWindow := keepEnd - keepStart

	numWindows := (len(padded) + step - 1) / step
	noteRows := make([][]float32, 0, numWindows*keptPerWindow)
	onsetRows := make([][]float32, 0, numWindows*keptPerWindow)

	windowBuf := make([]float32, basicPitchWindowSamples)
	outputNames := []string{
		basicPitchNoteOutputName,
		basicPitchOnsetOutputName,
		basicPitchContourOutputName,
	}

	for start := 0; start < len(padded); start += step {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		clear(windowBuf)
		end := start + basicPitchWindowSamples
		if end > len(padded) {
			end = len(padded)
		}
		copy(windowBuf, padded[start:end])

		inTensor, err := ortworker.Float32Tensor(basicPitchInputTensorName, []int64{1, basicPitchWindowSamples, 1}, windowBuf)
		if err != nil {
			return nil, fmt.Errorf("build Basic Pitch window tensor: %w", err)
		}
		runOut, err := client.Run(ctx, ortworker.RunRequest{
			Inputs:      []ortworker.TensorValue{inTensor},
			OutputNames: outputNames,
		})
		if err != nil {
			return nil, fmt.Errorf("run Basic Pitch window: %w", err)
		}
		if len(runOut.Outputs) != 3 {
			return nil, fmt.Errorf("Basic Pitch returned %d output tensors, want 3", len(runOut.Outputs))
		}

		noteVals, err := validateBasicPitchOutputTensor(runOut.Outputs[0], basicPitchNoteOutputName, basicPitchNumFreqBins)
		if err != nil {
			return nil, err
		}
		onsetVals, err := validateBasicPitchOutputTensor(runOut.Outputs[1], basicPitchOnsetOutputName, basicPitchNumFreqBins)
		if err != nil {
			return nil, err
		}
		if _, err := validateBasicPitchOutputTensor(runOut.Outputs[2], basicPitchContourOutputName, basicPitchContourBins); err != nil {
			return nil, err
		}

		for f := keepStart; f < keepEnd; f++ {
			nRow := make([]float32, basicPitchNumFreqBins)
			copy(nRow, noteVals[f*basicPitchNumFreqBins:(f+1)*basicPitchNumFreqBins])
			noteRows = append(noteRows, nRow)

			oRow := make([]float32, basicPitchNumFreqBins)
			copy(oRow, onsetVals[f*basicPitchNumFreqBins:(f+1)*basicPitchNumFreqBins])
			onsetRows = append(onsetRows, oRow)
		}
	}

	nFrames := int(math.Floor(float64(originalLength) * (86.0 / float64(basicPitchSampleRate))))
	if nFrames > len(noteRows) {
		nFrames = len(noteRows)
	}
	return basicPitchDecodeNotesJSON(noteRows, onsetRows, nFrames)
}

func validateBasicPitchSessionIO(loaded ortworker.LoadResult) error {
	if len(loaded.Inputs) != 1 {
		return fmt.Errorf("Basic Pitch input count is %d, want 1", len(loaded.Inputs))
	}
	in := loaded.Inputs[0]
	if in.Name != basicPitchInputTensorName || in.DType != ortworker.DTypeFloat32 ||
		len(in.Shape) != 3 || in.Shape[1] != basicPitchWindowSamples || in.Shape[2] != 1 {
		return fmt.Errorf("Basic Pitch input signature is invalid: %+v", in)
	}
	expected := map[string]int64{
		basicPitchNoteOutputName:    basicPitchNumFreqBins,
		basicPitchOnsetOutputName:   basicPitchNumFreqBins,
		basicPitchContourOutputName: basicPitchContourBins,
	}
	if len(loaded.Outputs) != len(expected) {
		return fmt.Errorf("Basic Pitch output count is %d, want %d", len(loaded.Outputs), len(expected))
	}
	for _, out := range loaded.Outputs {
		width, ok := expected[out.Name]
		if !ok || out.DType != ortworker.DTypeFloat32 || len(out.Shape) != 3 || out.Shape[1] != basicPitchAnnotNFrames || out.Shape[2] != width {
			return fmt.Errorf("Basic Pitch output signature is invalid: %+v", out)
		}
		delete(expected, out.Name)
	}
	if len(expected) != 0 {
		return fmt.Errorf("Basic Pitch output names are incomplete")
	}
	return nil
}

func validateBasicPitchOutputTensor(tensor ortworker.TensorValue, expectedName string, width int) ([]float32, error) {
	if tensor.Name != expectedName || tensor.DType != ortworker.DTypeFloat32 ||
		len(tensor.Shape) != 3 || tensor.Shape[0] != 1 || tensor.Shape[1] != basicPitchAnnotNFrames || tensor.Shape[2] != int64(width) {
		return nil, fmt.Errorf("Basic Pitch output %q shape/dtype invalid: %+v", expectedName, tensor.Shape)
	}
	vals, err := tensor.Float32Data()
	if err != nil {
		return nil, fmt.Errorf("decode Basic Pitch output %q: %w", expectedName, err)
	}
	if len(vals) != basicPitchAnnotNFrames*width {
		return nil, fmt.Errorf("Basic Pitch output %q length %d invalid", expectedName, len(vals))
	}
	for _, v := range vals {
		if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) || v < 0 || v > 1 {
			return nil, fmt.Errorf("Basic Pitch output %q returned non-finite or out-of-range probability %v", expectedName, v)
		}
	}
	return vals, nil
}

// memCanonicalOutput implements audiomedia.CanonicalOutput in memory so
// audiomedia.Processor.PrepareInto can resample canonical WAV into 22050 Hz mono
// float32 without creating extra temp files.
type memCanonicalOutput struct {
	buf []byte
}

func (m *memCanonicalOutput) Write(p []byte) (int, error) {
	m.buf = append(m.buf, p...)
	return len(p), nil
}

func (m *memCanonicalOutput) WriteAt(p []byte, off int64) (int, error) {
	if off < 0 {
		return 0, fmt.Errorf("negative write offset %d", off)
	}
	end := int(off) + len(p)
	if end > len(m.buf) {
		grown := make([]byte, end)
		copy(grown, m.buf)
		m.buf = grown
	}
	return copy(m.buf[int(off):], p), nil
}
