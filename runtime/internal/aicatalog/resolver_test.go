package catalog

import (
	"slices"
	"strings"
	"testing"

	runtimecatalog "github.com/nimiplatform/nimi/runtime/catalog"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestResolveVoicesDashScopeModel(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	result, err := resolver.ResolveVoices("dashscope", "qwen3-tts-flash")
	if err != nil {
		t.Fatalf("ResolveVoices: %v", err)
	}
	if result.Source != SourceBuiltinSnapshot {
		t.Fatalf("unexpected source: %s", result.Source)
	}
	if len(result.Voices) == 0 {
		t.Fatalf("expected non-empty voices")
	}
	foundCherry := false
	for _, voice := range result.Voices {
		if voice.VoiceID == "cherry" {
			foundCherry = true
		}
		if voice.VoiceID == "Haruto" {
			t.Fatalf("dashscope catalog must not include Haruto")
		}
		if voice.VoiceID == voice.Name {
			t.Fatalf("expected canonical voice_id distinct from display name, got=%q", voice.VoiceID)
		}
	}
	if !foundCherry {
		t.Fatalf("expected cherry in built-in voice catalog")
	}
}

func TestDashScopeCosyVoiceCatalogAdmitsNativeStreamTTSOnlyForRealtimeCapableRoutes(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	cosyVoice, err := resolver.ResolveModelEntry("dashscope", "cosyvoice-v3-flash")
	if err != nil {
		t.Fatalf("ResolveModelEntry(cosyvoice-v3-flash): %v", err)
	}
	if cosyVoice.Profile == nil || !cosyVoice.Profile.SupportsNativeStreamTTS {
		t.Fatalf("cosyvoice-v3-flash must advertise native WebSocket TTS stream support")
	}

	batchQwen, err := resolver.ResolveModelEntry("dashscope", "qwen3-tts-flash")
	if err != nil {
		t.Fatalf("ResolveModelEntry(qwen3-tts-flash): %v", err)
	}
	if batchQwen.Profile != nil && batchQwen.Profile.SupportsNativeStreamTTS {
		t.Fatalf("non-realtime qwen3-tts-flash must not advertise native stream support")
	}
}

func TestSupportsFeatureUsesExactModelFeatures(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	supported, err := resolver.SupportsFeature("openai", "gpt-6-luna", " INPUT.IMAGE ")
	if err != nil {
		t.Fatalf("SupportsFeature: %v", err)
	}
	if !supported {
		t.Fatal("gpt-6-luna should support input.image from its catalog row")
	}

	supported, err = resolver.SupportsFeature("openai", "gpt-6-luna", "vision")
	if err != nil {
		t.Fatalf("SupportsFeature alias check: %v", err)
	}
	if supported {
		t.Fatal("feature aliases must not be inferred")
	}
}

func TestCatalogSourceRefRejectsInvalidInventoryObservation(t *testing.T) {
	tests := []SourceRef{
		{SourceKind: "internal_note", URL: "https://provider.example/models", RetrievedAt: "2026-08-09", Note: "Authenticated non-public observation."},
		{SourceKind: "authenticated_provider_inventory", URL: "https://provider.example", RetrievedAt: "2026-08-09", Note: "Authenticated non-public observation."},
		{SourceKind: "authenticated_provider_inventory", URL: "https://provider.example/models", RetrievedAt: "2026-08-09", Note: "Authenticated non-public observation."},
		{SourceKind: "authenticated_provider_inventory", URL: "https://provider.example/models", RetrievedAt: "not-a-date", Note: "Authenticated non-public observation."},
		{SourceKind: "authenticated_provider_inventory", URL: "https://provider.example/models", RetrievedAt: "2026-08-09", Note: "Private inventory."},
	}
	for _, sourceRef := range tests {
		if err := validateCatalogSourceRef("openai", sourceRef); err == nil {
			t.Fatalf("expected invalid source_ref to be rejected: %#v", sourceRef)
		}
	}
}

func TestCatalogSourceRefRejectsRetiredPrivateCodexInventory(t *testing.T) {
	sourceRef := SourceRef{
		SourceKind:  "authenticated_provider_inventory",
		URL:         "https://chatgpt.com/backend-api/codex/models?client_version=1.0.0",
		RetrievedAt: "2026-08-09",
		Note:        "Authenticated non-public provider inventory observation.",
	}
	for _, provider := range []string{"openai_codex", "openai_chatgpt_plan", "dashscope"} {
		if err := validateCatalogSourceRef(provider, sourceRef); err == nil {
			t.Fatalf("retired private Codex inventory accepted as a %s catalog source", provider)
		}
	}
}

func TestResolveAPIModelIDVolcengineAliasesUseCanonical(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	tests := []struct {
		name  string
		alias string
		want  string
	}{
		{
			name:  "text alias",
			alias: "doubao-seed-2.1-pro",
			want:  "doubao-seed-2-1-pro-260915",
		},
		{
			name:  "video alias",
			alias: "seedance-2.5",
			want:  "doubao-seedance-2-5-260628",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := resolver.ResolveAPIModelID("volcengine", tt.alias); got != tt.want {
				t.Fatalf("ResolveAPIModelID(volcengine, %q) = %q, want %q", tt.alias, got, tt.want)
			}
		})
	}
}

