package managedimagebackend

import (
	"context"
	"errors"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"math"
	"strings"
)

const (
	VideoProtocolVersion     uint32 = 2
	hyperFlowH3VideoRecipeID        = capabilitydriver.HyperFlowH3VideoRecipeID

	backendLoadVideoModelMethod = "/backend.Backend/LoadVideoModel"
	backendGenerateVideoMethod  = "/backend.Backend/GenerateVideo"
	backendCancelVideoMethod    = "/backend.Backend/CancelVideo"
)

const (
	VideoErrorProtocolMismatch   = "protocol_mismatch"
	VideoErrorEngineIncompatible = "engine_incompatible"
	VideoErrorLoad               = "load"
	VideoErrorInference          = "inference"
	VideoErrorPostcondition      = "postcondition"
	VideoErrorCanceled           = "canceled"
)

// VideoError preserves the wrapper-private failure kind across the dynamic
// gRPC protocol. Callers must not infer success from a partial AV payload.
type VideoError struct {
	Kind string
	Err  error
}

func (e *VideoError) Error() string {
	if e == nil || e.Err == nil {
		return "managed video operation failed"
	}
	return e.Err.Error()
}

func (e *VideoError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

func VideoErrorKindOf(err error) string {
	var target *VideoError
	if errors.As(err, &target) {
		return target.Kind
	}
	return ""
}

func videoError(kind string, err error) error {
	if err == nil {
		err = fmt.Errorf("managed video operation failed")
	}
	return &VideoError{Kind: strings.TrimSpace(kind), Err: err}
}

type VideoModelRequest struct {
	BackendAddress          string
	ProcessKey              string
	RecipeID                string
	DiffusionPath           string
	SampleSteps             int
	EncoderPath             string
	VideoVAEPath            string
	AudioVAEPath            string
	ConditioningMode        string
	CFGScale                float64
	FlowShift               float64
	SampleMethod            string
	Scheduler               string
	DiffusionFlashAttention bool
	OffloadToCPU            bool
	RNG                     string
}

func isSilentFirstFrameConditioning(mode string) bool {
	return mode == "wan22-text" || mode == "wan22-first-image"
}

func isAudioVideoConditioning(mode string) bool {
	return mode == "fl2va-t2va" || mode == "ref2va-image"
}

func validateVideoModelRecipe(request VideoModelRequest) error {
	if request.RecipeID == "" || !validVideoRecipeToken(request.RecipeID, false) || request.SampleSteps < 0 || request.SampleSteps > 100 {
		return videoError(VideoErrorLoad, fmt.Errorf("managed video recipe or steps are invalid"))
	}
	if request.RecipeID == hyperFlowH3VideoRecipeID && (request.SampleSteps != 6 || request.CFGScale != 1 || request.FlowShift != 12 || request.SampleMethod != "euler" || request.Scheduler != "") {
		return videoError(VideoErrorLoad, fmt.Errorf("HyperFlow H3 Flash requires its six-step Euler schedule"))
	}
	switch {
	case isSilentFirstFrameConditioning(request.ConditioningMode):
		if request.AudioVAEPath != "" || request.SampleSteps == 0 {
			return videoError(VideoErrorLoad, fmt.Errorf("invalid silent video model configuration"))
		}
	case isAudioVideoConditioning(request.ConditioningMode):
		if request.AudioVAEPath == "" {
			return videoError(VideoErrorLoad, fmt.Errorf("invalid audio-video model configuration"))
		}
	default:
		return videoError(VideoErrorLoad, fmt.Errorf("invalid managed video conditioning mode %q", request.ConditioningMode))
	}
	if math.IsNaN(request.CFGScale) || math.IsInf(request.CFGScale, 0) || request.CFGScale < 0 || request.CFGScale > 30 || request.CFGScale > math.MaxFloat32 {
		return videoError(VideoErrorLoad, fmt.Errorf("managed H3 video cfg scale is invalid"))
	}
	if math.IsNaN(request.FlowShift) || math.IsInf(request.FlowShift, 0) || request.FlowShift < 0 || request.FlowShift > math.MaxFloat32 {
		return videoError(VideoErrorLoad, fmt.Errorf("managed H3 video flow shift is invalid"))
	}
	for label, value := range map[string]string{
		"sample method": request.SampleMethod,
		"scheduler":     request.Scheduler,
	} {
		if !validVideoRecipeToken(value, true) {
			return videoError(VideoErrorLoad, fmt.Errorf("managed H3 video %s is invalid", label))
		}
	}
	switch request.RNG {
	case "std_default", "cuda", "cpu":
	default:
		return videoError(VideoErrorLoad, fmt.Errorf("managed H3 video RNG is invalid"))
	}
	return nil
}

func validVideoRecipeToken(value string, engineDefault bool) bool {
	if value == "" {
		return true
	}
	if value != strings.TrimSpace(value) || len(value) > 64 {
		return false
	}
	if engineDefault && value == "engine-default" {
		return true
	}
	for _, character := range value {
		if character >= 'a' && character <= 'z' || character >= 'A' && character <= 'Z' ||
			character >= '0' && character <= '9' || strings.ContainsRune("+_.-", character) {
			continue
		}
		return false
	}
	return true
}

type VideoLoadDiagnostics struct {
	Reused          bool
	PackageIdentity string
}

type VideoGenerateRequest struct {
	AudioRequired  bool
	BackendAddress string
	Width          int
	Height         int
	FrameCount     int
	FPS            int
	Seed           int64
	Prompt         string
	NegativePrompt string
	ReferenceImage []byte
	OnProgress     func(VideoGenerateProgress)
}

type VideoGenerateProgress struct {
	CurrentStep int32
	TotalSteps  int32
}

type VideoFrame struct {
	RGBBytes []byte
	Width    int
	Height   int
}

type VideoAudio struct {
	PCMSamples []float32
	Channels   int
	SampleRate int
}

type VideoCandidate struct {
	Frames     []VideoFrame
	FrameCount int
	FPS        int
	Audio      VideoAudio
	ComputeMS  int64
}

// videoEngine is the narrow in-process C API seam. Tests inject fakes; the
// production implementations bind the selected sd.cpp library.
type videoEngine interface {
	Load(VideoModelRequest) (bool, error)
	Generate(context.Context, VideoGenerateRequest, func(VideoGenerateProgress)) (VideoCandidate, error)
	Cancel() error
	Free() error
}

func validateVideoCandidate(req VideoGenerateRequest, candidate VideoCandidate) error {
	if req.Width <= 0 || req.Height <= 0 || req.FrameCount <= 0 || req.FPS != 24 {
		return videoError(VideoErrorPostcondition, fmt.Errorf("managed video request has invalid postcondition shape"))
	}
	if candidate.FrameCount != req.FrameCount || len(candidate.Frames) != req.FrameCount || candidate.FPS != req.FPS {
		return videoError(VideoErrorPostcondition, fmt.Errorf("managed video frame count/fps postcondition failed: got frames=%d/%d fps=%d want=%d/%d/%d", len(candidate.Frames), candidate.FrameCount, candidate.FPS, req.FrameCount, req.FrameCount, req.FPS))
	}
	frameBytes, overflow := checkedVideoByteCount(req.Width, req.Height, 3)
	if overflow {
		return videoError(VideoErrorPostcondition, fmt.Errorf("managed video frame dimensions overflow"))
	}
	for index, frame := range candidate.Frames {
		if frame.Width != req.Width || frame.Height != req.Height || len(frame.RGBBytes) != frameBytes {
			return videoError(VideoErrorPostcondition, fmt.Errorf("managed video frame %d shape postcondition failed", index))
		}
	}
	if !req.AudioRequired {
		if len(candidate.Audio.PCMSamples) != 0 || candidate.Audio.Channels != 0 || candidate.Audio.SampleRate != 0 {
			return videoError(VideoErrorPostcondition, fmt.Errorf("silent video returned an unexpected audio track"))
		}
		return nil
	}
	if candidate.Audio.Channels != 2 || candidate.Audio.SampleRate != 32000 || len(candidate.Audio.PCMSamples) == 0 || len(candidate.Audio.PCMSamples)%2 != 0 {
		return videoError(VideoErrorPostcondition, fmt.Errorf("managed video audio postcondition failed: samples=%d channels=%d sample_rate=%d", len(candidate.Audio.PCMSamples), candidate.Audio.Channels, candidate.Audio.SampleRate))
	}
	return nil
}

func checkedVideoByteCount(width, height, channels int) (int, bool) {
	if width <= 0 || height <= 0 || channels <= 0 {
		return 0, true
	}
	value := int64(width) * int64(height) * int64(channels)
	if value <= 0 || int64(int(value)) != value {
		return 0, true
	}
	return int(value), false
}

func contextVideoError(ctx context.Context, fallback error) error {
	if ctx != nil && ctx.Err() != nil {
		return videoError(VideoErrorCanceled, ctx.Err())
	}
	return fallback
}
