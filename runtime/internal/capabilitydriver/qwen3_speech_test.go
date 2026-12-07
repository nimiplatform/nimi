package capabilitydriver

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestQwenTranscriptionCapturesBoundedVocabularyContext(t *testing.T) {
	root, digest := t.TempDir(), strings.Repeat("c", 64)
	binding := InvocationExactBinding{RequirementID: Qwen3ASRModelRequirementID, ModelAssetID: "fixture/asr", AbsolutePath: filepath.Join(root, "asr.safetensors"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}
	aligner := binding
	aligner.RequirementID, aligner.ModelAssetID, aligner.AbsolutePath = Qwen3ASRAlignerRequirementID, "fixture/aligner", filepath.Join(root, "aligner.safetensors")
	for _, driver := range []interface {
		PlanSpeechTranscribeInvocation(SpeechTranscribeInvocationInput) (*SpeechTranscribeInvocationPlan, error)
	}{Qwen3ASRDriver{}, Qwen3ASRTransformersDriver{}, Qwen3ASRAlignedDriver{}} {
		bindings := []InvocationExactBinding{binding}
		if _, aligned := driver.(Qwen3ASRAlignedDriver); aligned {
			bindings = append(bindings, aligner)
		}
		for _, context := range []string{"", "  OpenWhispr，专有词\n", strings.Repeat("词", 1365) + "."} {
			request := &runtimev1.SpeechTranscribeScenarioSpec{Prompt: context}
			plan, err := driver.PlanSpeechTranscribeInvocation(SpeechTranscribeInvocationInput{ExactBindings: bindings, Request: request, AudioBytes: []byte("declared audio")})
			if err != nil {
				t.Fatalf("%T: %v", driver, err)
			}
			request.Prompt = "changed after capture"
			if plan.Request().GetPrompt() != context {
				t.Fatalf("%T lost captured context", driver)
			}
		}
		for _, context := range []string{strings.Repeat("词", 1366), string([]byte{0xff})} {
			_, err := driver.PlanSpeechTranscribeInvocation(SpeechTranscribeInvocationInput{ExactBindings: bindings, Request: &runtimev1.SpeechTranscribeScenarioSpec{Prompt: context}, AudioBytes: []byte("declared audio")})
			failure, ok := err.(*InvocationError)
			if !ok || failure.Kind != InvocationFailureInvalidRequest {
				t.Fatalf("%T admitted invalid context: %v", driver, err)
			}
		}
	}
}

func TestQwen3TTSListsPresetVoicesFromExactSelectedModel(t *testing.T) {
	root := t.TempDir()
	entry := filepath.Join(root, "model.safetensors")
	if err := os.WriteFile(entry, []byte("model"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "config.json"), []byte(`{
  "talker_config": {
    "spk_id": {"serena": 3066, "uncle_fu": 3010},
    "codec_language_id": {"chinese": 2055, "beijing_dialect": 2074}
  }
}`), 0o600); err != nil {
		t.Fatal(err)
	}
	digest := strings.Repeat("a", 64)
	voices, err := (Qwen3TTSDriver{}).ListPresetVoices([]InvocationExactBinding{{
		RequirementID: Qwen3TTSModelRequirementID, ModelAssetID: "asset-1",
		AbsolutePath: entry, VerifiedContentID: "sha256:" + digest, EntrySHA256: digest,
	}})
	if err != nil {
		t.Fatalf("ListPresetVoices: %v", err)
	}
	if len(voices) != 2 || voices[0].VoiceID != "serena" || voices[0].Name != "Serena" || voices[1].Name != "Uncle Fu" {
		t.Fatalf("voices=%+v", voices)
	}
	if got := strings.Join(voices[0].SupportedLangs, ","); got != "beijing-dialect,chinese" {
		t.Fatalf("supported languages=%q", got)
	}
}

func TestQwen3SpeechProductionRegistryProjectsExactAssetKinds(t *testing.T) {
	tests := []struct {
		name         string
		contract     string
		identity     Identity
		requirement  string
		resourceKind string
		assetKind    runtimev1.LocalAssetKind
		artifactRole string
		features     []string
	}{
		{name: "tts", contract: AudioSynthesizeContract, identity: Identity{ImplementationID: Qwen3TTSImplementationID, DriverID: Qwen3TTSDriverID, DriverDialect: Qwen3TTSDriverDialect}, requirement: Qwen3TTSModelRequirementID, resourceKind: "tts", assetKind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS, artifactRole: "tts_model"},
		{name: "voice-reference", contract: VoiceCreateContract, identity: Identity{ImplementationID: Qwen3VoiceCreateImplementationID, DriverID: Qwen3TTSDriverID, DriverDialect: Qwen3VoiceCreateDriverDialect}, requirement: Qwen3VoiceCreateModelRequirementID, resourceKind: "tts", assetKind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS, artifactRole: Qwen3VoiceCloneArtifactRole, features: []string{"input.audio"}},
		{name: "voice-description", contract: VoiceCreateContract, identity: Identity{ImplementationID: Qwen3VoiceCreateImplementationID, DriverID: Qwen3TTSDriverID, DriverDialect: Qwen3VoiceCreateDriverDialect}, requirement: Qwen3VoiceCreateModelRequirementID, resourceKind: "tts", assetKind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS, artifactRole: Qwen3VoiceDesignArtifactRole, features: []string{"input.text"}},
		{name: "asr", contract: AudioTranscribeContract, identity: Identity{ImplementationID: Qwen3ASRImplementationID, DriverID: Qwen3ASRDriverID, DriverDialect: Qwen3ASRDriverDialect}, requirement: Qwen3ASRModelRequirementID, resourceKind: "stt", assetKind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_STT, artifactRole: "stt_model"},
		{name: "asr-transformers", contract: AudioTranscribeContract, identity: Identity{ImplementationID: Qwen3ASRTransformersImplementationID, DriverID: Qwen3ASRTransformersDriverID, DriverDialect: Qwen3ASRTransformersDriverDialect}, requirement: Qwen3ASRModelRequirementID, resourceKind: "stt", assetKind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_STT, artifactRole: "stt_transformers_model"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			driver, reason := NewProductionRegistry().Resolve(test.contract, test.identity)
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
				t.Fatalf("Resolve reason=%v driver=%T", reason, driver)
			}
			requirements, reason := driver.Interpret(InterpretInput{SupportedFeatures: test.features})
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) != 1 || requirements[0].GetRequirementId() != test.requirement || requirements[0].GetResourceKind() != test.resourceKind {
				t.Fatalf("Interpret reason=%v requirements=%+v", reason, requirements)
			}
			binding := &ModelAssetExactBinding{RequirementId: test.requirement, ModelAssetId: "asset", VerifiedContentId: "sha256:" + strings.Repeat("a", 64), EntrySha256: strings.Repeat("a", 64)}
			asset := ModelAssetDescriptor{ModelAssetID: "asset", VerifiedContentID: binding.GetVerifiedContentId(), EntrySHA256: binding.GetEntrySha256(), Kind: test.assetKind, Engine: "speech", ArtifactRoles: []string{test.artifactRole}}
			if reason := driver.ValidateBinding(requirements[0], binding, asset); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
				t.Fatalf("ValidateBinding reason=%v", reason)
			}
			projection, reason := driver.ProjectModelAssetBinding(ModelAssetBindingInput{
				Requirement: requirements[0], Binding: binding,
				Entry: ModelAssetFileFact{RelativePath: "model.safetensors", SizeBytes: 64, FormatProbe: safetensorsProbeForTest([]byte(`{"model.weight":{"dtype":"F16","shape":[1],"data_offsets":[0,2]}}`))},
			})
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || projection.Descriptor.Kind != test.assetKind ||
				projection.Descriptor.ModelAssetID != binding.GetModelAssetId() || !contains(projection.Descriptor.ArtifactRoles, test.artifactRole) {
				t.Fatalf("ProjectModelAssetBinding reason=%v projection=%+v", reason, projection)
			}
		})
	}
}

