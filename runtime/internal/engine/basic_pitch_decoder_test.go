package engine

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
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

type liveORTBasicPitchAndVADConfig struct {
	ortLibPath    string
	ortWheelPath  string
	bpModelPath   string
	bpAudioPath   string
	vadModelPath  string
	vadAudioPath  string
	bpGoldenPath  string
	vadGoldenPath string
	ffmpegPath    string
	ffprobePath   string
}

func resolveLiveORTBasicPitchAndVADConfig(platform string, getenv func(string) string, fileExists func(string) bool) liveORTBasicPitchAndVADConfig {
	cfg := liveORTBasicPitchAndVADConfig{
		ortLibPath:   strings.TrimSpace(getenv("NIMI_LIVE_ORT_LIB_PATH")),
		ortWheelPath: strings.TrimSpace(getenv("NIMI_LIVE_ORT_WHEEL_PATH")),
		bpModelPath:  strings.TrimSpace(getenv("NIMI_LIVE_BASIC_PITCH_MODEL")),
		bpAudioPath:  strings.TrimSpace(getenv("NIMI_LIVE_AUDIO_PATH")),
		vadModelPath: strings.TrimSpace(getenv("NIMI_LIVE_SILERO_VAD_MODEL")),
		vadAudioPath: strings.TrimSpace(getenv("NIMI_LIVE_VAD_AUDIO_PATH")),
		ffmpegPath:   strings.TrimSpace(getenv("NIMI_LIVE_FFMPEG_PATH")),
		ffprobePath:  strings.TrimSpace(getenv("NIMI_LIVE_FFPROBE_PATH")),
	}
	if cfg.ortLibPath == "" && cfg.ortWheelPath == "" && platform == "windows/amd64" {
		cfg.ortWheelPath = testEngineWinWheelPath
	}
	if goldenDir := strings.TrimSpace(getenv("NIMI_LIVE_GOLDEN_DIR")); goldenDir != "" {
		for _, candidate := range []string{
			filepath.Join(goldenDir, "basic-pitch", "basic-pitch-golden-a.json"),
			filepath.Join(goldenDir, "basic-pitch-golden-a.json"),
		} {
			if fileExists(candidate) {
				cfg.bpGoldenPath = candidate
				break
			}
		}
		for _, candidate := range []string{
			filepath.Join(goldenDir, "silero-vad", "silero-vad-golden-a.json"),
			filepath.Join(goldenDir, "silero-vad-golden-a.json"),
		} {
			if fileExists(candidate) {
				cfg.vadGoldenPath = candidate
				break
			}
		}
	} else if platform == "windows/amd64" {
		if fileExists(goldenBasicPitchJSONPath) {
			cfg.bpGoldenPath = goldenBasicPitchJSONPath
		}
		if fileExists(goldenSileroVADJSONPath) {
			cfg.vadGoldenPath = goldenSileroVADJSONPath
		}
	}
	if cfg.ffmpegPath == "" && cfg.ffprobePath == "" && platform == "windows/amd64" {
		if fileExists(testManagedFFmpegPath) && fileExists(testManagedFFprobePath) {
			cfg.ffmpegPath = testManagedFFmpegPath
			cfg.ffprobePath = testManagedFFprobePath
		}
	}
	return cfg
}

