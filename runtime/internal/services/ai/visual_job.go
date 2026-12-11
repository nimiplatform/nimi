package ai

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func validUpscaleSource(spec *runtimev1.MediaUpscaleScenarioSpec, kind runtimev1.MediaKind) bool {
	if len(spec.GetInputs()) != 1 || len(spec.ProtoReflect().GetUnknown()) != 0 {
		return false
	}
	item := spec.Inputs[0]
	return item.GetRole() == runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE && item.GetMediaKind() == kind && item.GetRef().GetSource() != nil
}

func validateVideoUpscaleSpec(spec *runtimev1.MediaUpscaleScenarioSpec) error {
	kind := runtimev1.MediaKind_MEDIA_KIND_VIDEO
	if spec.GetTargetResolution() == "" {
		return validateMediaUpscaleSpec(spec, kind)
	}
	if validUpscaleSource(spec, kind) && spec.Scale == 0 && spec.Seed == nil {
		return nil
	}
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
}

func visualJobInputs(spec *runtimev1.ScenarioSpec) []*runtimev1.MediaInputItem {
	switch source := spec.GetSpec().(type) {
	case *runtimev1.ScenarioSpec_VideoGenerate:
		return source.VideoGenerate.GetInputs()
	case *runtimev1.ScenarioSpec_VideoPortraitAnimate:
		return source.VideoPortraitAnimate.GetInputs()
	case *runtimev1.ScenarioSpec_VideoTransform:
		return source.VideoTransform.GetInputs()
	case *runtimev1.ScenarioSpec_VideoUpscale:
		return source.VideoUpscale.GetInputs()
	}
	return nil
}

func validateVisualJobSpec(kind runtimev1.ScenarioType, spec *runtimev1.ScenarioSpec) error {
	invalid := grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	var sources, audio, identities, references int
	for _, input := range visualJobInputs(spec) {
		if input.GetRef() == nil {
			return invalid
		}
		switch input.Role {
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
			sources++
			if kind == runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE && input.MediaKind != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
				return invalid
			}
			if kind == runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM && input.MediaKind != runtimev1.MediaKind_MEDIA_KIND_VIDEO {
				return invalid
			}
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_PERFORMANCE:
			audio++
			if input.MediaKind != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
				return invalid
			}
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_IDENTITY:
			identities++
			if input.MediaKind != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
				return invalid
			}
		case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE:
			references++
			if input.MediaKind != runtimev1.MediaKind_MEDIA_KIND_IMAGE {
				return invalid
			}
		default:
			return invalid
		}
	}
	if sources != 1 || audio > 1 || identities > 1 {
		return invalid
	}
	if kind == runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE {
		portrait := spec.GetVideoPortraitAnimate()
		if portrait == nil || identities != 0 || (audio == 0 && strings.TrimSpace(portrait.Text) == "") {
			return invalid
		}
		for _, cue := range portrait.Timeline {
			if cue == nil || cue.EndMs <= cue.StartMs || strings.TrimSpace(cue.Instruction) == "" {
				return invalid
			}
		}
		return nil
	}
	transform := spec.GetVideoTransform()
	if transform == nil {
		return invalid
	}
	switch transform.GetTransformKind() {
	case runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_LIP_SYNC:
		if references > 0 || (audio == 0 && (strings.TrimSpace(transform.Text) == "" || transform.VoiceRef == nil)) || (audio > 0 && (transform.Text != "" || transform.VoiceRef != nil)) {
			return invalid
		}
	case runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_STYLE_TRANSFER,
		runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_VIRTUAL_TRYON,
		runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_SUBJECT_REPLACEMENT,
		runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_BACKGROUND_REPLACEMENT:
		if audio != 0 || identities != 0 || transform.VoiceRef != nil || transform.Text != "" || (strings.TrimSpace(transform.Instruction) == "" && references == 0) {
			return invalid
		}
	default:
		return invalid
	}
	return nil
}
