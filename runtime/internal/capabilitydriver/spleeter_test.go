package capabilitydriver

import (
	"bytes"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/encoding/protowire"
)

func buildSpleeterMetaGraphForTest(group int, includeVars int) []byte {
	appendNode := func(dst []byte, name, op string) []byte {
		var node []byte
		node = protowire.AppendTag(node, 1, protowire.BytesType)
		node = protowire.AppendString(node, name)
		node = protowire.AppendTag(node, 2, protowire.BytesType)
		node = protowire.AppendString(node, op)
		dst = protowire.AppendTag(dst, 1, protowire.BytesType)
		return protowire.AppendBytes(dst, node)
	}
	var graph []byte
	graph = appendNode(graph, "strided_slice_3", "StridedSlice")
	graph = appendNode(graph, "keras_learning_phase", "PlaceholderWithDefault")
	graph = appendNode(graph, "vocals_spectrogram/mul", "Mul")
	if group == 2 {
		graph = appendNode(graph, "accompaniment_spectrogram/mul", "Mul")
	} else if group == 4 {
		graph = appendNode(graph, "drums_spectrogram/mul", "Mul")
		graph = appendNode(graph, "bass_spectrogram/mul", "Mul")
		graph = appendNode(graph, "other_spectrogram/mul", "Mul")
	}
	for i := 0; i < includeVars; i++ {
		graph = appendNode(graph, "conv2d/kernel", "VariableV2")
	}
	var meta []byte
	meta = protowire.AppendTag(meta, 2, protowire.BytesType)
	meta = protowire.AppendBytes(meta, graph)
	return meta
}

