package aicapabilities

import (
	"errors"
	"strings"
)

const (
	TextGenerate         = "text.generate"
	FeatureInputImage    = "input.image"
	FeatureInputMask     = "input.mask"
	FeatureInputAudio    = "input.audio"
	FeatureInputText     = "input.text"
	FeatureInputVideo    = "input.video"
	FeatureInputPDF      = "input.pdf"
	TextEmbed            = "text.embed"
	TextAnnotate         = "text.annotate"
	TextDecide           = "text.decide"
	TextRerank           = "text.rerank"
	ImageGenerate        = "image.generate"
	VideoGenerate        = "video.generate"
	VideoPortraitAnimate = "video.portrait.animate"
	VideoTransform       = "video.transform"
	SoundEffectGenerate  = "audio.sound_effect.generate"
	WorldGenerate        = "world.generate"
	AudioSynthesize      = "audio.synthesize"
	AudioTranscribe      = "audio.transcribe"
	AudioSeparate        = "audio.separate"
	AudioSpeakerEmbed    = "audio.speaker.embed"
	VoiceCreate          = "voice.create"
	MusicGenerate        = "music.generate"
	MusicTranscribe      = "music.transcribe"
	AudioVoiceConvert    = "audio.voice.convert"
	RealtimeInteract     = "realtime.interact"
	VisionLocate         = "vision.locate"
	DocumentLayout       = "document.layout"
	DocumentOCR          = "document.ocr"
	ImageFaceSwap        = "image.face_swap"
	VideoFaceSwap        = "video.face_swap"
	ImageUpscale         = "image.upscale"
	VideoUpscale         = "video.upscale"
	HandLandmarks        = "vision.hand_landmarks"
	HeadReconstruct      = "vision.head_reconstruct"
	FaceTrack            = "vision.face_track"
	MaterialNormals      = "image.normal_map"
)

var ErrUnknownCatalogCapability = errors.New("unknown catalog capability")

// canonicalCatalog is the Runtime registry projection of the closed Platform
// canonical capability catalog. Consumers obtain a fresh snapshot rather than
// maintaining feature-local capability lists.
var canonicalCatalog = []string{
	AudioSpeakerEmbed,
	TextGenerate,
	TextAnnotate,
	TextDecide,
	TextEmbed,
	TextRerank,
	AudioSynthesize,
	AudioTranscribe,
	AudioSeparate,
	VoiceCreate,
	ImageGenerate,
	VideoGenerate,
	WorldGenerate,
	MusicTranscribe,
	AudioVoiceConvert,
	SoundEffectGenerate,
	MusicGenerate,
	RealtimeInteract,
	DocumentLayout,
	DocumentOCR,
	VisionLocate,
	ImageFaceSwap,
	VideoTransform,
	VideoPortraitAnimate,
	VideoFaceSwap,
	ImageUpscale,
	VideoUpscale,
	HandLandmarks,
	MaterialNormals,
	HeadReconstruct,
	FaceTrack,
}

var standardizedFeaturesByCapability = map[string]map[string]struct{}{
	TextDecide: {FeatureInputImage: {}, FeatureInputVideo: {}, FeatureInputAudio: {}, FeatureInputPDF: {}},
	TextEmbed:  {FeatureInputImage: {}},
	TextRerank: {FeatureInputImage: {}},
	TextGenerate: {
		FeatureInputImage: {},
		FeatureInputAudio: {},
		FeatureInputVideo: {},
		FeatureInputPDF:   {},
	},
	ImageGenerate: {
		FeatureInputImage: {},
		FeatureInputMask:  {},
	},
	VideoGenerate: {
		FeatureInputImage: {},
		FeatureInputAudio: {},
		FeatureInputVideo: {},
	},
	WorldGenerate: {
		FeatureInputImage: {},
	},
	MusicGenerate: {
		FeatureInputAudio: {},
	},
	VoiceCreate: {
		FeatureInputText:  {},
		FeatureInputAudio: {},
	},
}

func CanonicalCatalog() []string {
	return append([]string(nil), canonicalCatalog...)
}

// IsCanonicalCatalogCapability accepts only an exact current token. It is the
// storage/admission boundary used by AIConfig, LCC, and selection owners; it
// never normalizes legacy or case-variant identities.
func IsCanonicalCatalogCapability(value string) bool {
	canonical, err := NormalizeCatalogCapability(value)
	return err == nil && value == canonical
}

// SupportsStandardizedFeature reports whether an exact feature belongs to the
// exact current CapabilityContract. Provider- or Driver-private options do not
// enter this public feature vocabulary.
func SupportsStandardizedFeature(capability string, feature string) bool {
	if !IsCanonicalCatalogCapability(capability) || strings.TrimSpace(feature) != feature {
		return false
	}
	_, ok := standardizedFeaturesByCapability[capability][feature]
	return ok
}

// NormalizeCatalogCapability returns the canonical catalog capability token.
// Unknown values are rejected rather than auto-mapped to preserve hard-cut semantics.
func NormalizeCatalogCapability(value string) (string, error) {
	normalized := strings.ToLower(strings.TrimSpace(value))
	for _, capability := range canonicalCatalog {
		if normalized == capability {
			return capability, nil
		}
	}
	return "", ErrUnknownCatalogCapability
}

// HasCatalogCapability reports whether capabilities contains the expected
// canonical catalog capability token, ignoring case and surrounding whitespace.
func HasCatalogCapability(capabilities []string, expected string) bool {
	normalizedExpected, err := NormalizeCatalogCapability(expected)
	if err != nil {
		return false
	}
	for _, capability := range capabilities {
		normalizedCapability, err := NormalizeCatalogCapability(capability)
		if err != nil {
			continue
		}
		if normalizedCapability == normalizedExpected {
			return true
		}
	}
	return false
}