func TestQwen3VoiceCreateProjectsOnlyMatchingDataRecipes(t *testing.T) {
	driver := Qwen3VoiceCreateDriver{}
	for _, test := range []struct {
		recipeID string
		feature  string
		role     string
	}{
		{recipeID: Qwen3VoiceCloneRecipeID, feature: "input.audio", role: Qwen3VoiceCloneArtifactRole},
		{recipeID: Qwen3VoiceDesignRecipeID, feature: "input.text", role: Qwen3VoiceDesignArtifactRole},
	} {
		requirements, reason := driver.ProjectRecipe(test.recipeID, nil, []string{test.feature})
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) != 1 ||
			requirements[0].GetRequirementId() != Qwen3VoiceCreateModelRequirementID ||
			requirements[0].GetCompatibilityConstraints().GetFields()["artifact_role"].GetStringValue() != test.role {
			t.Fatalf("ProjectRecipe(%q) reason=%v requirements=%+v", test.recipeID, reason, requirements)
		}
	}
	if _, reason := driver.ProjectRecipe(Qwen3VoiceCloneRecipeID, nil, []string{"input.text"}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED {
		t.Fatalf("clone recipe admitted design feature: %v", reason)
	}
	if _, reason := driver.ProjectRecipe("unknown", nil, []string{"input.audio"}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID {
		t.Fatalf("unknown voice recipe reason=%v", reason)
	}
}

func TestQwen3VoiceCreatePlansTypedSourceWithoutChangingSelection(t *testing.T) {
	digest := strings.Repeat("e", 64)
	binding := InvocationExactBinding{
		RequirementID:     Qwen3VoiceCreateModelRequirementID,
		ModelAssetID:      "catalog/qwen3-voice",
		AbsolutePath:      filepath.Join(t.TempDir(), "model.safetensors"),
		VerifiedContentID: "sha256:" + digest,
		EntrySHA256:       digest,
	}
	tests := []struct {
		name            string
		feature         string
		request         *runtimev1.VoiceCreateScenarioSpec
		refBytes        []byte
		refMIME         string
		workflowModelID string
	}{
		{name: "reference-audio", feature: "input.audio", workflowModelID: "qwen3-local-voice-clone", request: &runtimev1.VoiceCreateScenarioSpec{Source: &runtimev1.VoiceCreateScenarioSpec_ReferenceAudio{ReferenceAudio: &runtimev1.VoiceV2VInput{Text: "hello"}}}, refBytes: []byte("audio"), refMIME: "audio/wav"},
		{name: "text-description", feature: "input.text", workflowModelID: "qwen3-local-voice-design", request: &runtimev1.VoiceCreateScenarioSpec{Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{InstructionText: "warm narrator", PreviewText: "hello"}}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			plan, err := (Qwen3VoiceCreateDriver{}).PlanVoiceCreateInvocation(VoiceCreateInvocationInput{ExactBindings: []InvocationExactBinding{binding}, SupportedFeatures: []string{test.feature}, Request: test.request, ReferenceAudioBytes: test.refBytes, ReferenceAudioMIME: test.refMIME})
			if err != nil || plan == nil || plan.ModelAssetID() != binding.ModelAssetID || plan.DriverID() != Qwen3TTSDriverID || plan.SourceFeature() != test.feature || plan.WorkflowModelID() != test.workflowModelID {
				t.Fatalf("plan=%+v error=%v", plan, err)
			}
		})
	}
	_, err := (Qwen3VoiceCreateDriver{}).PlanVoiceCreateInvocation(VoiceCreateInvocationInput{ExactBindings: []InvocationExactBinding{binding}, SupportedFeatures: []string{"input.text"}, Request: tests[0].request, ReferenceAudioBytes: tests[0].refBytes, ReferenceAudioMIME: tests[0].refMIME})
	if invocation, ok := err.(*InvocationError); !ok || invocation.Kind != InvocationFailureUnsupported {
		t.Fatalf("mismatched selected feature error=%T %v", err, err)
	}
}

