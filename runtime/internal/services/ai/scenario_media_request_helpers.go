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
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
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
		source := capabilitydriver.AudioSpeakerEmbedSourceInput(spec)
		if spec == nil || source == nil || !localAppBoundedIdentifier(source.GetRef().GetArtifactId()) {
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
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK:
		if len(req.GetExtensions()) != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if req.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK {
			return validateFaceTrackSpec(req.GetSpec().GetVisionFaceTrack())
		}
		return validateHeadReconstructSpec(req.GetSpec().GetVisionHeadReconstruct())
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP:
		if len(req.GetExtensions()) != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		return validateImageAnalysisSpec(req.GetSpec().GetVisionHandLandmarks(), req.GetSpec().GetImageNormalMap())
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE:
		return validateMediaUpscaleSpec(req.GetSpec().GetImageUpscale(), runtimev1.MediaKind_MEDIA_KIND_IMAGE)
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
		return validateVideoUpscaleSpec(req.GetSpec().GetVideoUpscale())
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM:
		return validateVisualJobSpec(req.GetScenarioType(), req.GetSpec())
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
		if err := nimillm.ValidateImageBackground(spec.GetBackground(), spec.GetOutputFormat()); err != nil {
			return err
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
	if spec == nil || (strings.TrimSpace(spec.Prompt) == "" && len(spec.TimingCues) == 0) || len(spec.Prompt) > 16384 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if d := spec.DurationSeconds; d != nil && !(*d > 0 && *d <= 600) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if p := spec.PromptInfluence; p != nil && !(*p >= 0 && *p <= 1) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	for _, cue := range spec.TimingCues {
		if cue == nil || strings.TrimSpace(cue.Prompt) == "" || !(cue.StartSeconds >= 0 && cue.EndSeconds > cue.StartSeconds) || (spec.DurationSeconds != nil && cue.EndSeconds > *spec.DurationSeconds) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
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
	source := capabilitydriver.AudioSeparateSourceInput(spec)
	if source == nil || !localAppBoundedIdentifier(source.GetRef().GetArtifactId()) {
		return invalid()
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
	inputs := spec.GetInputs()
	if len(inputs) == 0 {
		if textPrompt == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		return nil
	}
	sourceCount := 0
	refCount := 0
	for _, item := range inputs {
		if item == nil || item.GetRef() == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		artID := strings.TrimSpace(item.GetRef().GetArtifactId())
		httpsURL := strings.TrimSpace(item.GetRef().GetHttpsUrl())
		hasArt := artID != "" && artID == item.GetRef().GetArtifactId()
		hasURL := httpsURL != ""
		if hasArt == hasURL {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if hasArt && !localAppBoundedIdentifier(artID) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		switch item.GetRole() {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
			sourceCount++
			if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			if hasURL && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			if proj := item.GetAttributes().GetWorldProjection(); proj != runtimev1.WorldImageProjection_WORLD_IMAGE_PROJECTION_UNSPECIFIED &&
				proj != runtimev1.WorldImageProjection_WORLD_IMAGE_PROJECTION_ORDINARY &&
				proj != runtimev1.WorldImageProjection_WORLD_IMAGE_PROJECTION_EQUIRECTANGULAR_360 {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE:
			refCount++
			switch item.GetMediaKind() {
			case runtimev1.MediaKind_MEDIA_KIND_IMAGE, runtimev1.MediaKind_MEDIA_KIND_VIDEO:
			case runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED:
				if hasURL {
					return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
				}
			default:
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
		default:
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
	}
	if sourceCount > 1 || (sourceCount > 0 && refCount > 0) {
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
	inputs := spec.GetInputs()
	textCount := 0
	if strings.TrimSpace(spec.GetPrompt()) != "" {
		textCount = 1
	}
	if textCount == 0 && len(inputs) == 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}

	firstFrameCount := 0
	lastFrameCount := 0
	referenceImageCount := 0
	referenceMediaCount := 0
	for _, item := range inputs {
		if item == nil || item.GetRef() == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		artID := strings.TrimSpace(item.GetRef().GetArtifactId())
		httpsURL := strings.TrimSpace(item.GetRef().GetHttpsUrl())
		hasArt := artID != "" && artID == item.GetRef().GetArtifactId()
		hasURL := httpsURL != ""
		if hasArt == hasURL {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if hasURL && item.GetMediaKind() == runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		switch item.GetRole() {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME:
			if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			firstFrameCount++
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_LAST_FRAME:
			if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			lastFrameCount++
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
			switch item.GetMediaKind() {
			case runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED, runtimev1.MediaKind_MEDIA_KIND_IMAGE:
				referenceImageCount++
			case runtimev1.MediaKind_MEDIA_KIND_AUDIO, runtimev1.MediaKind_MEDIA_KIND_VIDEO:
				referenceMediaCount++
			default:
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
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
	if options.GetDurationSeconds() < -1 || options.GetDurationSeconds() > 600 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.GetFrames() < 0 || options.GetFrames() > 1200 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.GetDurationSeconds() != 0 && options.GetFrames() > 0 {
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

func hasValidTranscriptionInputs(items []*runtimev1.MediaInputItem) bool {
	if len(items) == 0 {
		return false
	}
	for _, item := range items {
		if item == nil {
			return false
		}
		if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED &&
			item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
			return false
		}
		switch item.GetRole() {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_UNSPECIFIED,
			runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
			runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE:
		default:
			return false
		}
		ref := item.GetRef()
		if ref == nil {
			return false
		}
		hasArt := strings.TrimSpace(ref.GetArtifactId()) != "" && strings.TrimSpace(ref.GetArtifactId()) == ref.GetArtifactId()
		hasURL := strings.TrimSpace(ref.GetHttpsUrl()) != ""
		if hasArt == hasURL {
			return false
		}
		if hasURL && item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
			return false
		}
	}
	return true
}

func hasTranscriptionAudioSource(spec *runtimev1.SpeechTranscribeScenarioSpec) bool {
	if spec == nil {
		return false
	}
	return hasValidTranscriptionInputs(spec.GetInputs())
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
