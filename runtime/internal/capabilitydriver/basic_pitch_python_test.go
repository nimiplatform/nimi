package capabilitydriver

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestBasicPitchPythonDriverScopesToMacOSArm64Only(t *testing.T) {
	d := BasicPitchPythonDriver{}
	reqs, reason := d.ProjectRecipeForHost(BasicPitchPythonRecipeID, nil, nil, "darwin/arm64")
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 1 || reqs[0].GetRequirementId() != BasicPitchRequirementID {
		t.Fatalf("darwin/arm64 ProjectRecipeForHost = %v %v", reqs, reason)
	}
	for _, platform := range []string{"windows/amd64", "darwin/amd64", "windows/arm64", "linux/amd64", "linux/arm64"} {
		if _, reason := d.ProjectRecipeForHost(BasicPitchPythonRecipeID, nil, nil, platform); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
			t.Fatalf("platform %s unexpectedly admitted by macOS Python Basic Pitch driver: %v", platform, reason)
		}
	}
	if _, reason := d.ProjectRecipeForHost(BasicPitchRecipeID, nil, nil, "darwin/arm64"); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID {
		t.Fatalf("native ORT recipe unexpectedly admitted by Python Basic Pitch driver: %v", reason)
	}
	resolved, resolveReason := NewProductionRegistry().Resolve(MusicTranscribeCapabilityContract, Identity{
		ImplementationID: BasicPitchPythonImplementationID,
		DriverID:         BasicPitchPythonDriverID,
		DriverDialect:    BasicPitchPythonDriverDialect,
	})
	if resolveReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("BasicPitchPythonDriver not registered in production registry: %v", resolveReason)
	}
	if _, ok := resolved.(PythonMusicTranscriptionDriver); !ok {
		t.Fatalf("resolved driver does not implement PythonMusicTranscriptionDriver: %T", resolved)
	}
}

func TestBasicPitchPythonInvocationCapturesProfileOnMacAndRejectsWindows(t *testing.T) {
	root := t.TempDir()
	profileRoot := filepath.Join(root, "python-profile")
	const (
		testContentID = "sha256:24b5e2a22dbb7575cb3cdd999ac96f24eb5cac6a38df6fc32446fe3a5c96763a"
		testModelRel  = "basic_pitch/saved_models/icassp_2022/nmp.onnx"
	)
	bundleSHA := strings.Repeat("a", 64)
	input := MusicTranscriptionInvocationInput{
		LoadoutID: "basic-pitch-mac-py",
		RecipeID:  BasicPitchPythonRecipeID,
		ExactBindings: []InvocationExactBinding{{
			RequirementID: BasicPitchRequirementID, VerifiedContentID: testContentID, EntrySHA256: strings.Repeat("b", 64),
			BundleDir: root, AbsolutePath: filepath.Join(root, filepath.FromSlash(testModelRel)), DeclaredFiles: []string{"LICENSE", "NOTICE", testModelRel},
		}},
		DependencySources: []InvocationExactDependencySource{{
			DependencyFamily: "python.package-set", ConsumerScope: BasicPitchConsumerID,
			CanonicalRoot: profileRoot, SelectedSourceRecordID: "mac-py-profile", Version: "prof-digest-1",
			Hashes: map[string]string{"profile_digest": "prof-digest-1", "driver_bundle_sha256": bundleSHA},
		}},
		Request: &runtimev1.MusicTranscribeScenarioSpec{
			SourceAudio:      &runtimev1.MusicAudioInput{ArtifactId: "owned-source"},
			RequestedParts:   []runtimev1.MusicTranscriptionPart{runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS},
			RequestedFormats: []runtimev1.MusicTranscriptionFormat{runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI, runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE},
		},
		SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 22050, Channels: 1, FrameCount: 220500},
		StagingDir: root, SourcePath: filepath.Join(root, "source.wav"),
	}

	driver := BasicPitchPythonDriver{}
	plan, err := driver.planMusicTranscriptionInvocationForPlatform(input, "darwin/arm64")
	if err != nil {
		t.Fatalf("darwin/arm64 planMusicTranscriptionInvocationForPlatform: %v", err)
	}
	if plan.PythonTranscription() == nil || plan.ONNXRuntimeTranscription() != nil {
		t.Fatalf("expected Python plan only, got python=%v ort=%v", plan.PythonTranscription(), plan.ONNXRuntimeTranscription())
	}
	if got := plan.PythonTranscription().InterpreterPath; got != filepath.Join(profileRoot, "bin", "python") {
		t.Fatalf("InterpreterPath = %q, want %q", got, filepath.Join(profileRoot, "bin", "python"))
	}
	if got := plan.DriverIdentity(); got.ImplementationID != BasicPitchPythonImplementationID || got.DriverID != BasicPitchPythonDriverID || got.DriverDialect != BasicPitchPythonDriverDialect {
		t.Fatalf("unexpected DriverIdentity: %+v", got)
	}
	if _, err := driver.planMusicTranscriptionInvocationForPlatform(input, "windows/amd64"); err == nil {
		t.Fatal("Windows amd64 was erroneously admitted by BasicPitchPythonDriver")
	}
	// Native ORT dependency sources must be rejected without fallback.
	ortOnly := input
	ortOnly.DependencySources = []InvocationExactDependencySource{{
		DependencyFamily: BasicPitchONNXRuntimeDependencyFamily, DependencyID: BasicPitchONNXRuntimeDependencyID, ConsumerScope: BasicPitchONNXRuntimeConsumerID,
		CanonicalRoot: profileRoot, SelectedSourceRecordID: "ort-source", Version: BasicPitchONNXRuntimeSelectedVersion,
		Hashes: map[string]string{"archive_sha256": bundleSHA, "library_sha256": bundleSHA},
	}}
	if _, err := driver.planMusicTranscriptionInvocationForPlatform(ortOnly, "darwin/arm64"); err == nil {
		t.Fatal("BasicPitchPythonDriver accepted native ORT dependency source")
	}

	// ModelAsset structural binding projection admits valid ONNX with Engine="python".
	reqs, reason := driver.ProjectRecipe(BasicPitchPythonRecipeID, nil, nil)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("ProjectRecipe: %v", reason)
	}
	validProbe, _ := json.Marshal(onnxModel{
		IRVersion: 8,
		Inputs:    []onnxTensor{{Name: "serving_default_input_2:0", Type: 1, Shape: []int64{-1, 43844, 1}}},
		Outputs: []onnxTensor{
			{Name: "StatefulPartitionedCall:0", Type: 1, Shape: []int64{-1, 172, 264}},
			{Name: "StatefulPartitionedCall:1", Type: 1, Shape: []int64{-1, 172, 88}},
			{Name: "StatefulPartitionedCall:2", Type: 1, Shape: []int64{-1, 172, 88}},
		},
	})
	sha := strings.Repeat("c", 64)
	binding := &runtimev1.ModelAssetExactBinding{RequirementId: BasicPitchRequirementID, ModelAssetId: "bp-mac", VerifiedContentId: "sha256:" + sha, EntrySha256: sha}
	proj, projReason := driver.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID: BasicPitchPythonRecipeID, Requirement: reqs[0], Binding: binding,
		Entry: ModelAssetFileFact{RelativePath: testModelRel, SizeBytes: 242862, FormatProbe: validProbe},
		Files: []ModelAssetFileFact{{RelativePath: testModelRel, SizeBytes: 242862, FormatProbe: validProbe}},
	})
	if projReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || proj.Descriptor.Engine != "python" {
		t.Fatalf("ProjectModelAssetBinding = (%+v, %v)", proj, projReason)
	}
}