func TestQwen3SpeechPlansCaptureExactModelAndAudio(t *testing.T) {
	digest := strings.Repeat("b", 64)
	root := t.TempDir()
	ttsBinding := InvocationExactBinding{RequirementID: Qwen3TTSModelRequirementID, ModelAssetID: "catalog/tts-model", AbsolutePath: filepath.Join(root, "tts", "model.safetensors"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}
	ttsPlan, err := (Qwen3TTSDriver{}).PlanSpeechSynthesizeInvocation(SpeechSynthesizeInvocationInput{
		RecipeID:      Qwen3TTSBaseRecipeID,
		ExactBindings: []InvocationExactBinding{ttsBinding},
		Request: &runtimev1.SpeechSynthesizeScenarioSpec{
			Text: "hello", AudioFormat: "wav", TimingMode: runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_NONE,
			VoiceRef: &runtimev1.VoiceReference{
				Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF,
				Reference: &runtimev1.VoiceReference_ProviderVoiceRef{ProviderVoiceRef: "captured-voice-workflow-handle"},
			},
		},
	})
	if err != nil || ttsPlan.ModelAssetID() != "catalog/tts-model" || ttsPlan.Request().GetText() != "hello" ||
		ttsPlan.Request().GetTimingMode() != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_NONE {
		t.Fatalf("TTS plan=%+v error=%v", ttsPlan, err)
	}
	if mode := (Qwen3TTSDriver{}).SpeechStreamMode(); mode != SpeechStreamSimulated {
		t.Fatalf("Qwen3-TTS stream mode=%q", mode)
	}

	audio := []byte("captured-audio")
	asrBinding := InvocationExactBinding{RequirementID: Qwen3ASRModelRequirementID, ModelAssetID: "catalog/asr-model", AbsolutePath: filepath.Join(root, "asr", "model.safetensors"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}
	asrPlan, err := (Qwen3ASRDriver{}).PlanSpeechTranscribeInvocation(SpeechTranscribeInvocationInput{
		ExactBindings: []InvocationExactBinding{asrBinding},
		Request:       &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav"},
		AudioBytes:    audio,
		MIMEType:      "audio/wav",
	})
	audio[0] = 'X'
	if err != nil || asrPlan.DriverID() != Qwen3ASRDriverID || asrPlan.ModelAssetID() != "catalog/asr-model" || !reflect.DeepEqual(asrPlan.AudioBytes(), []byte("captured-audio")) || asrPlan.MIMEType() != "audio/wav" {
		t.Fatalf("ASR plan=%+v error=%v", asrPlan, err)
	}
	transformersPlan, err := (Qwen3ASRTransformersDriver{}).PlanSpeechTranscribeInvocation(SpeechTranscribeInvocationInput{
		ExactBindings: []InvocationExactBinding{asrBinding},
		Request:       &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav"},
		AudioBytes:    []byte("captured-audio"),
		MIMEType:      "audio/wav",
	})
	if err != nil || transformersPlan.DriverID() != Qwen3ASRTransformersDriverID {
		t.Fatalf("Transformers ASR plan=%+v error=%v", transformersPlan, err)
	}
}

func TestQwen3SpeechDriversFailClosedOnUnimplementedOptions(t *testing.T) {
	digest := strings.Repeat("c", 64)
	root := t.TempDir()
	ttsBinding := InvocationExactBinding{RequirementID: Qwen3TTSModelRequirementID, ModelAssetID: "catalog/tts", AbsolutePath: filepath.Join(root, "tts.safetensors"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}
	_, err := (Qwen3TTSDriver{}).PlanSpeechSynthesizeInvocation(SpeechSynthesizeInvocationInput{
		RecipeID:      Qwen3TTSBaseRecipeID,
		ExactBindings: []InvocationExactBinding{ttsBinding},
		Request:       &runtimev1.SpeechSynthesizeScenarioSpec{Text: "hello", Speed: testFloat32(1)},
	})
	if invocation, ok := err.(*InvocationError); !ok || invocation.Kind != InvocationFailureUnsupported {
		t.Fatalf("TTS option error=%T %v", err, err)
	}
	_, err = (Qwen3TTSDriver{}).PlanSpeechSynthesizeInvocation(SpeechSynthesizeInvocationInput{
		RecipeID:      Qwen3TTSBaseRecipeID,
		ExactBindings: []InvocationExactBinding{ttsBinding},
		Request: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "hello", VoiceRef: &runtimev1.VoiceReference{
			Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET,
			Reference: &runtimev1.VoiceReference_VoiceAssetId{
				VoiceAssetId: "voice-asset-1",
			},
		}},
	})
	if invocation, ok := err.(*InvocationError); !ok || invocation.Kind != InvocationFailureUnsupported {
		t.Fatalf("TTS voice asset error=%T %v", err, err)
	}
	_, err = (Qwen3ASRDriver{}).PlanSpeechTranscribeInvocation(SpeechTranscribeInvocationInput{
		ExactBindings: []InvocationExactBinding{{RequirementID: Qwen3ASRModelRequirementID, ModelAssetID: "catalog/asr", AbsolutePath: filepath.Join(root, "asr.safetensors"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}},
		Request:       &runtimev1.SpeechTranscribeScenarioSpec{Diarization: testBool(true)},
		AudioBytes:    []byte("audio"),
	})
	if invocation, ok := err.(*InvocationError); !ok || invocation.Kind != InvocationFailureUnsupported {
		t.Fatalf("ASR option error=%T %v", err, err)
	}
}

func TestQwen3WorkflowRecipesRequireExplicitVoiceBeforeHostDispatch(t *testing.T) {
	digest := strings.Repeat("d", 64)
	binding := InvocationExactBinding{RequirementID: Qwen3TTSModelRequirementID, ModelAssetID: "catalog/tts", AbsolutePath: filepath.Join(t.TempDir(), "tts.safetensors"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}
	for _, recipeID := range []string{Qwen3TTSBaseRecipeID, Qwen3TTSVoiceDesignRecipeID} {
		for _, voiceRef := range []*runtimev1.VoiceReference{
			nil,
			{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_UNSPECIFIED},
			{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET, Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: "vivian"}},
		} {
			_, err := (Qwen3TTSDriver{}).PlanSpeechSynthesizeInvocation(SpeechSynthesizeInvocationInput{
				RecipeID: recipeID, ExactBindings: []InvocationExactBinding{binding},
				Request: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "hello", VoiceRef: voiceRef},
			})
			if invocation, ok := err.(*InvocationError); !ok || invocation.Kind != InvocationFailureVoiceInput {
				t.Fatalf("recipe=%s voice_ref=%+v error=%T %v, want voice-input failure", recipeID, voiceRef, err, err)
			}
		}
		plan, err := (Qwen3TTSDriver{}).PlanSpeechSynthesizeInvocation(SpeechSynthesizeInvocationInput{
			RecipeID: recipeID, ExactBindings: []InvocationExactBinding{binding},
			Request: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "hello", VoiceRef: &runtimev1.VoiceReference{
				Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF,
				Reference: &runtimev1.VoiceReference_ProviderVoiceRef{ProviderVoiceRef: "captured-voice-workflow-handle"},
			}},
		})
		if err != nil || plan.Request().GetVoiceRef().GetProviderVoiceRef() == "" {
			t.Fatalf("recipe=%s workflow voice plan=%+v err=%v", recipeID, plan, err)
		}
	}
	plan, err := (Qwen3TTSDriver{}).PlanSpeechSynthesizeInvocation(SpeechSynthesizeInvocationInput{
		RecipeID: Qwen3TTSCustomVoiceRecipeID, ExactBindings: []InvocationExactBinding{binding},
		Request: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "hello", VoiceRef: &runtimev1.VoiceReference{
			Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
			Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: "vivian"},
		}},
	})
	if err != nil || plan.Request().GetVoiceRef().GetPresetVoiceId() != "vivian" {
		t.Fatalf("CustomVoice preset plan=%+v err=%v", plan, err)
	}
}

