package capabilitydriver

import (
	"bytes"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/encoding/protowire"
)

func buildONNXTensorValueForTest(name string, elemType uint64, shape []int64) []byte {
	var shapeBytes []byte
	for _, dim := range shape {
		var dimMsg []byte
		if dim >= 0 {
			dimMsg = protowire.AppendTag(dimMsg, 1, protowire.VarintType)
			dimMsg = protowire.AppendVarint(dimMsg, uint64(dim))
		} else {
			dimMsg = protowire.AppendTag(dimMsg, 2, protowire.BytesType)
			dimMsg = protowire.AppendString(dimMsg, "dyn")
		}
		shapeBytes = protowire.AppendTag(shapeBytes, 1, protowire.BytesType)
		shapeBytes = protowire.AppendBytes(shapeBytes, dimMsg)
	}
	var tensorType []byte
	tensorType = protowire.AppendTag(tensorType, 1, protowire.VarintType)
	tensorType = protowire.AppendVarint(tensorType, elemType)
	tensorType = protowire.AppendTag(tensorType, 2, protowire.BytesType)
	tensorType = protowire.AppendBytes(tensorType, shapeBytes)

	var typeProto []byte
	typeProto = protowire.AppendTag(typeProto, 1, protowire.BytesType)
	typeProto = protowire.AppendBytes(typeProto, tensorType)

	var valueInfo []byte
	valueInfo = protowire.AppendTag(valueInfo, 1, protowire.BytesType)
	valueInfo = protowire.AppendString(valueInfo, name)
	valueInfo = protowire.AppendTag(valueInfo, 2, protowire.BytesType)
	valueInfo = protowire.AppendBytes(valueInfo, typeProto)
	return valueInfo
}

func buildDocumentLayoutONNXForTest(inputName string, stride string, names string) []byte {
	var graph []byte
	graph = protowire.AppendTag(graph, 11, protowire.BytesType)
	graph = protowire.AppendBytes(graph, buildONNXTensorValueForTest(inputName, 1, []int64{1, 3, -1, -1}))
	graph = protowire.AppendTag(graph, 12, protowire.BytesType)
	graph = protowire.AppendBytes(graph, buildONNXTensorValueForTest("output0", 1, []int64{1, 300, 6}))

	var model []byte
	model = protowire.AppendTag(model, 1, protowire.VarintType)
	model = protowire.AppendVarint(model, 8)
	model = protowire.AppendTag(model, 7, protowire.BytesType)
	model = protowire.AppendBytes(model, graph)
	if stride != "" {
		model = append(model, onnxMetadataEntryForTest("stride", stride)...)
	}
	if names != "" {
		model = append(model, onnxMetadataEntryForTest("names", names)...)
	}
	return model
}

func TestDocumentDriverProjectRecipeForHost(t *testing.T) {
	for _, driver := range []DocumentDriver{LayoutDriver, OCRDriver} {
		for _, platform := range []string{"windows/amd64", "darwin/arm64"} {
			reqs, reason := driver.ProjectRecipeForHost(driver.Recipe, nil, nil, platform)
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 1 || reqs[0].GetRequirementId() != DocumentSlot {
				t.Fatalf("%s ProjectRecipeForHost(%s) = reqs=%d reason=%v", driver.Contract, platform, len(reqs), reason)
			}
		}
		for _, unsupported := range []string{"linux/amd64", "darwin/amd64", "windows/arm64", ""} {
			if _, reason := driver.ProjectRecipeForHost(driver.Recipe, nil, nil, unsupported); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
				t.Fatalf("%s ProjectRecipeForHost(%q) = %v, want DRIVER_DIALECT_UNSUPPORTED", driver.Contract, unsupported, reason)
			}
		}
	}
}

