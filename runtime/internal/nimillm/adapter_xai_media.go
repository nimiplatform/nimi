package nimillm

import (
	"strconv"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const xaiImageQueryPath = "/v1/images/{task_id}"
const xaiVideoQueryPath = "/v1/videos/{task_id}"

func validXAITaskID(id string) bool {
	if len(id) == 0 || len(id) > 128 {
		return false
	}
	for _, r := range id {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

func xaiMediaInvalid() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}

type xaiMediaUsage struct {
	Input  *int64 `json:"input_tokens"`
	Output *int64 `json:"output_tokens"`
	Cost   *int64 `json:"cost_in_usd_ticks"`
}

func (u *xaiMediaUsage) normalize() (*runtimev1.UsageStats, error) {
	if u == nil {
		return nil, nil
	}
	if u.Input != nil && *u.Input < 0 || u.Output != nil && *u.Output < 0 || u.Cost != nil && *u.Cost < 0 {
		return nil, xaiMediaInvalid()
	}
	if u.Input == nil || u.Output == nil {
		return nil, nil
	}
	return &runtimev1.UsageStats{InputTokens: *u.Input, OutputTokens: *u.Output}, nil
}

func (u *xaiMediaUsage) metadata(dialectID string) map[string]any {
	out := map[string]any{"dialect": dialectID}
	if u != nil && u.Cost != nil {
		out["provider_cost_in_usd_ticks"] = strconv.FormatInt(*u.Cost, 10)
	}
	return out
}

type xaiTaskError struct {
	Code string `json:"code"`
}
