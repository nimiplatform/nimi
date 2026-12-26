package ai

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func validateScenarioExecutionMode(scenarioType runtimev1.ScenarioType, mode runtimev1.ExecutionMode) error {
	allowed := scenarioAllowedModes(scenarioType)
	if len(allowed) == 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	for _, candidate := range allowed {
		if candidate == mode {
			return nil
		}
	}
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
}

// @nimi-authority: rule.nimi.runtime.local-compute.r100
func scenarioAllowedModes(scenarioType runtimev1.ScenarioType) []runtimev1.ExecutionMode {
	switch scenarioType {
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE:
		return []runtimev1.ExecutionMode{
			runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
			runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED, runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK,
		runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE:
		return []runtimev1.ExecutionMode{
			runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		return []runtimev1.ExecutionMode{
			runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE, runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM,
		runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SPEAKER_EMBED,
		runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP,
		runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP,
		runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT,
		runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR,
		runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT,
		runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP, runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE,
		runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT,
		runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return []runtimev1.ExecutionMode{
			runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		return []runtimev1.ExecutionMode{
			runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
			runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		}
	default:
		return nil
	}
}

// scenarioRequiredCapabilities lists the catalog capabilities that can satisfy
// each scenario type. Voice workflows are represented by synthetic capability
// markers and resolved by the catalog layer.
func scenarioRequiredCapabilities(scenarioType runtimev1.ScenarioType) []string {
	switch scenarioType {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE:
		return []string{aicapabilities.ImageUpscale}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
		return []string{aicapabilities.VideoUpscale}
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE:
		return []string{aicapabilities.TextAnnotate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE:
		return []string{aicapabilities.TextDecide}
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK:
		return []string{aicapabilities.TextRerank}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP:
		return []string{aicapabilities.VideoFaceSwap}
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP:
		return []string{aicapabilities.ImageFaceSwap}
	case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT:
		return []string{aicapabilities.DocumentLayout}
	case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR:
		return []string{aicapabilities.DocumentOCR}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS:
		return []string{aicapabilities.HandLandmarks}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK:
		return []string{aicapabilities.FaceTrack}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT:
		return []string{aicapabilities.HeadReconstruct}
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP:
		return []string{aicapabilities.MaterialNormals}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE:
		return []string{aicapabilities.VisionLocate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE:
		return []string{aicapabilities.TextGenerate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED:
		return []string{aicapabilities.TextEmbed}
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		return []string{aicapabilities.ImageGenerate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		return []string{aicapabilities.VideoGenerate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE:
		return []string{aicapabilities.VideoPortraitAnimate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM:
		return []string{aicapabilities.VideoTransform}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		return []string{aicapabilities.AudioSynthesize}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		return []string{aicapabilities.AudioTranscribe}
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE:
		return []string{aicapabilities.AudioSeparate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE:
		return []string{aicapabilities.VoiceCreate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		return []string{aicapabilities.MusicGenerate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE:
		return []string{aicapabilities.MusicTranscribe}
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT:
		return []string{aicapabilities.AudioVoiceConvert}
	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
		return []string{aicapabilities.SoundEffectGenerate}
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return []string{aicapabilities.WorldGenerate}
	default:
		return nil
	}
}
