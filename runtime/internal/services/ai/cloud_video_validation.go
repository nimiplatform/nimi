package ai

import (
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/grpc/codes"
)

// validateCloudVideoSpecAgainstSurface validates structural video mode/role
// requirements and dialect wire-surface honesty without ever rejecting Day-0
// unlisted models with AI_MODEL_NOT_FOUND.
func validateCloudVideoSpecAgainstSurface(
	surface nimillm.WireSurface,
	spec *runtimev1.VideoGenerateScenarioSpec,
) error {
	if spec == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	modeToken := videoModeCatalogToken(spec.GetMode())
	if modeToken == "" {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}

	actualRoles := videoScenarioInputRoles(spec)
	requiredRoles := requiredVideoRolesForMode(spec.GetMode())
	if spec.GetMode() == runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE {
		anchors := []string{"reference_image", "reference_video", "reference_audio"}
		if len(filterVideoRoles(actualRoles, anchors)) == 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		requiredRoles = nil
	}
	if !sameStringSet(filterVideoRoles(actualRoles, requiredRoles), requiredRoles) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}

	// Enforce dialect input-role honesty when the dialect declares explicit role slots.
	for _, role := range actualRoles {
		switch role {
		case "first_frame":
			if !surface.SupportsRole(mediacustody.RoleFirstFrame) && !surface.SupportsRole(mediacustody.RoleSource) && !surface.SupportsRole(mediacustody.RoleReference) {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
		case "last_frame":
			if !surface.SupportsRole(mediacustody.RoleLastFrame) && !surface.SupportsRole(mediacustody.RoleReference) {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
		case "reference_image", "reference_video", "reference_audio":
			if !surface.SupportsRole(mediacustody.RoleReference) && !surface.SupportsRole(mediacustody.RoleSource) {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
		}
	}

	options := spec.GetOptions()
	if options == nil {
		return nil
	}
	if options.DurationSeconds != nil && options.GetDurationSeconds() == 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.DurationSeconds != nil && options.GetDurationSeconds() < -1 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.Fps != nil && options.GetFps() <= 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if options.Frames != nil && options.GetFrames() <= 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if len(surface.SupportedFields) > 0 {
		if strings.TrimSpace(options.GetResolution()) != "" && !surface.SupportsField("resolution") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if strings.TrimSpace(options.GetRatio()) != "" && !surface.SupportsField("aspect_ratio") && !surface.SupportsField("ratio") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if options.DurationSeconds != nil && !surface.SupportsField("duration_sec") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if options.Fps != nil && !surface.SupportsField("fps") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if options.Seed != nil && !surface.SupportsField("seed") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if options.CameraFixed != nil && !surface.SupportsField("camera_fixed") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if options.GenerateAudio != nil && !surface.SupportsField("generate_audio") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if options.ReturnLastFrame != nil && options.GetReturnLastFrame() && !surface.SupportsField("return_last_frame") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	return nil
}

func videoModeCatalogToken(mode runtimev1.VideoMode) string {
	switch mode {
	case runtimev1.VideoMode_VIDEO_MODE_T2V:
		return "t2v"
	case runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME:
		return "i2v_first_frame"
	case runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_LAST:
		return "i2v_first_last"
	case runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE:
		return "i2v_reference"
	default:
		return ""
	}
}

func videoScenarioInputRoles(spec *runtimev1.VideoGenerateScenarioSpec) []string {
	if spec == nil {
		return nil
	}
	roles := map[string]struct{}{}
	if strings.TrimSpace(spec.GetPrompt()) != "" {
		roles["prompt"] = struct{}{}
	}
	for _, item := range spec.GetInputs() {
		if item == nil {
			continue
		}
		switch item.GetRole() {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME:
			roles["first_frame"] = struct{}{}
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_LAST_FRAME:
			roles["last_frame"] = struct{}{}
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
			switch item.GetMediaKind() {
			case runtimev1.MediaKind_MEDIA_KIND_AUDIO:
				roles["reference_audio"] = struct{}{}
			case runtimev1.MediaKind_MEDIA_KIND_VIDEO:
				roles["reference_video"] = struct{}{}
			default:
				roles["reference_image"] = struct{}{}
			}
		}
	}
	out := make([]string, 0, len(roles))
	for role := range roles {
		out = append(out, role)
	}
	sort.Strings(out)
	return out
}

func requiredVideoRolesForMode(mode runtimev1.VideoMode) []string {
	switch mode {
	case runtimev1.VideoMode_VIDEO_MODE_T2V:
		return []string{"prompt"}
	case runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME:
		return []string{"first_frame"}
	case runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_LAST:
		return []string{"first_frame", "last_frame"}
	case runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE:
		return []string{"reference_image"}
	default:
		return nil
	}
}

func videoReferenceImageCount(spec *runtimev1.VideoGenerateScenarioSpec) int {
	count := 0
	if spec == nil {
		return count
	}
	for _, item := range spec.GetInputs() {
		if item == nil {
			continue
		}
		if (item.GetRole() == runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE ||
			item.GetRole() == runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE) &&
			(item.GetMediaKind() == runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED ||
				item.GetMediaKind() == runtimev1.MediaKind_MEDIA_KIND_IMAGE) {
			count++
		}
	}
	return count
}

func sameStringSet(left []string, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	if len(left) == 0 {
		return true
	}
	lset := make(map[string]struct{}, len(left))
	for _, item := range left {
		lset[strings.ToLower(strings.TrimSpace(item))] = struct{}{}
	}
	for _, item := range right {
		if _, ok := lset[strings.ToLower(strings.TrimSpace(item))]; !ok {
			return false
		}
	}
	return true
}

func filterVideoRoles(actual []string, wanted []string) []string {
	if len(actual) == 0 || len(wanted) == 0 {
		return nil
	}
	wantedSet := make(map[string]struct{}, len(wanted))
	for _, item := range wanted {
		wantedSet[strings.ToLower(strings.TrimSpace(item))] = struct{}{}
	}
	filtered := make([]string, 0, len(actual))
	for _, item := range actual {
		if _, ok := wantedSet[strings.ToLower(strings.TrimSpace(item))]; ok {
			filtered = append(filtered, item)
		}
	}
	return filtered
}
