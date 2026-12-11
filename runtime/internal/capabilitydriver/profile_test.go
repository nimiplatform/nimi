package capabilitydriver

import (
	"reflect"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
)

func uint32Ptr(v uint32) *uint32 { return &v }
func uint64Ptr(v uint64) *uint64 { return &v }

func TestCapabilityProfileVerificationStateTwoStateOnly(t *testing.T) {
	if !VerificationStateVerified.IsValid() {
		t.Fatalf("expected VerificationStateVerified to be valid")
	}
	if !VerificationStateUnverified.IsValid() {
		t.Fatalf("expected VerificationStateUnverified to be valid")
	}
	if err := ValidateVerificationState(VerificationStateVerified); err != nil {
		t.Fatalf("ValidateVerificationState(verified): %v", err)
	}
	if err := ValidateVerificationState(VerificationStateUnverified); err != nil {
		t.Fatalf("ValidateVerificationState(unverified): %v", err)
	}

	for _, invalid := range []VerificationState{"", "provisional", "blocked", "VERIFIED", "unknown"} {
		if invalid.IsValid() {
			t.Fatalf("expected %q to be invalid VerificationState", invalid)
		}
		if err := ValidateVerificationState(invalid); err == nil {
			t.Fatalf("expected ValidateVerificationState(%q) to fail", invalid)
		}
	}
}

func TestCapabilityProfileWireDialectValidation(t *testing.T) {
	validDialects := []string{
		"openai.responses",
		"openai.chat_completions",
		"openai.images",
		"gemini.generate_content",
		"cohere.embed_v2",
		"llama.openai_chat",
		"sdcpp.diffusion",
		"audiocpp.cli",
		"qwen3.speech",
		"comfyui.workflow",
		"ollama.chat",
	}
	for _, dialect := range validDialects {
		if err := ValidateWireDialect(dialect); err != nil {
			t.Fatalf("ValidateWireDialect(%q) unexpected error: %v", dialect, err)
		}
	}

	invalidDialects := []string{
		"",
		"   ",
		"unknown",
		"openai",
		".responses",
		"openai.",
		"openai.responses.v2",
		"llama.cpp/text-generate/v3",
		"OpenAI.responses",
		"openai.Responses",
		"openai.chat-completions",
		"1openai.responses",
		"openai.2responses",
		" openai.responses",
		"openai.responses ",
	}
	for _, dialect := range invalidDialects {
		if err := ValidateWireDialect(dialect); err == nil {
			t.Fatalf("ValidateWireDialect(%q) expected error, got nil", dialect)
		}
	}
}

func TestCapabilityProfileRejectsUnknownDialectFromRegistry(t *testing.T) {
	known := map[string]bool{
		"openai.responses":  true,
		"llama.openai_chat": true,
	}
	spec := &CapabilityProfileSpec{
		WireDialect: "vendor.unregistered_surface",
	}
	if err := ValidateCapabilityProfileSpec(spec); err != nil {
		t.Fatalf("syntax-only validation should accept canonical dialect: %v", err)
	}
	err := ValidateCapabilityProfileSpecWithDialects(spec, func(d string) bool { return known[d] })
	if err == nil || !strings.Contains(err.Error(), "unknown wire_dialect") {
		t.Fatalf("expected unknown wire_dialect error, got %v", err)
	}
}