func TestDocumentLayoutONNXProbeRemovesSampleSHALock(t *testing.T) {
	validNames := `{0: 'title', 1: 'plain text', 2: 'abandon', 3: 'figure', 4: 'figure_caption', 5: 'table', 6: 'table_caption', 7: 'table_footnote', 8: 'isolate_formula', 9: 'formula_caption'}`
	onnxBytes := buildDocumentLayoutONNXForTest("images", "32", validNames)

	probe, err := LayoutDriver.ProbeModelAsset(
		ModelAssetFormatProbeInput{RecipeID: LayoutDriver.Recipe, RelativePath: "custom_layout.onnx", Entry: true},
		bytes.NewReader(onnxBytes),
		int64(len(onnxBytes)),
	)
	if err != nil {
		t.Fatalf("ProbeModelAsset layout ONNX: %v", err)
	}
	reqs, reason := LayoutDriver.ProjectRecipe(LayoutDriver.Recipe, nil, nil)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 1 {
		t.Fatalf("ProjectRecipe layout: %v", reason)
	}
	// Arbitrary digest (not the retired hardcoded layoutDigest) must bind and plan cleanly.
	customSHA := strings.Repeat("9", 64)
	entry := ModelAssetFileFact{RelativePath: "custom_layout.onnx", SizeBytes: int64(len(onnxBytes)), FormatProbe: probe}
	if _, reason := LayoutDriver.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID:    LayoutDriver.Recipe,
		Requirement: reqs[0],
		Entry:       entry,
		Files:       []ModelAssetFileFact{entry},
		Binding: &ModelAssetExactBinding{
			RequirementId:     DocumentSlot,
			ModelAssetId:      "custom-doclayout",
			VerifiedContentId: "sha256:" + customSHA,
			EntrySha256:       customSHA,
		},
	}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("valid ONNX layout model with non-sample SHA rejected: %v", reason)
	}

	root := t.TempDir()
	ortRoot := filepath.Join(root, "ort")
	plan, err := LayoutDriver.Plan(
		LayoutDriver.Recipe,
		"darwin/arm64",
		&runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentLayout{DocumentLayout: &runtimev1.DocumentLayoutScenarioSpec{ImageArtifactId: "page-1"}}},
		[]byte("png"), 800, 1000,
		[]InvocationExactBinding{{
			RequirementID:     DocumentSlot,
			ModelAssetID:      "custom-doclayout",
			VerifiedContentID: "sha256:" + customSHA,
			EntrySHA256:       customSHA,
			AbsolutePath:      filepath.Join(root, "custom_layout.onnx"),
		}},
		[]InvocationExactDependencySource{{
			DependencyFamily:       BasicPitchONNXRuntimeDependencyFamily,
			DependencyID:           BasicPitchONNXRuntimeDependencyID,
			ConsumerScope:          DocumentLayoutORTConsumerID,
			SelectedSourceRecordID: "ort-doc-custom",
			CanonicalRoot:          ortRoot,
			Version:                BasicPitchONNXRuntimeSelectedVersion,
			Hashes: map[string]string{
				"archive_sha256": strings.Repeat("a", 64),
				"library_sha256": strings.Repeat("b", 64),
			},
		}},
	)
	if err != nil || plan.Contract != LayoutDriver.Contract || plan.ORT == nil || plan.ProfileRoot != "" {
		t.Fatalf("Plan layout with non-sample SHA failed: plan=%+v err=%v", plan, err)
	}

	// Reject structurally invalid layout ONNX models (wrong input, wrong stride, wrong labels).
	for name, badONNX := range map[string][]byte{
		"wrong_input":  buildDocumentLayoutONNXForTest("pixels", "32", validNames),
		"wrong_stride": buildDocumentLayoutONNXForTest("images", "16", validNames),
		"wrong_names":  buildDocumentLayoutONNXForTest("images", "32", `{0: 'title'}`),
	} {
		badProbe, err := LayoutDriver.ProbeModelAsset(
			ModelAssetFormatProbeInput{RecipeID: LayoutDriver.Recipe, RelativePath: "bad.onnx", Entry: true},
			bytes.NewReader(badONNX),
			int64(len(badONNX)),
		)
		if err != nil {
			t.Fatalf("%s unexpected probe error: %v", name, err)
		}
		badEntry := ModelAssetFileFact{RelativePath: "bad.onnx", SizeBytes: int64(len(badONNX)), FormatProbe: badProbe}
		if _, reason := LayoutDriver.ProjectModelAssetBinding(ModelAssetBindingInput{
			RecipeID:    LayoutDriver.Recipe,
			Requirement: reqs[0],
			Entry:       badEntry,
			Files:       []ModelAssetFileFact{badEntry},
			Binding: &ModelAssetExactBinding{
				RequirementId:     DocumentSlot,
				ModelAssetId:      "bad-doclayout",
				VerifiedContentId: "sha256:" + customSHA,
				EntrySha256:       customSHA,
			},
		}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
			t.Fatalf("structurally invalid layout ONNX (%s) accepted: %v", name, reason)
		}
	}
}

