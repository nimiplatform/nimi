package engine

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/sherpaworker"
	"google.golang.org/protobuf/proto"
)

const (
	testNativeLocal3DSpeakerModel = `D:\DataNimi\models\resolved\model_01m4g8gvq0dzbjhq2yz7j6c4bp\3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx`
	testNativeLocalPyannoteModel  = `D:\DataNimi\models\resolved\model_01m4g8dtx35p7asd09r12fvcyt\model.onnx`
	testNativeLocalFFmpeg         = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffmpeg.exe`
	testNativeLocalFFprobe        = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffprobe.exe`
	testNativeAudioSpeakerA       = `D:\nimi-realm\nimi\.nimi\local\qa-lab\20261128-lab-capabilities-r1\inputs\speaker-a-speech.wav`
	testNativeAudioTwoSpeakers    = `D:\nimi-realm\nimi\.nimi\local\qa-lab\20261128-lab-capabilities-r1\scratch\04-two-speakers.wav`
	testNativeGoldenDir           = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\golden`
)

type stubSpeechMaterializer struct {
	endpoint           string
	materializeCalls   atomic.Int32
	registerCalls      atomic.Int32
	stopCalls          atomic.Int32
	lastDriverID       string
	lastCapturedSource capabilitydriver.InvocationExactDependencySource
	hasCapturedSource  bool
	lastRegistration   SpeechExecutionModelRegistration
}

func (s *stubSpeechMaterializer) MaterializeSpeechExecutionHost(ctx context.Context, capability, driverID string, port int) (string, error) {
	s.materializeCalls.Add(1)
	s.lastDriverID = driverID
	s.lastCapturedSource, s.hasCapturedSource = localexecution.CapturedSpeechSourceFromContext(ctx)
	return s.endpoint, nil
}

func (s *stubSpeechMaterializer) RegisterSpeechExecutionModel(ctx context.Context, endpoint string, registration SpeechExecutionModelRegistration) error {
	s.registerCalls.Add(1)
	s.lastRegistration = registration
	return nil
}

func (s *stubSpeechMaterializer) StopSpeechExecutionHost() error {
	s.stopCalls.Add(1)
	return nil
}

func promoteRealSherpaPackageForEngineTest(t *testing.T) (*Manager, string, SherpaPackageIdentity) {
	t.Helper()
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("sherpa-onnx native tests require windows/amd64")
	}
	if _, err := os.Stat(testSherpaUpstreamTarBz2); err != nil {
		t.Skipf("upstream sherpa archive absent: %v", err)
	}
	if _, err := os.Stat(testSherpaUpstreamORTWhl); err != nil {
		t.Skipf("upstream ORT wheel absent: %v", err)
	}
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	archivesDir := filepath.Join(depsDir, "release-archives")
	if err := os.MkdirAll(archivesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	copyTestFile(t, testSherpaUpstreamTarBz2, filepath.Join(archivesDir, SherpaPackageArchiveSHA256))
	copyTestFile(t, testSherpaUpstreamORTWhl, filepath.Join(archivesDir, SherpaPairedORTArchiveSHA256))

	mgr, err := NewManager(slog.New(slog.NewTextHandler(io.Discard, nil)), ManagedRoots{
		Environments: envDir,
		Dependencies: depsDir,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	mgr.SetRuntimeWorkRoot(filepath.Join(dataRoot, "work"))
	status, err := mgr.EnsureEngineBinaryDependency(context.Background(), DefaultSherpaONNXConfig())
	if err != nil {
		t.Fatalf("EnsureEngineBinaryDependency(sherpa-onnx): %v", err)
	}
	identity, err := SherpaPackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatal(err)
	}
	return mgr, filepath.Dir(status.BinaryPath), identity
}

func buildNimiBinaryForTest(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "nimi.exe")
	cmd := exec.Command("go", "build", "-o", bin, "../../cmd/nimi")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go build cmd/nimi failed: %v (%s)", err, string(out))
	}
	return bin
}

func makeCanonicalMono16kWAVForEngineTest(t *testing.T, samples []float32) []byte {
	t.Helper()
	dataSize := uint32(len(samples) * 4)
	buf := make([]byte, 44+dataSize)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], 36+dataSize)
	copy(buf[8:12], "WAVE")
	copy(buf[12:16], "fmt ")
	binary.LittleEndian.PutUint32(buf[16:20], 16)
	binary.LittleEndian.PutUint16(buf[20:22], 3) // IEEE float
	binary.LittleEndian.PutUint16(buf[22:24], 1) // mono
	binary.LittleEndian.PutUint32(buf[24:28], 16000)
	binary.LittleEndian.PutUint32(buf[28:32], 16000*4)
	binary.LittleEndian.PutUint16(buf[32:34], 4)
	binary.LittleEndian.PutUint16(buf[34:36], 32)
	copy(buf[36:40], "data")
	binary.LittleEndian.PutUint32(buf[40:44], dataSize)
	for i, s := range samples {
		binary.LittleEndian.PutUint32(buf[44+i*4:48+i*4], math.Float32bits(s))
	}
	return buf
}

func TestNativeSpeakerEmbeddingExecutionHostEndToEndWithRealNimiWorker(t *testing.T) {
	mgr, pkgRoot, identity := promoteRealSherpaPackageForEngineTest(t)
	if _, err := os.Stat(testNativeLocal3DSpeakerModel); err != nil {
		t.Skipf("3D-Speaker model absent: %v", err)
	}
	if _, err := os.Stat(testNativeLocalFFmpeg); err != nil {
		t.Skipf("managed ffmpeg absent: %v", err)
	}
	if _, err := os.Stat(testNativeAudioSpeakerA); err != nil {
		t.Skipf("speaker-a fixture absent: %v", err)
	}

	nimiBin := buildNimiBinaryForTest(t)
	host := NewSpeakerEmbeddingExecutionHost(mgr)
	host.SetWorkerClient(sherpaworker.NewClient(sherpaworker.ClientConfig{
		ExecutablePath:    nimiBin,
		CommandArgsPrefix: []string{"sherpa-worker"},
		StartupTimeout:    15 * time.Second,
	}))
	defer func() {
		if err := host.stop(); err != nil {
			t.Errorf("host.stop: %v", err)
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	modelDigest, err := hashInvocationContentFileContext(ctx, testNativeLocal3DSpeakerModel)
	if err != nil {
		t.Fatal(err)
	}
	audioBytes, err := os.ReadFile(testNativeAudioSpeakerA)
	if err != nil {
		t.Fatal(err)
	}
	capturedCodec, _, err := capabilitydriver.CaptureMediaCodecInvocationPlan([]capabilitydriver.InvocationExactDependencySource{
		realCapturedMediaCodecSource(t, testNativeLocalFFmpeg, testNativeLocalFFprobe),
	})
	if err != nil {
		t.Fatalf("CaptureMediaCodecInvocationPlan: %v", err)
	}
	plan := &capabilitydriver.SpeakerEmbeddingInvocationPlan{
		Request:          &runtimev1.AudioSpeakerEmbedScenarioSpec{MimeType: "audio/wav"},
		PackageRoot:      pkgRoot,
		PackageVersion:   SherpaPackageSelectedSourceVersion,
		PackageDigest:    SherpaPackageCompositeDigest(identity),
		ArchiveSHA256:    identity.ArchiveSHA256,
		ORTArchiveSHA256: identity.ORTArchiveSHA256,
		PreprocessingID:  capabilitydriver.SherpaSpeakerEmbedPreprocessingID,
		MediaCodec:       capturedCodec,
		Binding: capabilitydriver.InvocationExactBinding{
			RequirementID:     capabilitydriver.SpeakerEncoderSlot,
			ModelAssetID:      "speaker-3d-test",
			AbsolutePath:      testNativeLocal3DSpeakerModel,
			BundleDir:         filepath.Dir(testNativeLocal3DSpeakerModel),
			DeclaredFiles:     []string{filepath.Base(testNativeLocal3DSpeakerModel)},
			VerifiedContentID: "sha256:" + modelDigest,
			EntrySHA256:       modelDigest,
		},
		AudioBytes: audioBytes,
		MIMEType:   "audio/wav",
		Dimension:  512,
	}

	res1, err := host.ExecuteSpeakerEmbedding(ctx, plan, nil)
	if err != nil {
		t.Fatalf("ExecuteSpeakerEmbedding #1: %v", err)
	}
	if err := localexecution.ValidateSpeakerEmbeddingResult(res1, 512, false); err != nil {
		t.Fatalf("ValidateSpeakerEmbeddingResult: %v", err)
	}
	// Second call reuses the resident nimi sherpa-worker process cleanly.
	res2, err := host.ExecuteSpeakerEmbedding(ctx, plan, nil)
	if err != nil {
		t.Fatalf("ExecuteSpeakerEmbedding #2 (resident reuse): %v", err)
	}
	for i := range res1.GetVector().GetValues() {
		if res1.GetVector().GetValues()[i] != res2.GetVector().GetValues()[i] {
			t.Fatalf("resident reuse mismatch at [%d]: %v vs %v", i, res1.GetVector().GetValues()[i], res2.GetVector().GetValues()[i])
		}
	}

	// Verify real 3GP/AAC sample succeeds identically for audio/3gpp and application/octet-stream
	// through native Sherpa speaker embedding, while invalid non-audio MIME fails closed.
	sample3GPPath := filepath.Join(t.TempDir(), "speaker-a.3gp")
	encodeCmd := exec.Command(testNativeLocalFFmpeg, "-nostdin", "-v", "error", "-y", "-i", testNativeAudioSpeakerA, "-c:a", "aac", "-b:a", "64k", "-f", "3gp", sample3GPPath)
	if out, err := encodeCmd.CombinedOutput(); err != nil {
		t.Fatalf("encode 3GP/AAC speaker sample: %v (%s)", err, string(out))
	}
	sample3GPBytes, err := os.ReadFile(sample3GPPath)
	if err != nil {
		t.Fatal(err)
	}
	plan3GP := *plan
	plan3GP.Request = &runtimev1.AudioSpeakerEmbedScenarioSpec{MimeType: "audio/3gpp"}
	plan3GP.AudioBytes = sample3GPBytes
	plan3GP.MIMEType = "audio/3gpp"
	res3GP, err := host.ExecuteSpeakerEmbedding(ctx, &plan3GP, nil)
	if err != nil {
		t.Fatalf("ExecuteSpeakerEmbedding(audio/3gpp): %v", err)
	}
	planOctet := plan3GP
	planOctet.Request = &runtimev1.AudioSpeakerEmbedScenarioSpec{MimeType: "application/octet-stream"}
	planOctet.MIMEType = "application/octet-stream"
	resOctet, err := host.ExecuteSpeakerEmbedding(ctx, &planOctet, nil)
	if err != nil {
		t.Fatalf("ExecuteSpeakerEmbedding(application/octet-stream): %v", err)
	}
	if len(res3GP.GetVector().GetValues()) != 512 || len(resOctet.GetVector().GetValues()) != 512 {
		t.Fatalf("unexpected 3GP vector dimensions: %d vs %d", len(res3GP.GetVector().GetValues()), len(resOctet.GetVector().GetValues()))
	}
	for i := range res3GP.GetVector().GetValues() {
		if res3GP.GetVector().GetValues()[i] != resOctet.GetVector().GetValues()[i] {
			t.Fatalf("3GP audio/3gpp vs application/octet-stream vector mismatch at [%d]: %v vs %v", i, res3GP.GetVector().GetValues()[i], resOctet.GetVector().GetValues()[i])
		}
	}
	planBadMIME := plan3GP
	planBadMIME.MIMEType = "text/plain"
	if _, err := host.ExecuteSpeakerEmbedding(ctx, &planBadMIME, nil); localexecution.FailureKindOf(err) != localexecution.FailureInputInvalid {
		t.Fatalf("text/plain MIME failure kind = %q (%v), want input_invalid", localexecution.FailureKindOf(err), err)
	}

	// Tampering with the captured ffmpeg binary on disk must fail closed with FailureContentMismatch.
	tamperCodecSource, tamperFFmpegPath := createDummyCapturedMediaCodecSource(t, t.TempDir())
	tamperCodecPlan, _, err := capabilitydriver.CaptureMediaCodecInvocationPlan([]capabilitydriver.InvocationExactDependencySource{tamperCodecSource})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tamperFFmpegPath, []byte("tampered-ffmpeg-speaker"), 0o755); err != nil {
		t.Fatal(err)
	}
	tamperPlan := *plan
	tamperPlan.MediaCodec = tamperCodecPlan
	if _, err := host.ExecuteSpeakerEmbedding(ctx, &tamperPlan, nil); localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch {
		t.Fatalf("tampered captured ffmpeg failure kind = %q (%v), want content_mismatch", localexecution.FailureKindOf(err), err)
	}

	// Verify >30s audio is classified as FailureInputInvalid without poisoning the worker.
	tooLongPlan := *plan
	tooLongPlan.AudioBytes = makeCanonicalMono16kWAVForEngineTest(t, make([]float32, 31*16000))
	if _, err := host.ExecuteSpeakerEmbedding(ctx, &tooLongPlan, nil); localexecution.FailureKindOf(err) != localexecution.FailureInputInvalid {
		t.Fatalf(">30s audio failure kind = %q (%v), want input_invalid", localexecution.FailureKindOf(err), err)
	}

	// Compare against Golden A speaker-a-full.wav if available.
	goldenPath := filepath.Join(testNativeGoldenDir, "speaker-embedding", "speaker-embedding-golden-a.json")
	if raw, err := os.ReadFile(goldenPath); err == nil {
		var golden struct {
			Clips map[string]struct {
				Vector []float64 `json:"vector"`
			} `json:"clips"`
		}
		if err := json.Unmarshal(raw, &golden); err == nil {
			if clip, ok := golden.Clips["speaker-a-full.wav"]; ok {
				vec := res1.GetVector().GetValues()
				var dot, na, nb float64
				for i := range vec {
					dot += vec[i] * clip.Vector[i]
					na += vec[i] * vec[i]
					nb += clip.Vector[i] * clip.Vector[i]
				}
				cos := dot / (math.Sqrt(na) * math.Sqrt(nb))
				if cos < 0.99999 {
					t.Fatalf("end-to-end nimi sherpa-worker cosine vs Golden A = %.8f, want >= 0.99999", cos)
				}
				t.Logf("end-to-end nimi sherpa-worker speaker-a-full.wav cos=%.8f", cos)
			}
		}
	}
}

func TestNativeDiarizedFasterWhisperTwoStageOrchestration(t *testing.T) {
	_, pkgRoot, identity := promoteRealSherpaPackageForEngineTest(t)
	if _, err := os.Stat(testNativeLocalPyannoteModel); err != nil {
		t.Skipf("Pyannote model absent: %v", err)
	}
	if _, err := os.Stat(testNativeLocal3DSpeakerModel); err != nil {
		t.Skipf("3D-Speaker model absent: %v", err)
	}
	if _, err := os.Stat(testNativeLocalFFmpeg); err != nil {
		t.Skipf("managed ffmpeg absent: %v", err)
	}
	if _, err := os.Stat(testNativeAudioTwoSpeakers); err != nil {
		t.Skipf("two-speakers fixture absent: %v", err)
	}

	nimiBin := buildNimiBinaryForTest(t)

	var whisperMode atomic.Int32 // 0 = normal transcript, 1 = no_speech
	var receivedAudioBytes atomic.Int64
	var receivedDiarizationField atomic.Bool
	whisperServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(64 << 20); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if strings.TrimSpace(r.FormValue("diarization")) != "" || strings.TrimSpace(r.FormValue("speaker_count")) != "" {
			receivedDiarizationField.Store(true)
		}
		file, _, err := r.FormFile("file")
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		data, err := io.ReadAll(file)
		_ = file.Close()
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		receivedAudioBytes.Store(int64(len(data)))
		w.Header().Set("Content-Type", "application/json")
		if whisperMode.Load() == 1 {
			_, _ = w.Write([]byte(`{"text":"","no_speech":true}`))
			return
		}
		_, _ = w.Write([]byte(`{"text":"hello world","language":"zh","words":[{"text":"hello","start_seconds":0.0,"end_seconds":0.5},{"text":"world","start_seconds":8.2,"end_seconds":8.8}]}`))
	}))
	defer whisperServer.Close()

	materializer := &stubSpeechMaterializer{endpoint: whisperServer.URL}
	host := NewSpeechExecutionHost(materializer, 8330, 30*time.Second)
	host.SetSherpaDiarization(t.TempDir(), sherpaworker.NewClient(sherpaworker.ClientConfig{
		ExecutablePath:    nimiBin,
		CommandArgsPrefix: []string{"sherpa-worker"},
		StartupTimeout:    15 * time.Second,
	}))
	defer func() {
		if err := host.stopResidentProcesses(); err != nil {
			t.Errorf("stopResidentProcesses: %v", err)
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	// Create tiny valid placeholder files in distinct ModelAsset bundle dirs (Stage 2 HTTP server is mocked).
	whisperDir := t.TempDir()
	vadDir := t.TempDir()
	whisperFile := filepath.Join(whisperDir, "model.bin")
	vadFile := filepath.Join(vadDir, "silero_vad.onnx")
	if err := os.WriteFile(whisperFile, []byte("whisper-model"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(vadFile, []byte("vad-model"), 0o600); err != nil {
		t.Fatal(err)
	}
	dummyDir := whisperDir
	makeBinding := func(reqID, assetID, path string) capabilitydriver.InvocationExactBinding {
		h, err := hashInvocationContentFileContext(ctx, path)
		if err != nil {
			t.Fatal(err)
		}
		return capabilitydriver.InvocationExactBinding{
			RequirementID:     reqID,
			ModelAssetID:      assetID,
			AbsolutePath:      path,
			BundleDir:         filepath.Dir(path),
			DeclaredFiles:     []string{filepath.Base(path)},
			VerifiedContentID: "sha256:" + h,
			EntrySHA256:       h,
		}
	}
	bindings := []capabilitydriver.InvocationExactBinding{
		makeBinding(capabilitydriver.Qwen3ASRModelRequirementID, "whisper-model", whisperFile),
		makeBinding(capabilitydriver.FasterWhisperVADRequirementID, "vad-model", vadFile),
		makeBinding(capabilitydriver.SpeechSegmenterSlot, "pyannote-model", testNativeLocalPyannoteModel),
		makeBinding(capabilitydriver.SpeechSpeakerEncoderSlot, "speaker-encoder", testNativeLocal3DSpeakerModel),
	}
	hash := strings.Repeat("a", 64)
	depSources := []capabilitydriver.InvocationExactDependencySource{
		{
			DependencyFamily:       "python.package-set",
			DependencyID:           "python-profile." + hash,
			ConsumerScope:          capabilitydriver.FasterWhisperCPUConsumerID,
			SelectedSourceRecordID: "whisper-cpu-rec",
			CanonicalRoot:          dummyDir,
			Version:                hash,
			Hashes:                 map[string]string{"profile_digest": hash, "driver_bundle_sha256": hash},
		},
		{
			DependencyFamily:       capabilitydriver.SherpaPackageDependencyFamily,
			DependencyID:           capabilitydriver.SherpaPackageDependencyID,
			ConsumerScope:          capabilitydriver.SherpaWhisperDiarizationConsumerID,
			SelectedSourceRecordID: "sherpa-rec",
			CanonicalRoot:          pkgRoot,
			Version:                SherpaPackageSelectedSourceVersion,
			Hashes: map[string]string{
				"archive_sha256":     identity.ArchiveSHA256,
				"ort_archive_sha256": identity.ORTArchiveSHA256,
				"package_digest":     SherpaPackageCompositeDigest(identity),
			},
		},
		realCapturedMediaCodecSource(t, testNativeLocalFFmpeg, testNativeLocalFFprobe),
	}

	twoSpeakersBytes, err := os.ReadFile(testNativeAudioTwoSpeakers)
	if err != nil {
		t.Fatal(err)
	}
	driver := capabilitydriver.FasterWhisperSherpaDriver{}
	plan, err := driver.PlanSpeechTranscribeInvocation(capabilitydriver.SpeechTranscribeInvocationInput{
		ExactBindings:     bindings,
		DependencySources: depSources,
		Request:           &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav", Timestamps: proto.Bool(true), Diarization: proto.Bool(true), SpeakerCount: proto.Int32(2)},
		AudioBytes:        twoSpeakersBytes,
		MIMEType:          "audio/wav",
	})
	if err != nil {
		t.Fatalf("PlanSpeechTranscribeInvocation: %v", err)
	}

	// 1. Happy path: Stage 1 native Sherpa diarization + Stage 2 plain Faster Whisper CPU.
	res, err := host.ExecuteSpeechTranscription(ctx, plan, nil)
	if err != nil {
		t.Fatalf("ExecuteSpeechTranscription(diarized): %v", err)
	}
	if materializer.lastDriverID != capabilitydriver.FasterWhisperDriverID {
		t.Fatalf("Stage 2 materialized driverID = %q, want %q", materializer.lastDriverID, capabilitydriver.FasterWhisperDriverID)
	}
	if !materializer.hasCapturedSource || materializer.lastCapturedSource.ConsumerScope != capabilitydriver.FasterWhisperCPUConsumerID {
		t.Fatalf("Stage 2 missing captured Faster Whisper CPU source: %+v", materializer.lastCapturedSource)
	}
	if materializer.lastRegistration.Segmenter != nil || materializer.lastRegistration.SpeakerEncoder != nil {
		t.Fatal("Stage 2 Python registration must not include Sherpa companions")
	}
	if receivedDiarizationField.Load() {
		t.Fatal("Stage 2 Whisper HTTP request must not request Python diarization")
	}
	// Shared canonical 16 kHz mono float32 WAV (58-byte IEEE float header + 287894*4 PCM bytes = 1151634 bytes).
	if receivedAudioBytes.Load() != 58+287894*4 {
		t.Fatalf("Stage 2 received %d WAV bytes, want exact shared 16kHz float32 WAV (%d bytes)", receivedAudioBytes.Load(), 58+287894*4)
	}
	diar := res.Transcript.GetDiarization()
	if diar == nil || diar.GetStatus() != runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_DIARIZED || len(diar.GetIntervals()) != 2 {
		t.Fatalf("unexpected diarization result: %+v", diar)
	}
	if diar.GetIntervals()[0].GetSpeakerId() != "speaker_0" || diar.GetIntervals()[1].GetSpeakerId() != "speaker_1" {
		t.Fatalf("unexpected speakers: %+v", diar.GetIntervals())
	}

	// 2. Contradiction check: Whisper reports no_speech while Sherpa found 2 speaker intervals -> fail closed.
	whisperMode.Store(1)
	if _, err := host.ExecuteSpeechTranscription(ctx, plan, nil); localexecution.FailureKindOf(err) != localexecution.FailureInference {
		t.Fatalf("no_speech contradiction failure kind = %q (%v), want inference", localexecution.FailureKindOf(err), err)
	}
	whisperMode.Store(0)

	// 3. Short-window explicit speaker_count=2 must fail with FailureMediaOptionUnsupported BEFORE Whisper is materialized.
	beforeMaterialize := materializer.materializeCalls.Load()
	shortPlan, err := driver.PlanSpeechTranscribeInvocation(capabilitydriver.SpeechTranscribeInvocationInput{
		ExactBindings:     bindings,
		DependencySources: depSources,
		Request:           &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav", Diarization: proto.Bool(true), SpeakerCount: proto.Int32(2)},
		AudioBytes:        makeCanonicalMono16kWAVForEngineTest(t, make([]float32, 3*16000)),
		MIMEType:          "audio/wav",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := host.ExecuteSpeechTranscription(ctx, shortPlan, nil); localexecution.FailureKindOf(err) != localexecution.FailureMediaOptionUnsupported {
		t.Fatalf("short-window speaker_count=2 failure kind = %q (%v), want media_option_unsupported", localexecution.FailureKindOf(err), err)
	}
	if materializer.materializeCalls.Load() != beforeMaterialize {
		t.Fatal("Stage 2 Whisper must not materialize when Stage 1 short-window validation rejects the request")
	}

	// 4. Verify short-window silence (2s, auto speaker count) with Whisper no_speech succeeds cleanly as no_speakers.
	whisperMode.Store(1)
	silencePlan, err := driver.PlanSpeechTranscribeInvocation(capabilitydriver.SpeechTranscribeInvocationInput{
		ExactBindings:     bindings,
		DependencySources: depSources,
		Request:           &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav", Diarization: proto.Bool(true)},
		AudioBytes:        makeCanonicalMono16kWAVForEngineTest(t, make([]float32, 2*16000)),
		MIMEType:          "audio/wav",
	})
	if err != nil {
		t.Fatal(err)
	}
	silenceRes, err := host.ExecuteSpeechTranscription(ctx, silencePlan, nil)
	if err != nil {
		t.Fatalf("silence diarized execution failed: %v", err)
	}
	if silenceRes.Transcript.GetStatus() != runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_NO_SPEECH ||
		silenceRes.Transcript.GetDiarization().GetStatus() != runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_NO_SPEAKERS {
		t.Fatalf("unexpected silence result: %+v", silenceRes.Transcript)
	}

	// 5. Tampering with the captured ffmpeg binary on disk must fail closed with FailureContentMismatch.
	tamperCodecSource, tamperFFmpegPath := createDummyCapturedMediaCodecSource(t, t.TempDir())
	tamperDeps := []capabilitydriver.InvocationExactDependencySource{depSources[0], depSources[1], tamperCodecSource}
	tamperPlan, err := driver.PlanSpeechTranscribeInvocation(capabilitydriver.SpeechTranscribeInvocationInput{
		ExactBindings:     bindings,
		DependencySources: tamperDeps,
		Request:           &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav", Diarization: proto.Bool(true)},
		AudioBytes:        twoSpeakersBytes,
		MIMEType:          "audio/wav",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tamperFFmpegPath, []byte("tampered-ffmpeg-diarize"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := host.ExecuteSpeechTranscription(ctx, tamperPlan, nil); localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch {
		t.Fatalf("tampered captured ffmpeg diarization failure kind = %q (%v), want content_mismatch", localexecution.FailureKindOf(err), err)
	}
	t.Logf("two-stage native diarized Faster Whisper verified: intervals=%+v", fmt.Sprintf("%+v", diar.GetIntervals()))
}

func TestMapSherpaWorkerErrorPrioritizesProcessCrashOverCanceledContext(t *testing.T) {
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	crashErr := &sherpaworker.WorkerError{Kind: sherpaworker.ErrorKindProcessCrash, Err: fmt.Errorf("unconfirmed stop")}
	mapped := mapSherpaWorkerError(canceledCtx, crashErr)
	if localexecution.FailureKindOf(mapped) != localexecution.FailureProcessCrash {
		t.Fatalf("mapped kind = %q (%v), want process_crash even when ctx is canceled", localexecution.FailureKindOf(mapped), mapped)
	}
	cancelMapped := mapSherpaWorkerError(canceledCtx, context.Canceled)
	if localexecution.FailureKindOf(cancelMapped) != localexecution.FailureCanceled {
		t.Fatalf("mapped kind = %q (%v), want cancel when exit confirmed", localexecution.FailureKindOf(cancelMapped), cancelMapped)
	}
}

func TestVerifyCapturedSherpaPackageRejectsEmptyDigestAndPoisonedHostDoesNotCaptureResidency(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("sherpa-onnx package is admitted only on windows/amd64")
	}
	identity, err := SherpaPackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatal(err)
	}
	if err := verifyCapturedSherpaPackage(t.TempDir(), SherpaPackageSelectedSourceVersion, identity.ArchiveSHA256, ""); err == nil {
		t.Fatal("expected empty packageDigest to fail closed")
	}
	host := &SpeakerEmbeddingExecutionHost{
		manager:  &Manager{},
		worker:   sherpaworker.NewClient(sherpaworker.ClientConfig{}),
		poisoned: fmt.Errorf("previously poisoned"),
	}
	plan := &capabilitydriver.SpeakerEmbeddingInvocationPlan{
		Request:    &runtimev1.AudioSpeakerEmbedScenarioSpec{MimeType: "audio/wav"},
		AudioBytes: []byte("stub"),
		Dimension:  512,
		Binding:    capabilitydriver.InvocationExactBinding{ModelAssetID: "poisoned-must-not-capture"},
	}
	if _, err := host.ExecuteSpeakerEmbedding(context.Background(), plan, nil); localexecution.FailureKindOf(err) != localexecution.FailureProcessCrash {
		t.Fatalf("poisoned host failure kind = %q (%v), want process_crash", localexecution.FailureKindOf(err), err)
	}
	if host.residentModelAssets.uses("poisoned-must-not-capture") {
		t.Fatal("poisoned execution must not capture resident model assets")
	}
}
