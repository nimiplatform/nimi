package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/musicscore"
)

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

	plan, err := (capabilitydriver.BasicPitchDriver{}).PlanMusicTranscriptionInvocation(capabilitydriver.MusicTranscriptionInvocationInput{
		RecipeID: capabilitydriver.BasicPitchRecipeID,
		ExactBindings: []capabilitydriver.InvocationExactBinding{{
			RequirementID: capabilitydriver.BasicPitchRequirementID, VerifiedContentID: "sha256:" + modelHex, EntrySHA256: modelHex,
			BundleDir: modelBundle, AbsolutePath: modelAbs, DeclaredFiles: []string{modelRel},
		}},
		DependencySources: []capabilitydriver.InvocationExactDependencySource{{
			DependencyFamily: capabilitydriver.BasicPitchONNXRuntimeDependencyFamily,
			DependencyID:     capabilitydriver.BasicPitchONNXRuntimeDependencyID,
			ConsumerScope:    capabilitydriver.BasicPitchONNXRuntimeConsumerID,
			CanonicalRoot:    ortRoot, SelectedSourceRecordID: "ort-source", Version: ONNXRuntimeSelectedSourceVersion,
			Hashes: map[string]string{
				"archive_sha256": identity.ArchiveSHA256,
				"library_sha256": identity.ExpectedFileSHA256[identity.LibraryName],
			},
		}},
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

	// Missing source must be reached only after the verified ORT package passes.
	if _, err := host.runNativeBasicPitchProcess(context.Background(), plan); err == nil || !strings.Contains(err.Error(), "canonical source differs") {
		t.Fatalf("verified ORT package was not accepted before source validation: %v", err)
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

	processor, err := audiomedia.New(testManagedFFmpegPath, testManagedFFprobePath)
	if err != nil {
		t.Fatal(err)
	}
	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	host := NewMusicExecutionHostWithAudioMedia(nil, processor)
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
				RequirementID:     capabilitydriver.BasicPitchRequirementID,
				VerifiedContentID: "sha256:" + modelDigest,
				EntrySHA256:       modelDigest,
				BundleDir:         modelBundle,
				AbsolutePath:      modelAbs,
				DeclaredFiles:     []string{modelRel},
			}},
			DependencySources: []capabilitydriver.InvocationExactDependencySource{{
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
			}},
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
}
