package nimillm

import (
	"net/http"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// ---------------------------------------------------------------------------
// MIME resolution
// ---------------------------------------------------------------------------

// ResolveImageArtifactMIME determines the MIME type for an image artifact.
// Returned bytes decide the type: b64_json and url name the transport, not the
// image format, and a declared type that disagrees with the bytes makes App
// media readers reject the artifact. The requested format applies only when no
// recognizable image bytes are available.
func ResolveImageArtifactMIME(spec *runtimev1.ImageGenerateScenarioSpec, payload []byte) string {
	if len(payload) > 0 {
		detected := strings.TrimSpace(http.DetectContentType(payload))
		if strings.HasPrefix(detected, "image/") {
			return detected
		}
	}
	responseFormat := ""
	if spec != nil {
		responseFormat = strings.ToLower(strings.TrimSpace(spec.GetOutputFormat()))
	}
	switch responseFormat {
	case "jpeg", "jpg", "image/jpeg":
		return "image/jpeg"
	case "webp", "image/webp":
		return "image/webp"
	}
	return "image/png"
}

// ResolveVideoArtifactMIME determines the MIME type for a video artifact.
func ResolveVideoArtifactMIME(spec *runtimev1.VideoGenerateScenarioSpec, payload []byte) string {
	detected := strings.TrimSpace(http.DetectContentType(payload))
	if strings.HasPrefix(detected, "video/") {
		return detected
	}
	return "video/mp4"
}

// ResolveSpeechArtifactMIME determines the MIME type for a speech artifact
// from the spec audio_format or content detection.
func ResolveSpeechArtifactMIME(spec *runtimev1.SpeechSynthesizeScenarioSpec, payload []byte) string {
	audioFormat := ""
	if spec != nil {
		audioFormat = strings.ToLower(strings.TrimSpace(spec.GetAudioFormat()))
	}
	switch audioFormat {
	case "wav", "audio/wav":
		return "audio/wav"
	case "mp3", "mpeg", "audio/mpeg":
		return "audio/mpeg"
	case "ogg", "opus", "ogg_opus", "ogg_vorbis", "audio/ogg":
		return "audio/ogg"
	case "flac", "audio/flac":
		return "audio/flac"
	case "aac", "audio/aac":
		return "audio/aac"
	case "pcm", "audio/pcm":
		return "audio/pcm"
	}
	detected := strings.TrimSpace(http.DetectContentType(payload))
	if strings.HasPrefix(detected, "audio/") {
		return detected
	}
	return "audio/mpeg"
}

// ResolveTranscriptionArtifactMIME determines the MIME type for a
// transcription artifact from the spec response_format.
func ResolveTranscriptionArtifactMIME(spec *runtimev1.SpeechTranscribeScenarioSpec) string {
	responseFormat := ""
	if spec != nil {
		responseFormat = strings.ToLower(strings.TrimSpace(spec.GetResponseFormat()))
	}
	switch responseFormat {
	case "json", "application/json":
		return "application/json"
	case "srt", "text/srt":
		return "text/srt"
	case "vtt", "text/vtt":
		return "text/vtt"
	default:
		return "text/plain"
	}
}

// ---------------------------------------------------------------------------
// Spec metadata
// ---------------------------------------------------------------------------

// ApplyImageSpecMetadata applies image spec metadata (dimensions from size)
// onto the artifact.
func ApplyImageSpecMetadata(artifact *runtimev1.ScenarioArtifact, spec *runtimev1.ImageGenerateScenarioSpec) {
	if artifact == nil || spec == nil {
		return
	}
	if width, height := ParseDimensionPair(spec.GetSize()); width > 0 && height > 0 {
		artifact.Width = width
		artifact.Height = height
	}
}

// ApplyVideoSpecMetadata applies video spec metadata (duration, fps,
// resolution) onto the artifact.
func ApplyVideoSpecMetadata(artifact *runtimev1.ScenarioArtifact, spec *runtimev1.VideoGenerateScenarioSpec) {
	if artifact == nil || spec == nil {
		return
	}
	if durationSec := VideoDurationSec(spec); durationSec > 0 {
		artifact.DurationMs = int64(durationSec) * 1000
	}
	if fps := VideoFPS(spec); fps > 0 {
		artifact.Fps = fps
	}
	if width, height := ParseDimensionPair(VideoResolution(spec)); width > 0 && height > 0 {
		artifact.Width = width
		artifact.Height = height
	}
}

// ApplySpeechSpecMetadata applies speech spec metadata (sample rate) onto
// the artifact.
func ApplySpeechSpecMetadata(artifact *runtimev1.ScenarioArtifact, spec *runtimev1.SpeechSynthesizeScenarioSpec) {
	if artifact == nil || spec == nil {
		return
	}
	if spec.GetSampleRateHz() > 0 {
		artifact.SampleRateHz = spec.GetSampleRateHz()
	}
}

// ApplyMusicSpecMetadata applies music generation spec metadata onto the artifact.
func ApplyMusicSpecMetadata(artifact *runtimev1.ScenarioArtifact, spec *runtimev1.MusicGenerateScenarioSpec) {
	if artifact == nil || spec == nil {
		return
	}
	if spec.GetDurationSeconds() > 0 {
		artifact.DurationMs = int64(spec.GetDurationSeconds()) * 1000
	}
}

// ApplyTranscriptionSpecMetadata applies transcription result shape metadata.
// Input audio provenance remains in the artifact metadata; ScenarioArtifact.Uri
// is reserved for the output artifact body location.
func ApplyTranscriptionSpecMetadata(artifact *runtimev1.ScenarioArtifact, spec *runtimev1.SpeechTranscribeScenarioSpec) {
	if artifact == nil || spec == nil {
		return
	}
	if spec.GetSpeakerCount() > 0 {
		artifact.Channels = spec.GetSpeakerCount()
	}
}

// ---------------------------------------------------------------------------
// Audio source
// ---------------------------------------------------------------------------

// JoinAudioChunks concatenates multiple audio byte chunks into one slice.
func JoinAudioChunks(chunks [][]byte) []byte {
	total := 0
	for _, chunk := range chunks {
		total += len(chunk)
	}
	if total == 0 {
		return nil
	}
	joined := make([]byte, 0, total)
	for _, chunk := range chunks {
		joined = append(joined, chunk...)
	}
	return joined
}
