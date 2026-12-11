package ai

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

func localScenarioCapability(scenarioType runtimev1.ScenarioType) (string, bool) {
	switch scenarioType {
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_UPSCALE:
		return "image.upscale", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_UPSCALE:
		return "video.upscale", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_ANNOTATE:
		return "text.annotate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE:
		return "text.decide", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK:
		return aicapabilities.TextRerank, true
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_FACE_SWAP:
		return "video.face_swap", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_FACE_SWAP:
		return "image.face_swap", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT:
		return aicapabilities.DocumentLayout, true
	case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR:
		return aicapabilities.DocumentOCR, true
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS:
		return "vision.hand_landmarks", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP:
		return "image.normal_map", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE:
		return "vision.locate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE:
		return "text.generate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED:
		return "text.embed", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE:
		return "image.generate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE:
		return "video.generate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE:
		return aicapabilities.VideoPortraitAnimate, true
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM:
		return aicapabilities.VideoTransform, true
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE:
		return "audio.synthesize", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE:
		return "audio.transcribe", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE:
		return "audio.separate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		return "music.generate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_TRANSCRIBE:
		return "music.transcribe", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_VOICE_CONVERT:
		return "audio.voice.convert", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE:
		return "audio.sound_effect.generate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE:
		return "world.generate", true
	case runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE:
		return "voice.create", true
	default:
		return "", false
	}
}

func requiredVoiceCreationFeature(spec *runtimev1.ScenarioSpec) string {
	if spec == nil || spec.GetVoiceCreate() == nil {
		return ""
	}
	creation := spec.GetVoiceCreate()
	switch creation.GetSource().(type) {
	case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
		return aicapabilities.FeatureInputAudio
	case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
		return aicapabilities.FeatureInputText
	default:
		if len(creation.GetInputs()) > 0 {
			return aicapabilities.FeatureInputAudio
		}
		return ""
	}
}