func TestCapabilityProfileUnknownContextWindowNeverFabricated(t *testing.T) {
	if got := OptionalContextWindowTokens(0); got != nil {
		t.Fatalf("OptionalContextWindowTokens(0) = %d, want nil (never fabricate 32768)", *got)
	}
	if got := OptionalContextWindowTokens(131072); got == nil || *got != 131072 {
		t.Fatalf("OptionalContextWindowTokens(131072) = %v, want 131072", got)
	}

	// Unknown context window (nil) MUST stay nil through normalization and validation.
	raw := &CapabilityProfileSpec{
		WireDialect:         " llama.openai_chat ",
		ContextWindowTokens: nil,
		SilentIgnoreFields:  []string{" seed ", "temperature", "seed", " "},
		Text: &TextCapabilityProfileSpec{
			SupportsStreaming:       true,
			AcceptedAttachmentMIMEs: []string{"Image/PNG", "application/pdf", "image/png"},
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(raw)
	if err != nil {
		t.Fatalf("NormalizeCapabilityProfileSpec: %v", err)
	}
	if normalized.ContextWindowTokens != nil {
		t.Fatalf("unknown ContextWindowTokens was fabricated as %d; must stay nil", *normalized.ContextWindowTokens)
	}
	if normalized.WireDialect != "llama.openai_chat" {
		t.Fatalf("WireDialect = %q, want llama.openai_chat", normalized.WireDialect)
	}
	if want := []string{"seed", "temperature"}; !reflect.DeepEqual(normalized.SilentIgnoreFields, want) {
		t.Fatalf("SilentIgnoreFields = %v, want %v", normalized.SilentIgnoreFields, want)
	}
	if want := []string{"image/png", "application/pdf"}; !reflect.DeepEqual(normalized.Text.AcceptedAttachmentMIMEs, want) {
		t.Fatalf("AcceptedAttachmentMIMEs = %v, want %v", normalized.Text.AcceptedAttachmentMIMEs, want)
	}

	// Explicit pointer to 0 is invalid: callers must leave nil when unknown.
	zero := uint64(0)
	if err := ValidateCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect:         "openai.responses",
		ContextWindowTokens: &zero,
	}); err == nil {
		t.Fatalf("expected error for explicit ContextWindowTokens == &0")
	}
}

func TestCapabilityProfileMediaRolesAndCarrierModes(t *testing.T) {
	allRoles := []MediaInputRole{
		MediaInputRoleSource,
		MediaInputRoleReference,
		MediaInputRoleMask,
		MediaInputRoleMarkup,
		MediaInputRoleControl,
		MediaInputRoleIdentity,
		MediaInputRolePerformance,
		MediaInputRoleFirstFrame,
		MediaInputRoleLastFrame,
		MediaInputRoleScore,
	}
	if len(allRoles) != 10 {
		t.Fatalf("expected 10 canonical roles, got %d", len(allRoles))
	}
	for _, r := range allRoles {
		if !r.IsValid() {
			t.Fatalf("role %q should be valid", r)
		}
	}
	if MediaInputRole("custom_slot").IsValid() {
		t.Fatalf("unexpected non-canonical role accepted")
	}

	for _, mode := range []MediaCarrierMode{
		MediaCarrierModeArtifactOnly,
		MediaCarrierModeHTTPSURLOnly,
		MediaCarrierModeArtifactOrHTTPSURL,
	} {
		if !mode.IsValid() {
			t.Fatalf("carrier mode %q should be valid", mode)
		}
	}
	if MediaCarrierMode("inline_base64").IsValid() {
		t.Fatalf("unexpected carrier mode accepted")
	}

	// Unbounded MaxItems (nil) vs explicit zero (0 with MinItems == 0) are distinct and both valid.
	profile := &CapabilityProfileSpec{
		WireDialect: "openai.images",
		InputRoles: []MediaRoleCapabilitySpec{
			{
				Role:              MediaInputRoleReference,
				MediaKind:         MediaKindImage,
				MinItems:          0,
				MaxItems:          nil, // unbounded/unknown upper bound
				MaxItemBytes:      uint64Ptr(20 << 20),
				AcceptedMIMETypes: []string{"IMAGE/PNG", "image/jpeg", "image/png"},
				CarrierMode:       MediaCarrierModeArtifactOrHTTPSURL,
			},
			{
				Role:              MediaInputRoleMask,
				MediaKind:         MediaKindImage,
				MinItems:          0,
				MaxItems:          uint32Ptr(1),
				AcceptedMIMETypes: []string{"image/png"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
			{
				Role:        MediaInputRoleMarkup,
				MediaKind:   MediaKindImage,
				MinItems:    0,
				MaxItems:    uint32Ptr(0), // explicitly 0 (disabled)
				CarrierMode: MediaCarrierModeArtifactOnly,
			},
		},
		Image: &ImageCapabilityProfileSpec{
			SupportedControlTypes:  []runtimev1.ImageControlType{runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_OPENPOSE},
			SupportedOutputFormats: []string{"PNG", "webp", "png"},
			SupportedBackgrounds:   []string{"opaque", "transparent", "opaque"},
			MaxN:                   uint32Ptr(4),
			SupportsNegativePrompt: true,
			SupportsSeed:           true,
			SupportsStrength:       true,
			MaxTotalInputBytes:     uint64Ptr(64 << 20),
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(profile)
	if err != nil {
		t.Fatalf("NormalizeCapabilityProfileSpec(image): %v", err)
	}
	if normalized.InputRoles[0].MaxItems != nil {
		t.Fatalf("expected unbounded MaxItems to remain nil")
	}
	if normalized.InputRoles[2].MaxItems == nil || *normalized.InputRoles[2].MaxItems != 0 {
		t.Fatalf("expected explicit MaxItems == 0 to remain 0")
	}
	if want := []string{"image/png", "image/jpeg"}; !reflect.DeepEqual(normalized.InputRoles[0].AcceptedMIMETypes, want) {
		t.Fatalf("AcceptedMIMETypes = %v, want %v", normalized.InputRoles[0].AcceptedMIMETypes, want)
	}
	if want := []string{"png", "webp"}; !reflect.DeepEqual(normalized.Image.SupportedOutputFormats, want) {
		t.Fatalf("SupportedOutputFormats = %v, want %v", normalized.Image.SupportedOutputFormats, want)
	}

	if got := normalized.ToProto().GetImage().GetSupportedBackgrounds(); !reflect.DeepEqual(got, []string{"opaque", "transparent"}) {
		t.Fatalf("projected backgrounds = %v", got)
	}

	// Reject MaxItems < MinItems.
	if err := ValidateCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "openai.images",
		InputRoles: []MediaRoleCapabilitySpec{
			{Role: MediaInputRoleReference, MediaKind: MediaKindImage, MinItems: 2, MaxItems: uint32Ptr(1), CarrierMode: MediaCarrierModeArtifactOnly},
		},
	}); err == nil {
		t.Fatalf("expected error when max_items < min_items")
	}

	// Reject duplicate (Role, MediaKind).
	if err := ValidateCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "comfyui.workflow",
		InputRoles: []MediaRoleCapabilitySpec{
			{Role: MediaInputRoleReference, MediaKind: MediaKindImage, CarrierMode: MediaCarrierModeArtifactOnly},
			{Role: MediaInputRoleReference, MediaKind: MediaKindImage, CarrierMode: MediaCarrierModeArtifactOnly},
		},
	}); err == nil {
		t.Fatalf("expected error on duplicate (role, media_kind)")
	}

	// Reject malformed MIME type.
	if err := ValidateCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "openai.images",
		InputRoles: []MediaRoleCapabilitySpec{
			{Role: MediaInputRoleReference, MediaKind: MediaKindImage, AcceptedMIMETypes: []string{"png"}, CarrierMode: MediaCarrierModeArtifactOnly},
		},
	}); err == nil {
		t.Fatalf("expected error on malformed MIME type")
	}
}