func TestLayoutDriverPlanCapturesNativeORTAndRejectsInvalidSources(t *testing.T) {
	root := t.TempDir()
	modelPath := filepath.Join(root, "doclayout.onnx")
	ortRoot := filepath.Join(root, "ort")
	modelSHA := strings.Repeat("f", 64)
	archiveSHA := strings.Repeat("A", 64)
	librarySHA := strings.Repeat("1", 64)

	validBinding := InvocationExactBinding{
		RequirementID:     DocumentSlot,
		ModelAssetID:      "asset-layout",
		BundleDir:         root,
		AbsolutePath:      modelPath,
		DeclaredFiles:     []string{"doclayout.onnx"},
		VerifiedContentID: "sha256:" + modelSHA,
		EntrySHA256:       modelSHA,
	}
	validSource := InvocationExactDependencySource{
		DependencyFamily:       BasicPitchONNXRuntimeDependencyFamily,
		DependencyID:           BasicPitchONNXRuntimeDependencyID,
		ConsumerScope:          DocumentLayoutORTConsumerID,
		SelectedSourceRecordID: "ort-doc-1",
		CanonicalRoot:          ortRoot,
		Version:                BasicPitchONNXRuntimeSelectedVersion,
		Hashes: map[string]string{
			"archive_sha256": archiveSHA,
			"library_sha256": librarySHA,
		},
	}
	spec := &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_DocumentLayout{
			DocumentLayout: &runtimev1.DocumentLayoutScenarioSpec{ImageArtifactId: "page-1"},
		},
	}

	for _, tc := range []struct {
		platform string
		libName  string
	}{
		{"darwin/arm64", "libonnxruntime.1.31.0.dylib"},
		{"windows/amd64", "onnxruntime.dll"},
	} {
		plan, err := LayoutDriver.Plan(LayoutDriver.Recipe, tc.platform, spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{validSource})
		if err != nil {
			t.Fatalf("LayoutDriver.Plan(%s): %v", tc.platform, err)
		}
		if plan.ORT == nil {
			t.Fatalf("LayoutDriver.Plan(%s) omitted ORT plan", tc.platform)
		}
		if plan.ProfileRoot != "" || plan.ProfileDigest != "" || plan.DriverDigest != "" {
			t.Fatalf("LayoutDriver.Plan(%s) unexpectedly captured Python profile: %+v", tc.platform, plan)
		}
		if plan.ORT.PackageVersion != BasicPitchONNXRuntimeVersion ||
			plan.ORT.APIVersion != BasicPitchONNXRuntimeAPIVersion ||
			plan.ORT.ConsumerID != DocumentLayoutORTConsumerID ||
			plan.ORT.SelectedSourceRecordID != "ort-doc-1" ||
			plan.ORT.PackageRoot != ortRoot ||
			plan.ORT.LibraryPath != filepath.Join(ortRoot, tc.libName) ||
			plan.ORT.ArchiveSHA256 != strings.ToLower(archiveSHA) ||
			plan.ORT.LibrarySHA256 != librarySHA ||
			plan.ORT.ModelPath != modelPath {
			t.Fatalf("LayoutDriver.Plan(%s) ORT = %+v", tc.platform, plan.ORT)
		}
	}

	t.Run("rejects unsupported platform", func(t *testing.T) {
		if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "linux/amd64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{validSource}); err == nil {
			t.Fatal("expected unsupported platform failure")
		}
	})

	t.Run("rejects missing artifact id", func(t *testing.T) {
		emptySpec := &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_DocumentLayout{
				DocumentLayout: &runtimev1.DocumentLayoutScenarioSpec{ImageArtifactId: ""},
			},
		}
		if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", emptySpec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{validSource}); err == nil {
			t.Fatal("expected missing artifact id failure")
		}
	})

	t.Run("rejects unverified or non-onnx model binding", func(t *testing.T) {
		for _, bad := range []InvocationExactBinding{
			func() InvocationExactBinding { b := validBinding; b.EntrySHA256 = ""; return b }(),
			func() InvocationExactBinding { b := validBinding; b.VerifiedContentID = ""; return b }(),
			func() InvocationExactBinding {
				b := validBinding
				b.AbsolutePath = filepath.Join(root, "doclayout.bin")
				return b
			}(),
		} {
			if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{bad}, []InvocationExactDependencySource{validSource}); err == nil {
				t.Fatalf("expected unverified/non-onnx layout binding failure for %+v", bad)
			}
		}
	})

	t.Run("rejects wrong consumer scope and python-only source", func(t *testing.T) {
		for _, wrong := range []InvocationExactDependencySource{
			{
				DependencyFamily:       BasicPitchONNXRuntimeDependencyFamily,
				DependencyID:           BasicPitchONNXRuntimeDependencyID,
				ConsumerScope:          BasicPitchONNXRuntimeConsumerID,
				SelectedSourceRecordID: "ort-cpu",
				CanonicalRoot:          ortRoot,
				Version:                BasicPitchONNXRuntimeSelectedVersion,
				Hashes:                 validSource.Hashes,
			},
			{
				DependencyFamily:       "python.package-set",
				ConsumerScope:          DocumentConsumerID,
				SelectedSourceRecordID: "py-doc",
				CanonicalRoot:          ortRoot,
				Version:                strings.Repeat("d", 64),
				Hashes:                 map[string]string{"profile_digest": strings.Repeat("d", 64), "driver_bundle_sha256": strings.Repeat("e", 64)},
			},
		} {
			if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{wrong}); err == nil {
				t.Fatalf("expected failure for wrong source %+v", wrong)
			}
		}
	})

	t.Run("rejects duplicate ORT sources", func(t *testing.T) {
		if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{validSource, validSource}); err == nil {
			t.Fatal("expected failure for ambiguous ORT sources")
		}
	})

	t.Run("rejects non-canonical root, wrong version, or non-hex hashes", func(t *testing.T) {
		badCases := []struct {
			name   string
			mutate func(*InvocationExactDependencySource)
		}{
			{"non-canonical root", func(s *InvocationExactDependencySource) { s.CanonicalRoot = ortRoot + string(filepath.Separator) + "." }},
			{"relative root", func(s *InvocationExactDependencySource) { s.CanonicalRoot = "relative/ort" }},
			{"wrong version", func(s *InvocationExactDependencySource) { s.Version = "release-1.30.0@ort-api-30" }},
			{"short archive hash", func(s *InvocationExactDependencySource) { s.Hashes["archive_sha256"] = strings.Repeat("a", 63) }},
			{"non-hex library hash", func(s *InvocationExactDependencySource) { s.Hashes["library_sha256"] = strings.Repeat("g", 64) }},
			{"missing record id", func(s *InvocationExactDependencySource) { s.SelectedSourceRecordID = "" }},
		}
		for _, tc := range badCases {
			src := validSource
			src.Hashes = map[string]string{"archive_sha256": archiveSHA, "library_sha256": librarySHA}
			tc.mutate(&src)
			if _, err := LayoutDriver.Plan(LayoutDriver.Recipe, "darwin/arm64", spec, []byte("png"), 800, 1200, []InvocationExactBinding{validBinding}, []InvocationExactDependencySource{src}); err == nil {
				t.Fatalf("case %q: expected error, got nil", tc.name)
			}
		}
	})
}

