package ai

import (
	"context"
	"errors"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// One private observation per admitted cloud text execution. Transport
// milestones use the provider clock started after queueing. The execution
// duration includes preparation, queueing and output delivery.
type cloudTextTiming struct {
	start, dispatchAt time.Time
	queueWait         time.Duration
	provider          *nimillm.ProviderTextTiming
	phase, stoppedBy  string
	terminalErr       error
}

func (t *cloudTextTiming) dispatch(ctx context.Context) context.Context {
	t.phase = "provider"
	t.dispatchAt = time.Now()
	ctx, t.provider = nimillm.WithProviderTextTiming(ctx)
	return ctx
}

func (t *cloudTextTiming) report(s *Service, session *immediateCloudSession, mode string, err error) {
	if s.logger == nil {
		return
	}
	if t.terminalErr != nil {
		// Sending a failed terminal frame successfully still means the
		// provider execution failed.
		err = t.terminalErr
	}
	fields := []any{"trace_id", session.traceID, "mode", mode,
		"queue_wait_ms", t.queueWait.Milliseconds()}
	if t.provider != nil {
		fields = append(fields, "dispatch_offset_ms", t.dispatchAt.Sub(t.start).Milliseconds())
		fields = append(fields, t.provider.Fields()...)
	}
	if err != nil {
		reason := reasonCodeFromStreamError(err)
		fields = append(fields, "failure_stage", t.phase, "reason_code", int32(reason))
		if rejection := textToolRejection(reason, err); rejection != "" {
			fields = append(fields, "tool_rejection", rejection)
		}
		if rpcctx.WasServerShutdown(session.ctx) {
			t.stoppedBy = "runtime_shutdown"
		} else if t.stoppedBy == "" {
			switch {
			case errors.Is(session.ctx.Err(), context.DeadlineExceeded):
				t.stoppedBy = "deadline"
			case errors.Is(session.ctx.Err(), context.Canceled):
				t.stoppedBy = "caller_context"
			case errors.Is(err, context.DeadlineExceeded) || status.Code(err) == codes.DeadlineExceeded || reason == runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
				t.stoppedBy = "timeout"
			}
		}
		if t.stoppedBy != "" {
			fields = append(fields, "stop_source", t.stoppedBy)
		}
	}
	s.observeLatency("runtime.ai.text.execution_ms", t.start, fields...)
}

// Only fixed decoder categories are safe in timing logs. Other diagnostic
// fields may contain request-specific paths or argument names.
func textToolRejection(reason runtimev1.ReasonCode, err error) string {
	if reason != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID && reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		return ""
	}
	diag, ok := aidiagnostic.Extract(err)
	if !ok || diag.Layer != aidiagnostic.WireDecode {
		return ""
	}
	if diag.Field == "tool_calls" {
		return "invalid_call"
	}
	if toolConstraintField(diag.Field) {
		return strings.TrimPrefix(diag.Field, "tool_calls.")
	}
	return ""
}