func TestCapabilityProfileDetailOneofAndCloneIsolation(t *testing.T) {
	// Zero details (e.g., capability like text.decide) is valid.
	if err := ValidateCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "typesafe.systemone",
	}); err != nil {
		t.Fatalf("minimal detail-free profile should be valid: %v", err)
	}

	// Multiple details set simultaneously must fail closed.
	if err := ValidateCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "openai.responses",
		Text:        &TextCapabilityProfileSpec{SupportsStreaming: true},
		Image:       &ImageCapabilityProfileSpec{SupportsSeed: true},
	}); err == nil {
		t.Fatalf("expected error when multiple typed details are set")
	}

	// Validate each typed detail (Video, Embed, Speech, Realtime).
	cases := []struct {
		name string
		spec *CapabilityProfileSpec
	}{
		{
			name: "video",
			spec: &CapabilityProfileSpec{
				WireDialect: "sdcpp.video",
				Video: &VideoCapabilityProfileSpec{
					SupportedModes:           []string{"t2v", "i2v"},
					SupportedDurationSeconds: []uint32{5, 10},
					SupportsGenerateAudio:    true,
					MaxTotalInputBytes:       uint64Ptr(128 << 20),
				},
			},
		},
		{
			name: "embed_unknown_dimension",
			spec: &CapabilityProfileSpec{
				WireDialect: "openai.embeddings",
				Embed: &EmbedCapabilityProfileSpec{
					OutputDimension:          nil, // D-08: unknown dimension is valid
					SupportsCustomDimensions: true,
					MaxBatchSize:             uint32Ptr(64),
				},
			},
		},
		{
			name: "speech",
			spec: &CapabilityProfileSpec{
				WireDialect: "audiocpp.cli",
				Speech: &SpeechCapabilityProfileSpec{
					SupportedAudioFormats:       []string{"wav", "mp3"},
					MaxReferenceBytes:           uint64Ptr(16 << 20),
					MaxReferenceDurationSeconds: uint32Ptr(30),
				},
			},
		},
		{
			name: "realtime",
			spec: &CapabilityProfileSpec{
				WireDialect:         "openai.realtime_ws",
				ContextWindowTokens: uint64Ptr(128000),
				Realtime: &RealtimeCapabilityProfileSpec{
					SupportedInputCodecs:      []string{"pcm_s16le"},
					SupportedOutputCodecs:     []string{"pcm_s16le"},
					SupportedTurnDetections:   []string{"server_vad", "manual"},
					SupportedInteractionModes: []string{"continuous"},
					SupportsAudioOutput:       true,
					SupportsTextInput:         true,
				},
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			normalized, err := NormalizeCapabilityProfileSpec(tc.spec)
			if err != nil {
				t.Fatalf("NormalizeCapabilityProfileSpec(%s): %v", tc.name, err)
			}
			if normalized == tc.spec {
				t.Fatalf("NormalizeCapabilityProfileSpec must return a distinct clone")
			}
		})
	}

	// Invalid zero pointer fields inside details fail closed.
	if err := ValidateCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "openai.embeddings",
		Embed:       &EmbedCapabilityProfileSpec{OutputDimension: uint32Ptr(0)},
	}); err == nil {
		t.Fatalf("expected error for Embed.OutputDimension == &0")
	}
	if err := ValidateCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "sdcpp.diffusion",
		Image: &ImageCapabilityProfileSpec{
			SupportedControlTypes: []runtimev1.ImageControlType{runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_UNSPECIFIED},
		},
	}); err == nil {
		t.Fatalf("expected error for IMAGE_CONTROL_TYPE_UNSPECIFIED")
	}

	// Verify Clone deep-copies slices, pointers, and proto sub-messages.
	orig := &CapabilityProfileSpec{
		ContextWindowTokens: uint64Ptr(65536),
		WireDialect:         "llama.openai_chat",
		SilentIgnoreFields:  []string{"top_k"},
		Text: &TextCapabilityProfileSpec{
			ToolUse:                 &runtimev1.ToolUseCapabilityProjection{SupportsStream: true},
			AcceptedAttachmentMIMEs: []string{"image/png"},
		},
	}
	cloned := orig.Clone()
	*cloned.ContextWindowTokens = 1024
	cloned.SilentIgnoreFields[0] = "mutated"
	cloned.Text.ToolUse.SupportsStream = false
	cloned.Text.AcceptedAttachmentMIMEs[0] = "image/jpeg"

	if *orig.ContextWindowTokens != 65536 || orig.SilentIgnoreFields[0] != "top_k" ||
		!orig.Text.ToolUse.SupportsStream || orig.Text.AcceptedAttachmentMIMEs[0] != "image/png" {
		t.Fatalf("mutating Clone() leaked into original CapabilityProfileSpec")
	}
}

