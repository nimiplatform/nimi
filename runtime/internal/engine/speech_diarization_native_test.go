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
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
)

func requireEngineLiveFixtureEnv(t *testing.T, envKey string) string {
	t.Helper()
	p := strings.TrimSpace(os.Getenv(envKey))
	if p == "" {
		t.Skipf("live fixture env %s is unset", envKey)
	}
	if _, err := os.Stat(p); err != nil {
		t.Skipf("live fixture %s absent (%s): %v", envKey, p, err)
	}
	return p
}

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
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx native tests unsupported on %s", platform)
	}
	sherpaTarBz2, ortWhl := testSherpaUpstreamPaths(t)
	dataRoot := t.TempDir()
	envDir := filepath.Join(dataRoot, "environments")
	depsDir := filepath.Join(dataRoot, "dependencies")
	archivesDir := filepath.Join(depsDir, "release-archives")
	if err := os.MkdirAll(archivesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	copyTestFile(t, sherpaTarBz2, filepath.Join(archivesDir, identity.ArchiveSHA256))
	copyTestFile(t, ortWhl, filepath.Join(archivesDir, identity.ORTArchiveSHA256))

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
	return mgr, filepath.Dir(status.BinaryPath), identity
}

func buildNimiBinaryForTest(t *testing.T) string {
	t.Helper()
	binName := "nimi"
	if runtime.GOOS == "windows" {
		binName = "nimi.exe"
	}
	bin := filepath.Join(t.TempDir(), binName)
	cmd := exec.Command("go", "build", "-buildvcs=false", "-o", bin, "../../cmd/nimi")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go build cmd/nimi failed: %v (%s)", err, string(out))
	}
	return bin
}

func makeCanonicalMono16kWAVForEngineTest(t *testing.T, samples []float32) []byte {
	t.Helper()
	dataSize := uint32(len(samples) * 4)
	const headerBytes = 58
	buf := make([]byte, headerBytes+dataSize)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], dataSize+headerBytes-8)
	copy(buf[8:16], "WAVEfmt ")
	binary.LittleEndian.PutUint32(buf[16:20], 18)
	binary.LittleEndian.PutUint16(buf[20:22], 3) // IEEE float
	binary.LittleEndian.PutUint16(buf[22:24], 1) // mono
	binary.LittleEndian.PutUint32(buf[24:28], 16000)
	binary.LittleEndian.PutUint32(buf[28:32], 16000*4)
	binary.LittleEndian.PutUint16(buf[32:34], 4)
	binary.LittleEndian.PutUint16(buf[34:36], 32)
	// buf[36:38] is cbSize = 0
	copy(buf[38:42], "fact")
	binary.LittleEndian.PutUint32(buf[42:46], 4)
	binary.LittleEndian.PutUint32(buf[46:50], uint32(len(samples)))
	copy(buf[50:54], "data")
	binary.LittleEndian.PutUint32(buf[54:58], dataSize)
	for i, s := range samples {
		binary.LittleEndian.PutUint32(buf[headerBytes+i*4:headerBytes+4+i*4], math.Float32bits(s))
	}
	return buf
}

