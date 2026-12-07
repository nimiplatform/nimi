package nimillm

import (
	"encoding/json"
	"net/http"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const (
	chatGPTPlanProvider        = "openai_chatgpt_plan"
	chatGPTPlanResponsesPath   = "/v1/responses"
	chatGPTPlanErrorBodyLimit  = 64 << 10
	ChatGPTPlanManageUsageHint = "manage_chatgpt_plan_usage"
)

func (b *Backend) isChatGPTPlanBackend() bool {
	return b != nil && strings.TrimSpace(b.Name) == "cloud-"+chatGPTPlanProvider
}

// withoutRedirects returns a clone whose client reports a redirect as the
// final response, so a fixed SIWC endpoint also bounds every hop.
func (b *Backend) withoutRedirects() *Backend {
	if b == nil || b.client == nil {
		return b
	}
	clone := *b
	client := *b.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	clone.client = &client
	return &clone
}

func chatGPTPlanPrimitiveTextUnsupported() error {
	return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, grpcerr.ReasonOptions{
		Message: "ChatGPT plan text runs only through its exact stateless Responses adapter",
	})
}

// chatGPTPlanHTTPError maps a pre-stream admission or Responses failure. The
// route may answer with a Responses error object or a diagnostic detail body.
func chatGPTPlanHTTPError(status int, body []byte) error {
	var payload struct {
		Error *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	code := ""
	if json.Unmarshal(body, &payload) == nil && payload.Error != nil {
		code = payload.Error.Code
	}
	return ChatGPTPlanFailure(status, code)
}

func ChatGPTPlanFailure(status int, code string) error {
	code = strings.TrimSpace(code)
	reason, grpcCode, hint := runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, codes.Unavailable, "retry_later"
	switch code {
	case "subscription_sharing_usage_limit_exceeded":
		reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, codes.ResourceExhausted, ChatGPTPlanManageUsageHint
	case "subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable":
		reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, codes.Unavailable, "retry_later"
	case "subscription_sharing_user_not_eligible":
		reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, codes.PermissionDenied, "chatgpt_plan_not_eligible"
	case "subscription_sharing_invalid_user":
		reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, codes.Unauthenticated, "check_chatgpt_plan_account"
	case "chatpass_v2_scope_not_authorized", "chatpass_v2_invalid_authorization_context":
		reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, codes.PermissionDenied, "check_chatgpt_plan_account"
	case "subscription_sharing_route_not_supported":
		reason, grpcCode, hint = runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED, codes.FailedPrecondition, ""
	case "subscription_sharing_unsupported_capability":
		reason, grpcCode, hint = runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, codes.InvalidArgument, ""
	case "model_not_found":
		reason, grpcCode, hint = runtimev1.ReasonCode_AI_MODEL_NOT_FOUND, codes.NotFound, "select_available_model"
	default:
		switch {
		case status == http.StatusUnauthorized:
			reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, codes.Unauthenticated, "check_chatgpt_plan_account"
		case status == http.StatusForbidden:
			reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, codes.PermissionDenied, "check_chatgpt_plan_account"
		case status == http.StatusNotFound:
			reason, grpcCode, hint = runtimev1.ReasonCode_AI_MODEL_NOT_FOUND, codes.NotFound, "select_available_model"
		case status == http.StatusTooManyRequests:
			reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, codes.ResourceExhausted, ChatGPTPlanManageUsageHint
		case status >= 300 && status < 400:
			reason, grpcCode, hint = runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN, codes.FailedPrecondition, ""
		case status == http.StatusBadRequest:
			reason, grpcCode, hint = runtimev1.ReasonCode_AI_INPUT_INVALID, codes.InvalidArgument, ""
		}
	}
	return grpcerr.WithReasonCodeOptions(grpcCode, reason, grpcerr.ReasonOptions{
		ActionHint: hint, Message: "ChatGPT plan request failed",
		Metadata: map[string]string{"provider_error_code": code},
	})
}
