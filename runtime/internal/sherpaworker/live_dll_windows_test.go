//go:build windows && amd64

package sherpaworker

import (
	"archive/tar"
	"archive/zip"
	"compress/bzip2"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	testUpstreamSherpaArchive = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\upstream\sherpa-onnx-v1.13.8-win-x64-shared-MD-Release-no-tts-lib.tar.bz2`
	testUpstreamORTWheel      = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\upstream\onnxruntime-1.31.0-cp312-cp312-win_amd64.whl`
	testLocal3DSpeakerModel   = `D:\DataNimi\models\resolved\model_01m4g8gvq0dzbjhq2yz7j6c4bp\3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx`
	testLocalPyannoteModel    = `D:\DataNimi\models\resolved\model_01m4g8dtx35p7asd09r12fvcyt\model.onnx`
	testLocalManagedFFmpeg    = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffmpeg.exe`
	testAudioSpeakerA         = `D:\nimi-realm\nimi\.nimi\local\qa-lab\20261128-lab-capabilities-r1\inputs\speaker-a-speech.wav`
	testAudioSpeakerB         = `D:\nimi-realm\nimi\.nimi\local\qa-lab\20261128-lab-capabilities-r1\inputs\speaker-b-speech.wav`
	testAudioTwoSpeakers      = `D:\nimi-realm\nimi\.nimi\local\qa-lab\20261128-lab-capabilities-r1\scratch\04-two-speakers.wav`
	testGoldenDir             = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\golden`
)

func extractRealSherpaDLLsForTest(t *testing.T) string {
	t.Helper()
	if _, err := os.Stat(testUpstreamSherpaArchive); err != nil {
		t.Skipf("upstream sherpa archive not present at %s: %v", testUpstreamSherpaArchive, err)
	}
	if _, err := os.Stat(testUpstreamORTWheel); err != nil {
		t.Skipf("upstream onnxruntime wheel not present at %s: %v", testUpstreamORTWheel, err)
	}
	dest := t.TempDir()
	extractTarMembersForTest(t, testUpstreamSherpaArchive, dest, map[string]bool{
		"sherpa-onnx-c-api.dll": false,
	})
	extractORTFromWheelForTest(t, testUpstreamORTWheel, dest)
	return dest
}

func extractTarMembersForTest(t *testing.T, archivePath, dest string, wanted map[string]bool) {
	t.Helper()
	f, err := os.Open(archivePath)
	if err != nil {
		t.Fatalf("open sherpa archive: %v", err)
	}
	defer func() { _ = f.Close() }()

	tr := tar.NewReader(bzip2.NewReader(f))
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("read sherpa tar: %v", err)
		}
		base := filepath.Base(hdr.Name)
		if _, ok := wanted[base]; !ok {
			continue
		}
		outPath := filepath.Join(dest, base)
		out, err := os.OpenFile(outPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o755)
		if err != nil {
			t.Fatalf("create %s: %v", base, err)
		}
		if _, err := io.Copy(out, tr); err != nil {
			_ = out.Close()
			t.Fatalf("extract %s: %v", base, err)
		}
		if err := out.Close(); err != nil {
			t.Fatalf("close %s: %v", base, err)
		}
		wanted[base] = true
	}
	for name, ok := range wanted {
		if !ok {
			t.Fatalf("missing %s in archive", name)
		}
	}
}