func TestOCRDriverPlanPreservesPythonCapture(t *testing.T) {
	root := t.TempDir()
	profileDigest := strings.Repeat("a", 64)
	driverDigest := strings.Repeat("b", 64)
	binding := InvocationExactBinding{
		RequirementID:     DocumentSlot,
		ModelAssetID:      "asset-ocr",
		BundleDir:         root,
		AbsolutePath:      filepath.Join(root, "eng.traineddata"),
		VerifiedContentID: "sha256:" + profileDigest,
		EntrySHA256:       profileDigest,
	}
	pySource := InvocationExactDependencySource{
		DependencyFamily:       "python.package-set",
		ConsumerScope:          DocumentConsumerID,
		SelectedSourceRecordID: "py-ocr-1",
		CanonicalRoot:          root,
		Version:                profileDigest,
		Hashes: map[string]string{
			"profile_digest":       profileDigest,
			"driver_bundle_sha256": driverDigest,
		},
	}
	spec := &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "page-2", Languages: []string{"eng"}},
		},
	}
	plan, err := OCRDriver.Plan(OCRDriver.Recipe, "darwin/arm64", spec, []byte("png"), 600, 800, []InvocationExactBinding{binding}, []InvocationExactDependencySource{pySource})
	if err != nil {
		t.Fatalf("OCRDriver.Plan: %v", err)
	}
	if plan.ORT != nil || plan.ProfileRoot != root || plan.ProfileDigest != profileDigest || plan.DriverDigest != driverDigest {
		t.Fatalf("unexpected OCR plan: %+v", plan)
	}
}

