package aidiagnostic

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestRejectionLayersValidAndParseable(t *testing.T) {
	all := []RejectionLayer{
		ConfigOrRouting,
		CustodyOrInput,
		DialectSurface,
		UpstreamOrEngine,
		WireDecode,
		Transport,
	}
	seen := make(map[RejectionLayer]bool, len(all))
	for _, layer := range all {
		if !layer.IsValid() {
			t.Fatalf("layer %q should be valid", layer)
		}
		if seen[layer] {
			t.Fatalf("duplicate layer %q", layer)
		}
		seen[layer] = true
		parsed, ok := ParseRejectionLayer(layer.String())
		if !ok || parsed != layer {
			t.Fatalf("ParseRejectionLayer(%q) = (%q, %v), want (%q, true)", layer.String(), parsed, ok, layer)
		}
		enumName := "REJECTION_LAYER_" + string(layer)
		parsedEnum, ok := ParseRejectionLayer(enumName)
		if !ok || parsedEnum != layer {
			t.Fatalf("ParseRejectionLayer(%q) = (%q, %v), want (%q, true)", enumName, parsedEnum, ok, layer)
		}
	}
	if RejectionLayerUnspecified.IsValid() {
		t.Fatal("unspecified layer must not be valid")
	}
	if _, ok := ParseRejectionLayer("unknown_layer"); ok {
		t.Fatal("unknown layer should not parse")
	}
}

func TestExecutionDiagnosticCloneAndJSON(t *testing.T) {
	orig := ExecutionDiagnostic{
		Layer:           UpstreamOrEngine,
		Dialect:         "openai.images",
		Field:           "size",
		UpstreamStatus:  StatusPtr(429),
		UpstreamCode:    "rate_limit_exceeded",
		UpstreamMessage: "rate limit exceeded",
		Retryable:       true,
	}
	cloned := orig.Clone()
	*cloned.UpstreamStatus = 500
	if *orig.UpstreamStatus != 429 {
		t.Fatalf("Clone aliased UpstreamStatus: orig=%d", *orig.UpstreamStatus)
	}

	raw, err := json.Marshal(orig)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	var decoded ExecutionDiagnostic
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}
	if decoded.Layer != orig.Layer ||
		decoded.Dialect != orig.Dialect ||
		decoded.Field != orig.Field ||
		decoded.UpstreamStatus == nil || *decoded.UpstreamStatus != 429 ||
		decoded.UpstreamCode != orig.UpstreamCode ||
		decoded.UpstreamMessage != orig.UpstreamMessage ||
		decoded.Retryable != orig.Retryable {
		t.Fatalf("JSON round-trip mismatch: got %+v, want %+v", decoded, orig)
	}
}

func TestErrorWrapUnwrapAndGRPCBridge(t *testing.T) {
	rootCause := errors.New("raw internal socket secret: should never appear in status")
	diagErr := Wrap(
		codes.ResourceExhausted,
		runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		ExecutionDiagnostic{
			Layer:           UpstreamOrEngine,
			Dialect:         "anthropic.messages",
			Field:           "max_tokens",
			UpstreamStatus:  StatusPtr(429),
			UpstreamCode:    "rate_limit_error",
			UpstreamMessage: "too many requests for Bearer " + "supersecretvalue123",
			Retryable:       true,
		},
		"provider rate limit reached",
		rootCause,
	).WithActionHint("retry_after_backoff")

	wrapped := fmt.Errorf("dispatch failed: %w", diagErr)

	// Standard Unwrap / errors.Is / errors.As
	if !errors.Is(wrapped, rootCause) {
		t.Fatal("errors.Is failed to find underlying cause")
	}
	extractedErr, ok := FromError(wrapped)
	if !ok || extractedErr != diagErr {
		t.Fatalf("FromError failed: got (%v, %v)", extractedErr, ok)
	}

	// ReasonCodeOf and grpcerr.ExtractReasonCode bridge
	if reason, ok := ReasonCodeOf(wrapped); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
		t.Fatalf("ReasonCodeOf = (%v, %v)", reason, ok)
	}
	if reason, ok := grpcerr.ExtractReasonCode(wrapped); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
		t.Fatalf("grpcerr.ExtractReasonCode = (%v, %v)", reason, ok)
	}
	if gotCode := status.Code(wrapped); gotCode != codes.ResourceExhausted {
		t.Fatalf("status.Code = %v, want ResourceExhausted", gotCode)
	}

	// Round-trip over pure gRPC status (simulating wire hop where *Error is lost).
	wireErr := ToGRPCError(wrapped)
	if _, isLocal := FromError(wireErr); isLocal {
		t.Fatal("ToGRPCError should return pure gRPC status error without *Error wrapper")
	}
	if status.Convert(wireErr).Message() == "" {
		t.Fatal("expected non-empty gRPC status message")
	}
	if contains := status.Convert(wireErr).Message(); contains == rootCause.Error() {
		t.Fatal("raw internal cause leaked into gRPC status message")
	}
	wireDiag, ok := Extract(wireErr)
	if !ok {
		t.Fatal("Extract failed on wire gRPC status error")
	}
	if wireDiag.Layer != UpstreamOrEngine ||
		wireDiag.Dialect != "anthropic.messages" ||
		wireDiag.Field != "max_tokens" ||
		wireDiag.UpstreamStatus == nil || *wireDiag.UpstreamStatus != 429 ||
		wireDiag.UpstreamCode != "rate_limit_error" ||
		!wireDiag.Retryable {
		t.Fatalf("wire diagnostic mismatch: %+v", wireDiag)
	}
	if wireDiag.UpstreamMessage != "too many requests for Bearer [REDACTED]" {
		t.Fatalf("unexpected sanitized upstream message: %q", wireDiag.UpstreamMessage)
	}

	// Typed ExecutionDiagnostic proto detail MUST be present in status.Details().
	var protoDetail *runtimev1.ExecutionDiagnostic
	for _, detail := range status.Convert(wireErr).Details() {
		if d, ok := detail.(*runtimev1.ExecutionDiagnostic); ok {
			protoDetail = d
			break
		}
	}
	if protoDetail == nil {
		t.Fatal("expected typed runtimev1.ExecutionDiagnostic detail on gRPC status")
	}

	// ErrorInfo.Metadata keeps only reason/action/retryable; flat diagnostic_* keys MUST NOT be dual-written.
	meta, ok := grpcerr.ExtractReasonMetadata(wireErr)
	if !ok || meta["action_hint"] != "retry_after_backoff" || meta["retryable"] != "true" {
		t.Fatalf("unexpected ErrorInfo metadata: %+v", meta)
	}
	for _, forbidden := range []string{
		"diagnostic_layer",
		"diagnostic_dialect",
		"diagnostic_field",
		"upstream_status",
		"upstream_code",
		"upstream_message",
		"provider_http_status",
	} {
		if _, exists := meta[forbidden]; exists {
			t.Fatalf("ErrorInfo.Metadata must not dual-write flat diagnostic key %q: %+v", forbidden, meta)
		}
	}
}