func TestNativeSpeakerEmbeddingExecutionHostEndToEndWithRealNimiWorker(t *testing.T) {
	mgr, pkgRoot, identity := promoteRealSherpaPackageForEngineTest(t)
	local3DSpeakerModel := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_3DSPEAKER_MODEL")
	localFFmpeg := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_FFMPEG_PATH")
	localFFprobe := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_FFPROBE_PATH")
	audioSpeakerA := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_SPEAKER_A_WAV")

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

	modelDigest, err := hashInvocationContentFileContext(ctx, local3DSpeakerModel)
	if err != nil {
		t.Fatal(err)
	}
	audioBytes, err := os.ReadFile(audioSpeakerA)
	if err != nil {
		t.Fatal(err)
	}
	capturedCodec, _, err := capabilitydriver.CaptureMediaCodecInvocationPlan([]capabilitydriver.InvocationExactDependencySource{
		realCapturedMediaCodecSource(t, localFFmpeg, localFFprobe),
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
			AbsolutePath:      local3DSpeakerModel,
			BundleDir:         filepath.Dir(local3DSpeakerModel),
			DeclaredFiles:     []string{filepath.Base(local3DSpeakerModel)},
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
	encodeCmd := exec.Command(localFFmpeg, "-nostdin", "-v", "error", "-y", "-i", audioSpeakerA, "-c:a", "aac", "-b:a", "64k", "-f", "3gp", sample3GPPath)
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
	if goldenDir := strings.TrimSpace(os.Getenv("NIMI_LIVE_GOLDEN_DIR")); goldenDir != "" {
		goldenPath := filepath.Join(goldenDir, "speaker-embedding", "speaker-embedding-golden-a.json")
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
}

func TestNativeDiarizedFasterWhisperTwoStageOrchestration(t *testing.T) {
	_, pkgRoot, identity := promoteRealSherpaPackageForEngineTest(t)
	localPyannoteModel := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_PYANNOTE_MODEL")
	local3DSpeakerModel := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_3DSPEAKER_MODEL")
	localFFmpeg := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_FFMPEG_PATH")
	localFFprobe := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_FFPROBE_PATH")
	audioTwoSpeakers := requireEngineLiveFixtureEnv(t, "NIMI_LIVE_TWO_SPEAKERS_WAV")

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
		makeBinding(capabilitydriver.SpeechSegmenterSlot, "pyannote-model", localPyannoteModel),
		makeBinding(capabilitydriver.SpeechSpeakerEncoderSlot, "speaker-encoder", local3DSpeakerModel),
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
		realCapturedMediaCodecSource(t, localFFmpeg, localFFprobe),
	}

	twoSpeakersBytes, err := os.ReadFile(audioTwoSpeakers)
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

func TestVerifyCapturedSherpaPackageRejectsEmptyDigest(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	if err := verifyCapturedSherpaPackage(t.TempDir(), SherpaPackageSelectedSourceVersion, identity.ArchiveSHA256, ""); err == nil {
		t.Fatal("expected empty packageDigest to fail closed")
	}
}

type engineTestSherpaBackend struct {
	crashModel string
	slowModel  string
}

type engineTestSherpaEmbedder struct {
	crash bool
	slow  bool
}

func (e *engineTestSherpaEmbedder) Dim() int { return 4 }
func (e *engineTestSherpaEmbedder) Compute(_ int32, _ []float32) ([]float64, error) {
	if e.crash {
		os.Exit(42)
	}
	if e.slow {
		time.Sleep(10 * time.Second)
	}
	return []float64{float64(os.Getpid()), 0.25, -0.5, 0.75}, nil
}
func (e *engineTestSherpaEmbedder) Close() {}

type engineTestSherpaDiarizer struct {
	crash bool
}

func (d *engineTestSherpaDiarizer) SampleRate() int32            { return sherpaworker.SampleRateHz }
func (d *engineTestSherpaDiarizer) SetClustering(int32, float32) {}
func (d *engineTestSherpaDiarizer) Process(_ []float32) ([]sherpaworker.RawSegment, error) {
	if d.crash {
		os.Exit(43)
	}
	return []sherpaworker.RawSegment{
		{Start: 0.2, End: 1.5, Speaker: 0},
		{Start: 2.0, End: 3.5, Speaker: 1},
	}, nil
}
func (d *engineTestSherpaDiarizer) Close() {}

func (b *engineTestSherpaBackend) SherpaVersion() string      { return sherpaworker.PackageVersion }
func (b *engineTestSherpaBackend) OnnxRuntimeVersion() string { return sherpaworker.PairedORTVersion }
func (b *engineTestSherpaBackend) Close() error               { return nil }
func (b *engineTestSherpaBackend) NewSpeakerEmbeddingExtractor(modelPath string, _ int32, _ string) (sherpaworker.Embedder, error) {
	return &engineTestSherpaEmbedder{
		crash: modelPath == b.crashModel,
		slow:  modelPath == b.slowModel,
	}, nil
}
func (b *engineTestSherpaBackend) NewOfflineSpeakerDiarizer(cfg sherpaworker.DiarizerConfig) (sherpaworker.Diarizer, error) {
	return &engineTestSherpaDiarizer{
		crash: cfg.EncoderModelPath == b.crashModel,
	}, nil
}

// TestEngineSherpaWorkerHelperProcess runs as a child subprocess for host self-healing tests.
func TestEngineSherpaWorkerHelperProcess(t *testing.T) {
	if os.Getenv("NIMI_ENGINE_SHERPA_HELPER") != "1" {
		return
	}
	protoOut, err := sherpaworker.IsolateProtocolStdout()
	if err != nil {
		os.Exit(2)
	}
	defer func() { _ = protoOut.Close() }()
	backend := &engineTestSherpaBackend{
		crashModel: os.Getenv("NIMI_ENGINE_SHERPA_CRASH_MODEL"),
		slowModel:  os.Getenv("NIMI_ENGINE_SHERPA_SLOW_MODEL"),
	}
	if err := sherpaworker.RunServer(context.Background(), sherpaworker.ServerConfig{
		PackageDir:  t.TempDir(),
		OpenBackend: func(string) (sherpaworker.Backend, error) { return backend, nil },
	}, os.Stdin, protoOut, os.Stderr); err != nil {
		os.Exit(1)
	}
	os.Exit(0)
}

func createSyntheticFastSherpaPackageDirForTest(t *testing.T, identity SherpaPackageIdentity) string {
	t.Helper()
	pkgDir := t.TempDir()
	for _, name := range identity.AdmittedFiles {
		f, err := os.Create(filepath.Join(pkgDir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := f.Truncate(identity.PinnedFileBytes[name]); err != nil {
			_ = f.Close()
			t.Fatal(err)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
	}
	return pkgDir
}

func writeSyntheticPyannoteModelForEngineTest(t *testing.T, dir string, name string) string {
	t.Helper()
	var buf []byte
	buf = protowire.AppendTag(buf, 1, protowire.VarintType)
	buf = protowire.AppendVarint(buf, 8)
	for k, v := range map[string]string{
		"model_type":            "pyannote-segmentation-3.0",
		"version":               "1",
		"sample_rate":           "16000",
		"window_size":           "160000",
		"receptive_field_size":  "991",
		"receptive_field_shift": "270",
	} {
		var entry []byte
		entry = protowire.AppendTag(entry, 1, protowire.BytesType)
		entry = protowire.AppendString(entry, k)
		entry = protowire.AppendTag(entry, 2, protowire.BytesType)
		entry = protowire.AppendString(entry, v)
		buf = protowire.AppendTag(buf, 14, protowire.BytesType)
		buf = protowire.AppendBytes(buf, entry)
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, buf, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestSpeakerEmbeddingExecutionHostSelfHealsAfterWorkerCrashAndCancel(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	pkgDir := createSyntheticFastSherpaPackageDirForTest(t, identity)
	codecSource, _ := createDummyCapturedMediaCodecSource(t, t.TempDir())
	capturedCodec, _, err := capabilitydriver.CaptureMediaCodecInvocationPlan([]capabilitydriver.InvocationExactDependencySource{codecSource})
	if err != nil {
		t.Fatal(err)
	}

	makeModelBinding := func(name, content string) capabilitydriver.InvocationExactBinding {
		dir := t.TempDir()
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		h, err := hashInvocationContentFileContext(context.Background(), p)
		if err != nil {
			t.Fatal(err)
		}
		return capabilitydriver.InvocationExactBinding{
			RequirementID:     capabilitydriver.SpeakerEncoderSlot,
			ModelAssetID:      name,
			AbsolutePath:      p,
			BundleDir:         dir,
			DeclaredFiles:     []string{name},
			VerifiedContentID: "sha256:" + h,
			EntrySHA256:       h,
		}
	}
	okBinding := makeModelBinding("ok.onnx", "ok-model")
	crashBinding := makeModelBinding("crash.onnx", "crash-model")
	slowBinding := makeModelBinding("slow.onnx", "slow-model")

	mgr := &Manager{runtimeWorkRoot: t.TempDir()}
	host := NewSpeakerEmbeddingExecutionHost(mgr)
	host.SetWorkerClient(sherpaworker.NewClient(sherpaworker.ClientConfig{
		ExecutablePath:    exe,
		CommandArgsPrefix: []string{"-test.run=^TestEngineSherpaWorkerHelperProcess$", "--"},
		ExtraEnv: []string{
			"NIMI_ENGINE_SHERPA_HELPER=1",
			"NIMI_ENGINE_SHERPA_CRASH_MODEL=" + crashBinding.AbsolutePath,
			"NIMI_ENGINE_SHERPA_SLOW_MODEL=" + slowBinding.AbsolutePath,
		},
		StartupTimeout: 10 * time.Second,
	}))
	defer func() { _ = host.stop() }()

	wavBytes := makeCanonicalMono16kWAVForEngineTest(t, make([]float32, 16000))
	makePlan := func(binding capabilitydriver.InvocationExactBinding) *capabilitydriver.SpeakerEmbeddingInvocationPlan {
		return &capabilitydriver.SpeakerEmbeddingInvocationPlan{
			Request:          &runtimev1.AudioSpeakerEmbedScenarioSpec{MimeType: "audio/wav"},
			PackageRoot:      pkgDir,
			PackageVersion:   SherpaPackageSelectedSourceVersion,
			PackageDigest:    SherpaPackageCompositeDigest(identity),
			ArchiveSHA256:    identity.ArchiveSHA256,
			ORTArchiveSHA256: identity.ORTArchiveSHA256,
			PreprocessingID:  capabilitydriver.SherpaSpeakerEmbedPreprocessingID,
			MediaCodec:       capturedCodec,
			Binding:          binding,
			AudioBytes:       wavBytes,
			MIMEType:         "audio/wav",
			Dimension:        4,
		}
	}

	// 1. Initial call succeeds.
	res1, err := host.ExecuteSpeakerEmbedding(context.Background(), makePlan(okBinding), nil)
	if err != nil {
		t.Fatalf("call #1 failed: %v", err)
	}
	pid1 := res1.GetVector().GetValues()[0]

	// 2. Worker crash fails honestly for THIS call without permanently poisoning the host.
	if _, err := host.ExecuteSpeakerEmbedding(context.Background(), makePlan(crashBinding), nil); localexecution.FailureKindOf(err) != localexecution.FailureProcessCrash {
		t.Fatalf("crash call kind = %q (%v), want process_crash", localexecution.FailureKindOf(err), err)
	}

	// 3. Subsequent call self-heals by spawning a fresh worker (new PID) and succeeds.
	res2, err := host.ExecuteSpeakerEmbedding(context.Background(), makePlan(okBinding), nil)
	if err != nil {
		t.Fatalf("recovery after crash failed: %v", err)
	}
	pid2 := res2.GetVector().GetValues()[0]
	if pid2 == pid1 {
		t.Fatalf("expected respawned worker PID after crash, still got %v", pid2)
	}

	// 4. Context timeout hard-kills the stuck worker and reports cancel honestly.
	cancelCtx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if _, err := host.ExecuteSpeakerEmbedding(cancelCtx, makePlan(slowBinding), nil); localexecution.FailureKindOf(err) != localexecution.FailureCanceled {
		t.Fatalf("timeout call kind = %q (%v), want canceled", localexecution.FailureKindOf(err), err)
	}

	// 5. Subsequent call after timeout self-heals on a fresh worker (new PID) and succeeds.
	res3, err := host.ExecuteSpeakerEmbedding(context.Background(), makePlan(okBinding), nil)
	if err != nil {
		t.Fatalf("recovery after timeout failed: %v", err)
	}
	pid3 := res3.GetVector().GetValues()[0]
	if pid3 == pid2 {
		t.Fatalf("expected respawned worker PID after timeout, still got %v", pid3)
	}
}

func TestNativeDiarizedFasterWhisperSelfHealsAfterSherpaWorkerCrash(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	identity, err := SherpaPackageForPlatform(platform)
	if err != nil {
		t.Skipf("sherpa-onnx package unsupported on %s", platform)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	whisperServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"text":"hello world","language":"en"}`))
	}))
	defer whisperServer.Close()

	pkgDir := createSyntheticFastSherpaPackageDirForTest(t, identity)
	codecSource, _ := createDummyCapturedMediaCodecSource(t, t.TempDir())

	makeFileBinding := func(reqID, assetID, path string) capabilitydriver.InvocationExactBinding {
		h, err := hashInvocationContentFileContext(context.Background(), path)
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
	whisperFile := filepath.Join(t.TempDir(), "model.bin")
	vadFile := filepath.Join(t.TempDir(), "silero_vad.onnx")
	segFile := writeSyntheticPyannoteModelForEngineTest(t, t.TempDir(), "pyannote.onnx")
	okEncFile := filepath.Join(t.TempDir(), "enc-ok.onnx")
	crashEncFile := filepath.Join(t.TempDir(), "enc-crash.onnx")
	for _, f := range []string{whisperFile, vadFile, okEncFile, crashEncFile} {
		if err := os.WriteFile(f, []byte("stub-"+filepath.Base(f)), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	hash := strings.Repeat("a", 64)
	depSources := []capabilitydriver.InvocationExactDependencySource{
		{
			DependencyFamily:       "python.package-set",
			DependencyID:           "python-profile." + hash,
			ConsumerScope:          capabilitydriver.FasterWhisperCPUConsumerID,
			SelectedSourceRecordID: "whisper-cpu-rec",
			CanonicalRoot:          filepath.Dir(whisperFile),
			Version:                hash,
			Hashes:                 map[string]string{"profile_digest": hash, "driver_bundle_sha256": hash},
		},
		{
			DependencyFamily:       capabilitydriver.SherpaPackageDependencyFamily,
			DependencyID:           capabilitydriver.SherpaPackageDependencyID,
			ConsumerScope:          capabilitydriver.SherpaWhisperDiarizationConsumerID,
			SelectedSourceRecordID: "sherpa-rec",
			CanonicalRoot:          pkgDir,
			Version:                SherpaPackageSelectedSourceVersion,
			Hashes: map[string]string{
				"archive_sha256":     identity.ArchiveSHA256,
				"ort_archive_sha256": identity.ORTArchiveSHA256,
				"package_digest":     SherpaPackageCompositeDigest(identity),
			},
		},
		codecSource,
	}

	driver := capabilitydriver.FasterWhisperSherpaDriver{}
	wavBytes := makeCanonicalMono16kWAVForEngineTest(t, make([]float32, 4*16000))
	buildPlan := func(encPath string) *capabilitydriver.SpeechTranscribeInvocationPlan {
		bindings := []capabilitydriver.InvocationExactBinding{
			makeFileBinding(capabilitydriver.Qwen3ASRModelRequirementID, "whisper-model", whisperFile),
			makeFileBinding(capabilitydriver.FasterWhisperVADRequirementID, "vad-model", vadFile),
			makeFileBinding(capabilitydriver.SpeechSegmenterSlot, "pyannote-model", segFile),
			makeFileBinding(capabilitydriver.SpeechSpeakerEncoderSlot, "speaker-encoder", encPath),
		}
		plan, err := driver.PlanSpeechTranscribeInvocation(capabilitydriver.SpeechTranscribeInvocationInput{
			ExactBindings:     bindings,
			DependencySources: depSources,
			Request:           &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav", Diarization: proto.Bool(true)},
			AudioBytes:        wavBytes,
			MIMEType:          "audio/wav",
		})
		if err != nil {
			t.Fatalf("PlanSpeechTranscribeInvocation: %v", err)
		}
		return plan
	}

	host := NewSpeechExecutionHost(&stubSpeechMaterializer{endpoint: whisperServer.URL}, 8330, 30*time.Second)
	host.SetSherpaDiarization(t.TempDir(), sherpaworker.NewClient(sherpaworker.ClientConfig{
		ExecutablePath:    exe,
		CommandArgsPrefix: []string{"-test.run=^TestEngineSherpaWorkerHelperProcess$", "--"},
		ExtraEnv: []string{
			"NIMI_ENGINE_SHERPA_HELPER=1",
			"NIMI_ENGINE_SHERPA_CRASH_MODEL=" + crashEncFile,
		},
		StartupTimeout: 10 * time.Second,
	}))
	defer func() { _ = host.stopResidentProcesses() }()

	// 1. Crashing Stage 1 Sherpa worker fails honestly without poisoning SpeechExecutionHost.
	if _, err := host.ExecuteSpeechTranscription(context.Background(), buildPlan(crashEncFile), nil); localexecution.FailureKindOf(err) != localexecution.FailureProcessCrash {
		t.Fatalf("crash diarization kind = %q (%v), want process_crash", localexecution.FailureKindOf(err), err)
	}

	// 2. Subsequent call self-heals on a fresh Sherpa worker and produces full diarized transcript.
	res, err := host.ExecuteSpeechTranscription(context.Background(), buildPlan(okEncFile), nil)
	if err != nil {
		t.Fatalf("recovery diarization after crash failed: %v", err)
	}
	if res.Transcript.GetDiarization() == nil || len(res.Transcript.GetDiarization().GetIntervals()) != 2 {
		t.Fatalf("unexpected recovered diarization result: %+v", res.Transcript)
	}
}
