package nimillm

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const openRouterVideoQueryPath = "/v1/videos/{task_id}"

func openRouterOutputError() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}

type openRouterUsage struct {
	Input        *int64 `json:"prompt_tokens"`
	Output       *int64 `json:"completion_tokens"`
	Total        *int64 `json:"total_tokens"`
	NativeInput  *int64 `json:"input_tokens"`
	NativeOutput *int64 `json:"output_tokens"`
}

func (u *openRouterUsage) stats() (*runtimev1.UsageStats, error) {
	if u == nil {
		return nil, nil
	}
	if u.NativeInput != nil {
		if u.Input != nil && *u.Input != *u.NativeInput {
			return nil, openRouterOutputError()
		}
		u.Input = u.NativeInput
	}
	if u.NativeOutput != nil {
		if u.Output != nil && *u.Output != *u.NativeOutput {
			return nil, openRouterOutputError()
		}
		u.Output = u.NativeOutput
	}
	if u.Input != nil && *u.Input < 0 || u.Output != nil && *u.Output < 0 || u.Total != nil && *u.Total < 0 {
		return nil, openRouterOutputError()
	}
	if u.Input == nil {
		return nil, nil
	}
	if u.Output != nil {
		return &runtimev1.UsageStats{InputTokens: *u.Input, OutputTokens: *u.Output}, nil
	}
	if u.Total != nil {
		if *u.Total < *u.Input {
			return nil, openRouterOutputError()
		}
		return &runtimev1.UsageStats{InputTokens: *u.Input, OutputTokens: *u.Total - *u.Input}, nil
	}
	return nil, nil
}

func validOpenRouterTaskID(id string) bool {
	return id != "" && len(id) <= 128 && strings.IndexFunc(id, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_')
	}) < 0
}
