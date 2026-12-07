package nimillm

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const miniMaxH3QueryPath = "/v2/query/video_generation/{task_id}"

func miniMaxMediaBaseURL(endpoint string) string {
	u, err := url.Parse(strings.TrimSpace(endpoint))
	if err != nil || u.Host == "" {
		return ""
	}
	path := strings.TrimRight(u.EscapedPath(), "/")
	for _, suffix := range []string{"/v1", "/v2"} {
		if strings.HasSuffix(path, suffix) {
			path = strings.TrimSuffix(path, suffix)
			break
		}
	}
	u.RawPath = path
	u.Path, err = url.PathUnescape(path)
	if err != nil {
		return ""
	}
	return u.String()
}

type miniMaxH3Task struct {
	id, model, status string
	data              map[string]any
}

func queryMiniMaxH3Task(ctx context.Context, cfg MediaAdapterConfig, id, model string) (*miniMaxH3Task, error) {
	key, keyErr := requireProviderAPIKey(cfg.APIKey)
	if keyErr != nil {
		return nil, keyErr
	}
	response := map[string]any{}
	path := ResolveTaskQueryPath(miniMaxH3QueryPath, id)
	if err := DoJSONRequestWithHeaders(ctx, http.MethodGet, JoinURL(miniMaxMediaBaseURL(cfg.BaseURL), path), key, nil, &response, cfg.Headers); err != nil {
		return nil, err
	}
	invalid := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	task, ok := response["task"].(map[string]any)
	if !ok {
		return nil, invalid
	}
	returnedID, idOK := task["id"].(string)
	status, statusOK := task["status"].(string)
	if !idOK || returnedID != id || !statusOK {
		return nil, invalid
	}
	rawModel, hasModel := task["model"]
	returnedModel, modelOK := rawModel.(string)
	if hasModel && (!modelOK || (model != "" && returnedModel != model)) {
		return nil, invalid
	}
	switch status {
	case "queued", "running", "cancelled", "failed", "succeeded":
	default:
		return nil, invalid
	}
	if status == "succeeded" && (!modelOK || strings.TrimSpace(returnedModel) == "") {
		return nil, invalid
	}
	return &miniMaxH3Task{id: returnedID, model: returnedModel, status: status, data: task}, nil
}

func miniMaxH3Usage(raw any) (*runtimev1.UsageStats, error) {
	if raw == nil {
		return nil, nil
	}
	var values struct {
		Prompt     *int64 `json:"prompt_tokens"`
		Completion *int64 `json:"completion_tokens"`
		Total      *int64 `json:"total_tokens"`
	}
	bytes, err := json.Marshal(raw)
	invalid := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	if err != nil || json.Unmarshal(bytes, &values) != nil {
		return nil, invalid
	}
	for _, v := range []*int64{values.Prompt, values.Completion, values.Total} {
		if v != nil && *v < 0 {
			return nil, invalid
		}
	}
	if values.Completion == nil {
		return nil, nil
	}
	if values.Prompt != nil {
		if values.Total != nil && (*values.Total < *values.Completion || *values.Total-*values.Completion != *values.Prompt) {
			return nil, invalid
		}
		return &runtimev1.UsageStats{InputTokens: *values.Prompt, OutputTokens: *values.Completion}, nil
	}
	if values.Total == nil {
		return nil, nil
	}
	if *values.Total < *values.Completion {
		return nil, invalid
	}
	return &runtimev1.UsageStats{InputTokens: *values.Total - *values.Completion, OutputTokens: *values.Completion}, nil
}

func CancelMiniMaxH3Task(ctx context.Context, taskID, modelID string, cfg MediaAdapterConfig) (ProviderTaskCleanupOutcome, error) {
	ctx = mediaAdapterEndpointPolicyContext(ctx, cfg)
	id := strings.TrimSpace(taskID)
	task, err := queryMiniMaxH3Task(ctx, cfg, id, strings.TrimSpace(modelID))
	if err != nil {
		return ProviderTaskCleanupFailed, err
	}
	if task.status == "running" {
		return ProviderTaskCleanupNotCancelable, nil
	}
	if task.status == "cancelled" {
		return ProviderTaskCleanupCanceled, nil
	}
	response := map[string]any{}
	err = DoJSONRequestWithHeaders(ctx, http.MethodDelete, JoinURL(miniMaxMediaBaseURL(cfg.BaseURL), "/v2/video_generation/"+url.PathEscape(id)), cfg.APIKey, nil, &response, cfg.Headers)
	if err != nil {
		// Queue consumption can race the cancellation. Observe once, never issue
		// a second mutation or infer a successful stop from a failed DELETE.
		current, queryErr := queryMiniMaxH3Task(ctx, cfg, id, strings.TrimSpace(modelID))
		if queryErr == nil && current.status == "running" {
			return ProviderTaskCleanupNotCancelable, err
		}
		if queryErr == nil && current.status == "cancelled" {
			return ProviderTaskCleanupCanceled, nil
		}
		return ProviderTaskCleanupFailed, err
	}
	if response["task_id"] != id {
		return ProviderTaskCleanupUnconfirmed, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if response["action"] == "cancelled" && response["status"] == "cancelled" {
		return ProviderTaskCleanupCanceled, nil
	}
	if response["action"] == "deleted" && response["status"] == "deleted" {
		return ProviderTaskCleanupResourcesDeleted, nil
	}
	return ProviderTaskCleanupUnconfirmed, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}
