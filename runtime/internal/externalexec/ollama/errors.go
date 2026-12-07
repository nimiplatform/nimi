package ollama

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

var (
	// ErrStreamIncomplete reports that an Ollama NDJSON chat stream ended or
	// disconnected before delivering a terminal frame with done=true.
	ErrStreamIncomplete = errors.New("ollama: stream ended before terminal done frame")
	// ErrInvalidResponse reports that Ollama returned malformed, incomplete, or
	// contract-violating output.
	ErrInvalidResponse = errors.New("ollama: invalid response payload")
	// ErrInputLengthExceeded reports that Ollama rejected an input exceeding the
	// model context window (for example with truncate=false).
	ErrInputLengthExceeded = errors.New("ollama: input length exceeds model context limit")
)

type ollamaErrorBody struct {
	Error string `json:"error"`
}

func extractOllamaErrorMessage(body []byte) string {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return ""
	}
	var parsed ollamaErrorBody
	if err := json.Unmarshal(body, &parsed); err == nil && strings.TrimSpace(parsed.Error) != "" {
		return strings.TrimSpace(parsed.Error)
	}
	return trimmed
}

func isContextLengthOverflowMessage(lowerMsg string) bool {
	if lowerMsg == "" {
		return false
	}
	return strings.Contains(lowerMsg, "exceeds the context length") ||
		strings.Contains(lowerMsg, "exceeds context length") ||
		strings.Contains(lowerMsg, "input length exceeds") ||
		strings.Contains(lowerMsg, "prompt is too long") ||
		strings.Contains(lowerMsg, "input too long") ||
		strings.Contains(lowerMsg, "too many tokens") ||
		strings.Contains(lowerMsg, "context length exceeded") ||
		strings.Contains(lowerMsg, "max context length")
}

func isModelNotFoundMessage(lowerMsg string) bool {
	if lowerMsg == "" {
		return false
	}
	return strings.Contains(lowerMsg, "not found") &&
		(strings.Contains(lowerMsg, "model") || strings.Contains(lowerMsg, "try pulling"))
}

func isUnsupportedOperationMessage(lowerMsg string) bool {
	if lowerMsg == "" {
		return false
	}
	return strings.Contains(lowerMsg, "does not support") ||
		strings.Contains(lowerMsg, "not supported")
}

func sanitizeCauseText(raw string, ep externalexec.ResolvedEndpoint) string {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		return ""
	}
	if token := strings.TrimSpace(ep.BearerToken); token != "" {
		clean = strings.ReplaceAll(clean, token, "[REDACTED]")
	}
	if base := strings.TrimSpace(ep.BaseURL); base != "" {
		clean = strings.ReplaceAll(clean, base, "[ENDPOINT]")
		if parsed, err := url.Parse(base); err == nil {
			if host := strings.TrimSpace(parsed.Host); host != "" {
				clean = strings.ReplaceAll(clean, host, "[ENDPOINT_HOST]")
			}
			if hostname := strings.TrimSpace(parsed.Hostname()); hostname != "" && hostname != parsed.Host {
				clean = strings.ReplaceAll(clean, hostname, "[ENDPOINT_HOST]")
			}
		}
	}
	clean = scrubIPAddresses(clean)
	if len(clean) > 256 {
		clean = clean[:256]
	}
	return clean
}

// scrubIPAddresses redacts IPv4, IPv6, and IP:port literals (including resolved
// LAN/loopback/DNS server socket addresses) as defense-in-depth.
func scrubIPAddresses(input string) string {
	var out strings.Builder
	out.Grow(len(input))
	i := 0
	for i < len(input) {
		if !isAddrTokenChar(input[i]) {
			out.WriteByte(input[i])
			i++
			continue
		}
		j := i
		for j < len(input) && isAddrTokenChar(input[j]) {
			j++
		}
		token := input[i:j]
		out.WriteString(redactIPToken(token))
		i = j
	}
	return out.String()
}

func isAddrTokenChar(b byte) bool {
	return (b >= '0' && b <= '9') ||
		(b >= 'a' && b <= 'f') ||
		(b >= 'A' && b <= 'F') ||
		b == '.' || b == ':' || b == '[' || b == ']'
}

