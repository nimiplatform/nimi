package ai

import (
	"context"
	"io"
	"log/slog"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestListScenarioProfiles(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	resp, err := svc.ListScenarioProfiles(context.Background(), &runtimev1.ListScenarioProfilesRequest{})
	if err != nil {
		t.Fatalf("list scenario profiles: %v", err)
	}
	if len(resp.GetProfiles()) != 25 {
		t.Fatalf("expected 25 scenario profiles, got %d", len(resp.GetProfiles()))
	}
	documentProfiles := make(map[runtimev1.ScenarioType]bool)
	var foundRerank bool
	var foundSoundEffect bool
	analysis := map[runtimev1.ScenarioType]bool{runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS: false, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP: false}
	var foundTextGenerate bool
	var foundImageGenerate bool
	var foundWorldGenerate bool
	var foundFaceSwap bool
	var foundMusicTranscription bool
	for _, profile := range resp.GetProfiles() {
		if _, ok := analysis[profile.GetScenarioType()]; ok {
			modes := profile.GetSupportedExecutionModes()
			if len(modes) != 1 || modes[0] != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				t.Fatalf("%s must expose an async Job: %v", profile.GetScenarioType(), modes)
			}
			analysis[profile.GetScenarioType()] = true
		}
		switch profile.GetScenarioType() {
		case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT, runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR:
			documentProfiles[profile.GetScenarioType()] = true
			if modes := profile.GetSupportedExecutionModes(); len(modes) != 1 || modes[0] != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				t.Fatalf("document page analysis modes: %v", modes)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK:
			foundRerank = true
			if modes := profile.GetSupportedExecutionModes(); len(modes) != 1 || modes[0] != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC {
				t.Fatalf("rerank modes: %v", modes)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
			if modes := profile.GetSupportedExecutionModes(); len(modes) != 1 || modes[0] != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				t.Fatalf("super-resolution must be async-job-only: %v", modes)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
			foundSoundEffect = true
			if modes := profile.GetSupportedExecutionModes(); len(modes) != 1 || modes[0] != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				t.Fatalf("sound effect modes: %v", modes)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE:
			if modes := profile.GetSupportedExecutionModes(); len(modes) != 1 || modes[0] != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC {
				t.Fatalf("text decisions must be sync-only: %v", modes)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE:
			foundMusicTranscription = true
			if modes := profile.GetSupportedExecutionModes(); len(modes) != 1 || modes[0] != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				t.Fatalf("music transcription modes: %v", modes)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP:
			foundFaceSwap = true
			if modes := profile.GetSupportedExecutionModes(); len(modes) != 1 || modes[0] != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				t.Fatalf("face replacement must be async-job-only: %v", modes)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE:
			foundTextGenerate = true
			if got := profile.GetSupportedExecutionModes(); len(got) != 2 ||
				got[0] != runtimev1.ExecutionMode_EXECUTION_MODE_SYNC ||
				got[1] != runtimev1.ExecutionMode_EXECUTION_MODE_STREAM {
				t.Fatalf("text generate profile should expose exactly sync+stream, got=%v", got)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
			foundImageGenerate = true
			if got := profile.GetSupportedExecutionModes(); len(got) != 1 || got[0] != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				t.Fatalf("image generate profile should expose async-job-only, got=%v", got)
			}
		case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
			foundWorldGenerate = true
			if got := profile.GetSupportedExecutionModes(); len(got) != 1 || got[0] != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
				t.Fatalf("world generate profile should expose async-job-only, got=%v", got)
			}
		}
	}
	if len(documentProfiles) != 2 {
		t.Fatal("missing document layout or OCR profile")
	}
	if !foundRerank {
		t.Fatal("missing document reranking profile")
	}
	if !foundSoundEffect {
		t.Fatal("missing sound effect profile")
	}

	for kind, found := range analysis {
		if !found {
			t.Fatalf("image analysis profile %s not found", kind)
		}
	}
	if !foundTextGenerate {
		t.Fatalf("text generate profile not found")
	}
	if !foundMusicTranscription {
		t.Fatal("music transcription profile not found")
	}
	if !foundFaceSwap {
		t.Fatal("image face replacement profile not found")
	}
	if !foundImageGenerate {
		t.Fatalf("image generate profile not found")
	}
	if !foundWorldGenerate {
		t.Fatalf("world generate profile not found")
	}
}
