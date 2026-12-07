// Package aidiagnostic provides the unified 6-layer, 7-field execution
// diagnostic model, gRPC ReasonCode bridging, and upstream error message
// sanitization shared across Cloud, Local, and External AI execution paths.
package aidiagnostic

import (
	"errors"
	"fmt"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// RejectionLayer identifies which architectural layer rejected or failed an
// execution request.
type RejectionLayer string

const (
	RejectionLayerUnspecified RejectionLayer = ""
	ConfigOrRouting           RejectionLayer = "config_or_routing"
	CustodyOrInput            RejectionLayer = "custody_or_input"
	DialectSurface            RejectionLayer = "dialect_surface"
	UpstreamOrEngine          RejectionLayer = "upstream_or_engine"
	WireDecode                RejectionLayer = "wire_decode"
	Transport                 RejectionLayer = "transport"
)

// String returns the canonical wire string of the rejection layer.
func (l RejectionLayer) String() string {
	return string(l)
}

// IsValid reports whether l is one of the 6 defined non-empty rejection layers.
func (l RejectionLayer) IsValid() bool {
	switch l {
	case ConfigOrRouting,
		CustodyOrInput,
		DialectSurface,
		UpstreamOrEngine,
		WireDecode,
		Transport:
		return true
	default:
		return false
	}
}

// ParseRejectionLayer parses a canonical layer name (case-insensitive,
// accepting either snake_case or REJECTION_LAYER_* enum names).
func ParseRejectionLayer(raw string) (RejectionLayer, bool) {
	normalized := strings.ToLower(strings.TrimSpace(raw))
	normalized = strings.TrimPrefix(normalized, "rejection_layer_")
	layer := RejectionLayer(normalized)
	if !layer.IsValid() {
		return RejectionLayerUnspecified, false
	}
	return layer, true
}

const (
	maxDialectTokenBytes = 128
	maxFieldTokenBytes   = 128
	maxUpstreamCodeBytes = 64
)

// ExecutionDiagnostic is the pure Go representation of the 7-field execution
// failure attribution record (v2.1 D-03).
type ExecutionDiagnostic struct {
	Layer           RejectionLayer `json:"layer"`
	Dialect         string         `json:"dialect,omitempty"`
	Field           string         `json:"field,omitempty"`
	UpstreamStatus  *int32         `json:"upstream_status,omitempty"`
	UpstreamCode    string         `json:"upstream_code,omitempty"`
	UpstreamMessage string         `json:"upstream_message,omitempty"`
	Retryable       bool           `json:"retryable,omitempty"`
}

// StatusPtr returns a pointer to the int32 HTTP/engine status code.
func StatusPtr(statusCode int) *int32 {
	v := int32(statusCode)
	return &v
}

// IsZero reports whether d carries no populated diagnostic fields.
func (d ExecutionDiagnostic) IsZero() bool {
	return d.Layer == RejectionLayerUnspecified &&
		strings.TrimSpace(d.Dialect) == "" &&
		strings.TrimSpace(d.Field) == "" &&
		d.UpstreamStatus == nil &&
		strings.TrimSpace(d.UpstreamCode) == "" &&
		strings.TrimSpace(d.UpstreamMessage) == "" &&
		!d.Retryable
}

// Clone returns a deep copy of d, ensuring UpstreamStatus is not aliased.
func (d ExecutionDiagnostic) Clone() ExecutionDiagnostic {
	out := d
	if d.UpstreamStatus != nil {
		v := *d.UpstreamStatus
		out.UpstreamStatus = &v
	}
	return out
}

// Normalize returns a cloned, sanitized, byte-bounded copy of d safe for
// persistence and gRPC transport.
func (d ExecutionDiagnostic) Normalize() ExecutionDiagnostic {
	out := d.Clone()
	out.Dialect = truncateUTF8(stripControlAndCollapse(out.Dialect), maxDialectTokenBytes)
	out.Field = truncateUTF8(stripControlAndCollapse(out.Field), maxFieldTokenBytes)
	out.UpstreamCode = truncateUTF8(stripControlAndCollapse(out.UpstreamCode), maxUpstreamCodeBytes)
	if out.UpstreamMessage != "" {
		out.UpstreamMessage = SanitizeUpstreamText(out.UpstreamMessage, MaxUpstreamMessageBytes)
	}
	return out
}

// Error wraps an ExecutionDiagnostic with gRPC status code, Nimi ReasonCode,
// transport-safe public message, optional ActionHint, and an internal Cause
// (never copied into public gRPC status messages).
type Error struct {
	Diagnostic ExecutionDiagnostic
	Code       codes.Code
	ReasonCode runtimev1.ReasonCode
	ActionHint string
	Message    string
	Cause      error
}

// New constructs a structured diagnostic *Error without an underlying cause.
func New(code codes.Code, reason runtimev1.ReasonCode, diag ExecutionDiagnostic, message string) *Error {
	return Wrap(code, reason, diag, message, nil)
}

// Wrap constructs a structured diagnostic *Error wrapping cause for in-process
// errors.Is/errors.As inspection.
func Wrap(code codes.Code, reason runtimev1.ReasonCode, diag ExecutionDiagnostic, message string, cause error) *Error {
	normalized := diag.Normalize()
	if code == codes.OK {
		code = DefaultGRPCCode(normalized.Layer, reason)
	}
	return &Error{
		Diagnostic: normalized,
		Code:       code,
		ReasonCode: reason,
		Message:    strings.TrimSpace(message),
		Cause:      cause,
	}
}

// WithActionHint attaches a transport-safe action hint and returns e.
func (e *Error) WithActionHint(hint string) *Error {
	if e == nil {
		return nil
	}
	e.ActionHint = strings.TrimSpace(hint)
	return e
}

// Error implements the standard error interface. It formats only safe
// diagnostic and public fields without leaking raw unsanitized secrets.
func (e *Error) Error() string {
	if e == nil {
		return "<nil>"
	}
	parts := make([]string, 0, 5)
	if e.Diagnostic.Layer != RejectionLayerUnspecified {
		parts = append(parts, string(e.Diagnostic.Layer))
	}
	if e.ReasonCode != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		parts = append(parts, e.ReasonCode.String())
	}
	if e.Diagnostic.Dialect != "" {
		parts = append(parts, "dialect="+e.Diagnostic.Dialect)
	}
	if e.Diagnostic.Field != "" {
		parts = append(parts, "field="+e.Diagnostic.Field)
	}
	msg := strings.TrimSpace(e.Message)
	if msg == "" {
		msg = strings.TrimSpace(e.Diagnostic.UpstreamMessage)
	}
	if len(parts) == 0 {
		if msg != "" {
			return msg
		}
		return "execution diagnostic error"
	}
	prefix := strings.Join(parts, " ")
	if msg != "" {
		return prefix + ": " + msg
	}
	return prefix
}