func TestResolveVoicesRejectsDroppedDashScopeQwenTTSAlias(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	_, err = resolver.ResolveVoices("dashscope", "qwen-tts")
	if err == nil {
		t.Fatalf("expected qwen-tts to be rejected")
	}
	if err != ErrModelNotFound {
		t.Fatalf("expected ErrModelNotFound, got: %v", err)
	}
}

func TestResolveVoicesVolcengineOpenSpeechCanonicalModels(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	models, _, listErr := resolver.ListModelsForProvider("volcengine_openspeech")
	if listErr != nil {
		t.Fatalf("ListModelsForProvider(volcengine_openspeech): %v", listErr)
	}
	if len(models) == 0 {
		t.Fatal("expected non-empty volcengine_openspeech models")
	}

	for modelID, count := range map[string]int{"seed-tts-1.0": 2, "seed-tts-2.0": 5} {
		result, err := resolver.ResolveVoices("volcengine_openspeech", modelID)
		if err != nil {
			t.Fatalf("ResolveVoices(%s): %v", modelID, err)
		}
		if len(result.Voices) != count {
			t.Fatalf("expected %d voices for %s, got=%d", count, modelID, len(result.Voices))
		}
	}
	for _, old := range []string{"volc.service_type.10029", "doubao-tts"} {
		if _, err := resolver.ResolveVoices("volcengine_openspeech", old); err == nil {
			t.Fatal("old synthetic target retained", old)
		}
	}
}

func TestParseProviderDocumentYAMLRejectsFilenameProviderInference(t *testing.T) {
	raw := []byte(`schema_version: 4
catalog_version: test-v1
models:
  - model_id: gpt-test
    capabilities: [text.generate]
`)
	if _, err := parseProviderDocumentYAML(raw, "openai.yaml"); err == nil || !strings.Contains(err.Error(), "provider is required") {
		t.Fatalf("missing explicit provider error = %v", err)
	}
}

func TestParseProviderDocumentYAMLPreservesDashScopeCanonicalVoiceIDs(t *testing.T) {
	raw, err := runtimecatalog.CloudProvidersFS.ReadFile("cloud/dashscope.yaml")
	if err != nil {
		t.Fatalf("ReadFile(dashscope.yaml): %v", err)
	}

	doc, err := parseProviderDocumentYAML(raw, "dashscope.yaml")
	if err != nil {
		t.Fatalf("parseProviderDocumentYAML: %v", err)
	}

	foundArthur := false
	foundCherry := false
	for _, voice := range doc.Voices {
		switch voice.Name {
		case "Arthur":
			foundArthur = true
			if voice.VoiceID != "arthur" {
				t.Fatalf("expected Arthur voice_id=arthur, got=%q", voice.VoiceID)
			}
		case "Cherry":
			foundCherry = true
			if voice.VoiceID != "cherry" {
				t.Fatalf("expected Cherry voice_id=cherry, got=%q", voice.VoiceID)
			}
		}
	}
	if !foundArthur {
		t.Fatal("expected Arthur in dashscope provider document")
	}
	if !foundCherry {
		t.Fatal("expected Cherry in dashscope provider document")
	}
}

