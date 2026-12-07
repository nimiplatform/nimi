package capabilitydriver

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// MediaInputsByRole returns all non-nil MediaInputItems whose role matches any
// of roles, preserving caller order.
func MediaInputsByRole(items []*runtimev1.MediaInputItem, roles ...runtimev1.MediaInputRole) []*runtimev1.MediaInputItem {
	if len(items) == 0 || len(roles) == 0 {
		return nil
	}
	var out []*runtimev1.MediaInputItem
	for _, item := range items {
		if item == nil {
			continue
		}
		for _, role := range roles {
			if item.GetRole() == role {
				out = append(out, item)
				break
			}
		}
	}
	return out
}

// MediaInputArtifactIDs returns non-empty artifact IDs from items in order.
func MediaInputArtifactIDs(items []*runtimev1.MediaInputItem) []string {
	var out []string
	for _, item := range items {
		if id := strings.TrimSpace(item.GetRef().GetArtifactId()); id != "" {
			out = append(out, id)
		}
	}
	return out
}

// MediaInputHTTPSURLs returns non-empty https_url values from items in order.
func MediaInputHTTPSURLs(items []*runtimev1.MediaInputItem) []string {
	var out []string
	for _, item := range items {
		if raw := strings.TrimSpace(item.GetRef().GetHttpsUrl()); raw != "" {
			out = append(out, raw)
		}
	}
	return out
}

// ImageSpecReferenceInputs returns ordered REFERENCE and SOURCE inputs from an
// ImageGenerateScenarioSpec.
func ImageSpecReferenceInputs(spec *runtimev1.ImageGenerateScenarioSpec) []*runtimev1.MediaInputItem {
	if spec == nil {
		return nil
	}
	return MediaInputsByRole(spec.GetInputs(),
		runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
		runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
	)
}

// ImageSpecMaskInputs returns ordered MASK inputs from an ImageGenerateScenarioSpec.
func ImageSpecMaskInputs(spec *runtimev1.ImageGenerateScenarioSpec) []*runtimev1.MediaInputItem {
	if spec == nil {
		return nil
	}
	return MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK)
}

// ImageSpecMarkupInputs returns ordered MARKUP inputs from an ImageGenerateScenarioSpec.
func ImageSpecMarkupInputs(spec *runtimev1.ImageGenerateScenarioSpec) []*runtimev1.MediaInputItem {
	if spec == nil {
		return nil
	}
	return MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MARKUP)
}

// ImageSpecControlInputs returns ordered CONTROL inputs from an ImageGenerateScenarioSpec.
func ImageSpecControlInputs(spec *runtimev1.ImageGenerateScenarioSpec) []*runtimev1.MediaInputItem {
	if spec == nil {
		return nil
	}
	return MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL)
}

// SpeechSpecIdentityInput returns the first IDENTITY MediaInputItem if present.
func SpeechSpecIdentityInput(spec *runtimev1.SpeechSynthesizeScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_IDENTITY)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// SpeechSpecPerformanceInput returns the first PERFORMANCE MediaInputItem if present.
func SpeechSpecPerformanceInput(spec *runtimev1.SpeechSynthesizeScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_PERFORMANCE)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// SpeechTranscribeSourceInput returns the primary SOURCE MediaInputItem from a
// SpeechTranscribeScenarioSpec.
func SpeechTranscribeSourceInput(spec *runtimev1.SpeechTranscribeScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// VoiceCreateReferenceInput returns the primary REFERENCE or SOURCE
// MediaInputItem from a VoiceCreateScenarioSpec.
func VoiceCreateReferenceInput(spec *runtimev1.VoiceCreateScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(),
		runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
		runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
	)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// MusicSpecScoreInput returns the first SCORE MediaInputItem if present.
func MusicSpecScoreInput(spec *runtimev1.MusicGenerateScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SCORE)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// MusicSpecAudioReferenceInput returns the first audio REFERENCE MediaInputItem if present.
func MusicSpecAudioReferenceInput(spec *runtimev1.MusicGenerateScenarioSpec) *runtimev1.MediaInputItem {
	for _, item := range MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE) {
		if item.GetMediaKind() == runtimev1.MediaKind_MEDIA_KIND_AUDIO || item.GetMediaKind() == runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED {
			return item
		}
	}
	return nil
}

// MusicSpecVideoReferenceInput returns the first video REFERENCE MediaInputItem if present.
func MusicSpecVideoReferenceInput(spec *runtimev1.MusicGenerateScenarioSpec) *runtimev1.MediaInputItem {
	for _, item := range MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE) {
		if item.GetMediaKind() == runtimev1.MediaKind_MEDIA_KIND_VIDEO {
			return item
		}
	}
	return nil
}

// AudioSeparateSourceInput returns the primary SOURCE MediaInputItem from an
// AudioSeparateScenarioSpec.
func AudioSeparateSourceInput(spec *runtimev1.AudioSeparateScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// AudioSpeakerEmbedSourceInput returns the primary SOURCE MediaInputItem from an
// AudioSpeakerEmbedScenarioSpec.
func AudioSpeakerEmbedSourceInput(spec *runtimev1.AudioSpeakerEmbedScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// MusicTranscribeSourceInput returns the primary SOURCE MediaInputItem from a
// MusicTranscribeScenarioSpec.
func MusicTranscribeSourceInput(spec *runtimev1.MusicTranscribeScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// VoiceConvertSourceInput returns the primary SOURCE MediaInputItem from an
// AudioVoiceConvertScenarioSpec.
func VoiceConvertSourceInput(spec *runtimev1.AudioVoiceConvertScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}

// VoiceConvertReferenceInput returns the primary REFERENCE MediaInputItem from
// an AudioVoiceConvertScenarioSpec.
func VoiceConvertReferenceInput(spec *runtimev1.AudioVoiceConvertScenarioSpec) *runtimev1.MediaInputItem {
	items := MediaInputsByRole(spec.GetInputs(), runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE)
	if len(items) == 0 {
		return nil
	}
	return items[0]
}