func redactIPToken(token string) string {
	trimmed := strings.TrimRight(token, ".:")
	suffix := token[len(trimmed):]
	if trimmed == "" {
		return token
	}
	if _, err := netip.ParseAddrPort(trimmed); err == nil {
		return "[REDACTED_IP]" + suffix
	}
	if _, err := netip.ParseAddr(trimmed); err == nil {
		return "[REDACTED_IP]" + suffix
	}
	if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
		if _, err := netip.ParseAddr(trimmed[1 : len(trimmed)-1]); err == nil {
			return "[REDACTED_IP]" + suffix
		}
	}
	return token
}

// describeTransportCause produces a sanitized diagnostic summary of err without
// ever formatting *net.OpError Addr/Source, *net.DNSError Name/Server, *net.AddrError,
// or raw URLs/tokens.
func describeTransportCause(err error, ep externalexec.ResolvedEndpoint) string {
	if err == nil {
		return "unknown transport error"
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		if dnsErr.IsTimeout {
			return "dns lookup timeout"
		}
		return "dns lookup failed"
	}
	var certErr *tls.CertificateVerificationError
	var recordErr tls.RecordHeaderError
	var alertErr tls.AlertError
	if errors.As(err, &certErr) || errors.As(err, &recordErr) || errors.As(err, &alertErr) {
		return "tls handshake failed"
	}
	var addrErr *net.AddrError
	if errors.As(err, &addrErr) {
		return "invalid network address"
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		opName := strings.TrimSpace(opErr.Op)
		if opName == "" {
			opName = "network"
		}
		var sysErr *os.SyscallError
		if errors.As(opErr.Err, &sysErr) {
			if sysErr.Err != nil {
				return fmt.Sprintf("%s %s error: %s", opName, sysErr.Syscall, sanitizeCauseText(sysErr.Err.Error(), ep))
			}
			return fmt.Sprintf("%s %s error", opName, sysErr.Syscall)
		}
		if opErr.Err != nil {
			return fmt.Sprintf("%s error: %s", opName, describeTransportCause(opErr.Err, ep))
		}
		return opName + " error"
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return "unexpected EOF"
	}
	return sanitizeCauseText(err.Error(), ep)
}

// mapTransportError normalizes HTTP/network/context failures into typed Runtime
// gRPC errors while guaranteeing BaseURL, raw IP, and BearerToken never leak.
func mapTransportError(ctx context.Context, op string, err error, ep externalexec.ResolvedEndpoint) error {
	if err == nil {
		return nil
	}
	// Strip *url.Error wrapper first because its Error() string includes the full URL.
	var urlErr *url.Error
	if errors.As(err, &urlErr) && urlErr.Err != nil {
		err = urlErr.Err
	}
	if _, typed := grpcerr.ExtractReasonCode(err); typed {
		return err
	}
	if errors.Is(err, externalexec.ErrEndpointPolicyRejected) || errors.Is(err, externalexec.ErrRedirectPolicyRejected) {
		return grpcerr.WrapWithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			err,
			grpcerr.ReasonOptions{Message: "ollama endpoint is not permitted by locality policy"},
		)
	}
	if errors.Is(err, externalexec.ErrEndpointDNSResolution) {
		return grpcerr.WrapWithReasonCode(
			codes.Unavailable,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			err,
			grpcerr.ReasonOptions{Message: "ollama host DNS resolution failed"},
		)
	}
	if errors.Is(err, context.Canceled) || (ctx != nil && errors.Is(ctx.Err(), context.Canceled)) {
		return grpcerr.WrapWithReasonCode(
			codes.Canceled,
			runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED,
			context.Canceled,
			grpcerr.ReasonOptions{
				ActionHint: "retry_if_cancellation_was_unintentional",
				Message:    "ollama request canceled",
			},
		)
	}
	if errors.Is(err, context.DeadlineExceeded) || (ctx != nil && errors.Is(ctx.Err(), context.DeadlineExceeded)) {
		return grpcerr.WrapWithReasonCode(
			codes.DeadlineExceeded,
			runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			context.DeadlineExceeded,
			grpcerr.ReasonOptions{
				ActionHint: "retry_or_check_provider_endpoint",
				Message:    "ollama request timed out",
			},
		)
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return grpcerr.WrapWithReasonCode(
			codes.DeadlineExceeded,
			runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			fmt.Errorf("%s: network timeout", op),
			grpcerr.ReasonOptions{
				ActionHint: "retry_or_check_provider_endpoint",
				Message:    "ollama request timed out",
			},
		)
	}
	return grpcerr.WrapWithReasonCode(
		codes.Unavailable,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		fmt.Errorf("%s: transport error: %s", op, describeTransportCause(err, ep)),
		grpcerr.ReasonOptions{
			ActionHint: "check_provider_endpoint_or_local_runtime_health",
			Message:    "ollama endpoint unreachable",
		},
	)
}