func TestCloudResolverLoadsOpenProvidersAndExcludesLocalPlane(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	for _, openProvider := range []string{"openai_compatible", "nimillm"} {
		models, _, listErr := resolver.ListModelsForProvider(openProvider)
		if listErr != nil {
			t.Fatalf("ListModelsForProvider(%s): %v", openProvider, listErr)
		}
		if len(models) != 0 {
			t.Fatalf("expected open provider %s to have 0 static models, got %d", openProvider, len(models))
		}
	}

	if _, _, err := resolver.ListModelsForProvider("local"); err != ErrProviderUnsupported {
		t.Fatalf("expected Cloud resolver to reject local plane with ErrProviderUnsupported, got %v", err)
	}
	if _, err := resolver.ResolveModelEntry("local", "qwen3-tts-local"); err != ErrModelNotFound {
		t.Fatalf("expected Cloud resolver to exclude local models, got %v", err)
	}
}

func TestResolveVoicesElevenLabsModel(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	result, err := resolver.ResolveVoices("elevenlabs", "eleven_multilingual_v2")
	if err != nil {
		t.Fatalf("ResolveVoices: %v", err)
	}
	if result.Source != SourceBuiltinSnapshot {
		t.Fatalf("unexpected source: %s", result.Source)
	}
	if len(result.Voices) == 0 {
		t.Fatalf("expected non-empty elevenlabs voices")
	}
	foundRachel := false
	for _, voice := range result.Voices {
		if voice.VoiceID == "21m00Tcm4TlvDq8ikWAM" {
			foundRachel = true
		}
	}
	if !foundRachel {
		t.Fatalf("expected Rachel in built-in elevenlabs voice catalog")
	}
}

func TestResolveVoicesRequiresExplicitProvider(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}
	if _, err := resolver.ResolveVoices("", "qwen3-tts-flash"); err != ErrModelNotFound {
		t.Fatalf("provider-less ResolveVoices error = %v, want ErrModelNotFound", err)
	}
}

func TestResolveVoicesMissingModelReturnsErrModelNotFound(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}
	_, err = resolver.ResolveVoices("dashscope", "qwen3-tts-non-existent")
	if err == nil {
		t.Fatalf("expected ErrModelNotFound")
	}
	if err != ErrModelNotFound {
		t.Fatalf("expected ErrModelNotFound, got: %v", err)
	}
}

func TestResolveVoiceWorkflowDashScope(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	resolved, err := resolver.ResolveVoiceWorkflow("dashscope", "qwen-audio-3.1-tts-plus", "reference_audio")
	if err != nil {
		t.Fatalf("ResolveVoiceWorkflow: %v", err)
	}
	if resolved.Provider != "dashscope" {
		t.Fatalf("provider mismatch: got=%s", resolved.Provider)
	}
	if resolved.WorkflowType != "reference_audio" {
		t.Fatalf("workflow type mismatch: got=%s", resolved.WorkflowType)
	}
	if strings.TrimSpace(resolved.WorkflowModelID) == "" {
		t.Fatalf("workflow model id must be set")
	}
	if got := strings.TrimSpace(resolved.ModelID); got != "qwen-audio-3.1-tts-plus" {
		t.Fatalf("model id mismatch: got=%q", got)
	}
	if got := strings.TrimSpace(resolved.WorkflowFamily); got != "cosyvoice" {
		t.Fatalf("workflow family mismatch: got=%q", got)
	}
	if got := strings.TrimSpace(resolved.HandlePolicyID); got != "dashscope_provider_persistent_default" {
		t.Fatalf("handle policy mismatch: got=%q", got)
	}
	if got := strings.TrimSpace(resolved.HandlePolicyDeleteSemantics); got != "best_effort_provider_delete" {
		t.Fatalf("delete semantics mismatch: got=%q", got)
	}
	if !resolved.RuntimeReconciliationRequired {
		t.Fatalf("expected runtime reconciliation requirement")
	}
}

