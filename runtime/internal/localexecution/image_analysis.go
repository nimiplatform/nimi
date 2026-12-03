package localexecution

import (
	"context"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

type ImageAnalysisResult struct {
	PNG           []byte
	Width, Height uint32
	Hands         *runtimev1.HandLandmarksResult
}
type ImageAnalysisExecutionHost interface {
	ExecuteImageAnalysis(context.Context, *capabilitydriver.ONNXImagePlan, func() error) (ImageAnalysisResult, error)
}
