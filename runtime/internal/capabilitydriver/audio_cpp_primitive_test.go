package capabilitydriver

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestAudioCppPrimitiveConsolidatesAllSevenCapabilitiesAndPassesTopology(t *testing.T) {
	recipes := audioCppDeclaredRecipes("", Identity{})
	if len(recipes) != 70 {
		t.Fatalf("audio.cpp recipe count = %d, want 70 (28 TTS + 1 CustomVoice + 11 ASR + 24 voice.create + 2 music.generate + 1 audio.separate + 1 music.transcribe + 2 audio.voice.convert)", len(recipes))
	}
	byCapability := map[string]int{}
	for _, r := range recipes {
		byCapability[r.CapabilityContract]++
	}
	wantCounts := map[string]int{
		AudioSynthesizeContract:           29,
		AudioTranscribeContract:           11,
		VoiceCreateContract:               24,
		MiniMaxMusic3CapabilityContract:   2,
		AudioSeparateContract:             1,
		MusicTranscribeCapabilityContract: 1,
		VoiceConvertCapabilityContract:    2,
	}
	for capName, want := range wantCounts {
		if got := byCapability[capName]; got != want {
			t.Fatalf("capability %s recipe count = %d, want %d", capName, got, want)
		}
	}

	// Build a Registry containing every audio.cpp production registration and verify
	// ValidateTopology() passes 100% with zero static aicatalog dependency.
	entries := audioCppSpeechProductionDrivers()
	entries[RegistrationKey{CapabilityContract: AudioSynthesizeContract, Identity: Identity{ImplementationID: Qwen3TTSAudioCppImplementationID, DriverID: Qwen3TTSAudioCppDriverID, DriverDialect: Qwen3TTSAudioCppDriverDialect}}] = Qwen3TTSAudioCppDriver{}
	entries[RegistrationKey{CapabilityContract: MiniMaxMusic3CapabilityContract, Identity: Identity{ImplementationID: MiniMaxMusic3ImplementationID, DriverID: MiniMaxMusic3DriverID, DriverDialect: MiniMaxMusic3DriverDialect}}] = MiniMaxMusic3AudioCppDriver{}
	entries[RegistrationKey{CapabilityContract: MiniMaxMusic3CapabilityContract, Identity: Identity{ImplementationID: YuE2ImplementationID, DriverID: YuE2DriverID, DriverDialect: YuE2DriverDialect}}] = YuE2AudioCppDriver{}
	entries[RegistrationKey{CapabilityContract: AudioSeparateContract, Identity: Identity{ImplementationID: HTDemucsImplementationID, DriverID: HTDemucsDriverID, DriverDialect: HTDemucsDriverDialect}}] = HTDemucsAudioCppDriver{}
	entries[RegistrationKey{CapabilityContract: MusicTranscribeCapabilityContract, Identity: Identity{ImplementationID: SheetSage2ImplementationID, DriverID: SheetSage2DriverID, DriverDialect: SheetSage2DriverDialect}}] = SheetSage2AudioCppDriver{}
	entries[RegistrationKey{CapabilityContract: VoiceConvertCapabilityContract, Identity: Identity{ImplementationID: VeVo2ImplementationID, DriverID: VeVo2DriverID, DriverDialect: VeVo2DriverDialect}}] = VeVo2AudioCppDriver{}
	entries[RegistrationKey{CapabilityContract: VoiceConvertCapabilityContract, Identity: Identity{ImplementationID: SeedVCImplementationID, DriverID: SeedVCDriverID, DriverDialect: SeedVCDriverDialect}}] = SeedVCAudioCppDriver{}

	registry, err := NewRegistry(entries)
	if err != nil {
		t.Fatalf("NewRegistry(audio.cpp): %v", err)
	}
	if err := registry.ValidateTopology(); err != nil {
		t.Fatalf("ValidateTopology(audio.cpp): %v", err)
	}
	if got := len(registry.Recipes()); got != 70 {
		t.Fatalf("indexed audio.cpp recipes = %d, want 70", got)
	}
}