func TestDashScopeRetiredQwenTTSTargetsAreUnavailable(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	for _, model := range []string{"qwen3-tts-vc", "qwen3-tts-vc-2026-01-22", "qwen3-tts-vc-realtime-2026-01-15", "qwen3-tts-vc-realtime-2025-11-27", "qwen3-tts-vd", "qwen3-tts-vd-2026-01-26", "qwen3-tts-vd-realtime-2026-01-15", "qwen3-tts-vd-realtime-2025-12-16", "qwen3-tts-instruct-flash", "qwen3-tts-instruct-flash-2026-01-26", "qwen3-tts-instruct-flash-realtime", "qwen3-tts-instruct-flash-realtime-2026-01-22", "qwen3-tts-flash-2025-09-18", "qwen3-tts-flash-2025-11-27", "qwen3-tts-flash-realtime-2025-09-18", "qwen3-tts-flash-realtime-2025-11-27"} {
		t.Run(model, func(t *testing.T) {
			if _, err := resolver.ResolveModelEntry("dashscope", model); err != ErrModelNotFound {
				t.Fatalf("retired target remains admitted: %v", err)
			}
			if _, err := resolver.ResolveVoiceWorkflow("dashscope", model, "reference_audio"); err != ErrModelNotFound {
				t.Fatalf("retired workflow remains admitted: %v", err)
			}
		})
	}
	for _, model := range []string{"qwen3-tts-flash", "qwen-audio-3.1-tts-flash", "qwen-audio-3.1-tts-plus", "cosyvoice-v3.5-plus"} {
		if supported, err := resolver.SupportsScenario("dashscope", model, runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE); err != nil || !supported {
			t.Fatalf("active synthesis %s lost: %v", model, err)
		}
	}
}

func TestDashScopeQwenAudioVoiceWorkflowKeepsInputAndSynthesisCompatibility(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	for _, model := range []string{"qwen-audio-3.1-tts-plus", "qwen-audio-3.1-tts-flash"} {
		clone, err := resolver.ResolveVoiceWorkflow("dashscope", model, "reference_audio")
		if err != nil {
			t.Fatal(err)
		}
		options := clone.RequestOptions
		if clone.ModelID != model || clone.APIModelID != "" || clone.WorkflowModelID != "voice-enrollment-qwen-audio-clone" || options == nil || options.ReferenceAudioURIInput == nil || !*options.ReferenceAudioURIInput || options.ReferenceAudioBytesInput == nil || *options.ReferenceAudioBytesInput || options.TextPromptMode != "unsupported" {
			t.Fatalf("clone must preserve exact target and URL-only admission: %+v", clone)
		}
		if slices.Contains(options.AllowedReferenceAudioMimeTypes, "audio/flac") {
			t.Fatal("latest clone does not admit FLAC")
		}
		design, err := resolver.ResolveVoiceWorkflow("dashscope", model, "text_description")
		if err != nil || design.ModelID != model || design.APIModelID != "" || design.WorkflowModelID != "voice-enrollment-design" {
			t.Fatalf("design target: %+v %v", design, err)
		}
		entry, err := resolver.ResolveModelEntry("dashscope", model)
		if err != nil || entry.Profile == nil || !entry.Profile.SupportsNativeStreamTTS || entry.WireDialectOverrides["audio.synthesize"] != "dashscope.tts_ws" {
			t.Fatalf("synthesis target: %+v %v", entry, err)
		}
		presets, err := resolver.ResolveVoices("dashscope", model)
		if err != nil || len(presets.Voices) == 0 {
			t.Fatalf("no system voices for %s: %v", model, err)
		}
		for _, voice := range presets.Voices {
			if !strings.HasSuffix(voice.VoiceID, "_v3.1") {
				t.Fatalf("%s lists a voice from a different generation: %q", model, voice.VoiceID)
			}
		}
	}
}