type stubCapabilityProfileProjector struct{}

func (stubCapabilityProfileProjector) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if ctx.CapabilityContract != "text.generate" {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	var ctxWindow *uint64
	state := VerificationStateUnverified
	hasToolUse := false
	for _, b := range ctx.Bindings {
		if b.RequirementID == MainGGUFRequirementID {
			ctxWindow = cloneUint64Ptr(b.ModelContextWindowTokens)
			hasToolUse = b.TokenizerFacts.TemplateToolUse
			if b.TemplateIdentity == mustLlamaVerifiedCohortIdentity("gemma4-12b-unified") {
				state = VerificationStateVerified
			}
		}
	}
	spec := &CapabilityProfileSpec{
		ContextWindowTokens: ctxWindow,
		WireDialect:         "llama.openai_chat",
		Text: &TextCapabilityProfileSpec{
			SupportsStreaming: true,
			ToolUse: &runtimev1.ToolUseCapabilityProjection{
				SupportsSync:   hasToolUse,
				SupportsStream: hasToolUse,
			},
		},
	}
	return spec, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func TestCapabilityProfileProjectorInterfaceAndGGUFFacts(t *testing.T) {
	var projector CapabilityProfileProjector = stubCapabilityProfileProjector{}

	tokFacts := LlamaTokenizerFactsFromGGUF(ggufmeta.TokenizerFacts{
		BOSToken:      "<bos>",
		EOSToken:      "<eos>",
		SpecialTokens: []string{"<|tool_call|>", "<|turn>"},
	}, true, false)

	// Unverified model with unknown (0) context window: ContextWindowTokens stays nil.
	bindingUnknown := ProfileBindingFactsFromProjection(MainGGUFRequirementID, ModelAssetBindingProjection{
		ModelContextWindowTokens: 0,
		TemplateIdentity:         "sha256:unknown-custom-template",
		Architecture:             "qwen3",
		TokenizerFacts:           tokFacts,
	})
	if bindingUnknown.ModelContextWindowTokens != nil {
		t.Fatalf("expected nil ModelContextWindowTokens for unknown window, got %d", *bindingUnknown.ModelContextWindowTokens)
	}

	profile, state, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: "text.generate",
		RecipeID:           LlamaGenericGGUFRecipeID,
		Bindings:           []ProfileBindingFacts{bindingUnknown},
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("unexpected reason: %v", reason)
	}
	if state != VerificationStateUnverified {
		t.Fatalf("state = %q, want unverified", state)
	}
	if profile.ContextWindowTokens != nil {
		t.Fatalf("expected nil ContextWindowTokens for unknown window, got %d", *profile.ContextWindowTokens)
	}
	if err := profile.Validate(); err != nil {
		t.Fatalf("projected profile failed Validate(): %v", err)
	}
	if !profile.Text.ToolUse.GetSupportsStream() {
		t.Fatalf("expected ToolUse.SupportsStream propagated from GGUF tokenizer facts")
	}
}

