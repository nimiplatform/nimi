package engine

import (
	"archive/zip"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

const (
	goldenBasicPitchJSONPath = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\golden\basic-pitch\basic-pitch-golden-a.json`
	goldenSileroVADJSONPath  = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\golden\silero-vad\silero-vad-golden-a.json`
	testEngineWinWheelPath   = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\upstream\onnxruntime-1.31.0-cp312-cp312-win_amd64.whl`
	testManagedFFmpegPath    = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffmpeg.exe`
	testManagedFFprobePath   = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffprobe.exe`
)

func TestEngineORTWorkerSubprocessHelper(t *testing.T) {
	if os.Getenv("NIMI_ENGINE_TEST_ORT_WORKER_HELPER") != "1" {
		return
	}
	var libPath string
	for i := 0; i < len(os.Args); i++ {
		if os.Args[i] == "--library" && i+1 < len(os.Args) {
			libPath = os.Args[i+1]
		}
	}
	protoOut := os.Stdout
	os.Stdout = os.Stderr
	if err := ortworker.RunServer(context.Background(), ortworker.ServerConfig{LibraryPath: libPath}, os.Stdin, protoOut, os.Stderr); err != nil {
		_, _ = io.WriteString(os.Stderr, err.Error()+"\n")
		os.Exit(1)
	}
	os.Exit(0)
}

func TestBasicPitchDecoderSyntheticMatchesPythonBehavior(t *testing.T) {
	if got := basicPitchMinNoteLenFrames(); got != 11 {
		t.Fatalf("basicPitchMinNoteLenFrames() = %d, want 11", got)
	}
	times := basicPitchModelFramesToTime(200)
	if math.Abs(times[0]-0) > 1e-12 {
		t.Fatalf("times[0] = %v, want 0", times[0])
	}
	// Check window boundary offset at frame 172 matches Python formula.
	want172 := float64(172*256)/22050.0 - ((256.0/22050.0)*(172.0-(43844.0/256.0)) + 0.0018)
	if math.Abs(times[172]-want172) > 1e-12 {
		t.Fatalf("times[172] = %.15f, want %.15f", times[172], want172)
	}

	// Build deterministic synthetic activations with an explicit onset peak AND
	// a Melodia-trick-only sustained note (no onset peak).
	const nFrames = 80
	frames := make([][]float32, nFrames)
	onsets := make([][]float32, nFrames)
	for f := 0; f < nFrames; f++ {
		frames[f] = make([]float32, basicPitchNumFreqBins)
		onsets[f] = make([]float32, basicPitchNumFreqBins)
	}
	// Note 1 at pitch bin 39 (MIDI 60 = C4), frames 10..35, onset peak at 10.
	onsets[9][39] = 0.2
	onsets[10][39] = 0.9
	onsets[11][39] = 0.3
	for f := 10; f < 35; f++ {
		frames[f][39] = 0.85
	}
	// Note 2 at pitch bin 43 (MIDI 64 = E4), sustained frames 45..70 with smooth ramp (tests Melodia trick / inferred onsets).
	for f := 45; f < 70; f++ {
		frames[f][43] = 0.75
	}

	rawJSON, err := basicPitchDecodeNotesJSON(frames, onsets, nFrames)
	if err != nil {
		t.Fatalf("basicPitchDecodeNotesJSON: %v", err)
	}
	var decoded basicPitchNativePayload
	if err := json.Unmarshal(rawJSON, &decoded); err != nil {
		t.Fatalf("unmarshal decoded notes: %v", err)
	}
	if decoded.Version != 1 || len(decoded.Notes) != 2 {
		t.Fatalf("expected 2 decoded notes, got %+v", decoded)
	}
	if decoded.Notes[0].Pitch != 60 || decoded.Notes[1].Pitch != 64 {
		t.Fatalf("unexpected decoded pitches: %+v", decoded.Notes)
	}
	// Zero-difference guard: all-zero matrices must return empty notes cleanly without NaN.
	zeroFrames := make([][]float32, 20)
	zeroOnsets := make([][]float32, 20)
	for f := 0; f < 20; f++ {
		zeroFrames[f] = make([]float32, basicPitchNumFreqBins)
		zeroOnsets[f] = make([]float32, basicPitchNumFreqBins)
	}
	emptyJSON, err := basicPitchDecodeNotesJSON(zeroFrames, zeroOnsets, 20)
	if err != nil || string(emptyJSON) != `{"version":1,"notes":[]}` {
		t.Fatalf("all-zero decode = %q err=%v", string(emptyJSON), err)
	}
}

func TestLiveBasicPitchAndSileroVADMatchGoldenAOnSameORTWorker(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("Windows amd64 live golden comparison test")
	}
	for _, p := range []string{goldenBasicPitchJSONPath, goldenSileroVADJSONPath, testEngineWinWheelPath, testManagedFFmpegPath, testManagedFFprobePath} {
		if _, err := os.Stat(p); err != nil {
			t.Skipf("prerequisite missing (%s): %v", p, err)
		}
	}

	// Extract real onnxruntime.dll 1.31.0 into temp dir.
	dllDir := t.TempDir()
	dllPath := filepath.Join(dllDir, "onnxruntime.dll")
	zr, err := zip.OpenReader(testEngineWinWheelPath)
	if err != nil {
		t.Fatalf("open ORT wheel: %v", err)
	}
	extracted := false
	for _, f := range zr.File {
		if f.Name == "onnxruntime/capi/onnxruntime.dll" {
			rc, err := f.Open()
			if err != nil {
				t.Fatal(err)
			}
			out, err := os.OpenFile(dllPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
			if err != nil {
				_ = rc.Close()
				t.Fatal(err)
			}
			_, copyErr := io.Copy(out, rc)
			_ = out.Close()
			_ = rc.Close()
			if copyErr != nil {
				t.Fatal(copyErr)
			}
			extracted = true
			break
		}
	}
	_ = zr.Close()
	if !extracted {
		t.Fatal("onnxruntime.dll missing from wheel")
	}

	var bpGolden struct {
		ModelPath string                 `json:"model_path"`
		SliceWAV  string                 `json:"slice_wav"`
		NotesA    []basicPitchNativeNote `json:"notes_a"`
	}
	bpBytes, err := os.ReadFile(goldenBasicPitchJSONPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(bpBytes, &bpGolden); err != nil {
		t.Fatal(err)
	}

	var vadGolden struct {
		ModelPath  string    `json:"model_path"`
		InputWAV   string    `json:"input_wav"`
		ChunkSize  int       `json:"chunk_size"`
		ChunkProbs []float64 `json:"chunk_probs"`
	}
	vadBytes, err := os.ReadFile(goldenSileroVADJSONPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(vadBytes, &vadGolden); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	processor, err := audiomedia.New(testManagedFFmpegPath, testManagedFFprobePath)
	if err != nil {
		t.Fatalf("audiomedia.New: %v", err)
	}

	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	client, err := ortworker.StartClient(ctx, ortworker.ClientConfig{
		ExecutablePath:  testExe,
		ExtraArgsPrefix: []string{"-test.run=^TestEngineORTWorkerSubprocessHelper$", "--"},
		LibraryPath:     dllPath,
		Env:             append(os.Environ(), "NIMI_ENGINE_TEST_ORT_WORKER_HELPER=1"),
	})
	if err != nil {
		t.Fatalf("StartClient: %v", err)
	}
	defer func() { _ = client.Close() }()

	// --- 1. Basic Pitch on 44.1 kHz stereo slice vs Python A golden (33 notes) ---
	samples, err := prepareBasicPitchMono22050(ctx, bpGolden.SliceWAV, processor)
	if err != nil {
		t.Fatalf("prepareBasicPitchMono22050: %v", err)
	}
	rawNotesJSON, err := inferBasicPitchWithClient(ctx, client, bpGolden.ModelPath, samples)
	if err != nil {
		t.Fatalf("inferBasicPitchWithClient: %v", err)
	}
	var gotPayload basicPitchNativePayload
	if err := json.Unmarshal(rawNotesJSON, &gotPayload); err != nil {
		t.Fatalf("unmarshal Basic Pitch output: %v", err)
	}
	if len(gotPayload.Notes) != len(bpGolden.NotesA) {
		t.Fatalf("Basic Pitch note count mismatch: got=%d want=%d", len(gotPayload.Notes), len(bpGolden.NotesA))
	}
	for i, want := range bpGolden.NotesA {
		got := gotPayload.Notes[i]
		if got.Pitch != want.Pitch || math.Abs(got.Start-want.Start) > 1e-9 || math.Abs(got.End-want.End) > 1e-9 {
			t.Fatalf("Basic Pitch note[%d] mismatch: got=%+v want=%+v", i, got, want)
		}
	}
	t.Logf("Basic Pitch Go/ORT matched Python A golden: %d/%d notes exact!", len(gotPayload.Notes), len(bpGolden.NotesA))

	// --- 2. Silero VAD on the EXACT SAME ORT worker process vs A golden (195 chunks) ---
	if _, err := client.Load(ctx, ortworker.LoadRequest{
		ModelPath:      vadGolden.ModelPath,
		IntraOpThreads: 1,
		InterOpThreads: 1,
	}); err != nil {
		t.Fatalf("Load Silero VAD on same ORT worker: %v", err)
	}
	vadPCM := readTest16kMonoWAVFloat32(t, vadGolden.InputWAV)
	const contextSamples = 64
	chunkSize := vadGolden.ChunkSize
	state := make([]float32, 2*1*128)
	rollingContext := make([]float32, contextSamples)
	srTensor, err := ortworker.Int64Tensor("sr", []int64{}, []int64{16000})
	if err != nil {
		t.Fatal(err)
	}
	maxProbDiff := 0.0
	for chunkIdx := 0; chunkIdx < len(vadGolden.ChunkProbs); chunkIdx++ {
		start := chunkIdx * chunkSize
		inputBuf := make([]float32, contextSamples+chunkSize)
		copy(inputBuf[:contextSamples], rollingContext)
		for j := 0; j < chunkSize && start+j < len(vadPCM); j++ {
			inputBuf[contextSamples+j] = vadPCM[start+j]
		}
		inTensor, err := ortworker.Float32Tensor("input", []int64{1, int64(len(inputBuf))}, inputBuf)
		if err != nil {
			t.Fatal(err)
		}
		stateTensor, err := ortworker.Float32Tensor("state", []int64{2, 1, 128}, state)
		if err != nil {
			t.Fatal(err)
		}
		res, err := client.Run(ctx, ortworker.RunRequest{
			Inputs:      []ortworker.TensorValue{inTensor, stateTensor, srTensor},
			OutputNames: []string{"output", "stateN"},
		})
		if err != nil {
			t.Fatalf("Silero VAD chunk %d: %v", chunkIdx, err)
		}
		probSlice, err := res.Outputs[0].Float32Data()
		if err != nil || len(probSlice) != 1 {
			t.Fatalf("Silero VAD chunk %d output invalid: %v %v", chunkIdx, probSlice, err)
		}
		stateN, err := res.Outputs[1].Float32Data()
		if err != nil || len(stateN) != len(state) {
			t.Fatalf("Silero VAD chunk %d stateN invalid: %v", chunkIdx, err)
		}
		copy(state, stateN)
		copy(rollingContext, inputBuf[len(inputBuf)-contextSamples:])

		diff := math.Abs(float64(probSlice[0]) - vadGolden.ChunkProbs[chunkIdx])
		if diff > maxProbDiff {
			maxProbDiff = diff
		}
		if diff > 1e-4 {
			t.Fatalf("Silero VAD chunk[%d] prob mismatch: got=%v want=%v diff=%v", chunkIdx, probSlice[0], vadGolden.ChunkProbs[chunkIdx], diff)
		}
	}
	t.Logf("Silero VAD on SAME ORT worker matched A golden across all %d chunks (max_abs_diff=%.2e)!", len(vadGolden.ChunkProbs), maxProbDiff)
}

func readTest16kMonoWAVFloat32(t *testing.T, wavPath string) []float32 {
	t.Helper()
	raw, err := os.ReadFile(wavPath)
	if err != nil {
		t.Fatal(err)
	}
	// Minimal PCM16/float32 WAV parser for golden 16k mono speech test fixture.
	if len(raw) < 44 || string(raw[:4]) != "RIFF" || string(raw[8:12]) != "WAVE" {
		t.Fatalf("not a WAV file: %s", wavPath)
	}
	var audioFormat, bitsPerSample uint16
	var data []byte
	for off := 12; off+8 <= len(raw); {
		id := string(raw[off : off+4])
		sz := int(binary.LittleEndian.Uint32(raw[off+4 : off+8]))
		payload := raw[off+8 : off+8+sz]
		if id == "fmt " {
			audioFormat = binary.LittleEndian.Uint16(payload[0:2])
			bitsPerSample = binary.LittleEndian.Uint16(payload[14:16])
		} else if id == "data" {
			data = payload
		}
		off += 8 + sz + (sz & 1)
	}
	if audioFormat == 3 && bitsPerSample == 32 {
		out := make([]float32, len(data)/4)
		for i := range out {
			out[i] = math.Float32frombits(binary.LittleEndian.Uint32(data[i*4:]))
		}
		return out
	}
	if audioFormat == 1 && bitsPerSample == 16 {
		out := make([]float32, len(data)/2)
		for i := range out {
			out[i] = float32(int16(binary.LittleEndian.Uint16(data[i*2:]))) / 32768.0
		}
		return out
	}
	t.Fatalf("unsupported test WAV format=%d bits=%d", audioFormat, bitsPerSample)
	return nil
}