func extractORTFromWheelForTest(t *testing.T, wheelPath, dest string) {
	t.Helper()
	zr, err := zip.OpenReader(wheelPath)
	if err != nil {
		t.Fatalf("open ORT wheel: %v", err)
	}
	defer func() { _ = zr.Close() }()
	for _, file := range zr.File {
		if file.Name != "onnxruntime/capi/onnxruntime.dll" {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			t.Fatalf("open ORT wheel entry: %v", err)
		}
		out, err := os.OpenFile(filepath.Join(dest, "onnxruntime.dll"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o755)
		if err != nil {
			_ = rc.Close()
			t.Fatalf("create onnxruntime.dll: %v", err)
		}
		if _, err := io.Copy(out, rc); err != nil {
			_ = out.Close()
			_ = rc.Close()
			t.Fatalf("extract onnxruntime.dll: %v", err)
		}
		_ = rc.Close()
		if err := out.Close(); err != nil {
			t.Fatalf("close onnxruntime.dll: %v", err)
		}
		return
	}
	t.Fatalf("onnxruntime/capi/onnxruntime.dll not found in wheel %s", wheelPath)
}

func decodeAudioTo16kMonoFloat32ForTest(t *testing.T, audioPath string) ([]float32, string) {
	t.Helper()
	if _, err := os.Stat(testLocalManagedFFmpeg); err != nil {
		t.Skipf("managed ffmpeg not present at %s: %v", testLocalManagedFFmpeg, err)
	}
	if _, err := os.Stat(audioPath); err != nil {
		t.Skipf("audio fixture not present at %s: %v", audioPath, err)
	}
	rawPath := filepath.Join(t.TempDir(), "audio16k.f32")
	cmd := exec.Command(testLocalManagedFFmpeg,
		"-nostdin", "-v", "error", "-y",
		"-i", audioPath,
		"-ac", "1", "-ar", "16000",
		"-c:a", "pcm_f32le", "-f", "f32le", rawPath,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg decode %s failed: %v (%s)", audioPath, err, string(out))
	}
	return readRawFloat32FileForTest(t, rawPath), rawPath
}

func readRawFloat32FileForTest(t *testing.T, rawPath string) []float32 {
	t.Helper()
	data, err := os.ReadFile(rawPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(data) == 0 || len(data)%4 != 0 {
		t.Fatalf("decoded PCM length invalid: %d", len(data))
	}
	samples := make([]float32, len(data)/4)
	for i := range samples {
		samples[i] = math.Float32frombits(binary.LittleEndian.Uint32(data[i*4 : i*4+4]))
	}
	return samples
}

func cosineSimilarity(a, b []float64) float64 {
	var dot, normA, normB float64
	for i := range a {
		dot += a[i] * b[i]
		normA += a[i] * a[i]
		normB += b[i] * b[i]
	}
	if normA == 0 || normB == 0 {
		return 0
	}
	return dot / (math.Sqrt(normA) * math.Sqrt(normB))
}

func maxAbsDiff(a, b []float64) float64 {
	var m float64
	for i := range a {
		d := math.Abs(a[i] - b[i])
		if d > m {
			m = d
		}
	}
	return m
}

func TestLiveSherpaDLLChinesePathAndSpeakerEmbedding(t *testing.T) {
	pkgDir := extractRealSherpaDLLsForTest(t)
	if _, err := os.Stat(testLocal3DSpeakerModel); err != nil {
		t.Skipf("3D-Speaker model not present: %v", err)
	}

	lib, err := OpenLibrary(pkgDir)
	if err != nil {
		t.Fatalf("OpenLibrary failed: %v", err)
	}
	defer func() {
		if closeErr := lib.Close(); closeErr != nil {
			t.Errorf("Close failed: %v", closeErr)
		}
	}()
	if lib.SherpaVersion() != PackageVersion {
		t.Fatalf("SherpaVersion = %q, want %q", lib.SherpaVersion(), PackageVersion)
	}
	if !strings.HasPrefix(lib.OnnxRuntimeVersion(), PairedORTVersion) {
		t.Fatalf("OnnxRuntimeVersion = %q, want prefix %q", lib.OnnxRuntimeVersion(), PairedORTVersion)
	}

	// Copy the real 3D-Speaker model into a Chinese / non-ASCII directory and filename.
	chineseDir := filepath.Join(t.TempDir(), "测试目录_中文路径_说话人")
	if err := os.MkdirAll(chineseDir, 0o755); err != nil {
		t.Fatal(err)
	}
	chineseModel := filepath.Join(chineseDir, "说话人编码器_3d.onnx")
	src, err := os.Open(testLocal3DSpeakerModel)
	if err != nil {
		t.Fatal(err)
	}
	dst, err := os.Create(chineseModel)
	if err != nil {
		_ = src.Close()
		t.Fatal(err)
	}
	if _, err := io.Copy(dst, src); err != nil {
		_ = dst.Close()
		_ = src.Close()
		t.Fatal(err)
	}
	_ = dst.Close()
	_ = src.Close()

	if !lib.FileExists(chineseModel) {
		t.Fatalf("SherpaOnnxFileExists returned false for UTF-8 Chinese path %q", chineseModel)
	}

	extractor, err := lib.NewSpeakerEmbeddingExtractor(chineseModel, 1, "cpu")
	if err != nil {
		t.Fatalf("NewSpeakerEmbeddingExtractor on Chinese path failed: %v", err)
	}
	defer extractor.Close()
	if extractor.Dim() != 512 {
		t.Fatalf("extractor.Dim() = %d, want 512", extractor.Dim())
	}

	samplesA, _ := decodeAudioTo16kMonoFloat32ForTest(t, testAudioSpeakerA)
	samplesB, _ := decodeAudioTo16kMonoFloat32ForTest(t, testAudioSpeakerB)

	vecA1, err := extractor.Compute(SampleRateHz, samplesA)
	if err != nil {
		t.Fatalf("Compute(speakerA #1) failed: %v", err)
	}
	vecA2, err := extractor.Compute(SampleRateHz, samplesA)
	if err != nil {
		t.Fatalf("Compute(speakerA #2) failed: %v", err)
	}
	vecB, err := extractor.Compute(SampleRateHz, samplesB)
	if err != nil {
		t.Fatalf("Compute(speakerB) failed: %v", err)
	}

	simAA := cosineSimilarity(vecA1, vecA2)
	simAB := cosineSimilarity(vecA1, vecB)
	if simAA < 0.999999 {
		t.Fatalf("deterministic repeat cosine similarity = %.8f, want >= 0.999999", simAA)
	}
	if simAB >= 0.9 {
		t.Fatalf("distinct speakers cosine similarity unexpectedly high: %.6f", simAB)
	}
	t.Logf("live 3D-Speaker Chinese path OK: sherpa=%s ort=%s dim=%d samplesA=%d samplesB=%d simAA=%.6f simAB=%.6f",
		lib.SherpaVersion(), lib.OnnxRuntimeVersion(), len(vecA1), len(samplesA), len(samplesB), simAA, simAB)

	// Compare directly against Golden A speaker-embedding fixtures if present.
	goldenPath := filepath.Join(testGoldenDir, "speaker-embedding", "speaker-embedding-golden-a.json")
	if raw, err := os.ReadFile(goldenPath); err == nil {
		var golden struct {
			Clips map[string]struct {
				PCMSamples int       `json:"pcm_samples_16k"`
				Vector     []float64 `json:"vector"`
			} `json:"clips"`
		}
		if err := json.Unmarshal(raw, &golden); err != nil {
			t.Fatalf("parse golden speaker JSON: %v", err)
		}
		if clipA, ok := golden.Clips["speaker-a-full.wav"]; ok {
			cos := cosineSimilarity(vecA1, clipA.Vector)
			mad := maxAbsDiff(vecA1, clipA.Vector)
			t.Logf("Golden A vs Native B (speaker-a-full.wav): lenA=%d goldenLen=%d cos=%.8f maxAbsDiff=%.6e first5B=%v first5A=%v",
				len(samplesA), clipA.PCMSamples, cos, mad, vecA1[:5], clipA.Vector[:5])
			if cos < 0.9999 {
				t.Fatalf("speaker-a-full.wav cosine vs Golden A = %.8f, want >= 0.9999 (maxAbsDiff=%.6e)", cos, mad)
			}
		}
		if clipB, ok := golden.Clips["speaker-b-full.wav"]; ok {
			cos := cosineSimilarity(vecB, clipB.Vector)
			mad := maxAbsDiff(vecB, clipB.Vector)
			t.Logf("Golden A vs Native B (speaker-b-full.wav): lenB=%d goldenLen=%d cos=%.8f maxAbsDiff=%.6e",
				len(samplesB), clipB.PCMSamples, cos, mad)
			if cos < 0.9999 {
				t.Fatalf("speaker-b-full.wav cosine vs Golden A = %.8f, want >= 0.9999 (maxAbsDiff=%.6e)", cos, mad)
			}
		}
	}
}

func TestLiveSherpaDLLOfflineDiarizationMultiSegment(t *testing.T) {
	pkgDir := extractRealSherpaDLLsForTest(t)
	if _, err := os.Stat(testLocalPyannoteModel); err != nil {
		t.Skipf("Pyannote model not present: %v", err)
	}
	if _, err := os.Stat(testLocal3DSpeakerModel); err != nil {
		t.Skipf("3D-Speaker model not present: %v", err)
	}

	meta, err := ReadPyannoteMetadata(testLocalPyannoteModel)
	if err != nil {
		t.Fatalf("ReadPyannoteMetadata failed: %v", err)
	}
	if meta.SampleRate != 16000 || meta.WindowSize != 160000 || meta.ReceptiveFieldSize != 991 || meta.ReceptiveFieldShift != 270 {
		t.Fatalf("unexpected Pyannote metadata: %+v", meta)
	}

	lib, err := OpenLibrary(pkgDir)
	if err != nil {
		t.Fatalf("OpenLibrary failed: %v", err)
	}
	defer func() { _ = lib.Close() }()

	samples, pcmPath := decodeAudioTo16kMonoFloat32ForTest(t, testAudioTwoSpeakers)
	diarizer, err := lib.NewOfflineSpeakerDiarizer(DiarizerConfig{
		SegmenterModelPath: testLocalPyannoteModel,
		EncoderModelPath:   testLocal3DSpeakerModel,
		Provider:           "cpu",
		NumThreads:         1,
		WindowShiftRatio:   DefaultWindowShiftRatio,
		NumClusters:        -1,
		Threshold:          DefaultClusterThreshold,
		MinDurationOn:      DefaultMinDurationOn,
		MinDurationOff:     DefaultMinDurationOff,
	})
	if err != nil {
		t.Fatalf("NewOfflineSpeakerDiarizer failed: %v", err)
	}
	defer diarizer.Close()

	rawAuto, err := diarizer.Process(samples)
	if err != nil {
		t.Fatalf("Process(auto) failed: %v", err)
	}
	if len(rawAuto) < 2 {
		t.Fatalf("expected >= 2 consecutive diarization segments to verify 16-byte struct stride, got %d: %+v", len(rawAuto), rawAuto)
	}
	normAuto, err := NormalizeIntervals(rawAuto, len(samples), meta)
	if err != nil {
		t.Fatalf("NormalizeIntervals(auto) failed: %v", err)
	}
	t.Logf("diag auto: samples=%d rawAuto=%+v normAuto=%+v", len(samples), rawAuto, normAuto)

	// Test fresh diarizer created directly with NumClusters=2 (without SetConfig).
	diarizerDirectK2, err := lib.NewOfflineSpeakerDiarizer(DiarizerConfig{
		SegmenterModelPath: testLocalPyannoteModel,
		EncoderModelPath:   testLocal3DSpeakerModel,
		Provider:           "cpu",
		NumThreads:         1,
		WindowShiftRatio:   DefaultWindowShiftRatio,
		NumClusters:        2,
		Threshold:          DefaultClusterThreshold,
		MinDurationOn:      DefaultMinDurationOn,
		MinDurationOff:     DefaultMinDurationOff,
	})
	if err != nil {
		t.Fatalf("NewOfflineSpeakerDiarizer(k=2) failed: %v", err)
	}
	rawDirectK2, err := diarizerDirectK2.Process(samples)
	diarizerDirectK2.Close()
	if err != nil {
		t.Fatalf("Process(direct k=2) failed: %v", err)
	}
	normDirectK2, err := NormalizeIntervals(rawDirectK2, len(samples), meta)
	if err != nil {
		t.Fatalf("NormalizeIntervals(direct k=2) failed: %v", err)
	}
	t.Logf("diag direct k=2: raw=%+v norm=%+v", rawDirectK2, normDirectK2)

	// Verify SetClustering updates resident diarizer to explicit speaker_count=2.
	diarizer.SetClustering(2, DefaultClusterThreshold)
	rawSetK2, err := diarizer.Process(samples)
	if err != nil {
		t.Fatalf("Process(SetClustering k=2) failed: %v", err)
	}
	normSetK2, err := NormalizeIntervals(rawSetK2, len(samples), meta)
	if err != nil {
		t.Fatalf("NormalizeIntervals(SetClustering k=2) failed: %v", err)
	}
	t.Logf("diag SetClustering k=2: raw=%+v norm=%+v", rawSetK2, normSetK2)

	// Verify full subprocess Client end-to-end.
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	client := NewClient(ClientConfig{
		ExecutablePath:    exe,
		CommandArgsPrefix: []string{"-test.run=^TestLiveSherpaWorkerSubprocessHelper$", "--"},
		ExtraEnv:          []string{"NIMI_SHERPA_LIVE_HELPER=1"},
		StartupTimeout:    15 * time.Second,
	})
	defer func() { _ = client.Close() }()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	subOut, err := client.Diarize(ctx, pkgDir, DiarizeRequest{
		SegmenterModelPath: testLocalPyannoteModel,
		EncoderModelPath:   testLocal3DSpeakerModel,
		PCMPath:            pcmPath,
		RawPCM:             true,
		SampleRate:         SampleRateHz,
		SampleCount:        len(samples),
		SpeakerCount:       2,
		NumThreads:         1,
	})
	if err != nil {
		t.Fatalf("Client.Diarize failed: %v", err)
	}
	if len(subOut.Intervals) != len(normDirectK2.Intervals) {
		t.Fatalf("subprocess diarization intervals count=%d, direct=%d", len(subOut.Intervals), len(normDirectK2.Intervals))
	}

	// Verify short-window explicit speaker_count=2 rejection through the real subprocess worker.
	shortPCM := writeTestRawPCM(t, t.TempDir(), "short5s.f32", samples[:5*SampleRateHz])
	_, shortErr := client.Diarize(ctx, pkgDir, DiarizeRequest{
		SegmenterModelPath: testLocalPyannoteModel,
		EncoderModelPath:   testLocal3DSpeakerModel,
		PCMPath:            shortPCM,
		RawPCM:             true,
		SampleRate:         SampleRateHz,
		SampleCount:        5 * SampleRateHz,
		SpeakerCount:       2,
		NumThreads:         1,
	})
	if shortErr == nil || KindOf(shortErr) != ErrorKindUnsupported {
		t.Fatalf("short-window speaker_count=2: got err=%v kind=%q, want unsupported", shortErr, KindOf(shortErr))
	}

	// Verify 2s silence produces no_speakers through the real subprocess worker.
	silenceSamples := make([]float32, 2*SampleRateHz)
	silencePCM := writeTestRawPCM(t, t.TempDir(), "silence2s.f32", silenceSamples)
	silenceOut, err := client.Diarize(ctx, pkgDir, DiarizeRequest{
		SegmenterModelPath: testLocalPyannoteModel,
		EncoderModelPath:   testLocal3DSpeakerModel,
		PCMPath:            silencePCM,
		RawPCM:             true,
		SampleRate:         SampleRateHz,
		SampleCount:        len(silenceSamples),
		SpeakerCount:       0,
		NumThreads:         1,
	})
	if err != nil {
		t.Fatalf("Client.Diarize(silence) failed: %v", err)
	}
	if silenceOut.Status != "no_speakers" || len(silenceOut.Intervals) != 0 {
		t.Fatalf("silence diarization = %+v, want status=no_speakers intervals=[]", silenceOut)
	}

	// Compare directly against Golden A diarized-whisper fixtures if present.
	goldenPath := filepath.Join(testGoldenDir, "diarized-whisper", "diarized-whisper-golden-a.json")
	if raw, err := os.ReadFile(goldenPath); err == nil {
		var golden struct {
			TwoSpeakersAuto struct {
				Response struct {
					Diarization DiarizationOutput `json:"diarization"`
				} `json:"response"`
			} `json:"two_speakers_auto"`
			TwoSpeakersK2 struct {
				Response struct {
					Diarization DiarizationOutput `json:"diarization"`
				} `json:"response"`
			} `json:"two_speakers_k2"`
		}
		if err := json.Unmarshal(raw, &golden); err != nil {
			t.Fatalf("parse golden diarization JSON: %v", err)
		}
		assertDiarizationMatchesGolden := func(label string, got, want DiarizationOutput) {
			t.Helper()
			if got.Status != want.Status {
				t.Fatalf("%s status=%q, want %q", label, got.Status, want.Status)
			}
			if len(got.Intervals) != len(want.Intervals) {
				t.Fatalf("%s intervals len=%d (%+v), want %d (%+v)", label, len(got.Intervals), got.Intervals, len(want.Intervals), want.Intervals)
			}
			for i := range want.Intervals {
				if got.Intervals[i].SpeakerID != want.Intervals[i].SpeakerID {
					t.Fatalf("%s interval[%d] speaker=%q, want %q", label, i, got.Intervals[i].SpeakerID, want.Intervals[i].SpeakerID)
				}
				if math.Abs(got.Intervals[i].StartSeconds-want.Intervals[i].StartSeconds) > 1e-4 ||
					math.Abs(got.Intervals[i].EndSeconds-want.Intervals[i].EndSeconds) > 1e-4 {
					t.Fatalf("%s interval[%d] = [%.6f, %.6f], want [%.6f, %.6f]", label, i,
						got.Intervals[i].StartSeconds, got.Intervals[i].EndSeconds,
						want.Intervals[i].StartSeconds, want.Intervals[i].EndSeconds)
				}
			}
		}
		assertDiarizationMatchesGolden("two_speakers_auto", normAuto, golden.TwoSpeakersAuto.Response.Diarization)
		assertDiarizationMatchesGolden("two_speakers_direct_k2", normDirectK2, golden.TwoSpeakersK2.Response.Diarization)
		assertDiarizationMatchesGolden("two_speakers_set_k2", normSetK2, golden.TwoSpeakersK2.Response.Diarization)
		assertDiarizationMatchesGolden("two_speakers_subprocess_k2", subOut, golden.TwoSpeakersK2.Response.Diarization)
	}
}

func TestLiveSherpaDLLRejectsUnpinnedORT1282(t *testing.T) {
	if _, err := os.Stat(testUpstreamSherpaArchive); err != nil {
		t.Skipf("upstream sherpa archive not present at %s: %v", testUpstreamSherpaArchive, err)
	}
	dest := t.TempDir()
	extractTarMembersForTest(t, testUpstreamSherpaArchive, dest, map[string]bool{
		"sherpa-onnx-c-api.dll": false,
		"onnxruntime.dll":       false,
	})
	lib, err := OpenLibrary(dest)
	if lib != nil {
		_ = lib.Close()
	}
	if err == nil || KindOf(err) != ErrorKindLoad {
		t.Fatalf("OpenLibrary with unpinned ORT 1.28.2: got err=%v kind=%q, want load error", err, KindOf(err))
	}
	if !strings.Contains(err.Error(), "1.31.0") {
		t.Fatalf("expected version mismatch error referencing 1.31.0, got: %v", err)
	}
}

func TestLiveSherpaWorkerSubprocessHelper(t *testing.T) {
	if os.Getenv("NIMI_SHERPA_LIVE_HELPER") != "1" {
		return
	}
	var pkgDir string
	for i := 0; i < len(os.Args)-1; i++ {
		if os.Args[i] == "--package-dir" {
			pkgDir = os.Args[i+1]
			break
		}
	}
	protoOut, err := IsolateProtocolStdout()
	if err != nil {
		fmt.Fprintf(os.Stderr, "isolate stdout failed: %v\n", err)
		os.Exit(2)
	}
	defer func() { _ = protoOut.Close() }()
	if err := RunServer(context.Background(), ServerConfig{PackageDir: pkgDir}, os.Stdin, protoOut, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "live helper failed: %v\n", err)
		os.Exit(1)
	}
	os.Exit(0)
}