func TestAudioCppStructuredGGUFProbeReplacesMagicOnlyAndEnrichesPresets(t *testing.T) {
	bareMagic := []byte("GGUF")
	if _, err := (HTDemucsAudioCppDriver{}).ProbeModelAsset(ModelAssetFormatProbeInput{RecipeID: HTDemucsRecipeID, RequirementID: HTDemucsModelRequirementID, RelativePath: "htdemucs.gguf", Entry: true}, bytes.NewReader(bareMagic), int64(len(bareMagic))); err == nil {
		t.Fatal("bare 4-byte GGUF magic was accepted by structured GGUF probe")
	}
	if musicGGUFProbe(bareMagic) {
		t.Fatal("bare 4-byte GGUF magic passed musicGGUFProbe")
	}

	// Valid GGUF header embedding audiocpp.model_spec.json with preset voices.
	rawGGUF := currentSpeechProbe(t, "qwen3_tts", []string{"Vivian", "Serena", "Dylan"}, "Serena")
	probed, err := (Qwen3TTSAudioCppDriver{}).ProbeModelAsset(ModelAssetFormatProbeInput{
		RecipeID:      Qwen3TTSAudioCppRecipeID,
		RequirementID: Qwen3TTSAudioCppModelRequirementID,
		RelativePath:  "qwen3-custom.gguf",
		Entry:         true,
	}, bytes.NewReader(rawGGUF), int64(len(rawGGUF)))
	if err != nil {
		t.Fatalf("ProbeModelAsset valid GGUF: %v", err)
	}
	facts, ok := inspectAudioCppGGUFProbe(probed)
	if !ok || facts.Family != "qwen3_tts" || !facts.ModelSpecValid || facts.DefaultPresetVoice != "Serena" || len(facts.PresetVoices) != 3 {
		t.Fatalf("unexpected structured GGUF probe facts: %+v ok=%v", facts, ok)
	}

	// Verify Qwen3TTSAudioCppDriver enriches built-in preset voices from embedded audiocpp.model_spec.json.
	root := t.TempDir()
	modelPath := filepath.Join(root, "custom-qwen3.gguf")
	if err := os.WriteFile(modelPath, rawGGUF, 0o600); err != nil {
		t.Fatal(err)
	}
	binding := InvocationExactBinding{
		RequirementID:     Qwen3TTSAudioCppModelRequirementID,
		ModelAssetID:      "custom-qwen3-asset",
		AbsolutePath:      modelPath,
		BundleDir:         root,
		DeclaredFiles:     []string{"custom-qwen3.gguf"},
		VerifiedContentID: "sha256:custom-non-locked-content",
		EntrySHA256:       "custom-entry-sha",
	}
	voices, err := (Qwen3TTSAudioCppDriver{}).ListPresetVoices([]InvocationExactBinding{binding})
	if err != nil || len(voices) != 3 || voices[1].VoiceID != "Serena" {
		t.Fatalf("ListPresetVoices did not enrich from audiocpp.model_spec.json: voices=%+v err=%v", voices, err)
	}
	plan, err := (Qwen3TTSAudioCppDriver{}).PlanQwen3TTSAudioCppInvocation(Qwen3TTSAudioCppInvocationInput{
		LoadoutID:     "qwen3-custom",
		RecipeID:      Qwen3TTSAudioCppRecipeID,
		ExactBindings: []InvocationExactBinding{binding},
		Package: AudioCppRuntimePackageInput{
			AudioCppVersion:                "0.10.0",
			AudioCppPackageID:              "audio-cpp-0.10.0-darwin-arm64-cpu-metal",
			AudioCppSelectedSourceRecordID: "mac-pkg",
			AudioCppRoot:                   root,
			AudioCppExecutablePath:         filepath.Join(root, "audiocpp_cli"),
		},
		Request:        &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Hello enriched preset.", VoiceRef: presetVoiceReference("Serena"), Language: "en"},
		StagingWAVPath: filepath.Join(root, "out.wav"),
	})
	if err != nil || plan.Speaker() != "Serena" {
		t.Fatalf("enriched preset failed invocation plan: plan=%+v err=%v", plan, err)
	}
}