// Unwrap returns the underlying internal cause for errors.Is / errors.As.
func (e *Error) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

// GRPCStatus implements the gRPC status interface so status.FromError,
// status.Code, grpcerr.ExtractReasonCode, and grpcerr.ExtractReasonMetadata
// work natively on *Error without losing causal wrapping.
func (e *Error) GRPCStatus() *status.Status {
	if e == nil {
		return status.New(codes.OK, "")
	}
	diag := e.Diagnostic.Normalize()
	code := e.Code
	reason := e.ReasonCode
	if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED && e.Cause != nil {
		if extracted, ok := grpcerr.ExtractReasonCode(e.Cause); ok {
			reason = extracted
		}
	}
	if code == codes.OK {
		if e.Cause != nil {
			if st, ok := status.FromError(e.Cause); ok && st.Code() != codes.OK {
				code = st.Code()
			}
		}
		if code == codes.OK {
			code = DefaultGRPCCode(diag.Layer, reason)
		}
	}
	retryable := diag.Retryable
	publicMessage := strings.TrimSpace(e.Message)
	if publicMessage == "" && diag.UpstreamMessage != "" {
		publicMessage = diag.UpstreamMessage
	}
	err := grpcerr.WithReasonCodeOptions(code, reason, grpcerr.ReasonOptions{
		ActionHint: strings.TrimSpace(e.ActionHint),
		Retryable:  &retryable,
		Message:    publicMessage,
	})
	st, ok := status.FromError(err)
	if !ok {
		return status.New(code, publicMessage)
	}
	if protoDiag := diag.ToProto(); protoDiag != nil {
		if detailed, detailErr := st.WithDetails(protoDiag); detailErr == nil {
			st = detailed
		}
	}
	return st
}