func TestDocumentOCRTrainedDataProbeAndProfiles(t *testing.T) {
	// Tesseract traineddata starts with component count (17..32) in little-endian uint32.
	header := []byte{23, 0, 0, 0, 1, 2, 3, 4}
	probe, err := OCRDriver.ProbeModelAsset(
		ModelAssetFormatProbeInput{RecipeID: OCRDriver.Recipe, RelativePath: "eng.traineddata", Entry: true},
		bytes.NewReader(header),
		int64(len(header)),
	)
	if err != nil || len(probe) != 4 || probe[0] != 23 {
		t.Fatalf("OCR traineddata probe = %v, %v", probe, err)
	}
	reqs, reason := OCRDriver.ProjectRecipe(OCRDriver.Recipe, nil, nil)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 1 {
		t.Fatalf("ProjectRecipe OCR: %v", reason)
	}
	entry := ModelAssetFileFact{RelativePath: "eng.traineddata", SizeBytes: 4096, FormatProbe: probe}
	if _, reason := OCRDriver.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID:    OCRDriver.Recipe,
		Requirement: reqs[0],
		Entry:       entry,
		Files:       []ModelAssetFileFact{entry},
		Binding: &ModelAssetExactBinding{
			RequirementId:     DocumentSlot,
			ModelAssetId:      "ocr-eng",
			VerifiedContentId: "sha256:ocr",
			EntrySha256:       "entry-ocr",
		},
	}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("valid OCR traineddata rejected: %v", reason)
	}

	for _, tc := range []struct {
		driver  DocumentDriver
		dialect string
	}{
		{LayoutDriver, "doclayout.onnx"},
		{OCRDriver, "tesseract.ocr"},
	} {
		prof, state, reason := tc.driver.ProjectCapabilityProfile(ProfileContext{
			CapabilityContract: tc.driver.Contract,
			RecipeID:           tc.driver.Recipe,
			Bindings:           []ProfileBindingFacts{{RequirementID: DocumentSlot, ModelAssetID: "m", VerifiedContentID: "sha256:x"}},
		})
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || prof.WireDialect != tc.dialect || state != VerificationStateVerified {
			t.Fatalf("document profile %s = %+v, state=%q reason=%v", tc.driver.Contract, prof, state, reason)
		}
	}
}

