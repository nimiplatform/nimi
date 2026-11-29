package engine

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/musicscore"
)

func createDummyCapturedMediaCodecSource(t *testing.T, root string) (capabilitydriver.InvocationExactDependencySource, string) {
	t.Helper()
	codecRoot := filepath.Join(root, "media-codec")
	binDir := filepath.Join(codecRoot, "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	ffmpegPath := filepath.Join(binDir, "ffmpeg"+suffix)
	ffprobePath := filepath.Join(binDir, "ffprobe"+suffix)
	if err := os.WriteFile(ffmpegPath, []byte("mock-ffmpeg-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ffprobePath, []byte("mock-ffprobe-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	ffmpegSum, err := sha256File(ffmpegPath)
	if err != nil {
		t.Fatal(err)
	}
	ffprobeSum, err := sha256File(ffprobePath)
	if err != nil {
		t.Fatal(err)
	}
	return capabilitydriver.InvocationExactDependencySource{
		DependencyFamily:       capabilitydriver.MediaCodecDependencyFamily,
		DependencyID:           capabilitydriver.MediaCodecDependencyID,
		ConsumerScope:          capabilitydriver.MediaCodecConsumerScope,
		CanonicalRoot:          codecRoot,
		SelectedSourceRecordID: "codec-test-source",
		Version:                "9.0.2-test",
		VerifiedArtifacts:      []string{ffmpegPath, ffprobePath},
		Hashes: map[string]string{
			"bin/ffmpeg" + suffix:  ffmpegSum,
			"bin/ffprobe" + suffix: ffprobeSum,
		},
	}, ffmpegPath
}

func realCapturedMediaCodecSource(t *testing.T, ffmpegPath, ffprobePath string) capabilitydriver.InvocationExactDependencySource {
	t.Helper()
	ffmpegSum, err := sha256File(ffmpegPath)
	if err != nil {
		t.Fatal(err)
	}
	ffprobeSum, err := sha256File(ffprobePath)
	if err != nil {
		t.Fatal(err)
	}
	codecRoot := filepath.Dir(filepath.Dir(ffmpegPath))
	ffmpegRel, err := filepath.Rel(codecRoot, ffmpegPath)
	if err != nil {
		t.Fatal(err)
	}
	ffprobeRel, err := filepath.Rel(codecRoot, ffprobePath)
	if err != nil {
		t.Fatal(err)
	}
	return capabilitydriver.InvocationExactDependencySource{
		DependencyFamily:       capabilitydriver.MediaCodecDependencyFamily,
		DependencyID:           capabilitydriver.MediaCodecDependencyID,
		ConsumerScope:          capabilitydriver.MediaCodecConsumerScope,
		CanonicalRoot:          codecRoot,
		SelectedSourceRecordID: "codec-live-source",
		Version:                "9.0.2-gyan",
		VerifiedArtifacts:      []string{ffmpegPath, ffprobePath},
		Hashes: map[string]string{
			filepath.ToSlash(ffmpegRel):  ffmpegSum,
			filepath.ToSlash(ffprobeRel): ffprobeSum,
		},
	}
}

func TestBasicPitchExecutionChecksNativeORTPackageBeforeSource(t *testing.T) {
	platform := currentGOOS() + "/" + currentGOARCH()
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Skipf("Basic Pitch is not admitted on %s", platform)
	}
	wheelPath := testUpstreamWinORTWheel
	if platform == "darwin/arm64" {
		wheelPath = testUpstreamDarwinORTWheel
	}
	if _, err := os.Stat(wheelPath); err != nil {
		t.Skipf("upstream ORT wheel unavailable at %s: %v", wheelPath, err)
	}

	root := t.TempDir()
	ortRoot := filepath.Join(root, "onnxruntime", ONNXRuntimePackageVersion)
	if err := os.MkdirAll(ortRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := extractONNXRuntimeWheelFiles(wheelPath, ortRoot, identity); err != nil {
		t.Fatal(err)
	}

	modelBundle := filepath.Join(root, "model-bundle")
	modelRel := "basic_pitch/saved_models/icassp_2022/nmp.onnx"
	modelAbs := filepath.Join(modelBundle, filepath.FromSlash(modelRel))
	if err := os.MkdirAll(filepath.Dir(modelAbs), 0o755); err != nil {
		t.Fatal(err)
	}
	modelBytes := []byte("mock-onnx-payload")
	if err := os.WriteFile(modelAbs, modelBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	modelSum := sha256.Sum256(modelBytes)
	modelHex := hex.EncodeToString(modelSum[:])

	codecSource, capturedFFmpegPath := createDummyCapturedMediaCodecSource(t, root)
	plan, err := (capabilitydriver.BasicPitchDriver{}).PlanMusicTranscriptionInvocation(capabilitydriver.MusicTranscriptionInvocationInput{
		RecipeID: capabilitydriver.BasicPitchRecipeID,
		ExactBindings: []capabilitydriver.InvocationExactBinding{{
			RequirementID: capabilitydriver.BasicPitchRequirementID, VerifiedContentID: "sha256:" + modelHex, EntrySHA256: modelHex,
			BundleDir: modelBundle, AbsolutePath: modelAbs, DeclaredFiles: []string{modelRel},
		}},
		DependencySources: []capabilitydriver.InvocationExactDependencySource{
			{
				DependencyFamily: capabilitydriver.BasicPitchONNXRuntimeDependencyFamily,
				DependencyID:     capabilitydriver.BasicPitchONNXRuntimeDependencyID,
				ConsumerScope:    capabilitydriver.BasicPitchONNXRuntimeConsumerID,
				CanonicalRoot:    ortRoot, SelectedSourceRecordID: "ort-source", Version: ONNXRuntimeSelectedSourceVersion,
				Hashes: map[string]string{
					"archive_sha256": identity.ArchiveSHA256,
					"library_sha256": identity.ExpectedFileSHA256[identity.LibraryName],
				},
			},
			codecSource,
		},
		Request: &runtimev1.MusicTranscribeScenarioSpec{
			SourceAudio:      &runtimev1.MusicAudioInput{ArtifactId: "owned-source"},
			RequestedParts:   []runtimev1.MusicTranscriptionPart{runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS},
			RequestedFormats: []runtimev1.MusicTranscriptionFormat{runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI},
		},
		SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 22050, Channels: 1, FrameCount: 22050},
		SourcePath: filepath.Join(root, "source.wav"),
		StagingDir: root,
	})
	if err != nil {
		t.Fatal(err)
	}

	host := NewMusicExecutionHost(nil)
	defer func() { _ = host.Stop() }()

	// Missing source must be reached only after verified ORT and captured media-codec pass.
	if _, err := host.runNativeBasicPitchProcess(context.Background(), plan); err == nil || !strings.Contains(err.Error(), "canonical source differs") {
		t.Fatalf("verified ORT package + captured media codec were not accepted before source validation: %v", err)
	}

	// Tampering with the captured ffmpeg binary on disk must fail closed with FailureContentMismatch BEFORE source inspection.
	if err := os.WriteFile(capturedFFmpegPath, []byte("tampered-ffmpeg-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := host.runNativeBasicPitchProcess(context.Background(), plan); localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch || !strings.Contains(err.Error(), "content mismatch") {
		t.Fatalf("tampered captured ffmpeg was not rejected with content mismatch: kind=%q err=%v", localexecution.FailureKindOf(err), err)
	}

	// Tampering with the ORT package must fail closed BEFORE source inspection.
	if err := os.WriteFile(filepath.Join(ortRoot, "LICENSE"), []byte("tampered"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := host.runNativeBasicPitchProcess(context.Background(), plan); err == nil || !strings.Contains(err.Error(), "verify captured ONNX Runtime package") {
		t.Fatalf("tampered ORT package was accepted: %v", err)
	}
}

func TestLiveMusicExecutionHostBasicPitchEndToEndReuseAndCancel(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("Windows amd64 live MusicExecutionHost ORT test")
	}
	for _, p := range []string{goldenBasicPitchJSONPath, testUpstreamWinORTWheel, testManagedFFmpegPath, testManagedFFprobePath} {
		if _, err := os.Stat(p); err != nil {
			t.Skipf("prerequisite missing (%s): %v", p, err)
		}
	}

	var bpGolden struct {
		ModelPath string                 `json:"model_path"`
		ModelSHA  string                 `json:"model_sha256"`
		SliceWAV  string                 `json:"slice_wav"`
		SliceMeta struct {
			SampleRateHz uint32 `json:"sample_rate_hz"`
			Channels     uint32 `json:"channels"`
			StartFrame   uint64 `json:"start_frame"`
			EndFrame     uint64 `json:"end_frame"`
			TotalFrames  uint64 `json:"total_frames"`
		} `json:"slice_meta"`
		NotesA []basicPitchNativeNote `json:"notes_a"`
	}
	rawGolden, err := os.ReadFile(goldenBasicPitchJSONPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(rawGolden, &bpGolden); err != nil {
		t.Fatal(err)
	}

	identity, err := ONNXRuntimePackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	ortRoot := filepath.Join(root, "onnxruntime", ONNXRuntimePackageVersion)
	if err := os.MkdirAll(ortRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := extractONNXRuntimeWheelFiles(testUpstreamWinORTWheel, ortRoot, identity); err != nil {
		t.Fatal(err)
	}

	// Place model inside a Chinese/non-ASCII bundle root to test full MusicExecutionHost non-ASCII path handling.
	modelBundle := filepath.Join(root, "中文模型包")
	modelRel := "basic_pitch/saved_models/icassp_2022/nmp.onnx"
	modelAbs := filepath.Join(modelBundle, filepath.FromSlash(modelRel))
	if err := os.MkdirAll(filepath.Dir(modelAbs), 0o755); err != nil {
		t.Fatal(err)
	}
	modelData, err := os.ReadFile(bpGolden.ModelPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(modelAbs, modelData, 0o644); err != nil {
		t.Fatal(err)
	}
	modelDigest, err := sha256File(modelAbs)
	if err != nil {
		t.Fatal(err)
	}

	liveCodecSource := realCapturedMediaCodecSource(t, testManagedFFmpegPath, testManagedFFprobePath)
	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	host := NewMusicExecutionHost(nil)
	host.ortExecutablePath = testExe
	host.ortExtraArgs = []string{"-test.run=^TestEngineORTWorkerSubprocessHelper$", "--"}
	host.ortExtraEnv = []string{"NIMI_ENGINE_TEST_ORT_WORKER_HELPER=1"}
	defer func() { _ = host.Stop() }()

	buildPlan := func(stageName string) *capabilitydriver.MusicInvocationPlan {
		t.Helper()
		stagingDir := filepath.Join(root, stageName)
		if err := os.MkdirAll(stagingDir, 0o755); err != nil {
			t.Fatal(err)
		}
		sourcePath := filepath.Join(stagingDir, "source.wav")
		wavBytes, err := os.ReadFile(bpGolden.SliceWAV)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(sourcePath, wavBytes, 0o600); err != nil {
			t.Fatal(err)
		}
		plan, err := (capabilitydriver.BasicPitchDriver{}).PlanMusicTranscriptionInvocation(capabilitydriver.MusicTranscriptionInvocationInput{
			LoadoutID: "basic-pitch-live",
			RecipeID:  capabilitydriver.BasicPitchRecipeID,
			ExactBindings: []capabilitydriver.InvocationExactBinding{{
				ModelAssetID:      "asset-basic-pitch-live",
				RequirementID:     capabilitydriver.BasicPitchRequirementID,
				VerifiedContentID: "sha256:" + modelDigest,
				EntrySHA256:       modelDigest,
				BundleDir:         modelBundle,
				AbsolutePath:      modelAbs,
				DeclaredFiles:     []string{modelRel},
			}},
			DependencySources: []capabilitydriver.InvocationExactDependencySource{
				{
					DependencyFamily:       capabilitydriver.BasicPitchONNXRuntimeDependencyFamily,
					DependencyID:           capabilitydriver.BasicPitchONNXRuntimeDependencyID,
					ConsumerScope:          capabilitydriver.BasicPitchONNXRuntimeConsumerID,
					CanonicalRoot:          ortRoot,
					SelectedSourceRecordID: "ort-live-source",
					Version:                ONNXRuntimeSelectedSourceVersion,
					Hashes: map[string]string{
						"archive_sha256": identity.ArchiveSHA256,
						"library_sha256": identity.ExpectedFileSHA256[identity.LibraryName],
					},
				},
				liveCodecSource,
			},
			Request: &runtimev1.MusicTranscribeScenarioSpec{
				SourceAudio: &runtimev1.MusicAudioInput{
					ArtifactId: "golden-music-mix",
					Range: &runtimev1.AudioFrameRange{
						StartFrame: bpGolden.SliceMeta.StartFrame,
						EndFrame:   bpGolden.SliceMeta.EndFrame,
					},
				},
				RequestedParts: []runtimev1.MusicTranscriptionPart{
					runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS,
				},
				RequestedFormats: []runtimev1.MusicTranscriptionFormat{
					runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI,
					runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE,
				},
			},
			SourceInfo: &runtimev1.LocalAppAudioInfo{
				SampleRateHz: bpGolden.SliceMeta.SampleRateHz,
				Channels:     bpGolden.SliceMeta.Channels,
				FrameCount:   bpGolden.SliceMeta.TotalFrames,
			},
			SourcePath: sourcePath,
			StagingDir: stagingDir,
		})
		if err != nil {
			t.Fatalf("PlanMusicTranscriptionInvocation: %v", err)
		}
		return plan
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	// Run 1: produces normalized MIDI + timeline with exact 33 notes & range offset.
	res1, err := host.ExecuteMusic(ctx, buildPlan("stage-1"), nil)
	if err != nil {
		t.Fatalf("ExecuteMusic run 1: %v", err)
	}
	if res1.Transcription == nil || len(res1.Transcription.Scores) != 1 || len(res1.Transcription.TimelineJSON) == 0 {
		t.Fatalf("incomplete transcription output: %+v", res1.Transcription)
	}
	timeline, err := musicscore.ParseTimeline(res1.Transcription.TimelineJSON)
	if err != nil {
		t.Fatalf("ParseTimeline: %v", err)
	}
	midiNotes, err := musicscore.ParseNoteMIDI(res1.Transcription.Scores[0].Bytes)
	if err != nil {
		t.Fatalf("ParseNoteMIDI: %v", err)
	}
	if len(timeline.Events) != len(bpGolden.NotesA) || len(midiNotes) != len(bpGolden.NotesA) {
		t.Fatalf("note count mismatch: timeline=%d midi=%d want=%d", len(timeline.Events), len(midiNotes), len(bpGolden.NotesA))
	}
	// Verify range offset applied to timeline frames.
	if timeline.InputRange.StartFrame != bpGolden.SliceMeta.StartFrame || timeline.InputRange.EndFrame != bpGolden.SliceMeta.EndFrame {
		t.Fatalf("timeline input range mismatch: %+v", timeline.InputRange)
	}
	firstWantFrame := bpGolden.SliceMeta.StartFrame + uint64(math.Round(bpGolden.NotesA[0].Start*float64(bpGolden.SliceMeta.SampleRateHz)))
	if timeline.Events[0].StartFrame != firstWantFrame {
		t.Fatalf("first event frame=%d want=%d", timeline.Events[0].StartFrame, firstWantFrame)
	}

	// Run 2: reuses the same resident ORT worker and produces identical MIDI + timeline bytes.
	res2, err := host.ExecuteMusic(ctx, buildPlan("stage-2"), nil)
	if err != nil {
		t.Fatalf("ExecuteMusic run 2 (resident reuse): %v", err)
	}
	if string(res2.Transcription.TimelineJSON) != string(res1.Transcription.TimelineJSON) {
		t.Fatal("resident worker reuse produced different timeline")
	}

	// Run 3: pre-canceled context returns FailureCanceled without poisoning subsequent runs.
	canceledCtx, cancelNow := context.WithCancel(ctx)
	cancelNow()
	_, err = host.ExecuteMusic(canceledCtx, buildPlan("stage-3"), nil)
	var execErr *localexecution.ExecutionError
	if !errors.As(err, &execErr) || execErr.Kind != localexecution.FailureCanceled {
		t.Fatalf("expected FailureCanceled, got %v", err)
	}

	// Run 4: lease released cleanly and succeeds after cancellation.
	if _, err := host.ExecuteMusic(ctx, buildPlan("stage-4"), nil); err != nil {
		t.Fatalf("ExecuteMusic after cancel failed: %v", err)
	}

	// Verify ModelAssetHostRetirer ignores unrelated assets and retires the
	// matching resident ORT worker cleanly.
	if retired, err := host.RetireModelAsset("unrelated-asset"); err != nil || !retired {
		t.Fatalf("RetireModelAsset(unrelated) = (%v, %v), want (true, nil)", retired, err)
	}
	if !host.residentModelAssets.uses("asset-basic-pitch-live") {
		t.Fatal("unrelated RetireModelAsset cleared Basic Pitch residency")
	}
	if retired, err := host.RetireModelAsset("asset-basic-pitch-live"); err != nil || !retired {
		t.Fatalf("RetireModelAsset(asset-basic-pitch-live) = (%v, %v), want (true, nil)", retired, err)
	}
	if host.residentModelAssets.uses("asset-basic-pitch-live") {
		t.Fatal("RetireModelAsset did not clear Basic Pitch residency")
	}

	// Run 5: re-spawns cleanly after retirement, then idle release tears it down.
	if _, err := host.ExecuteMusic(ctx, buildPlan("stage-5"), nil); err != nil {
		t.Fatalf("ExecuteMusic after retirement failed: %v", err)
	}
	if retired, err := host.releaseResident("", time.Now().Add(time.Second)); err != nil || !retired {
		t.Fatalf("idle releaseResident = (%v, %v), want (true, nil)", retired, err)
	}
	if host.residentModelAssets.uses("asset-basic-pitch-live") {
		t.Fatal("idle releaseResident did not release Basic Pitch worker")
	}
}

func TestBasicPitchStallSubprocessHelper(t *testing.T) {
	if os.Getenv("NIMI_ENGINE_TEST_STALL_HELPER") != "1" {
		return
	}
	time.Sleep(30 * time.Second)
	os.Exit(0)
}

func TestWaitORTProcessTreeExitBoundedRespectsContextDeadline(t *testing.T) {
	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(testExe, "-test.run=^TestBasicPitchStallSubprocessHelper$")
	cmd.Env = append(os.Environ(), "NIMI_ENGINE_TEST_STALL_HELPER=1")
	setSupervisorProcessGroup(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	lifecycle, err := bindSupervisorProcessLifecycle(cmd)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		t.Fatal(err)
	}
	defer func() {
		_ = signalSupervisorProcessLifecycle(lifecycle, syscall.SIGKILL)
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = releaseSupervisorProcessLifecycle(lifecycle)
	}()

	// Pre-expired context must return promptly with deadline error rather than looping forever.
	expiredCtx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	start := time.Now()
	err = waitORTProcessTreeExitBounded(expiredCtx, lifecycle)
	elapsed := time.Since(start)
	if elapsed > 2*time.Second {
		t.Fatalf("waitORTProcessTreeExitBounded took %s on expired context", elapsed)
	}
	// If the OS had already reaped the process immediately after SIGKILL, accept nil;
	// otherwise we must see the bounded deadline timeout error.
	if err != nil && !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("unexpected waitORTProcessTreeExitBounded error: %v", err)
	}
}

func TestMusicExecutionHostORTFailedStopPoisonsHostAndRejectsSubsequentRuns(t *testing.T) {
	platform := currentGOOS() + "/" + currentGOARCH()
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Skipf("Basic Pitch is not admitted on %s", platform)
	}
	wheelPath := testUpstreamWinORTWheel
	if platform == "darwin/arm64" {
		wheelPath = testUpstreamDarwinORTWheel
	}
	if _, err := os.Stat(wheelPath); err != nil {
		t.Skipf("upstream ORT wheel unavailable at %s: %v", wheelPath, err)
	}

	root := t.TempDir()
	ortRoot := filepath.Join(root, "onnxruntime", ONNXRuntimePackageVersion)
	if err := os.MkdirAll(ortRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := extractONNXRuntimeWheelFiles(wheelPath, ortRoot, identity); err != nil {
		t.Fatal(err)
	}

	modelBundle := filepath.Join(root, "model-bundle")
	modelRel := "basic_pitch/saved_models/icassp_2022/nmp.onnx"
	modelAbs := filepath.Join(modelBundle, filepath.FromSlash(modelRel))
	if err := os.MkdirAll(filepath.Dir(modelAbs), 0o755); err != nil {
		t.Fatal(err)
	}
	modelBytes := []byte("mock-onnx-payload")
	if err := os.WriteFile(modelAbs, modelBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	modelSum := sha256.Sum256(modelBytes)
	modelHex := hex.EncodeToString(modelSum[:])

	writeCanonical22050WAV := func(path string) {
		t.Helper()
		const sampleRate = 22050
		const numFrames = 22050
		dataBytes := numFrames * 4
		buf := make([]byte, 56+dataBytes)
		copy(buf[0:4], "RIFF")
		binary.LittleEndian.PutUint32(buf[4:8], uint32(48+dataBytes))
		copy(buf[8:12], "WAVE")
		copy(buf[12:16], "fmt ")
		binary.LittleEndian.PutUint32(buf[16:20], 16)
		binary.LittleEndian.PutUint16(buf[20:22], 3) // IEEE float32 (canonical WAV)
		binary.LittleEndian.PutUint16(buf[22:24], 1) // mono
		binary.LittleEndian.PutUint32(buf[24:28], sampleRate)
		binary.LittleEndian.PutUint32(buf[28:32], sampleRate*4)
		binary.LittleEndian.PutUint16(buf[32:34], 4)
		binary.LittleEndian.PutUint16(buf[34:36], 32)
		copy(buf[36:40], "fact")
		binary.LittleEndian.PutUint32(buf[40:44], 4)
		binary.LittleEndian.PutUint32(buf[44:48], numFrames)
		copy(buf[48:52], "data")
		binary.LittleEndian.PutUint32(buf[52:56], uint32(dataBytes))
		if err := os.WriteFile(path, buf, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	poisonCodecSource, _ := createDummyCapturedMediaCodecSource(t, root)
	buildPlan := func(stageName string) *capabilitydriver.MusicInvocationPlan {
		t.Helper()
		stagingDir := filepath.Join(root, stageName)
		if err := os.MkdirAll(stagingDir, 0o755); err != nil {
			t.Fatal(err)
		}
		sourcePath := filepath.Join(stagingDir, "source.wav")
		writeCanonical22050WAV(sourcePath)
		plan, err := (capabilitydriver.BasicPitchDriver{}).PlanMusicTranscriptionInvocation(capabilitydriver.MusicTranscriptionInvocationInput{
			LoadoutID: "basic-pitch-poison-test",
			RecipeID:  capabilitydriver.BasicPitchRecipeID,
			ExactBindings: []capabilitydriver.InvocationExactBinding{{
				ModelAssetID:      "asset-poison-test",
				RequirementID:     capabilitydriver.BasicPitchRequirementID,
				VerifiedContentID: "sha256:" + modelHex,
				EntrySHA256:       modelHex,
				BundleDir:         modelBundle,
				AbsolutePath:      modelAbs,
				DeclaredFiles:     []string{modelRel},
			}},
			DependencySources: []capabilitydriver.InvocationExactDependencySource{
				{
					DependencyFamily:       capabilitydriver.BasicPitchONNXRuntimeDependencyFamily,
					DependencyID:           capabilitydriver.BasicPitchONNXRuntimeDependencyID,
					ConsumerScope:          capabilitydriver.BasicPitchONNXRuntimeConsumerID,
					CanonicalRoot:          ortRoot,
					SelectedSourceRecordID: "ort-poison-source",
					Version:                ONNXRuntimeSelectedSourceVersion,
					Hashes: map[string]string{
						"archive_sha256": identity.ArchiveSHA256,
						"library_sha256": identity.ExpectedFileSHA256[identity.LibraryName],
					},
				},
				poisonCodecSource,
			},
			Request: &runtimev1.MusicTranscribeScenarioSpec{
				SourceAudio:      &runtimev1.MusicAudioInput{ArtifactId: "owned-source"},
				RequestedParts:   []runtimev1.MusicTranscriptionPart{runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS},
				RequestedFormats: []runtimev1.MusicTranscriptionFormat{runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI},
			},
			SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 22050, Channels: 1, FrameCount: 22050},
			SourcePath: sourcePath,
			StagingDir: stagingDir,
		})
		if err != nil {
			t.Fatalf("PlanMusicTranscriptionInvocation: %v", err)
		}
		return plan
	}

	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	host := NewMusicExecutionHost(nil)
	host.ortExecutablePath = testExe
	host.ortExtraArgs = []string{"-test.run=^TestBasicPitchStallSubprocessHelper$", "--"}
	host.ortExtraEnv = []string{"NIMI_ENGINE_TEST_STALL_HELPER=1"}
	host.ortWaitTree = func(_ context.Context, lifecycle *supervisorProcessLifecycle) error {
		_ = releaseSupervisorProcessLifecycle(lifecycle)
		return errors.New("simulated unconfirmed process tree exit")
	}

	// Cancel during startup Probe while waitTree reports unconfirmed exit.
	cancelCtx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	_, err = host.ExecuteMusic(cancelCtx, buildPlan("poison-1"), nil)
	var execErr *localexecution.ExecutionError
	if !errors.As(err, &execErr) {
		t.Fatalf("expected ExecutionError, got %T: %v", err, err)
	}
	if execErr.Kind != localexecution.FailureProcessCrash {
		t.Fatalf("unconfirmed cancel exit must classify as FailureProcessCrash, got %v (%v)", execErr.Kind, err)
	}
	if execErr.ProcessExitConfirmed {
		t.Fatal("unconfirmed cancel exit must NOT report ProcessExitConfirmed=true")
	}

	// Subsequent job must fail closed immediately due to host-level poisoning
	// without spawning a fresh worker.
	_, err2 := host.ExecuteMusic(context.Background(), buildPlan("poison-2"), nil)
	var execErr2 *localexecution.ExecutionError
	if !errors.As(err2, &execErr2) || execErr2.Kind != localexecution.FailureProcessCrash || execErr2.ProcessExitConfirmed || !strings.Contains(err2.Error(), "poisoned") {
		t.Fatalf("expected poisoned host FailureProcessCrash on subsequent run, got %v", err2)
	}

	// Stop must preserve/return the unconfirmed termination error.
	if stopErr := host.Stop(); stopErr == nil {
		t.Fatal("expected Stop() to surface poisoned host error")
	}
}
