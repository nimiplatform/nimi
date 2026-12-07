package nimillm

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func VideoNegativePrompt(spec *runtimev1.VideoGenerateScenarioSpec) string {
	if spec == nil {
		return ""
	}
	return strings.TrimSpace(spec.GetNegativePrompt())
}

func VideoModeValue(spec *runtimev1.VideoGenerateScenarioSpec) runtimev1.VideoMode {
	if spec == nil {
		return runtimev1.VideoMode_VIDEO_MODE_UNSPECIFIED
	}
	return spec.GetMode()
}

func VideoResolution(spec *runtimev1.VideoGenerateScenarioSpec) string {
	if spec == nil || spec.GetOptions() == nil {
		return ""
	}
	return strings.TrimSpace(spec.GetOptions().GetResolution())
}

func VideoRatio(spec *runtimev1.VideoGenerateScenarioSpec) string {
	if spec == nil || spec.GetOptions() == nil {
		return ""
	}
	return strings.TrimSpace(spec.GetOptions().GetRatio())
}

func VideoDurationSec(spec *runtimev1.VideoGenerateScenarioSpec) int32 {
	if spec == nil || spec.GetOptions() == nil {
		return 0
	}
	return spec.GetOptions().GetDurationSeconds()
}

func VideoFrames(spec *runtimev1.VideoGenerateScenarioSpec) int32 {
	if spec == nil || spec.GetOptions() == nil {
		return 0
	}
	return spec.GetOptions().GetFrames()
}

func VideoFPS(spec *runtimev1.VideoGenerateScenarioSpec) int32 {
	if spec == nil || spec.GetOptions() == nil {
		return 0
	}
	return spec.GetOptions().GetFps()
}

func VideoSeed(spec *runtimev1.VideoGenerateScenarioSpec) int64 {
	if spec == nil || spec.GetOptions() == nil {
		return 0
	}
	return spec.GetOptions().GetSeed()
}

func VideoCameraFixed(spec *runtimev1.VideoGenerateScenarioSpec) bool {
	if spec == nil || spec.GetOptions() == nil {
		return false
	}
	return spec.GetOptions().GetCameraFixed()
}

func VideoWatermark(spec *runtimev1.VideoGenerateScenarioSpec) bool {
	if spec == nil || spec.GetOptions() == nil {
		return false
	}
	return spec.GetOptions().GetWatermark()
}

func VideoGenerateAudio(spec *runtimev1.VideoGenerateScenarioSpec) bool {
	if spec == nil || spec.GetOptions() == nil {
		return false
	}
	return spec.GetOptions().GetGenerateAudio()
}

func VideoDraft(spec *runtimev1.VideoGenerateScenarioSpec) bool {
	if spec == nil || spec.GetOptions() == nil {
		return false
	}
	return spec.GetOptions().GetDraft()
}

func VideoServiceTier(spec *runtimev1.VideoGenerateScenarioSpec) string {
	if spec == nil || spec.GetOptions() == nil {
		return ""
	}
	return strings.TrimSpace(spec.GetOptions().GetServiceTier())
}

func VideoExecutionExpiresAfterSec(spec *runtimev1.VideoGenerateScenarioSpec) int32 {
	if spec == nil || spec.GetOptions() == nil {
		return 0
	}
	return spec.GetOptions().GetExecutionExpiresAfterSeconds()
}

func VideoReturnLastFrame(spec *runtimev1.VideoGenerateScenarioSpec) bool {
	if spec == nil || spec.GetOptions() == nil {
		return false
	}
	return spec.GetOptions().GetReturnLastFrame()
}
