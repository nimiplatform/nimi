package capabilitydriver

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"math"
	"net/url"
	"strings"
	"unicode"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-local-diffusion
func ValidateImageControls(s *runtimev1.ImageGenerateScenarioSpec) error {
	invalid := grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	if s == nil {
		return invalid
	}
	controls := ImageSpecControlInputs(s)
	for _, control := range controls {
		id := control.GetRef().GetArtifactId()
		attrs := control.GetAttributes()
		if id == "" || len(id) > 128 || strings.TrimSpace(id) != id || strings.IndexFunc(id, unicode.IsControl) >= 0 ||
			attrs == nil || attrs.GetControlType() < runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_OPENPOSE ||
			attrs.GetControlType() > runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_REPAINT ||
			len(control.ProtoReflect().GetUnknown()) != 0 {
			return invalid
		}
		if attrs.Strength != nil {
			strength := float64(attrs.GetStrength())
			if math.IsNaN(strength) || math.IsInf(strength, 0) || strength < 0 || strength > 2 {
				return invalid
			}
		}
	}
	switch s.GetComplexity() {
	case "", "low", "medium", "high":
	default:
		return invalid
	}
	switch s.GetOutputFormat() {
	case "", "png", "jpeg", "webp", "gif", "svg":
	default:
		return invalid
	}
	if s.FrameCount != nil && (s.GetFrameCount() < 2 || s.GetFrameCount() > 16) || s.FrameDurationMs != nil && (s.GetFrameDurationMs() < 20 || s.GetFrameDurationMs() > 2000) {
		return invalid
	}
	if (s.FrameCount != nil || s.FrameDurationMs != nil) && s.GetOutputFormat() != "gif" {
		return invalid
	}
	markups := ImageSpecMarkupInputs(s)
	if len(markups) > 1 {
		return invalid
	}
	for _, markup := range markups {
		if value := markup.GetRef().GetHttpsUrl(); value != "" {
			u, e := url.Parse(value)
			if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Fragment != "" || len(value) > 2048 || strings.TrimSpace(value) != value {
				return invalid
			}
		}
		if id := markup.GetRef().GetArtifactId(); id != "" {
			if len(id) > 128 || strings.TrimSpace(id) != id || strings.IndexFunc(id, unicode.IsControl) >= 0 {
				return invalid
			}
		}
	}
	if len(markups) > 0 {
		if len(ImageSpecMaskInputs(s)) > 0 || len(ImageSpecReferenceInputs(s)) == 0 {
			return invalid
		}
	}
	return nil
}

func ImageHasExtendedControls(s *runtimev1.ImageGenerateScenarioSpec) bool {
	return len(ImageSpecControlInputs(s)) > 0 || s.GetComplexity() != "" || s.GetOutputFormat() != "" || len(ImageSpecMarkupInputs(s)) > 0 || s.FrameCount != nil || s.FrameDurationMs != nil
}
