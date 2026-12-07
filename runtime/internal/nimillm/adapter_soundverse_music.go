package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func soundverseOutputError() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}
func validSoundverseID(id string) bool {
	if len(id) == 0 || len(id) > 128 {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}
func soundverseQueryPath(model string) string { return "/" + model + "/status?job_id={task_id}" }
func soundverseBackend(ctx context.Context, cfg MediaAdapterConfig) (*Backend, error) {
	u, err := url.Parse(cfg.BaseURL)
	if err != nil || strings.EqualFold(u.Hostname(), "api.soundverse.ai") {
		return nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, grpcerr.ReasonOptions{Message: "Current Soundverse uses apiv2.soundverse.ai and its own platform API key. Reconfigure the connection explicitly; legacy endpoint credentials are not migrated", ActionHint: "configure_soundverse_apiv2_connection"})
	}
	b, err := nativeMediaBackend(ctx, cfg, "soundverse")
	if err != nil {
		return nil, err
	}
	b.baseURL = strings.TrimRight(cfg.BaseURL, "/")
	return b, nil
}
func soundverseRequest(ctx context.Context, b *Backend, method, path string, body any, idempotency string) (*http.Response, error) {
	var data []byte
	var err error
	if body != nil {
		data, err = json.Marshal(body)
		if err != nil {
			return nil, err
		}
	}
	req, err := b.newRequest(ctx, method, b.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	req.Header.Del("x-api-key")
	req.Header.Set("Authorization", "Bearer "+b.apiKey)
	req.Header.Set("Content-Type", "application/json")
	if idempotency != "" {
		req.Header.Set("Idempotency-Key", idempotency)
	}
	response, err := b.do(req)
	if err != nil {
		return nil, markNativeCreateResponseUnavailable(ctx, MapProviderRequestError(err))
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
		var failure struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&failure)
		reason := runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED
		switch failure.Error {
		case "InvalidGenerationInput":
			reason = runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID
		case "UnknownTool", "ToolNotPriced":
			reason = runtimev1.ReasonCode_AI_MODEL_NOT_FOUND
		}
		if reason != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, reason)
		}
		return nil, MapProviderHTTPError(response.StatusCode, nil)
	}
	return response, nil
}

func (p *CloudProvider) probeSoundverseConnector(ctx context.Context, endpoint, key string, headers map[string]string) error {
	b, err := soundverseBackend(ctx, MediaAdapterConfig{BaseURL: endpoint, APIKey: key, Headers: headers, AllowLoopbackEndpoint: p.allowLoopbackEndpoint})
	if err != nil {
		return err
	}
	defer b.client.CloseIdleConnections()
	response, err := soundverseRequest(ctx, b, http.MethodGet, "/v1/account/balance", nil, "")
	if err != nil {
		return err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out struct {
		Total *int64 `json:"total_effective"`
		Base  *int64 `json:"base_effective"`
		Extra *int64 `json:"extra_tokens"`
	}
	if err := DecodeResponseJSON(response, &out); err != nil {
		return err
	}
	if out.Total == nil || out.Base == nil || out.Extra == nil {
		return soundverseOutputError()
	}
	return nil
}