func TestResolveLiveORTBasicPitchAndVADConfigSupportsWindowsAndDarwin(t *testing.T) {
	winCfg := resolveLiveORTBasicPitchAndVADConfig("windows/amd64", func(string) string { return "" }, func(string) bool { return true })
	if winCfg.ortWheelPath != testEngineWinWheelPath || winCfg.bpGoldenPath != goldenBasicPitchJSONPath || winCfg.vadGoldenPath != goldenSileroVADJSONPath ||
		winCfg.ffmpegPath != testManagedFFmpegPath || winCfg.ffprobePath != testManagedFFprobePath {
		t.Fatalf("windows default fallback drifted: %+v", winCfg)
	}

	goldenDir := t.TempDir()
	macEnv := map[string]string{
		"NIMI_LIVE_ORT_LIB_PATH":      "/tmp/libonnxruntime.1.31.0.dylib",
		"NIMI_LIVE_BASIC_PITCH_MODEL": "/tmp/nmp.onnx",
		"NIMI_LIVE_SILERO_VAD_MODEL":  "/tmp/silero_vad.onnx",
		"NIMI_LIVE_AUDIO_PATH":        "/tmp/music.wav",
		"NIMI_LIVE_VAD_AUDIO_PATH":    "/tmp/speech.wav",
		"NIMI_LIVE_GOLDEN_DIR":        goldenDir,
		"NIMI_LIVE_FFMPEG_PATH":       "/opt/nimi/ffmpeg",
		"NIMI_LIVE_FFPROBE_PATH":      "/opt/nimi/ffprobe",
	}
	macCfg := resolveLiveORTBasicPitchAndVADConfig("darwin/arm64", func(k string) string { return macEnv[k] }, func(p string) bool {
		return p == filepath.Join(goldenDir, "basic-pitch", "basic-pitch-golden-a.json") ||
			p == filepath.Join(goldenDir, "silero-vad", "silero-vad-golden-a.json")
	})
	if macCfg.ortLibPath != "/tmp/libonnxruntime.1.31.0.dylib" || macCfg.ortWheelPath != "" ||
		macCfg.bpModelPath != "/tmp/nmp.onnx" || macCfg.bpAudioPath != "/tmp/music.wav" ||
		macCfg.vadModelPath != "/tmp/silero_vad.onnx" || macCfg.vadAudioPath != "/tmp/speech.wav" ||
		macCfg.bpGoldenPath != filepath.Join(goldenDir, "basic-pitch", "basic-pitch-golden-a.json") ||
		macCfg.vadGoldenPath != filepath.Join(goldenDir, "silero-vad", "silero-vad-golden-a.json") ||
		macCfg.ffmpegPath != "/opt/nimi/ffmpeg" || macCfg.ffprobePath != "/opt/nimi/ffprobe" {
		t.Fatalf("darwin env resolution drifted: %+v", macCfg)
	}
}