func TestResolveVoiceWorkflowElevenLabsClone(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	resolved, err := resolver.ResolveVoiceWorkflow("elevenlabs", "eleven_multilingual_sts_v2", "reference_audio")
	if err != nil {
		t.Fatalf("ResolveVoiceWorkflow: %v", err)
	}
	if resolved.Provider != "elevenlabs" {
		t.Fatalf("provider mismatch: got=%s", resolved.Provider)
	}
	if resolved.WorkflowType != "reference_audio" {
		t.Fatalf("workflow type mismatch: got=%s", resolved.WorkflowType)
	}
	if resolved.WorkflowModelID != "elevenlabs-voice-clone" {
		t.Fatalf("unexpected workflow model id: %s", resolved.WorkflowModelID)
	}
	if got := strings.TrimSpace(resolved.WorkflowFamily); got != "elevenlabs" {
		t.Fatalf("workflow family mismatch: got=%q", got)
	}
	if got := strings.TrimSpace(resolved.HandlePolicyID); got != "elevenlabs_provider_persistent_default" {
		t.Fatalf("handle policy mismatch: got=%q", got)
	}
}

func TestResolveVoiceWorkflowElevenLabsDesignUsesDedicatedModels(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	resolved, err := resolver.ResolveVoiceWorkflow("elevenlabs", "eleven_ttv_v3", "text_description")
	if err != nil {
		t.Fatalf("ResolveVoiceWorkflow: %v", err)
	}
	if resolved.Provider != "elevenlabs" {
		t.Fatalf("provider mismatch: got=%s", resolved.Provider)
	}
	if resolved.WorkflowType != "text_description" {
		t.Fatalf("workflow type mismatch: got=%s", resolved.WorkflowType)
	}
	if resolved.WorkflowModelID != "elevenlabs-voice-design" {
		t.Fatalf("unexpected workflow model id: %s", resolved.WorkflowModelID)
	}

	_, err = resolver.ResolveVoiceWorkflow("elevenlabs", "eleven_multilingual_v2", "text_description")
	if err == nil {
		t.Fatalf("expected ordinary ElevenLabs TTS model to reject voice_design")
	}
	if err != ErrVoiceWorkflowUnsupported {
		t.Fatalf("expected ErrVoiceWorkflowUnsupported, got=%v", err)
	}
}

func TestResolveVoiceWorkflowDesignOnlyModelRejectsClone(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	_, err = resolver.ResolveVoiceWorkflow("elevenlabs", "eleven_ttv_v3", "reference_audio")
	if err == nil {
		t.Fatalf("expected design-only model to reject voice_clone")
	}
	if err != ErrVoiceWorkflowUnsupported {
		t.Fatalf("expected ErrVoiceWorkflowUnsupported, got=%v", err)
	}
}

func TestResolveVoiceWorkflowFishAudioClone(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	resolved, err := resolver.ResolveVoiceWorkflow("fish_audio", "s1", "reference_audio")
	if err != nil {
		t.Fatalf("ResolveVoiceWorkflow: %v", err)
	}
	if resolved.Provider != "fish_audio" {
		t.Fatalf("provider mismatch: got=%s", resolved.Provider)
	}
	if resolved.WorkflowType != "reference_audio" {
		t.Fatalf("workflow type mismatch: got=%s", resolved.WorkflowType)
	}
	if resolved.WorkflowModelID != "fish-audio-create-model" {
		t.Fatalf("unexpected workflow model id: %s", resolved.WorkflowModelID)
	}
}

func TestResolveVoiceWorkflowCloneOnlyModelRejectsDesign(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	_, err = resolver.ResolveVoiceWorkflow("fish_audio", "s1", "text_description")
	if err == nil {
		t.Fatalf("expected clone-only model to reject voice_design")
	}
	if err != ErrVoiceWorkflowUnsupported {
		t.Fatalf("expected ErrVoiceWorkflowUnsupported, got=%v", err)
	}
}