func TestQwen3VoxCPMFasterWhisperAndSpecializedDriverProfilesAndTopology(t *testing.T) {
	reg := NewProductionRegistry()
	if err := reg.ValidateTopology(); err != nil {
		t.Fatalf("NewProductionRegistry().ValidateTopology(): %v", err)
	}
	cases := []struct {
		recipeID    string
		contract    string
		wireDialect string
		slots       []string
		wantSpeech  bool
	}{
		// Non-audio.cpp speech drivers (6 files)
		{Qwen3TTSCustomVoiceRecipeID, AudioSynthesizeContract, "qwen3.speech", []string{Qwen3TTSModelRequirementID}, true},
		{Qwen3TTSVoiceDesignRecipeID, AudioSynthesizeContract, "qwen3.speech", []string{Qwen3TTSModelRequirementID}, true},
		{Qwen3TTSBaseRecipeID, AudioSynthesizeContract, "qwen3.speech", []string{Qwen3TTSModelRequirementID}, true},
		{Qwen3VoiceCloneRecipeID, VoiceCreateContract, "qwen3.voice_create", []string{Qwen3VoiceCreateModelRequirementID}, true},
		{Qwen3VoiceDesignRecipeID, VoiceCreateContract, "qwen3.voice_create", []string{Qwen3VoiceCreateModelRequirementID}, true},
		{Qwen3VoiceLibraryRecipeID, VoiceCreateContract, "qwen3.voice_create", []string{Qwen3VoiceLibraryBaseRequirementID, Qwen3VoiceLibraryDesignRequirementID}, true},
		{Qwen3ASRRecipeID, AudioTranscribeContract, "qwen3.asr", []string{Qwen3ASRModelRequirementID}, true},
		{Qwen3ASRTransformersRecipeID, AudioTranscribeContract, "qwen3.asr", []string{Qwen3ASRModelRequirementID}, true},
		{Qwen3ASRAlignedRecipeID, AudioTranscribeContract, "qwen3.asr", []string{Qwen3ASRModelRequirementID, Qwen3ASRAlignerRequirementID}, true},
		{VoxCPMRecipeID, AudioSynthesizeContract, "voxcpm.speech", []string{VoxCPMModelRequirementID}, true},
		{FasterWhisperRecipeID, AudioTranscribeContract, "faster_whisper.asr", []string{Qwen3ASRModelRequirementID, FasterWhisperVADRequirementID}, true},
		{FasterWhisperSherpaRecipeID, AudioTranscribeContract, "faster_whisper.asr", []string{Qwen3ASRModelRequirementID, FasterWhisperVADRequirementID, SpeechSegmenterSlot, SpeechSpeakerEncoderSlot}, true},
		// 15 specialized local capabilities (Group A & Group B)
		{SherpaSpeakerEmbedRecipeID, SpeakerEmbedContract, "sherpa.speaker_embed", []string{SpeakerEncoderSlot}, false},
		{BasicPitchRecipeID, MusicTranscribeCapabilityContract, "basic_pitch.onnx", []string{BasicPitchRequirementID}, false},
		{DemucsRecipeID, AudioSeparateContract, "demucs.separate", []string{DemucsModelRequirementID}, false},
		{SpleeterRecipe2, AudioSeparateContract, "spleeter.tf_checkpoint", []string{DemucsModelRequirementID}, false},
		{SpleeterRecipe4, AudioSeparateContract, "spleeter.tf_checkpoint", []string{DemucsModelRequirementID}, false},
		{LayoutDriver.Recipe, LayoutDriver.Contract, "doclayout.onnx", []string{DocumentSlot}, false},
		{OCRDriver.Recipe, OCRDriver.Contract, "tesseract.ocr", []string{DocumentSlot}, false},
		{"mediapipe-hands.onnx-cpu.v1", HandLandmarksContract, "mediapipe.onnx", []string{"vision.palms", "vision.hands"}, false},
		{"deepbump.onnx-cpu.v1", MaterialNormalsContract, "deepbump.onnx", []string{"image.normals"}, false},
		{InsightFaceRecipeID, ImageFaceSwapContract, "insightface.onnx", []string{FaceDetectorSlot, FaceRecognizerSlot, FaceSwapperSlot}, false},
		{InsightFaceVideoRecipeID, VideoFaceSwapContract, "insightface.onnx", []string{FaceDetectorSlot, FaceRecognizerSlot, FaceSwapperSlot}, false},
		{HyperSwapImageRecipeID, ImageFaceSwapContract, "hyperswap.onnx", []string{FaceDetectorSlot, FaceRecognizerSlot, FaceSwapperSlot}, false},
		{HyperSwapVideoRecipeID, VideoFaceSwapContract, "hyperswap.onnx", []string{FaceDetectorSlot, FaceRecognizerSlot, FaceSwapperSlot}, false},
		{GroundingDinoRecipeID, VisionLocateContract, "grounding_dino.locate", []string{GroundingDinoModelSlot}, false},
		{LocateAnythingRecipeID, VisionLocateContract, "locateanything.locate", []string{LocateAnythingModelSlot}, false},
		{"spacy-md-en", TextAnnotateContract, "spacy.annotate", []string{SpacyModelSlot}, false},
		{"spacy-md-ja", TextAnnotateContract, "spacy.annotate", []string{SpacyModelSlot}, false},
		{SpacyTrfRecipeID, TextAnnotateContract, "spacy.annotate", []string{SpacyModelSlot}, false},
		{SpacyTrfGermanRecipeID, TextAnnotateContract, "spacy.annotate", []string{SpacyModelSlot}, false},
		{SpacyTrfChineseRecipeID, TextAnnotateContract, "spacy.annotate", []string{SpacyModelSlot}, false},
		{LayaTypedDecisionsRecipeID, TextDecideContract, "laya.decide", []string{LayaModelSlot}, false},
		{LayaMultilingualRecipeID, TextDecideContract, "laya.decide", []string{LayaModelSlot}, false},
		{LayaBrowserV10sRecipeID, TextDecideContract, "laya.decide", []string{LayaModelSlot}, false},
	}
	for _, tc := range cases {
		t.Run(tc.recipeID, func(t *testing.T) {
			desc, drv, ok := reg.ResolveRecipe(tc.recipeID)
			if !ok {
				t.Fatalf("ResolveRecipe(%q) not found in production registry", tc.recipeID)
			}
			if desc.CapabilityContract != tc.contract {
				t.Fatalf("recipe %q contract = %q, want %q", tc.recipeID, desc.CapabilityContract, tc.contract)
			}
			projector, ok := drv.(CapabilityProfileProjector)
			if !ok {
				t.Fatalf("driver %T for %q does not implement CapabilityProfileProjector", drv, tc.recipeID)
			}
			// Unverified when bindings are empty.
			unverified, unverifiedState, unverifiedReason := projector.ProjectCapabilityProfile(ProfileContext{
				CapabilityContract: tc.contract,
				RecipeID:           tc.recipeID,
			})
			if unverifiedReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
				t.Fatalf("ProjectCapabilityProfile(unverified) for %q: %v", tc.recipeID, unverifiedReason)
			}
			if unverifiedState != VerificationStateUnverified || unverified.WireDialect != tc.wireDialect {
				t.Fatalf("unverified profile %q = %+v state=%q", tc.recipeID, unverified, unverifiedState)
			}
			// Verified when all required slots are bound with VerifiedContentID.
			bindings := make([]ProfileBindingFacts, 0, len(tc.slots))
			for _, slot := range tc.slots {
				bindings = append(bindings, ProfileBindingFacts{
					RequirementID:     slot,
					ModelAssetID:      "asset-" + slot,
					VerifiedContentID: "sha256:verified-" + slot,
				})
			}
			verified, verifiedState, verifiedReason := projector.ProjectCapabilityProfile(ProfileContext{
				CapabilityContract: tc.contract,
				RecipeID:           tc.recipeID,
				Bindings:           bindings,
			})
			if verifiedReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
				t.Fatalf("ProjectCapabilityProfile(verified) for %q: %v", tc.recipeID, verifiedReason)
			}
			if verifiedState != VerificationStateVerified {
				t.Fatalf("verified profile %q state = %q, want verified", tc.recipeID, verifiedState)
			}
			if tc.wantSpeech && verified.Speech == nil {
				t.Fatalf("speech profile %q missing Speech detail", tc.recipeID)
			}
			if !tc.wantSpeech && (verified.Text != nil || verified.Image != nil || verified.Video != nil || verified.Embed != nil || verified.Speech != nil || verified.Realtime != nil) {
				t.Fatalf("specialized profile %q should leave typed detail nil", tc.recipeID)
			}
		})
	}
}