func TestAudioCppDynamicBackendResolutionAndPlatformMatching(t *testing.T) {
	root := t.TempDir()
	tests := []struct {
		name        string
		family      string
		pkg         AudioCppRuntimePackageInput
		wantBackend string
		wantErr     bool
	}{
		{
			name:   "windows cuda13",
			family: "pocket_tts",
			pkg: AudioCppRuntimePackageInput{
				AudioCppVersion: "0.9.6", AudioCppPackageID: AudioCppWindowsCUDA13PackageID,
				AudioCppSelectedSourceRecordID: "src-win", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli.exe"),
				CUDA13DependencyID: AudioCppCUDA13RuntimeDependencyID, CUDA13SelectedSourceRecordID: "src-cuda", CUDA13Root: root,
			},
			wantBackend: "cuda",
		},
		{
			name:   "linux cuda newer version",
			family: "htdemucs",
			pkg: AudioCppRuntimePackageInput{
				AudioCppVersion: "0.10.1", AudioCppPackageID: "audio-cpp-0.10.1-linux-amd64-cuda12.8",
				AudioCppSelectedSourceRecordID: "src-lin", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli"),
				CUDA13DependencyID: "cuda12-runtime", CUDA13SelectedSourceRecordID: "src-cuda", CUDA13Root: root,
			},
			wantBackend: "cuda",
		},
		{
			name:   "macos metal for general family",
			family: "htdemucs",
			pkg: AudioCppRuntimePackageInput{
				AudioCppVersion: "0.9.6", AudioCppPackageID: AudioCppMacOSPackageID,
				AudioCppSelectedSourceRecordID: "src-mac", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli"),
			},
			wantBackend: "metal",
		},
		{
			name:   "macos cpu for vevo2",
			family: "vevo2",
			pkg: AudioCppRuntimePackageInput{
				AudioCppVersion: "0.9.6", AudioCppPackageID: AudioCppMacOSPackageID,
				AudioCppSelectedSourceRecordID: "src-mac", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli"),
			},
			wantBackend: "cpu",
		},
		{
			name:   "windows vulkan",
			family: "pocket_tts",
			pkg: AudioCppRuntimePackageInput{
				AudioCppVersion: "0.9.6", AudioCppPackageID: "audio-cpp-0.9.6-windows-amd64-vulkan",
				AudioCppSelectedSourceRecordID: "src-vk", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli.exe"),
			},
			wantBackend: "vulkan",
		},
		{
			name:   "reject cuda deps on macos package",
			family: "htdemucs",
			pkg: AudioCppRuntimePackageInput{
				AudioCppVersion: "0.9.6", AudioCppPackageID: AudioCppMacOSPackageID,
				AudioCppSelectedSourceRecordID: "src-mac", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli"),
				CUDA13DependencyID: AudioCppCUDA13RuntimeDependencyID, CUDA13SelectedSourceRecordID: "src-cuda", CUDA13Root: root,
			},
			wantErr: true,
		},
		{
			name:   "reject exe on darwin",
			family: "vevo2",
			pkg: AudioCppRuntimePackageInput{
				AudioCppVersion: "0.9.6", AudioCppPackageID: AudioCppMacOSPackageID,
				AudioCppSelectedSourceRecordID: "src-mac", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli.exe"),
			},
			wantErr: true,
		},
		{
			name:   "reject old float32 version",
			family: "htdemucs",
			pkg: AudioCppRuntimePackageInput{
				AudioCppVersion: "0.6.1", AudioCppPackageID: AudioCppMacOSPackageID,
				AudioCppSelectedSourceRecordID: "src-mac", AudioCppRoot: root, AudioCppExecutablePath: filepath.Join(root, "audiocpp_cli"),
			},
			wantErr: true,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := resolveAudioCppPackageBackend(tc.pkg, tc.family, true)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got backend=%q", got)
				}
				return
			}
			if err != nil || got != tc.wantBackend {
				t.Fatalf("backend=%q err=%v, want %q", got, err, tc.wantBackend)
			}
		})
	}
}