// ToProto converts l into its canonical proto RejectionLayer enum value.
func (l RejectionLayer) ToProto() runtimev1.RejectionLayer {
	switch l {
	case ConfigOrRouting:
		return runtimev1.RejectionLayer_REJECTION_LAYER_CONFIG_OR_ROUTING
	case CustodyOrInput:
		return runtimev1.RejectionLayer_REJECTION_LAYER_CUSTODY_OR_INPUT
	case DialectSurface:
		return runtimev1.RejectionLayer_REJECTION_LAYER_DIALECT_SURFACE
	case UpstreamOrEngine:
		return runtimev1.RejectionLayer_REJECTION_LAYER_UPSTREAM_OR_ENGINE
	case WireDecode:
		return runtimev1.RejectionLayer_REJECTION_LAYER_WIRE_DECODE
	case Transport:
		return runtimev1.RejectionLayer_REJECTION_LAYER_TRANSPORT
	default:
		return runtimev1.RejectionLayer_REJECTION_LAYER_UNSPECIFIED
	}
}

// RejectionLayerFromProto converts a proto RejectionLayer enum to RejectionLayer.
func RejectionLayerFromProto(layer runtimev1.RejectionLayer) RejectionLayer {
	switch layer {
	case runtimev1.RejectionLayer_REJECTION_LAYER_CONFIG_OR_ROUTING:
		return ConfigOrRouting
	case runtimev1.RejectionLayer_REJECTION_LAYER_CUSTODY_OR_INPUT:
		return CustodyOrInput
	case runtimev1.RejectionLayer_REJECTION_LAYER_DIALECT_SURFACE:
		return DialectSurface
	case runtimev1.RejectionLayer_REJECTION_LAYER_UPSTREAM_OR_ENGINE:
		return UpstreamOrEngine
	case runtimev1.RejectionLayer_REJECTION_LAYER_WIRE_DECODE:
		return WireDecode
	case runtimev1.RejectionLayer_REJECTION_LAYER_TRANSPORT:
		return Transport
	default:
		return RejectionLayerUnspecified
	}
}

// ToProto converts d into its normalized proto ExecutionDiagnostic, returning nil when zero.
func (d ExecutionDiagnostic) ToProto() *runtimev1.ExecutionDiagnostic {
	norm := d.Normalize()
	if norm.IsZero() {
		return nil
	}
	out := &runtimev1.ExecutionDiagnostic{
		Layer:           norm.Layer.ToProto(),
		Dialect:         norm.Dialect,
		Field:           norm.Field,
		UpstreamCode:    norm.UpstreamCode,
		UpstreamMessage: norm.UpstreamMessage,
		Retryable:       norm.Retryable,
	}
	if norm.UpstreamStatus != nil {
		v := *norm.UpstreamStatus
		out.UpstreamStatus = &v
	}
	return out
}

// FromProto converts a proto ExecutionDiagnostic into the pure Go struct.
func FromProto(p *runtimev1.ExecutionDiagnostic) ExecutionDiagnostic {
	if p == nil {
		return ExecutionDiagnostic{}
	}
	out := ExecutionDiagnostic{
		Layer:           RejectionLayerFromProto(p.GetLayer()),
		Dialect:         p.GetDialect(),
		Field:           p.GetField(),
		UpstreamCode:    p.GetUpstreamCode(),
		UpstreamMessage: p.GetUpstreamMessage(),
		Retryable:       p.GetRetryable(),
	}
	if p.UpstreamStatus != nil {
		v := p.GetUpstreamStatus()
		out.UpstreamStatus = &v
	}
	return out.Normalize()
}