// mapHTTPError maps non-200 Ollama HTTP responses and in-band error frames into
// typed Runtime errors with clean, secret-free public messages.
func mapHTTPError(op string, statusCode int, body []byte, ep externalexec.ResolvedEndpoint) error {
	rawMsg := extractOllamaErrorMessage(body)
	return mapOllamaErrorMessage(op, statusCode, rawMsg, ep)
}

func mapOllamaErrorMessage(op string, statusCode int, rawMsg string, ep externalexec.ResolvedEndpoint) error {
	lowerMsg := strings.ToLower(strings.TrimSpace(rawMsg))
	safeCause := fmt.Errorf("%s: status=%d %s", op, statusCode, sanitizeCauseText(rawMsg, ep))
	meta := map[string]string{}
	if statusCode > 0 {
		meta["provider_http_status"] = strconv.Itoa(statusCode)
	}

	switch statusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		return grpcerr.WrapWithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			safeCause,
			grpcerr.ReasonOptions{
				ActionHint: "refresh_external_executor_credential",
				Message:    "ollama authentication failed",
				Metadata:   meta,
			},
		)
	case http.StatusNotFound:
		return grpcerr.WrapWithReasonCode(
			codes.NotFound,
			runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
			safeCause,
			grpcerr.ReasonOptions{
				ActionHint: "pull_model_or_refresh_discovered_targets",
				Message:    "ollama model or endpoint not found",
				Metadata:   meta,
			},
		)
	case http.StatusRequestEntityTooLarge:
		return grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_LIMIT_EXCEEDED,
			fmt.Errorf("%w: %v", ErrInputLengthExceeded, safeCause),
			grpcerr.ReasonOptions{
				ActionHint: "reduce_input_length",
				Message:    "ollama input length exceeds model context limit",
				Metadata:   meta,
			},
		)
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		if isContextLengthOverflowMessage(lowerMsg) {
			return grpcerr.WrapWithReasonCode(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_LIMIT_EXCEEDED,
				fmt.Errorf("%w: %v", ErrInputLengthExceeded, safeCause),
				grpcerr.ReasonOptions{
					ActionHint: "reduce_input_length",
					Message:    "ollama input length exceeds model context limit",
					Metadata:   meta,
				},
			)
		}
		if isModelNotFoundMessage(lowerMsg) {
			return grpcerr.WrapWithReasonCode(
				codes.NotFound,
				runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
				safeCause,
				grpcerr.ReasonOptions{
					ActionHint: "pull_model_or_refresh_discovered_targets",
					Message:    "ollama model not found",
					Metadata:   meta,
				},
			)
		}
		msg := "ollama rejected request parameters"
		if isUnsupportedOperationMessage(lowerMsg) {
			msg = "ollama model does not support requested operation"
		}
		return grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			safeCause,
			grpcerr.ReasonOptions{
				ActionHint: "inspect_request_parameters",
				Message:    msg,
				Metadata:   meta,
			},
		)
	case http.StatusRequestTimeout, http.StatusGatewayTimeout:
		return grpcerr.WrapWithReasonCode(
			codes.DeadlineExceeded,
			runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			safeCause,
			grpcerr.ReasonOptions{
				ActionHint: "retry_or_check_provider_endpoint",
				Message:    "ollama request timed out",
				Metadata:   meta,
			},
		)
	case http.StatusTooManyRequests:
		return grpcerr.WrapWithReasonCode(
			codes.ResourceExhausted,
			runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
			safeCause,
			grpcerr.ReasonOptions{
				ActionHint: "retry_after_backoff",
				Message:    "ollama endpoint rate limited",
				Metadata:   meta,
			},
		)
	case http.StatusInternalServerError:
		if isContextLengthOverflowMessage(lowerMsg) {
			return grpcerr.WrapWithReasonCode(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_LIMIT_EXCEEDED,
				fmt.Errorf("%w: %v", ErrInputLengthExceeded, safeCause),
				grpcerr.ReasonOptions{
					ActionHint: "reduce_input_length",
					Message:    "ollama input length exceeds model context limit",
					Metadata:   meta,
				},
			)
		}
		if isModelNotFoundMessage(lowerMsg) {
			return grpcerr.WrapWithReasonCode(
				codes.NotFound,
				runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
				safeCause,
				grpcerr.ReasonOptions{
					ActionHint: "pull_model_or_refresh_discovered_targets",
					Message:    "ollama model not found",
					Metadata:   meta,
				},
			)
		}
		return grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			safeCause,
			grpcerr.ReasonOptions{
				ActionHint: "check_ollama_server_logs",
				Message:    "ollama server internal error",
				Metadata:   meta,
			},
		)
	default:
		if statusCode == http.StatusOK || statusCode == 0 {
			// In-band {"error": "..."} inside a 200 JSON/NDJSON payload.
			if isContextLengthOverflowMessage(lowerMsg) {
				return grpcerr.WrapWithReasonCode(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_INPUT_LIMIT_EXCEEDED,
					fmt.Errorf("%w: %v", ErrInputLengthExceeded, safeCause),
					grpcerr.ReasonOptions{
						ActionHint: "reduce_input_length",
						Message:    "ollama input length exceeds model context limit",
					},
				)
			}
			if isModelNotFoundMessage(lowerMsg) {
				return grpcerr.WrapWithReasonCode(
					codes.NotFound,
					runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
					safeCause,
					grpcerr.ReasonOptions{
						ActionHint: "pull_model_or_refresh_discovered_targets",
						Message:    "ollama model not found",
					},
				)
			}
			return grpcerr.WrapWithReasonCode(
				codes.Internal,
				runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
				safeCause,
				grpcerr.ReasonOptions{
					ActionHint: "check_ollama_server_logs",
					Message:    "ollama returned an execution error",
				},
			)
		}
		return grpcerr.WrapWithReasonCode(
			codes.Unavailable,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			safeCause,
			grpcerr.ReasonOptions{
				ActionHint: "check_provider_endpoint_or_local_runtime_health",
				Message:    "ollama endpoint unavailable",
				Metadata:   meta,
			},
		)
	}
}