func TestAudioCppRemovesSampleSHALocksAndLicenseByteLocksWhilePreservingFormatChecks(t *testing.T) {
	// HTDemucs: arbitrary verified content ID and file size admitted if valid GGUF header; invalid GGUF rejected.
	ht := HTDemucsAudioCppDriver{}
	reqs, _ := ht.ProjectRecipe(HTDemucsRecipeID, nil, nil)
	binding := &ModelAssetExactBinding{RequirementId: HTDemucsModelRequirementID, ModelAssetId: "ht-custom", VerifiedContentId: "sha256:custom-htdemucs-weight"}
	if _, reason := ht.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID: HTDemucsRecipeID, Requirement: reqs[0], Binding: binding,
		Entry: ModelAssetFileFact{RelativePath: "htdemucs-f16.gguf", SizeBytes: 99999, FormatProbe: audioCppGGUFProbeForTest("htdemucs")},
		Files: []ModelAssetFileFact{{RelativePath: "htdemucs-f16.gguf", SizeBytes: 99999, FormatProbe: audioCppGGUFProbeForTest("htdemucs")}},
	}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("HTDemucs rejected custom valid GGUF: %v", reason)
	}
	if _, reason := ht.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID: HTDemucsRecipeID, Requirement: reqs[0], Binding: binding,
		Entry: ModelAssetFileFact{RelativePath: "htdemucs-f16.gguf", SizeBytes: 99999, FormatProbe: audioCppGGUFProbeForTest("wrong_family")},
		Files: []ModelAssetFileFact{{RelativePath: "htdemucs-f16.gguf", SizeBytes: 99999, FormatProbe: audioCppGGUFProbeForTest("wrong_family")}},
	}); reason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatal("HTDemucs admitted wrong embedded family")
	}

	// MiniMax-Music3: succeeds WITHOUT LICENSE or README.md and with different quantization filenames.
	m3 := MiniMaxMusic3AudioCppDriver{}
	m3Reqs, _ := m3.ProjectRecipe(MiniMaxMusic3RecipeID, nil, nil)
	m3Binding := &ModelAssetExactBinding{RequirementId: MiniMaxMusic3RequirementID, ModelAssetId: "m3-custom", VerifiedContentId: "sha256:custom-music3"}
	m3Files := []ModelAssetFileFact{
		{RelativePath: "config.json", SizeBytes: 12, FormatProbe: []byte(`{}`)},
		{RelativePath: "config/condition_encoder.json", SizeBytes: 12, FormatProbe: []byte(`{}`)},
		{RelativePath: "config/language_model.json", SizeBytes: 12, FormatProbe: []byte(`{}`)},
		{RelativePath: "config/rvq_depth_decoder.json", SizeBytes: 12, FormatProbe: []byte(`{}`)},
		{RelativePath: "config/transformer.json", SizeBytes: 12, FormatProbe: []byte(`{}`)},
		{RelativePath: "config/vocoder.json", SizeBytes: 12, FormatProbe: []byte(`{}`)},
		{RelativePath: "tokenizer/tokenizer.json", SizeBytes: 12, FormatProbe: []byte(`{}`)},
		{RelativePath: "tokenizer/tokenizer_config.json", SizeBytes: 12, FormatProbe: []byte(`{}`)},
		{RelativePath: "condition_encoder.gguf", SizeBytes: 256, FormatProbe: audioCppGGUFProbeForTest("minimax_music3")},
		{RelativePath: "language_model_q8_0.gguf", SizeBytes: 512, FormatProbe: audioCppGGUFProbeForTest("minimax_music3")},
		{RelativePath: "rvq_depth_decoder_f16.gguf", SizeBytes: 256, FormatProbe: audioCppGGUFProbeForTest("minimax_music3")},
		{RelativePath: "transformer_q8_0.gguf", SizeBytes: 256, FormatProbe: audioCppGGUFProbeForTest("minimax_music3")},
		{RelativePath: "vocoder.gguf", SizeBytes: 256, FormatProbe: audioCppGGUFProbeForTest("minimax_music3")},
	}
	if _, reason := m3.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID: MiniMaxMusic3RecipeID, Requirement: m3Reqs[0], Binding: m3Binding,
		Entry: m3Files[9], Files: m3Files,
	}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("MiniMax-Music3 rejected valid bundle without LICENSE/README and with q8_0 weights: %v", reason)
	}
}

