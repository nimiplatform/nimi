package engine

import (
	"context"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

func TestValidatePythonBasicPitchPlanPlatformAndFields(t *testing.T) {
	if err := validatePythonBasicPitchPlanForPlatform(nil, "darwin/arm64"); err == nil {
		t.Fatal("nil plan accepted")
	}
	if err := validatePythonBasicPitchPlanForPlatform(&capabilitydriver.MusicInvocationPlan{}, "darwin/arm64"); err == nil {
		t.Fatal("non-Python plan accepted")
	}

	root := t.TempDir()
	profileRoot := filepath.Join(root, "profile")
	modelRel := "basic_pitch/saved_models/icassp_2022/nmp.onnx"
	modelAbs := filepath.Join(root, filepath.FromSlash(modelRel))
	input := capabilitydriver.MusicTranscriptionInvocationInput{
		LoadoutID: "bp-mac-py",
		RecipeID:  capabilitydriver.BasicPitchPythonRecipeID,
		ExactBindings: []capabilitydriver.InvocationExactBinding{{
			RequirementID:     capabilitydriver.BasicPitchRequirementID,
			VerifiedContentID: "sha256:" + strings.Repeat("a", 64),
			EntrySHA256:       strings.Repeat("a", 64),
			BundleDir:         root,
			AbsolutePath:      modelAbs,
			DeclaredFiles:     []string{modelRel},
		}},
		DependencySources: []capabilitydriver.InvocationExactDependencySource{{
			DependencyFamily:       "python.package-set",
			ConsumerScope:          BasicPitchConsumerID,
			CanonicalRoot:          profileRoot,
			SelectedSourceRecordID: "mac-profile-record",
			Version:                "prof-digest-1",
			Hashes: map[string]string{
				"profile_digest":       "prof-digest-1",
				"driver_bundle_sha256": strings.Repeat("b", 64),
			},
		}},
		Request: &runtimev1.MusicTranscribeScenarioSpec{
			SourceAudio:      &runtimev1.MusicAudioInput{ArtifactId: "source"},
			RequestedParts:   []runtimev1.MusicTranscriptionPart{runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS},
			RequestedFormats: []runtimev1.MusicTranscriptionFormat{runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI},
		},
		SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 22050, Channels: 1, FrameCount: 22050},
		StagingDir: root,
		SourcePath: filepath.Join(root, "source.wav"),
	}

	if runtime.GOOS == "darwin" && runtime.GOARCH == "arm64" {
		plan, err := (capabilitydriver.BasicPitchPythonDriver{}).PlanMusicTranscriptionInvocation(input)
		if err != nil {
			t.Fatalf("PlanMusicTranscriptionInvocation: %v", err)
		}
		if err := validatePythonBasicPitchPlanForPlatform(plan, "darwin/arm64"); err != nil {
			t.Fatalf("valid darwin/arm64 Python Basic Pitch plan rejected: %v", err)
		}
		if err := validatePythonBasicPitchPlanForPlatform(plan, "windows/amd64"); err == nil || !strings.Contains(err.Error(), "retired") {
			t.Fatalf("windows/amd64 Python Basic Pitch plan not rejected as retired: %v", err)
		}
		// Running against a missing profile manifest must fail closed before process launch.
		if _, err := runPythonBasicPitchProcess(context.Background(), plan); err == nil {
			t.Fatal("missing Python profile manifest accepted")
		}
	} else {
		// On Windows, BasicPitchPythonDriver refuses invocation planning outright.
		if _, err := (capabilitydriver.BasicPitchPythonDriver{}).PlanMusicTranscriptionInvocation(input); err == nil {
			t.Fatal("Windows erroneously planned Python Basic Pitch invocation")
		}
	}
}