func TestLiveBasicPitchAndSileroVADMatchGoldenAOnSameORTWorker(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	if platform != "windows/amd64" && platform != "darwin/arm64" {
		t.Skipf("live ORT Basic Pitch + Silero VAD test requires windows/amd64 or darwin/arm64 (got %s)", platform)
	}
	fileExists := func(p string) bool {
		if strings.TrimSpace(p) == "" {
			return false
		}
		info, err := os.Stat(p)
		return err == nil && !info.IsDir()
	}
	cfg := resolveLiveORTBasicPitchAndVADConfig(platform, os.Getenv, fileExists)

	absIfSet := func(p string) string {
		if p == "" {
			return ""
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			t.Fatalf("resolve absolute path for %q: %v", p, err)
		}
		return abs
	}
	cfg.ortLibPath = absIfSet(cfg.ortLibPath)
	cfg.ortWheelPath = absIfSet(cfg.ortWheelPath)
	cfg.bpModelPath = absIfSet(cfg.bpModelPath)
	cfg.bpAudioPath = absIfSet(cfg.bpAudioPath)
	cfg.vadModelPath = absIfSet(cfg.vadModelPath)
	cfg.vadAudioPath = absIfSet(cfg.vadAudioPath)
	cfg.ffmpegPath = absIfSet(cfg.ffmpegPath)
	cfg.ffprobePath = absIfSet(cfg.ffprobePath)

	var bpGolden struct {
		ModelPath string                 `json:"model_path"`
		SliceWAV  string                 `json:"slice_wav"`
		NotesA    []basicPitchNativeNote `json:"notes_a"`
	}
	hasBPGolden := false
	if cfg.bpGoldenPath != "" {
		bpBytes, err := os.ReadFile(cfg.bpGoldenPath)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(bpBytes, &bpGolden); err != nil {
			t.Fatal(err)
		}
		hasBPGolden = true
		if cfg.bpModelPath == "" {
			cfg.bpModelPath = bpGolden.ModelPath
		}
		if cfg.bpAudioPath == "" {
			cfg.bpAudioPath = bpGolden.SliceWAV
		}
	}

	var vadGolden struct {
		ModelPath  string    `json:"model_path"`
		InputWAV   string    `json:"input_wav"`
		ChunkSize  int       `json:"chunk_size"`
		ChunkProbs []float64 `json:"chunk_probs"`
	}
	hasVADGolden := false
	if cfg.vadGoldenPath != "" {
		vadBytes, err := os.ReadFile(cfg.vadGoldenPath)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(vadBytes, &vadGolden); err != nil {
			t.Fatal(err)
		}
		hasVADGolden = true
		if cfg.vadModelPath == "" {
			cfg.vadModelPath = vadGolden.ModelPath
		}
		if cfg.vadAudioPath == "" {
			cfg.vadAudioPath = vadGolden.InputWAV
		}
	}

	if cfg.ortLibPath == "" && !fileExists(cfg.ortWheelPath) {
		t.Skipf("live ORT library/wheel prerequisite missing on %s (set NIMI_LIVE_ORT_LIB_PATH or NIMI_LIVE_ORT_WHEEL_PATH)", platform)
	}
	if cfg.ortLibPath != "" && !fileExists(cfg.ortLibPath) {
		t.Skipf("NIMI_LIVE_ORT_LIB_PATH missing (%s)", cfg.ortLibPath)
	}
	for label, p := range map[string]string{
		"NIMI_LIVE_BASIC_PITCH_MODEL": cfg.bpModelPath,
		"NIMI_LIVE_AUDIO_PATH":        cfg.bpAudioPath,
		"NIMI_LIVE_SILERO_VAD_MODEL":  cfg.vadModelPath,
		"NIMI_LIVE_VAD_AUDIO_PATH":    cfg.vadAudioPath,
	} {
		if !fileExists(p) {
			t.Skipf("live prerequisite %s missing (%q)", label, p)
		}
	}

	libPath := cfg.ortLibPath
	if libPath == "" {
		identity, err := ONNXRuntimePackageForPlatform(platform)
		if err != nil {
			t.Fatalf("ONNXRuntimePackageForPlatform(%s): %v", platform, err)
		}
		libDir := t.TempDir()
		if err := extractONNXRuntimeWheelFiles(cfg.ortWheelPath, libDir, identity); err != nil {
			t.Fatalf("extract ORT wheel %s: %v", cfg.ortWheelPath, err)
		}
		libPath = filepath.Join(libDir, identity.LibraryName)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	var processor *audiomedia.Processor
	if cfg.ffmpegPath == "" && cfg.ffprobePath == "" {
		if ff, err := exec.LookPath("ffmpeg"); err == nil {
			if fp, err := exec.LookPath("ffprobe"); err == nil {
				cfg.ffmpegPath = ff
				cfg.ffprobePath = fp
			}
		}
	}
	if cfg.ffmpegPath != "" || cfg.ffprobePath != "" {
		var err error
		processor, err = audiomedia.New(cfg.ffmpegPath, cfg.ffprobePath)
		if err != nil {
			t.Fatalf("audiomedia.New(%q, %q): %v", cfg.ffmpegPath, cfg.ffprobePath, err)
		}
	}

	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Fatal(err)
	}
	clientConfig := ortworker.ClientConfig{ExecutablePath: os.Getenv("NIMI_LIVE_RUNTIME_PATH"), LibraryPath: libPath,
		ExpectedArchiveSHA256: identity.ArchiveSHA256, ExpectedLibrarySHA256: identity.ExpectedFileSHA256[identity.LibraryName]}
	if clientConfig.ExecutablePath == "" {
		clientConfig.ExecutablePath, err = os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		clientConfig.ExtraArgsPrefix = []string{"-test.run=^TestEngineORTWorkerSubprocessHelper$", "--"}
		clientConfig.Env = append(os.Environ(), "NIMI_ENGINE_TEST_ORT_WORKER_HELPER=1")
	}
	client, err := ortworker.StartClient(ctx, clientConfig)
	if err != nil {
		t.Fatalf("StartClient: %v", err)
	}
	defer func() { _ = client.Close() }()

	// --- 1. Basic Pitch on real audio (with golden A comparison when provided) ---
	samples, err := prepareBasicPitchMono22050(ctx, cfg.bpAudioPath, processor)
	if err != nil {
		t.Fatalf("prepareBasicPitchMono22050: %v", err)
	}
	rawNotesJSON, err := inferBasicPitchWithClient(ctx, client, cfg.bpModelPath, samples)
	if err != nil {
		t.Fatalf("inferBasicPitchWithClient: %v", err)
	}
	var gotPayload basicPitchNativePayload
	if err := json.Unmarshal(rawNotesJSON, &gotPayload); err != nil {
		t.Fatalf("unmarshal Basic Pitch output: %v", err)
	}
	if gotPayload.Version != 1 || len(gotPayload.Notes) == 0 {
		t.Fatalf("Basic Pitch returned invalid or empty notes payload: version=%d count=%d", gotPayload.Version, len(gotPayload.Notes))
	}
	for i, note := range gotPayload.Notes {
		if math.IsNaN(note.Start) || math.IsInf(note.Start, 0) || math.IsNaN(note.End) || math.IsInf(note.End, 0) ||
			note.Start < 0 || note.End <= note.Start || note.Pitch < 21 || note.Pitch > 108 {
			t.Fatalf("Basic Pitch note[%d] out of valid bounds: %+v", i, note)
		}
	}
	if hasBPGolden {
		if len(gotPayload.Notes) != len(bpGolden.NotesA) {
			t.Fatalf("Basic Pitch note count mismatch: got=%d want=%d", len(gotPayload.Notes), len(bpGolden.NotesA))
		}
		for i, want := range bpGolden.NotesA {
			got := gotPayload.Notes[i]
			if got.Pitch != want.Pitch || math.Abs(got.Start-want.Start) > 1e-9 || math.Abs(got.End-want.End) > 1e-9 {
				t.Fatalf("Basic Pitch note[%d] mismatch: got=%+v want=%+v", i, got, want)
			}
		}
		t.Logf("Basic Pitch Go/ORT (%s) matched Python A golden: %d/%d notes exact!", platform, len(gotPayload.Notes), len(bpGolden.NotesA))
	} else {
		t.Logf("Basic Pitch Go/ORT (%s) emitted %d valid notes (no golden file configured).", platform, len(gotPayload.Notes))
	}

	// --- 2. Silero VAD on the EXACT SAME ORT worker process ---
	if _, err := client.Load(ctx, ortworker.LoadRequest{
		ModelPath:      cfg.vadModelPath,
		IntraOpThreads: 1,
		InterOpThreads: 1,
	}); err != nil {
		t.Fatalf("Load Silero VAD on same ORT worker: %v", err)
	}
	vadPCM := readTest16kMonoWAVFloat32(t, cfg.vadAudioPath)
	const contextSamples = 64
	chunkSize := 512
	if hasVADGolden && vadGolden.ChunkSize > 0 {
		chunkSize = vadGolden.ChunkSize
	}
	numChunks := len(vadPCM) / chunkSize
	if hasVADGolden {
		numChunks = len(vadGolden.ChunkProbs)
	}
	if numChunks <= 0 {
		t.Fatalf("Silero VAD input audio too short: samples=%d chunkSize=%d", len(vadPCM), chunkSize)
	}
	state := make([]float32, 2*1*128)
	rollingContext := make([]float32, contextSamples)
	srTensor, err := ortworker.Int64Tensor("sr", []int64{}, []int64{16000})
	if err != nil {
		t.Fatal(err)
	}
	maxProbDiff := 0.0
	minProb := 1.0
	maxProb := 0.0
	for chunkIdx := 0; chunkIdx < numChunks; chunkIdx++ {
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
		prob := float64(probSlice[0])
		if math.IsNaN(prob) || math.IsInf(prob, 0) || prob < 0 || prob > 1 {
			t.Fatalf("Silero VAD chunk %d probability out of [0,1]: %v", chunkIdx, prob)
		}
		if prob < minProb {
			minProb = prob
		}
		if prob > maxProb {
			maxProb = prob
		}
		stateN, err := res.Outputs[1].Float32Data()
		if err != nil || len(stateN) != len(state) {
			t.Fatalf("Silero VAD chunk %d stateN invalid: %v", chunkIdx, err)
		}
		copy(state, stateN)
		copy(rollingContext, inputBuf[len(inputBuf)-contextSamples:])

		if hasVADGolden {
			diff := math.Abs(prob - vadGolden.ChunkProbs[chunkIdx])
			if diff > maxProbDiff {
				maxProbDiff = diff
			}
			if diff > 1e-4 {
				t.Fatalf("Silero VAD chunk[%d] prob mismatch: got=%v want=%v diff=%v", chunkIdx, probSlice[0], vadGolden.ChunkProbs[chunkIdx], diff)
			}
		}
	}
	if maxProb <= 0 {
		t.Fatalf("Silero VAD returned degenerate all-zero probabilities across %d chunks", numChunks)
	}
	if hasVADGolden {
		t.Logf("Silero VAD on SAME ORT worker (%s) matched A golden across all %d chunks (max_abs_diff=%.2e, prob=[%.4f, %.4f])!", platform, numChunks, maxProbDiff, minProb, maxProb)
	} else {
		t.Logf("Silero VAD on SAME ORT worker (%s) verified across %d chunks (prob=[%.4f, %.4f], no golden file configured).", platform, numChunks, minProb, maxProb)
	}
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