// ExtractProto extracts a normalized *runtimev1.ExecutionDiagnostic from err,
// returning nil when err carries no diagnostic attribution.
func ExtractProto(err error) *runtimev1.ExecutionDiagnostic {
	diag, ok := Extract(err)
	if !ok {
		return nil
	}
	return diag.ToProto()
}

// ToGRPCError converts err to a gRPC status error carrying ErrorInfo and
// diagnostic metadata when err contains an *Error; non-diagnostic errors are
// returned unchanged.
func ToGRPCError(err error) error {
	if err == nil {
		return nil
	}
	if diagErr, ok := FromError(err); ok {
		return diagErr.GRPCStatus().Err()
	}
	return err
}

// FromError extracts *Error from err using errors.As.
func FromError(err error) (*Error, bool) {
	if err == nil {
		return nil, false
	}
	var target *Error
	if errors.As(err, &target) && target != nil {
		return target, true
	}
	return nil, false
}

// Extract retrieves ExecutionDiagnostic from err. It checks in-process *Error
// wrapping first, then decodes the typed runtimev1.ExecutionDiagnostic proto
// detail from a gRPC status error.
func Extract(err error) (ExecutionDiagnostic, bool) {
	if err == nil {
		return ExecutionDiagnostic{}, false
	}
	if diagErr, ok := FromError(err); ok {
		return diagErr.Diagnostic.Normalize(), true
	}
	if st, ok := status.FromError(err); ok {
		for _, detail := range st.Details() {
			if p, isDiag := detail.(*runtimev1.ExecutionDiagnostic); isDiag && p != nil {
				d := FromProto(p)
				if !d.IsZero() {
					return d, true
				}
			}
		}
	}
	return ExecutionDiagnostic{}, false
}

// ReasonCodeOf extracts the Nimi ReasonCode from err, checking *Error directly
// before delegating to grpcerr.ExtractReasonCode.
func ReasonCodeOf(err error) (runtimev1.ReasonCode, bool) {
	if err == nil {
		return runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, false
	}
	if diagErr, ok := FromError(err); ok && diagErr.ReasonCode != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		return diagErr.ReasonCode, true
	}
	return grpcerr.ExtractReasonCode(err)
}

// DefaultGRPCCode selects a conservative non-OK gRPC status code when a caller
// omits an explicit code.
func DefaultGRPCCode(layer RejectionLayer, reason runtimev1.ReasonCode) codes.Code {
	switch reason {
	case runtimev1.ReasonCode_ARTIFACT_FORBIDDEN:
		return codes.PermissionDenied
	case runtimev1.ReasonCode_ARTIFACT_TOO_LARGE,
		runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED:
		return codes.ResourceExhausted
	case runtimev1.ReasonCode_ARTIFACT_NOT_FOUND,
		runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
		runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND:
		return codes.NotFound
	case runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
		return codes.DeadlineExceeded
	case runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE:
		return codes.Unavailable
	case runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
		runtimev1.ReasonCode_AI_CONFIG_INVALID,
		runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN:
		return codes.FailedPrecondition
	case runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH,
		runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT,
		runtimev1.ReasonCode_AI_INPUT_INVALID,
		runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
		runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED:
		return codes.InvalidArgument
	}
	switch layer {
	case ConfigOrRouting:
		return codes.FailedPrecondition
	case CustodyOrInput, DialectSurface:
		return codes.InvalidArgument
	case Transport:
		return codes.Unavailable
	case WireDecode:
		return codes.Internal
	case UpstreamOrEngine:
		return codes.Unavailable
	default:
		return codes.Internal
	}
}

// Wrapf formats a safe message around cause while preserving diagnostic fields.
func Wrapf(code codes.Code, reason runtimev1.ReasonCode, diag ExecutionDiagnostic, cause error, format string, args ...any) *Error {
	return Wrap(code, reason, diag, fmt.Sprintf(format, args...), cause)
}
