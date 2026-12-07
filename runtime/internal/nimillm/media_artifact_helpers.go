package nimillm

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/oklog/ulid/v2"
	"google.golang.org/protobuf/types/known/structpb"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// ---------------------------------------------------------------------------
// Artifact helpers
// ---------------------------------------------------------------------------

// BinaryArtifact creates a ScenarioArtifact from raw bytes, computing SHA-256,
// detecting MIME type, and extracting structured metadata hints.
func BinaryArtifact(mimeType string, payload []byte, artifactMeta map[string]any) *runtimev1.ScenarioArtifact {
	var (
		digest string
		copied []byte
	)
	if len(payload) > 0 {
		sum := sha256.Sum256(payload)
		digest = fmt.Sprintf("%x", sum)
		copied = append([]byte(nil), payload...)
	}
	resolvedMIME := strings.TrimSpace(mimeType)
	if resolvedMIME == "" && len(payload) > 0 {
		detected := strings.TrimSpace(http.DetectContentType(payload))
		if detected != "" {
			resolvedMIME = detected
		}
	}
	if resolvedMIME == "" {
		resolvedMIME = "application/octet-stream"
	}
	artifact := &runtimev1.ScenarioArtifact{
		ArtifactId: ulid.Make().String(),
		MimeType:   resolvedMIME,
		Bytes:      copied,
		Sha256:     digest,
		SizeBytes:  int64(len(payload)),
	}
	if len(artifactMeta) > 0 {
		artifact.Metadata = ToStruct(artifactMeta)
		if uri := strings.TrimSpace(FirstNonEmpty(
			ValueAsString(artifactMeta["uri"]),
			ValueAsString(artifactMeta["url"]),
		)); uri != "" {
			artifact.Uri = uri
		}
		if durationMS := ValueAsInt64(FirstNonNil(artifactMeta["duration_ms"], artifactMeta["durationMs"])); durationMS > 0 {
			artifact.DurationMs = durationMS
		} else if durationSec := ValueAsInt64(FirstNonNil(artifactMeta["duration_sec"], artifactMeta["durationSec"])); durationSec > 0 {
			artifact.DurationMs = durationSec * 1000
		}
		if fps := ValueAsInt32(artifactMeta["fps"]); fps > 0 {
			artifact.Fps = fps
		}
		if width := ValueAsInt32(artifactMeta["width"]); width > 0 {
			artifact.Width = width
		}
		if height := ValueAsInt32(artifactMeta["height"]); height > 0 {
			artifact.Height = height
		}
		if artifact.GetWidth() == 0 || artifact.GetHeight() == 0 {
			if width, height := ParseDimensionPair(FirstNonEmpty(
				ValueAsString(artifactMeta["size"]),
				ValueAsString(artifactMeta["resolution"]),
			)); width > 0 && height > 0 {
				artifact.Width = width
				artifact.Height = height
			}
		}
		if sampleRate := ValueAsInt32(FirstNonNil(artifactMeta["sample_rate_hz"], artifactMeta["sampleRateHz"])); sampleRate > 0 {
			artifact.SampleRateHz = sampleRate
		}
		if channels := ValueAsInt32(artifactMeta["channels"]); channels > 0 {
			artifact.Channels = channels
		}
	}
	return artifact
}

// ToStruct converts a Go map to a protobuf Struct. Returns nil if the map is
// empty or conversion fails.
func ToStruct(input map[string]any) *structpb.Struct {
	if len(input) == 0 {
		return nil
	}
	value, err := structpb.NewStruct(normalizeStructValue(input).(map[string]any))
	if err != nil {
		return nil
	}
	return value
}

func normalizeStructValue(input any) any {
	switch typed := input.(type) {
	case map[string]any:
		out := make(map[string]any, len(typed))
		for key, value := range typed {
			out[key] = normalizeStructValue(value)
		}
		return out
	case []any:
		out := make([]any, 0, len(typed))
		for _, value := range typed {
			out = append(out, normalizeStructValue(value))
		}
		return out
	case []string:
		out := make([]any, 0, len(typed))
		for _, value := range typed {
			out = append(out, value)
		}
		return out
	case []int:
		out := make([]any, 0, len(typed))
		for _, value := range typed {
			out = append(out, value)
		}
		return out
	case []int32:
		out := make([]any, 0, len(typed))
		for _, value := range typed {
			out = append(out, value)
		}
		return out
	case []int64:
		out := make([]any, 0, len(typed))
		for _, value := range typed {
			out = append(out, value)
		}
		return out
	case []float32:
		out := make([]any, 0, len(typed))
		for _, value := range typed {
			out = append(out, float64(value))
		}
		return out
	case []float64:
		out := make([]any, 0, len(typed))
		for _, value := range typed {
			out = append(out, value)
		}
		return out
	case []bool:
		out := make([]any, 0, len(typed))
		for _, value := range typed {
			out = append(out, value)
		}
		return out
	default:
		return input
	}
}

// ParseDimensionPair parses a "WxH" or "W*H" string into width and height.
func ParseDimensionPair(raw string) (int32, int32) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" {
		return 0, 0
	}
	value = strings.ReplaceAll(value, " ", "")
	for _, separator := range []string{"x", "*"} {
		parts := strings.Split(value, separator)
		if len(parts) != 2 {
			continue
		}
		width, widthErr := strconv.ParseInt(parts[0], 10, 32)
		height, heightErr := strconv.ParseInt(parts[1], 10, 32)
		if widthErr == nil && heightErr == nil && width > 0 && height > 0 {
			return int32(width), int32(height)
		}
	}
	return 0, 0
}