func TestAudioCppCapabilityProfileProjectionAcrossAllSevenCapabilities(t *testing.T) {
	registry := NewProductionRegistry()
	cases := []struct {
		contract  string
		recipeID  string
		slotID    string
		features  []string
		hasSpeech bool
		hasMusic  bool
	}{
		{AudioSynthesizeContract, "pocket-tts.audio-cpp.synthesize.v1", AudioCppTTSModelRequirementID, nil, true, false},
		{AudioSynthesizeContract, Qwen3TTSAudioCppRecipeID, Qwen3TTSAudioCppModelRequirementID, nil, true, false},
		{AudioTranscribeContract, "qwen3-asr.audio-cpp.transcribe.v1", AudioCppASRModelRequirementID, nil, true, false},
		{VoiceCreateContract, "glm-tts.audio-cpp.reference-voice.v1", AudioCppTTSModelRequirementID, []string{"input.audio"}, true, false},
		{MiniMaxMusic3CapabilityContract, MiniMaxMusic3RecipeID, MiniMaxMusic3RequirementID, nil, false, true},
		{MiniMaxMusic3CapabilityContract, YuE2RecipeID, YuE2RequirementID, nil, false, true},
		{AudioSeparateContract, HTDemucsRecipeID, HTDemucsModelRequirementID, nil, false, false},
		{MusicTranscribeCapabilityContract, SheetSage2RecipeID, SheetSage2RequirementID, nil, false, true},
		{VoiceConvertCapabilityContract, VeVo2RecipeID, VeVo2RequirementID, nil, true, false},
		{VoiceConvertCapabilityContract, SeedVCRecipeID, SeedVCRequirementID, nil, true, false},
	}
	for _, tc := range cases {
		t.Run(tc.recipeID, func(t *testing.T) {
			desc, drv, ok := registry.ResolveRecipe(tc.recipeID)
			if !ok {
				t.Fatalf("recipe %q not indexed in production registry", tc.recipeID)
			}
			_ = desc
			projector, isProjector := drv.(CapabilityProfileProjector)
			if !isProjector {
				t.Fatalf("driver %T does not implement CapabilityProfileProjector", drv)
			}
			unverified, state, reason := projector.ProjectCapabilityProfile(ProfileContext{
				CapabilityContract: tc.contract,
				RecipeID:           tc.recipeID,
				ConfiguredFeatures: tc.features,
			})
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || state != VerificationStateUnverified || unverified == nil {
				t.Fatalf("unverified profile: spec=%+v state=%q reason=%v", unverified, state, reason)
			}
			if unverified.WireDialect != AudioCppWireDialect {
				t.Fatalf("wire_dialect = %q, want %q", unverified.WireDialect, AudioCppWireDialect)
			}
			if tc.hasSpeech != (unverified.Speech != nil) {
				t.Fatalf("speech detail mismatch: got %v, want %v", unverified.Speech != nil, tc.hasSpeech)
			}
			if tc.hasMusic != (unverified.Music != nil) {
				t.Fatalf("music detail mismatch: got %v, want %v", unverified.Music != nil, tc.hasMusic)
			}
			pb := unverified.ToProto()
			if tc.hasMusic && pb.GetMusic() == nil {
				t.Fatalf("ToProto() lost Music detail for %q", tc.recipeID)
			}
			if tc.hasSpeech && pb.GetSpeech() == nil {
				t.Fatalf("ToProto() lost Speech detail for %q", tc.recipeID)
			}
			verified, vState, vReason := projector.ProjectCapabilityProfile(ProfileContext{
				CapabilityContract: tc.contract,
				RecipeID:           tc.recipeID,
				ConfiguredFeatures: tc.features,
				Bindings:           []ProfileBindingFacts{{RequirementID: tc.slotID, ModelAssetID: "asset-1", VerifiedContentID: "sha256:1234"}},
			})
			if vReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || vState != VerificationStateVerified || verified == nil {
				t.Fatalf("verified profile: spec=%+v state=%q reason=%v", verified, vState, vReason)
			}
		})
	}
}