func TestQwen3ASRDriversRejectTimestampsAtAdmission(t *testing.T) {
	digest := strings.Repeat("d", 64)
	binding := InvocationExactBinding{
		RequirementID: Qwen3ASRModelRequirementID, ModelAssetID: "catalog/asr",
		AbsolutePath: filepath.Join(t.TempDir(), "asr.safetensors"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest,
	}
	for _, test := range []struct {
		name string
		plan func(SpeechTranscribeInvocationInput) (*SpeechTranscribeInvocationPlan, error)
	}{
		{name: "package-native", plan: (Qwen3ASRDriver{}).PlanSpeechTranscribeInvocation},
		{name: "transformers-native", plan: (Qwen3ASRTransformersDriver{}).PlanSpeechTranscribeInvocation},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := test.plan(SpeechTranscribeInvocationInput{
				ExactBindings: []InvocationExactBinding{binding}, Request: &runtimev1.SpeechTranscribeScenarioSpec{Timestamps: testBool(true)}, AudioBytes: []byte("audio"),
			})
			if invocation, ok := err.(*InvocationError); !ok || invocation.Kind != InvocationFailureUnsupported {
				t.Fatalf("timestamps admission error=%T %v", err, err)
			}
		})
	}
}

func TestQwen3ASRDriversRejectJSONResponseFormat(t *testing.T) {
	digest := strings.Repeat("d", 64)
	binding := InvocationExactBinding{
		RequirementID:     Qwen3ASRModelRequirementID,
		ModelAssetID:      "catalog/asr",
		AbsolutePath:      filepath.Join(t.TempDir(), "asr.safetensors"),
		VerifiedContentID: "sha256:" + digest,
		EntrySHA256:       digest,
	}
	for _, test := range []struct {
		name string
		plan func(SpeechTranscribeInvocationInput) (*SpeechTranscribeInvocationPlan, error)
	}{
		{name: "package-native", plan: (Qwen3ASRDriver{}).PlanSpeechTranscribeInvocation},
		{name: "transformers-native", plan: (Qwen3ASRTransformersDriver{}).PlanSpeechTranscribeInvocation},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := test.plan(SpeechTranscribeInvocationInput{
				ExactBindings: []InvocationExactBinding{binding},
				Request:       &runtimev1.SpeechTranscribeScenarioSpec{ResponseFormat: "json"},
				AudioBytes:    []byte("audio"),
			})
			if invocation, ok := err.(*InvocationError); !ok || invocation.Kind != InvocationFailureUnsupported {
				t.Fatalf("JSON response format error=%T %v", err, err)
			}
		})
	}
}