func TestDocumentOCRNormalizesBCP47LanguagesAndMarksInputErrors(t *testing.T) {
	got, err := NormalizeDocumentOCRLanguages([]string{"en", "zh", "zh-CN", "zh-TW", "zh-Hant", "ja", "ko", "chi_sim"})
	if err != nil {
		t.Fatalf("NormalizeDocumentOCRLanguages: %v", err)
	}
	want := []string{"eng", "chi_sim", "chi_tra", "jpn", "kor"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("NormalizeDocumentOCRLanguages = %v, want %v", got, want)
	}
	for _, bad := range [][]string{nil, {""}, {"zh-XX"}, {"zz-ZZ"}, {"en;rm"}} {
		if _, err := NormalizeDocumentOCRLanguages(bad); !errors.Is(err, ErrDocumentInputInvalid) {
			t.Fatalf("NormalizeDocumentOCRLanguages(%v) err=%v, want ErrDocumentInputInvalid", bad, err)
		}
	}

	root := t.TempDir()
	digest := strings.Repeat("a", 64)
	bindings := []InvocationExactBinding{{
		RequirementID: DocumentSlot,
		ModelAssetID:  "tesseract-bundle",
		AbsolutePath:  filepath.Join(root, "eng.traineddata"),
		DeclaredFiles: []string{"eng.traineddata", "chi_sim.traineddata"},
	}}
	sources := []InvocationExactDependencySource{{
		DependencyFamily:       "python.package-set",
		ConsumerScope:          DocumentConsumerID,
		SelectedSourceRecordID: "doc-py-1",
		CanonicalRoot:          root,
		Version:                digest,
		Hashes:                 map[string]string{"profile_digest": digest, "driver_bundle_sha256": digest},
	}}

	// BCP-47 input maps cleanly to Tesseract codes in DocumentPlan.Languages.
	plan, err := OCRDriver.Plan(OCRDriver.Recipe, "windows/amd64", &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "page-1", Languages: []string{"en", "zh-CN"}},
		},
	}, []byte("png"), 640, 480, bindings, sources)
	if err != nil {
		t.Fatalf("OCRDriver.Plan BCP-47 failed: %v", err)
	}
	if !reflect.DeepEqual(plan.Languages, []string{"eng", "chi_sim"}) {
		t.Fatalf("plan.Languages = %v, want [eng chi_sim]", plan.Languages)
	}

	// Missing language in model returns ErrDocumentInputInvalid (AI_INPUT_INVALID).
	_, err = OCRDriver.Plan(OCRDriver.Recipe, "windows/amd64", &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "page-1", Languages: []string{"fr"}},
		},
	}, []byte("png"), 640, 480, bindings, sources)
	if !errors.Is(err, ErrDocumentInputInvalid) {
		t.Fatalf("missing language err=%v, want ErrDocumentInputInvalid", err)
	}

	// Missing Python execution profile stays a load error (NOT ErrDocumentInputInvalid).
	_, err = OCRDriver.Plan(OCRDriver.Recipe, "windows/amd64", &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "page-1", Languages: []string{"en"}},
		},
	}, []byte("png"), 640, 480, bindings, nil)
	if err == nil || errors.Is(err, ErrDocumentInputInvalid) {
		t.Fatalf("missing profile err=%v, want non-input load error", err)
	}
}