func dialectForOp(op string) string {
	lower := strings.ToLower(strings.TrimSpace(op))
	if strings.Contains(lower, "embed") {
		return "ollama.embed"
	}
	return "ollama.chat"
}

func wireDecodeError(dialect, field, publicMsg string, cause error) error {
	var wrapped error
	if cause != nil {
		wrapped = fmt.Errorf("%w: %s: %w", ErrInvalidResponse, field, cause)
	} else {
		wrapped = fmt.Errorf("%w: %s: %s", ErrInvalidResponse, field, publicMsg)
	}
	return aidiagnostic.Wrap(
		codes.Internal,
		runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.WireDecode,
			Dialect: dialect,
			Field:   field,
		},
		publicMsg,
		wrapped,
	).WithActionHint("check_ollama_version_and_model_health")
}

func dialectSurfaceError(dialect, field, publicMsg string) error {
	return aidiagnostic.New(
		codes.InvalidArgument,
		runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.DialectSurface,
			Dialect: dialect,
			Field:   field,
		},
		publicMsg,
	).WithActionHint("inspect_request_parameters")
}

func invalidOutputError(op, publicMsg string, cause error) error {
	return wireDecodeError(dialectForOp(op), op, publicMsg, cause)
}

func invalidInputError(publicMsg string) error {
	return grpcerr.WithReasonCodeOptions(
		codes.InvalidArgument,
		runtimev1.ReasonCode_AI_INPUT_INVALID,
		grpcerr.ReasonOptions{
			ActionHint: "inspect_request_parameters",
			Message:    publicMsg,
		},
	)
}

func streamBrokenError(publicMsg string, cause error) error {
	wrapped := ErrStreamIncomplete
	if cause != nil {
		wrapped = fmt.Errorf("%w: %w", ErrStreamIncomplete, cause)
	}
	return aidiagnostic.Wrap(
		codes.Unavailable,
		runtimev1.ReasonCode_AI_STREAM_BROKEN,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.WireDecode,
			Dialect:   "ollama.chat",
			Field:     "stream",
			Retryable: true,
		},
		publicMsg,
		wrapped,
	).WithActionHint("retry_request")
}