func TestCapabilityProfileSpecToProtoAllDetails(t *testing.T) {
	image := (&CapabilityProfileSpec{
		WireDialect: StableDiffusionUpscaleWireDialect,
		Image: &ImageCapabilityProfileSpec{
			SupportedOutputFormats: []string{"png"},
			SupportsSeed:           true,
			SupportedScales:        []uint32{2, 4},
		},
	}).ToProto()
	if image.GetImage() == nil || len(image.GetImage().GetSupportedScales()) != 2 || image.GetImage().GetSupportedScales()[0] != 2 || image.GetImage().GetSupportedScales()[1] != 4 {
		t.Fatalf("unexpected Image proto projection: %+v", image)
	}

	video := (&CapabilityProfileSpec{
		WireDialect: "gemini.omni_video",
		Video: &VideoCapabilityProfileSpec{
			SupportedModes:           []string{"t2v", "i2v-first-frame"},
			SupportedResolutions:     []string{"720p", "1080p"},
			SupportedAspectRatios:    []string{"16:9"},
			SupportedDurationSeconds: []uint32{5, 8},
			SupportsGenerateAudio:    true,
			SupportsReturnLastFrame:  true,
			SupportsNegativePrompt:   true,
			SupportsSeed:             true,
			MaxTotalInputBytes:       uint64Ptr(64 << 20),
			SupportedScales:          []uint32{2, 4},
		},
	}).ToProto()
	if video.GetVideo() == nil || !video.GetVideo().GetSupportsGenerateAudio() || len(video.GetVideo().GetSupportedDurationSeconds()) != 2 || video.GetVideo().GetMaxTotalInputBytes() != 64<<20 || len(video.GetVideo().GetSupportedScales()) != 2 {
		t.Fatalf("unexpected Video proto projection: %+v", video)
	}

	embed := (&CapabilityProfileSpec{
		WireDialect: "openai.embeddings",
		Embed: &EmbedCapabilityProfileSpec{
			OutputDimension:          uint32Ptr(1536),
			SupportsCustomDimensions: true,
			SupportedPurposes:        []string{"retrieval_document", "retrieval_query"},
			MaxBatchSize:             uint32Ptr(128),
		},
	}).ToProto()
	if embed.GetEmbed() == nil || embed.GetEmbed().GetOutputDimension() != 1536 || !embed.GetEmbed().GetSupportsCustomDimensions() || embed.GetEmbed().GetMaxBatchSize() != 128 {
		t.Fatalf("unexpected Embed proto projection: %+v", embed)
	}

	speech := (&CapabilityProfileSpec{
		WireDialect: "elevenlabs.tts",
		Speech: &SpeechCapabilityProfileSpec{
			SupportedAudioFormats:       []string{"mp3", "pcm"},
			SupportedLanguages:          []string{"en", "zh"},
			SupportsNativeStreaming:     true,
			SupportsLanguageSelection:   true,
			SupportsVoiceCloning:        true,
			MaxReferenceBytes:           uint64Ptr(10 << 20),
			MaxReferenceDurationSeconds: uint32Ptr(30),
		},
	}).ToProto()
	if speech.GetSpeech() == nil || !speech.GetSpeech().GetSupportsNativeStreaming() || speech.GetSpeech().GetMaxReferenceBytes() != 10<<20 || speech.GetSpeech().GetMaxReferenceDurationSeconds() != 30 {
		t.Fatalf("unexpected Speech proto projection: %+v", speech)
	}

	realtime := (&CapabilityProfileSpec{
		WireDialect: "gemini.bidi_ws",
		Realtime: &RealtimeCapabilityProfileSpec{
			SupportedInputCodecs:      []string{"pcm16_16k"},
			SupportedOutputCodecs:     []string{"pcm16_24k"},
			SupportedTurnDetections:   []string{"server_vad", "manual"},
			SupportedInteractionModes: []string{"conversational", "continuous"},
			SupportsAudioOutput:       true,
			SupportsTextInput:         true,
			SupportsOwnerContextInput: true,
		},
	}).ToProto()
	if realtime.GetRealtime() == nil || !realtime.GetRealtime().GetSupportsOwnerContextInput() || len(realtime.GetRealtime().GetSupportedInteractionModes()) != 2 {
		t.Fatalf("unexpected Realtime proto projection: %+v", realtime)
	}

	musicMaxDur := uint32(600)
	musicDefDur := uint32(20)
	musicMaxScore := uint64(1 << 20)
	music := (&CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		Music: &MusicCapabilityProfileSpec{
			LyricsMode:             runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED,
			MaxDurationSeconds:     &musicMaxDur,
			DefaultDurationSeconds: &musicDefDur,
			SupportsSeed:           true,
			SupportsInstrumental:   false,
			SupportsGeneratedScore: true,
			ScoreMode:              runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL,
			ScoreFormats:           []runtimev1.MusicScoreFormat{runtimev1.MusicScoreFormat_MUSIC_SCORE_FORMAT_ABC},
			ScoreConditioning: []runtimev1.MusicScoreConditioning{
				runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_ONLY,
				runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_AND_HARMONY,
			},
			MaxScoreBytes: &musicMaxScore,
			TranscriptionParts: []runtimev1.MusicTranscriptionPart{
				runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_LEAD_SHEET,
			},
			TranscriptionOutputFormats: []runtimev1.MusicTranscriptionFormat{
				runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_ABC,
				runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE,
			},
			SupportsRange:          true,
			SupportedOutputFormats: []string{"wav"},
		},
	}).ToProto()
	if music.GetMusic() == nil ||
		music.GetMusic().GetLyricsMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED ||
		music.GetMusic().GetMaxDurationSeconds() != 600 ||
		music.GetMusic().GetDefaultDurationSeconds() != 20 ||
		!music.GetMusic().GetSupportsSeed() ||
		!music.GetMusic().GetSupportsGeneratedScore() ||
		music.GetMusic().GetScoreMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL ||
		music.GetMusic().GetMaxScoreBytes() != 1<<20 ||
		!music.GetMusic().GetSupportsRange() {
		t.Fatalf("unexpected Music proto projection: %+v", music)
	}

	minShift := int32(-12)
	maxShift := int32(12)
	maxSrc := uint32(600)
	speechV2 := (&CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		Speech: &SpeechCapabilityProfileSpec{
			SupportedAudioFormats:    []string{"wav"},
			ReferenceTextMode:        runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL,
			MinSemitoneShift:         &minShift,
			MaxSemitoneShift:         &maxShift,
			MaxSourceDurationSeconds: &maxSrc,
			SupportsSemitoneShift:    true,
			SupportsRange:            true,
		},
	}).ToProto()
	if speechV2.GetSpeech() == nil ||
		speechV2.GetSpeech().GetReferenceTextMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL ||
		speechV2.GetSpeech().GetMinSemitoneShift() != -12 ||
		speechV2.GetSpeech().GetMaxSemitoneShift() != 12 ||
		speechV2.GetSpeech().GetMaxSourceDurationSeconds() != 600 ||
		!speechV2.GetSpeech().GetSupportsSemitoneShift() ||
		!speechV2.GetSpeech().GetSupportsRange() {
		t.Fatalf("unexpected extended Speech proto projection: %+v", speechV2)
	}
}