func TestResolveVoiceWorkflowStepFunClone(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	resolved, err := resolver.ResolveVoiceWorkflow("stepfun", "step-tts-2", "reference_audio")
	if err != nil {
		t.Fatalf("ResolveVoiceWorkflow: %v", err)
	}
	if resolved.Provider != "stepfun" {
		t.Fatalf("provider mismatch: got=%s", resolved.Provider)
	}
	if resolved.WorkflowType != "reference_audio" {
		t.Fatalf("workflow type mismatch: got=%s", resolved.WorkflowType)
	}
	if resolved.WorkflowModelID != "stepfun-voice-clone" {
		t.Fatalf("unexpected workflow model id: %s", resolved.WorkflowModelID)
	}
	if resolved.RequestOptions == nil {
		t.Fatalf("expected workflow request options")
	}
	if got := strings.TrimSpace(resolved.RequestOptions.TextPromptMode); got != "required" {
		t.Fatalf("text prompt mode mismatch: got=%q", got)
	}
}

func TestResolveVoiceWorkflowUnsupportedReturnsError(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	_, err = resolver.ResolveVoiceWorkflow("dashscope", "qwen3-tts-flash", "reference_audio")
	if err == nil {
		t.Fatalf("expected voice workflow unsupported error")
	}
	if err != ErrVoiceWorkflowUnsupported {
		t.Fatalf("expected ErrVoiceWorkflowUnsupported, got=%v", err)
	}
}

func TestSupportsScenarioVoiceWorkflowUsesBindings(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	supported, err := resolver.SupportsScenario("dashscope", "qwen-audio-3.1-tts-plus", runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE)
	if err != nil {
		t.Fatalf("SupportsScenario voice cloning: %v", err)
	}
	if !supported {
		t.Fatalf("expected voice cloning to be supported for dashscope/qwen-audio-3.1-tts-plus")
	}

	supported, err = resolver.SupportsFeature("dashscope", "qwen-audio-3.1-tts-plus", "input.video")
	if err != nil {
		t.Fatalf("SupportsFeature input.video: %v", err)
	}
	if supported {
		t.Fatalf("expected video input to be unsupported for dashscope/qwen-audio-3.1-tts-plus")
	}
}

func TestSupportsScenarioSpeechTranscribeForAuditedSourceProviders(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}

	cases := []struct {
		provider string
		modelID  string
	}{
		{provider: "openai", modelID: "gpt-transcribe"},
		{provider: "gemini", modelID: "gemini-transcribe-1"},
		{provider: "dashscope", modelID: "qwen-audio-3.1-asr-flash"},
		{provider: "glm", modelID: "glm-asr-2512"},
	}

	for _, tc := range cases {
		supported, err := resolver.SupportsScenario(tc.provider, tc.modelID, runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE)
		if err != nil {
			t.Fatalf("SupportsScenario(%s,%s): %v", tc.provider, tc.modelID, err)
		}
		if !supported {
			t.Fatalf("expected speech transcribe support for %s/%s", tc.provider, tc.modelID)
		}
	}
}

func TestSupportsScenarioMusicGenerateForExactCatalogTargets(t *testing.T) {
	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}
	for _, tc := range []struct {
		provider string
		modelID  string
		want     bool
	}{
		{provider: "gemini", modelID: "lyria-3.5", want: true},
		{provider: "stability", modelID: "stable-audio-2", want: true},
		{provider: "gemini", modelID: "gemini-nano-banana-3", want: false},
	} {
		supported, err := resolver.SupportsScenario(tc.provider, tc.modelID, runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE)
		if err != nil || supported != tc.want {
			t.Fatalf("SupportsScenario(%s,%s)=%v want=%v err=%v", tc.provider, tc.modelID, supported, tc.want, err)
		}
	}
}
