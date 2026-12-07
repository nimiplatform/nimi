package nimillm

import (
	"net/http"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
)

// HTTPResponseErrorOptions configures bridging an upstream HTTP error response
// onto a structured *aidiagnostic.Error (D-03).
type HTTPResponseErrorOptions struct {
	StatusCode  int
	Body        []byte
	Headers     http.Header
	Dialect     string
	Field       string
	Retryable   *bool
	DiscardBody bool
}

// NormalizeDialectHTTPError bridges an upstream HTTP error response from a
// Cloud wire dialect onto a structured *aidiagnostic.Error.
//
// Normal dialects extract and sanitize structured upstream error.message
// (<= 256B UTF-8) and error codes via aidiagnostic. Only typesafe.systemone
// discards the upstream response body completely (D-03).
func NormalizeDialectHTTPError(dialect string, status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return SanitizeHTTPError(status, body, hdr, dialect, nil, isTypeSafeSystemOneDialect(dialect))
}

// SanitizeHTTPError bridges raw HTTP response components onto a structured
// *aidiagnostic.Error at RejectionLayer=UpstreamOrEngine.
//
// Invariants (D-03):
//   - Always attributes failures to aidiagnostic.UpstreamOrEngine.
//   - Preserves retryable hints on 429 and 5xx (and 408) while NEVER setting
//     Retryable=true on 400, 401, 403, 404, 422 (or other non-retryable 4xx).
//   - Enforces DiscardBody=true whenever discardBody is true OR dialect is
//     typesafe.systemone, ensuring the upstream error body is never parsed,
//     inspected, or surfaced.
func SanitizeHTTPError(
	status int,
	body []byte,
	headers http.Header,
	dialect string,
	retryable *bool,
	discardBody bool,
) *aidiagnostic.Error {
	return NormalizeHTTPError(HTTPResponseErrorOptions{
		StatusCode:  status,
		Body:        body,
		Headers:     headers,
		Dialect:     dialect,
		Retryable:   retryable,
		DiscardBody: discardBody,
	})
}

// NormalizeHTTPError converts opts into a normalized *aidiagnostic.Error.
func NormalizeHTTPError(opts HTTPResponseErrorOptions) *aidiagnostic.Error {
	dialect := strings.TrimSpace(opts.Dialect)
	effectiveDiscard := opts.DiscardBody || isTypeSafeSystemOneDialect(dialect)

	contentType := ""
	if opts.Headers != nil {
		contentType = opts.Headers.Get("Content-Type")
	}

	summary := aidiagnostic.SafeStatusSummary(opts.StatusCode)
	var (
		upstreamMessage string
		upstreamCode    string
	)
	if effectiveDiscard {
		// Privacy boundary (typesafe.systemone): raw body is never passed to
		// JSON parsing, regex inspection, or bad-request classification.
		upstreamMessage = aidiagnostic.SanitizeUpstreamMessage(nil, "", aidiagnostic.SanitizeOptions{
			DiscardBody:           true,
			FallbackStatusMessage: summary,
		})
	} else {
		sanitizeOpts := aidiagnostic.SanitizeOptions{DiscardBody: false}
		upstreamMessage = aidiagnostic.SanitizeUpstreamMessage(opts.Body, contentType, sanitizeOpts)
		upstreamCode = aidiagnostic.ExtractUpstreamErrorCode(opts.Body, contentType, sanitizeOpts)
	}

	grpcCode, reasonCode, actionHint, retryable := classifyUpstreamHTTPStatus(
		opts.StatusCode,
		upstreamMessage,
		opts.Retryable,
		effectiveDiscard,
	)

	diag := aidiagnostic.ExecutionDiagnostic{
		Layer:           aidiagnostic.UpstreamOrEngine,
		Dialect:         dialect,
		Field:           strings.TrimSpace(opts.Field),
		UpstreamCode:    upstreamCode,
		UpstreamMessage: upstreamMessage,
		Retryable:       retryable,
	}
	if opts.StatusCode > 0 {
		diag.UpstreamStatus = aidiagnostic.StatusPtr(opts.StatusCode)
	}

	return aidiagnostic.New(grpcCode, reasonCode, diag, summary).WithActionHint(actionHint)
}

func isTypeSafeSystemOneDialect(dialect string) bool {
	return strings.EqualFold(strings.TrimSpace(dialect), DialectTypeSafeSystemOne)
}

func classifyUpstreamHTTPStatus(
	status int,
	sanitizedMessage string,
	retryHint *bool,
	bodyDiscarded bool,
) (codes.Code, runtimev1.ReasonCode, string, bool) {
	retryable := resolveHTTPRetryable(status, retryHint)

	if !bodyDiscarded && IsContentFilterMessage(sanitizedMessage) {
		return codes.PermissionDenied, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED, "adjust_prompt_or_media_content", false
	}

	switch status {
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		if bodyDiscarded {
			return codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, "check_input_and_extensions", false
		}
		grpcCode, reasonCode, actionHint := classifyProviderBadRequest(sanitizedMessage)
		return grpcCode, reasonCode, actionHint, false

	case http.StatusUnauthorized, http.StatusForbidden:
		return codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, "refresh_provider_api_key_or_reconnect_connector", false

	case http.StatusPaymentRequired:
		if !bodyDiscarded {
			grpcCode, reasonCode, actionHint := classifyProviderBadRequest(sanitizedMessage)
			if reasonCode == runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED || reasonCode == runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
				return grpcCode, reasonCode, actionHint, false
			}
		}
		return codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, "replenish_provider_balance_or_adjust_quota", false

	case http.StatusNotFound:
		return codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND, "switch_model_or_refresh_connector_models", false

	case http.StatusRequestTimeout, http.StatusGatewayTimeout:
		return codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, "retry_or_check_provider_endpoint", retryable

	case http.StatusTooManyRequests:
		return codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, "retry_after_rate_limit_or_adjust_quota", retryable

	case http.StatusInternalServerError:
		return codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, "retry_or_check_provider_health", retryable

	case http.StatusBadGateway, http.StatusServiceUnavailable:
		if !bodyDiscarded && providerUnavailablePayloadIsMediaOptionFailure(sanitizedMessage) {
			return codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "adjust_tts_voice_or_audio_options", false
		}
		return codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, "check_provider_endpoint_or_local_runtime_health", retryable

	default:
		if status >= 400 && status < 500 {
			return codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, "check_input_and_extensions", false
		}
		return codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, "check_provider_endpoint_or_local_runtime_health", retryable
	}
}

func resolveHTTPRetryable(status int, hint *bool) bool {
	switch status {
	case http.StatusBadRequest,
		http.StatusUnauthorized,
		http.StatusPaymentRequired,
		http.StatusForbidden,
		http.StatusNotFound,
		http.StatusMethodNotAllowed,
		http.StatusNotAcceptable,
		http.StatusConflict,
		http.StatusGone,
		http.StatusRequestEntityTooLarge,
		http.StatusRequestURITooLong,
		http.StatusUnsupportedMediaType,
		http.StatusUnprocessableEntity,
		http.StatusUnavailableForLegalReasons:
		return false
	case http.StatusTooManyRequests, http.StatusRequestTimeout:
		if hint != nil {
			return *hint
		}
		return true
	default:
		if status >= 500 && status <= 599 {
			if hint != nil {
				return *hint
			}
			return status != http.StatusNotImplemented
		}
		return false
	}
}