func spleeterInput(t *testing.T, group int) AudioSeparateInvocationInput {
	t.Helper()
	contentID := "sha256:64f93fd4a6556b82033fcfd1eefd0352607544de66706eedcbfe77b396b47aee"
	metaSHA := "6e1f6d86a22bb452a58cb20e3de87b416f8a79e626ca223e20f763ab2d21ec95" // pragma: allowlist secret -- public model SHA-256
	recipe := SpleeterRecipe2
	if group == 4 {
		contentID = "sha256:45aa223901d7d2d1b614b896eab6d63da69a535c32cced32495974fc8a299a30"
		metaSHA = "f2c2843e3c8c84c737d0ba642fef798d24056f8dbb0b2e2d58a19de55b20034e" // pragma: allowlist secret -- public model SHA-256
		recipe = SpleeterRecipe4
	}
	root := t.TempDir()
	model := filepath.Join(root, "model")
	stage := filepath.Join(root, "stage")
	profile := filepath.Join(root, "profile")
	return AudioSeparateInvocationInput{RecipeID: recipe, ExactBindings: []InvocationExactBinding{{RequirementID: DemucsModelRequirementID, ModelAssetID: "model", VerifiedContentID: contentID, EntrySHA256: metaSHA, AbsolutePath: filepath.Join(model, "model.meta"), BundleDir: model, DeclaredFiles: []string{"checkpoint", "model.data-00000-of-00001", "model.index", "model.meta"}}}, DependencySources: []InvocationExactDependencySource{{DependencyFamily: "python.package-set", ConsumerScope: SpleeterConsumerID, CanonicalRoot: profile, SelectedSourceRecordID: "profile-source", Version: "digest", Hashes: map[string]string{"profile_digest": "digest", "driver_bundle_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}, Request: &runtimev1.AudioSeparateScenarioSpec{Inputs: []*runtimev1.MediaInputItem{{Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, MediaKind: runtimev1.MediaKind_MEDIA_KIND_AUDIO, Ref: &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "owned-source"}}}}}, SourcePath: filepath.Join(stage, "source.wav"), SourceInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 44100, Channels: 2, FrameCount: 44100}, StagingDir: stage}
}

func TestSpleeterExactGroupsAndUnsupportedRequests(t *testing.T) {
	driver := SpleeterDriver{}
	for _, group := range []int{2, 4} {
		in := spleeterInput(t, group)
		in.Request.IncludeInstrumentParts = group == 4
		plan, e := driver.PlanAudioSeparateInvocation(in)
		if e != nil {
			t.Fatal(e)
		}
		if plan.PythonExecution() == nil || plan.DriverID() != SpleeterDriverID || plan.SpleeterGroup() != group || plan.IncludeInstrumentParts() != (group == 4) {
			t.Fatal("incorrect plan")
		}
		copy := plan.PythonExecution()
		copy.ConsumerID = "changed"
		if plan.PythonExecution().ConsumerID != SpleeterConsumerID {
			t.Fatal("plan mutable")
		}
		// Non-sample-locked VerifiedContentID & multi-shard TF checkpoint files must be accepted.
		custom := spleeterInput(t, group)
		custom.ExactBindings[0].VerifiedContentID = "sha256:" + strings.Repeat("b", 64)
		custom.ExactBindings[0].EntrySHA256 = strings.Repeat("c", 64)
		custom.ExactBindings[0].DeclaredFiles = []string{"checkpoint", "model.meta", "model.index", "model.data-00000-of-00002", "model.data-00001-of-00002", "LICENSE"}
		if _, err := driver.PlanAudioSeparateInvocation(custom); err != nil {
			t.Fatalf("custom TF checkpoint for group %d rejected: %v", group, err)
		}
	}
	tests := map[string]func(*AudioSeparateInvocationInput){
		"two instruments":    func(i *AudioSeparateInvocationInput) { i.Request.IncludeInstrumentParts = true },
		"missing profile":    func(i *AudioSeparateInvocationInput) { i.DependencySources = nil },
		"missing content id": func(i *AudioSeparateInvocationInput) { i.ExactBindings[0].VerifiedContentID = "" },
		"missing entry sha":  func(i *AudioSeparateInvocationInput) { i.ExactBindings[0].EntrySHA256 = "" },
		"onnx rejected": func(i *AudioSeparateInvocationInput) {
			i.ExactBindings[0].DeclaredFiles = append(i.ExactBindings[0].DeclaredFiles, "model.onnx")
		},
		"missing data shard": func(i *AudioSeparateInvocationInput) {
			i.ExactBindings[0].DeclaredFiles = []string{"checkpoint", "model.index", "model.meta"}
		},
		"missing model index": func(i *AudioSeparateInvocationInput) {
			i.ExactBindings[0].DeclaredFiles = []string{"checkpoint", "model.data-00000-of-00001", "model.meta"}
		},
		"file collision": func(i *AudioSeparateInvocationInput) { i.ExactBindings[0].DeclaredFiles[0] = "model.meta" },
		"missing source": func(i *AudioSeparateInvocationInput) { i.SourceInfo = nil },
		"wrong rate":     func(i *AudioSeparateInvocationInput) { i.SourceInfo.SampleRateHz = 48000 },
		"wrong channels": func(i *AudioSeparateInvocationInput) { i.SourceInfo.Channels = 1 },
		"too long":       func(i *AudioSeparateInvocationInput) { i.SourceInfo.FrameCount = 600*44100 + 1 },
	}
	for name, mutate := range tests {
		t.Run(name, func(t *testing.T) {
			in := spleeterInput(t, 2)
			mutate(&in)
			if _, e := driver.PlanAudioSeparateInvocation(in); e == nil {
				t.Fatal("unsupported input accepted")
			}
		})
	}
	if _, reason := driver.ProjectRecipeForHost(SpleeterRecipe2, nil, nil, "darwin/arm64"); reason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatal("unsupported host accepted")
	}
}

func TestSpleeterTFCheckpointProbeBindingAndProfile(t *testing.T) {
	driver := SpleeterDriver{}
	for _, tc := range []struct {
		group  int
		recipe string
	}{
		{2, SpleeterRecipe2},
		{4, SpleeterRecipe4},
	} {
		metaBytes := buildSpleeterMetaGraphForTest(tc.group, 12)
		probe, err := driver.ProbeModelAsset(
			ModelAssetFormatProbeInput{RecipeID: tc.recipe, RelativePath: "model.meta", Entry: true},
			bytes.NewReader(metaBytes),
			int64(len(metaBytes)),
		)
		if err != nil {
			t.Fatalf("probe TF MetaGraph group=%d: %v", tc.group, err)
		}
		reqs, reason := driver.ProjectRecipe(tc.recipe, nil, nil)
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 1 {
			t.Fatalf("ProjectRecipe(%s): %v", tc.recipe, reason)
		}
		entry := ModelAssetFileFact{RelativePath: "model.meta", SizeBytes: int64(len(metaBytes)), FormatProbe: probe}
		input := ModelAssetBindingInput{
			RecipeID:    tc.recipe,
			Requirement: reqs[0],
			Entry:       entry,
			Binding: &ModelAssetExactBinding{
				RequirementId:     DemucsModelRequirementID,
				ModelAssetId:      "spleeter-custom",
				VerifiedContentId: "sha256:" + strings.Repeat("d", 64),
				EntrySha256:       strings.Repeat("e", 64),
			},
			Files: []ModelAssetFileFact{
				{RelativePath: "checkpoint", SizeBytes: 42},
				entry,
				{RelativePath: "model.index", SizeBytes: 1234},
				{RelativePath: "model.data-00000-of-00002", SizeBytes: 4096},
				{RelativePath: "model.data-00001-of-00002", SizeBytes: 4096},
				{RelativePath: "README.md", SizeBytes: 128},
			},
		}
		if _, reason := driver.ProjectModelAssetBinding(input); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			t.Fatalf("TF checkpoint binding rejected for %s: %v", tc.recipe, reason)
		}
		// Cross-group mismatch must fail.
		otherRecipe := SpleeterRecipe4
		if tc.group == 4 {
			otherRecipe = SpleeterRecipe2
		}
		otherReqs, _ := driver.ProjectRecipe(otherRecipe, nil, nil)
		cross := input
		cross.RecipeID, cross.Requirement = otherRecipe, otherReqs[0]
		if _, reason := driver.ProjectModelAssetBinding(cross); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
			t.Fatalf("cross-group Spleeter checkpoint accepted: %v", reason)
		}
		// ONNX file inside checkpoint bundle must be rejected.
		onnxInput := input
		onnxInput.Files = append(append([]ModelAssetFileFact(nil), input.Files...), ModelAssetFileFact{RelativePath: "model.onnx", SizeBytes: 128})
		if _, reason := driver.ProjectModelAssetBinding(onnxInput); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
			t.Fatalf("ONNX file inside Spleeter TF checkpoint accepted: %v", reason)
		}
		// Capability profile projection.
		prof, state, reason := driver.ProjectCapabilityProfile(ProfileContext{
			CapabilityContract: AudioSeparateContract,
			RecipeID:           tc.recipe,
			Bindings:           []ProfileBindingFacts{{RequirementID: DemucsModelRequirementID, ModelAssetID: "m1", VerifiedContentID: "sha256:abc"}},
		})
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			t.Fatalf("ProjectCapabilityProfile(%s): %v", tc.recipe, reason)
		}
		if prof.WireDialect != "spleeter.tf_checkpoint" || state != VerificationStateVerified {
			t.Fatalf("unexpected spleeter profile: %+v state=%q", prof, state)
		}
	}
	// Non-TensorFlow bytes (e.g. garbage or ONNX) must fail MetaGraph probe.
	if _, err := driver.ProbeModelAsset(ModelAssetFormatProbeInput{RelativePath: "model.meta", Entry: true}, bytes.NewReader([]byte("not-a-tf-metagraph")), 18); err == nil {
		t.Fatal("non-TF MetaGraph bytes accepted")
	}
	// Missing stem nodes must fail MetaGraph probe.
	badGraph := buildSpleeterMetaGraphForTest(0, 1)
	if _, err := driver.ProbeModelAsset(ModelAssetFormatProbeInput{RelativePath: "model.meta", Entry: true}, bytes.NewReader(badGraph), int64(len(badGraph))); err == nil {
		t.Fatal("incomplete Spleeter MetaGraph accepted")
	}
}
