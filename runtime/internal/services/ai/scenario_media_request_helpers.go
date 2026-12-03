package ai

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func validateSubmitScenarioAsyncJobRequest(req *runtimev1.SubmitScenarioJobRequest) error {
	if req == nil || req.GetHead() == nil || req.GetSpec() == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if len(req.GetIdempotencyKey()) > 256 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	for key := range req.GetLabels() {
		if strings.TrimSpace(key) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	}

	switch req.GetScenarioType() {
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED:
		if len(req.GetExtensions()) != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		spec := req.GetSpec().GetAudioSpeakerEmbed()
		if spec == nil || (spec.AudioSource == nil) == (spec.SourceAudio == nil) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		return nil
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE:
		if len(req.GetExtensions()) != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		return validateMusicTranscriptionSpec(req.GetSpec().GetMusicTranscribe())
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT:
		if len(req.GetExtensions()) != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		return validateVoiceConvertSpec(req.GetSpec().GetAudioVoiceConvert())
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE:
		return validateTextAnnotationSpec(req.GetSpec().GetTextAnnotate())
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP:
		return validateVideoFaceSwapSpec(req.GetSpec().GetVideoFaceSwap())
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP:
		return validateImageFaceSwapSpec(req.GetSpec().GetImageFaceSwap())
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP:
		if len(req.GetExtensions()) != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		return validateImageAnalysisSpec(req.GetSpec().GetVisionHandLandmarks(), req.GetSpec().GetImageNormalMap())
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE:
		return validateMediaUpscaleSpec(req.GetSpec().GetImageUpscale())
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
		return validateMediaUpscaleSpec(req.GetSpec().GetVideoUpscale())
	case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT:
		if req.GetSpec().GetDocumentLayout() == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		return validateDocumentSpec(req.GetSpec())
	case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR:
		if req.GetSpec().GetDocumentOcr() == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		return validateDocumentSpec(req.GetSpec())
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE:
		return validateVisionLocateSpec(req.GetSpec().GetVisionLocate())
	case runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE:
		if err := validateVoiceWorkflowSpec(req.GetScenarioType(), req.GetSpec()); err != nil {
			return err
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		spec := req.GetSpec().GetImageGenerate()
		if spec == nil || strings.TrimSpace(spec.GetPrompt()) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if spec.GetN() < 0 || spec.GetN() > 16 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if err := capabilitydriver.ValidateImageControls(spec); err != nil {
			return err
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		spec := req.GetSpec().GetVideoGenerate()
		if spec == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if err := validateVideoGenerateScenarioSpec(spec); err != nil {
			return err
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		spec := req.GetSpec().GetSpeechSynthesize()
		if spec == nil || strings.TrimSpace(spec.GetText()) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if spec.GetSampleRateHz() < 0 || spec.GetSampleRateHz() > 192000 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if spec.GetSpeed() < 0 || spec.GetSpeed() > 4 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if spec.GetPitch() < -24 || spec.GetPitch() > 24 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if spec.GetVolume() < 0 || spec.GetVolume() > 4 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		spec := req.GetSpec().GetSpeechTranscribe()
		if spec == nil || !hasTranscriptionAudioSource(spec) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if spec.GetSpeakerCount() < 0 || spec.GetSpeakerCount() > 32 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		spec := req.GetSpec().GetMusicGenerate()
		if err := validateMusicGenerationRequest(spec, req.GetExtensions()); err != nil {
			return err
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE:
		return validateAudioSeparateScenarioSpec(req.GetSpec().GetAudioSeparate())
	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
		return validateSoundEffectSpec(req.GetSpec().GetSoundEffectGenerate())
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		spec := req.GetSpec().GetWorldGenerate()
		if err := validateWorldGenerateScenarioSpec(spec); err != nil {
			return err
		}
	default:
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.sound-effect-generation
func validateSoundEffectSpec(spec *runtimev1.SoundEffectGenerateScenarioSpec) error {
	if spec == nil || strings.TrimSpace(spec.Prompt) == "" || len(spec.Prompt) > 16384 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if d := spec.DurationSeconds; d != nil && !(*d > 0 && *d <= 600) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if p := spec.PromptInfluence; p != nil && !(*p >= 0 && *p <= 1) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	return nil
}

func validateAudioSeparateScenarioSpec(spec *runtimev1.AudioSeparateScenarioSpec) error {
	invalid := func() error {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if spec == nil {
		return invalid()
	}
	hasInline := spec.GetAudioSource() != nil
	hasOwned := spec.GetSourceAudio() != nil
	if hasInline == hasOwned {
		return invalid()
	}
	if hasInline {
		if !hasTranscriptionAudioSource(&runtimev1.SpeechTranscribeScenarioSpec{AudioSource: spec.GetAudioSource()}) {
			return invalid()
		}
	} else if !localAppBoundedIdentifier(spec.GetSourceAudio().GetArtifactId()) {
		return invalid()
	}
	if spec.GetIncludeInstrumentParts() && !hasOwned {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	return nil
}

func validateWorldGenerateScenarioSpec(spec *runtimev1.WorldGenerateScenarioSpec) error {
	if spec == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if utf8.RuneCountInString(strings.TrimSpace(spec.GetDisplayName())) > 64 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if spec.GetSeed() > 4294967295 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}

	textPrompt := strings.TrimSpace(spec.GetTextPrompt())
	switch conditioning := spec.GetConditioning().(type) {
	case nil:
		if textPrompt == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	case *runtimev1.WorldGenerateScenarioSpec_ImagePrompt:
		if conditioning.ImagePrompt == nil || len(conditioning.ImagePrompt.ProtoReflect().GetUnknown()) != 0 ||
			!localAppBoundedIdentifier(conditioning.ImagePrompt.GetContent().GetArtifactId()) ||
			(conditioning.ImagePrompt.GetProjection() != runtimev1.WorldImageProjection_WORLD_IMAGE_PROJECTION_ORDINARY && conditioning.ImagePrompt.GetProjection() != runtimev1.WorldImageProjection_WORLD_IMAGE_PROJECTION_EQUIRECTANGULAR_360) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	case *runtimev1.WorldGenerateScenarioSpec_MultiImagePrompt:
		prompt := conditioning.MultiImagePrompt
		if prompt == nil || len(prompt.GetImages()) == 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		for _, image := range prompt.GetImages() {
			if image == nil || validateWorldGenerateAssetSource(image.GetContent()) != nil {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
		}
	case *runtimev1.WorldGenerateScenarioSpec_VideoPrompt:
		if conditioning.VideoPrompt == nil || validateWorldGenerateAssetSource(conditioning.VideoPrompt.GetContent()) != nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}

	return nil
}

func validateWorldGenerateAssetSource(source *runtimev1.WorldGenerateAssetSource) error {
	if source == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	switch typed := source.GetSource().(type) {
	case *runtimev1.WorldGenerateAssetSource_Uri:
		if strings.TrimSpace(typed.Uri) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	case *runtimev1.WorldGenerateAssetSource_MediaAssetId:
		if strings.TrimSpace(typed.MediaAssetId) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r075
func validateVideoGenerateScenarioSpec(spec *runtimev1.VideoGenerateScenarioSpec) error {
	if spec == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	mode := spec.GetMode()
	if mode == runtimev1.VideoMode_VIDEO_MODE_UNSPECIFIED {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	content := spec.GetContent()
	if len(content) == 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}

	textCount := 0
	firstFrameCount := 0
	lastFrameCount := 0
	referenceImageCount := 0
	referenceMediaCount := 0
	for _, item := range content {
		if item == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		switch item.GetType() {
		case runtimev1.VideoContentType_VIDEO_CONTENT_TYPE_TEXT:
			if strings.TrimSpace(item.GetText()) == "" || item.GetRole() != runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_PROMPT {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			textCount++
		case runtimev1.VideoContentType_VIDEO_CONTENT_TYPE_IMAGE_URL:
			if strings.TrimSpace(item.GetImageUrl().GetUrl()) == "" {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			if err := countVideoImageRole(item.GetRole(), &firstFrameCount, &lastFrameCount, &referenceImageCount); err != nil {
				return err
			}
		case runtimev1.VideoContentType_VIDEO_CONTENT_TYPE_ARTIFACT_REF:
			if strings.TrimSpace(item.GetArtifactRef().GetArtifactId()) == "" {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			if item.GetRole() == runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_REFERENCE_AUDIO || item.GetRole() == runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_REFERENCE_VIDEO {
				referenceMediaCount++
			} else if err := countVideoImageRole(item.GetRole(), &firstFrameCount, &lastFrameCount, &referenceImageCount); err != nil {
				return err
			}
		case runtimev1.VideoContentType_VIDEO_CONTENT_TYPE_VIDEO_URL:
			if strings.TrimSpace(item.GetVideoUrl().GetUrl()) == "" ||
				item.GetRole() != runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_REFERENCE_VIDEO {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			referenceMediaCount++
		case runtimev1.VideoContentType_VIDEO_CONTENT_TYPE_AUDIO_URL:
			if strings.TrimSpace(item.GetAudioUrl().GetUrl()) == "" ||
				item.GetRole() != runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_REFERENCE_AUDIO {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			referenceMediaCount++
		default:
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	}

	switch mode {
	case runtimev1.VideoMode_VIDEO_MODE_T2V:
		if textCount == 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if firstFrameCount > 0 || lastFrameCount > 0 || referenceImageCount > 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	case runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME:
		if firstFrameCount != 1 || lastFrameCount != 0 || referenceImageCount != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	case runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_LAST:
		if firstFrameCount != 1 || lastFrameCount != 1 || referenceImageCount != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	case runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE:
		if referenceImageCount+referenceMediaCount < 1 || firstFrameCount != 0 || lastFrameCount != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}

	options := spec.GetOptions()
	if options == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if options.GetDurationSec() < -1 || options.GetDurationSec() > 600 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.GetFrames() < 0 || options.GetFrames() > 1200 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.GetDurationSec() != 0 && options.GetFrames() > 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.GetFps() < 0 || options.GetFps() > 120 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.GetSeed() < -1 || options.GetSeed() > 4294967295 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}

	// @nimi-authority: rule.nimi.runtime.ai-provider.r076
	// Ratio and resolution are validated by the selected model's catalog and
	// exact Driver. Their vocabularies include native pixel canvases and auto
	// modes; a second global list can reject declared, executable model options.
	if mode == runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE && options.GetCameraFixed() {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	return nil
}

func countVideoImageRole(role runtimev1.VideoContentRole, firstFrameCount, lastFrameCount, referenceImageCount *int) error {
	switch role {
	case runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_FIRST_FRAME:
		(*firstFrameCount)++
	case runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_LAST_FRAME:
		(*lastFrameCount)++
	case runtimev1.VideoContentRole_VIDEO_CONTENT_ROLE_REFERENCE_IMAGE:
		(*referenceImageCount)++
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	return nil
}

func hasTranscriptionAudioSource(spec *runtimev1.SpeechTranscribeScenarioSpec) bool {
	if spec == nil {
		return false
	}
	if source := spec.GetAudioSource(); source != nil {
		switch typed := source.GetSource().(type) {
		case *runtimev1.SpeechTranscriptionAudioSource_AudioBytes:
			return len(typed.AudioBytes) > 0
		case *runtimev1.SpeechTranscriptionAudioSource_AudioUri:
			return strings.TrimSpace(typed.AudioUri) != ""
		case *runtimev1.SpeechTranscriptionAudioSource_AudioChunks:
			if typed.AudioChunks == nil {
				return false
			}
			for _, chunk := range typed.AudioChunks.GetChunks() {
				if len(chunk) > 0 {
					return true
				}
			}
		}
	}
	return false
}

func buildScenarioJobIdempotencyScope(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest) (string, error) {
	if req == nil {
		return "", nil
	}
	idempotencyKey := strings.TrimSpace(req.GetIdempotencyKey())
	if idempotencyKey == "" {
		return "", nil
	}
	specHash, err := hashSubmitScenarioSpec(req)
	if err != nil {
		return "", err
	}
	intent, _ := executionintent.FromContext(ctx)
	return strings.Join([]string{
		strings.TrimSpace(req.GetHead().GetAppId()),
		strings.TrimSpace(req.GetHead().GetSubjectUserId()),
		strconv.FormatInt(int64(intent.Route), 10),
		intent.ConnectorID(),
		intent.ModelID(),
		strconv.FormatInt(int64(req.GetScenarioType()), 10),
		idempotencyKey,
		specHash,
	}, "::"), nil
}

func hashSubmitScenarioSpec(req *runtimev1.SubmitScenarioJobRequest) (string, error) {
	if req == nil || req.GetSpec() == nil {
		return "", nil
	}
	raw, err := proto.Marshal(req.GetSpec())
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return fmt.Sprintf("%x", sum), nil
}
