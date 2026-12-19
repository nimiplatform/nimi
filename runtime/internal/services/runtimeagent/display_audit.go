package runtimeagent

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	account "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const displayAuditDomain = "runtime.agent"

// @nimi-authority: rule.nimi.runtime.rpc-foundations.r001
// displayAudit records owner-attributed durable audit rows for protected Local
// App display preference writes, display authorization mutations, and private
// presentation material reads. Payloads carry references and bounded metadata
// only — never raw bytes, secrets, or session tokens.
type displayAudit struct {
	service   *Service
	ctx       context.Context
	operation string
	caller    account.LocalAppCallerDecision
	bound     bool
	payload   map[string]any
	recorded  bool
}

func (s *Service) beginDisplayAudit(ctx context.Context, operation string) *displayAudit {
	return &displayAudit{
		service:   s,
		ctx:       ctx,
		operation: operation,
		payload:   map[string]any{},
	}
}

func (a *displayAudit) bind(caller account.LocalAppCallerDecision) {
	a.caller = caller
	a.bound = true
}

func (a *displayAudit) set(key string, value any) {
	a.payload[key] = value
}

func (a *displayAudit) setOperation(operation string) {
	a.operation = operation
}

func boundedDisplayAction(action string) string {
	switch action {
	case "list", "default", "override", "quiet", "prepare", "prepare-here", "confirm", "status", "cancel", "cancel-pending", "recall",
		"poll", "activate", "release", "reject", "visible", "muted", "hidden", "read":
		return action
	default:
		return "unknown"
	}
}

func (a *displayAudit) event(reason runtimev1.ReasonCode, extra map[string]any) *runtimev1.AuditEventRecord {
	fields := make(map[string]any, len(a.payload)+len(extra)+1)
	for key, value := range a.payload {
		fields[key] = value
	}
	for key, value := range extra {
		fields[key] = value
	}
	callerKind := runtimev1.CallerKind_CALLER_KIND_UNSPECIFIED
	if a.bound {
		fields["trust_class"] = string(a.caller.TrustClass)
		callerKind = runtimev1.CallerKind_CALLER_KIND_THIRD_PARTY_APP
		if a.caller.AppID == envelope.ProtectedDesktopAppID {
			callerKind = runtimev1.CallerKind_CALLER_KIND_DESKTOP_CORE
		}
	}
	payload, err := structpb.NewStruct(fields)
	if err != nil {
		payload, _ = structpb.NewStruct(map[string]any{"payload_encode_error": "display audit payload is not encodable"})
	}
	traceID := strings.TrimSpace(envelope.ParseTraceIDFromContext(a.ctx))
	return &runtimev1.AuditEventRecord{
		AppId:         a.caller.AppID,
		SubjectUserId: a.caller.AccountID,
		Domain:        displayAuditDomain,
		Operation:     a.operation,
		ReasonCode:    reason,
		TraceId:       traceID,
		RequestId:     traceID,
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
		CallerKind:    callerKind,
		CallerId:      a.caller.RegisteredAppSubject,
		SurfaceId:     "runtime.agent.display",
	}
}

// commitTx records a successful display preference mutation inside the same
// SQLite transaction as the preference row so both commit or roll back together.
func (a *displayAudit) commitTx(ctx context.Context, tx *sql.Tx) error {
	if a.service.auditStore == nil || !a.service.auditStore.PersistsIn(a.service.backend) {
		return a.service.displayAuditUnavailable(auditlog.ErrUnrecorded)
	}
	if err := a.service.auditStore.AppendEventTx(ctx, tx, a.event(runtimev1.ReasonCode_ACTION_EXECUTED, nil)); err != nil {
		return a.service.displayAuditUnavailable(err)
	}
	return nil
}

func (a *displayAudit) committed() {
	a.recorded = true
}

// recordBeforeEffect durably records an in-memory display state mutation or
// sensitive private material read before the effect or data disclosure occurs.
func (a *displayAudit) recordBeforeEffect() error {
	if a.service.auditStore == nil {
		a.recorded = true
		return a.service.displayAuditUnavailable(auditlog.ErrUnrecorded)
	}
	if err := a.service.auditStore.AppendEventCheckedContext(a.ctx, a.event(runtimev1.ReasonCode_ACTION_EXECUTED, nil)); err != nil {
		a.recorded = true
		return a.service.displayAuditUnavailable(err)
	}
	a.recorded = true
	return nil
}

// finish records a typed refusal when a display operation returns an error
// without having already recorded a durable event.
func (a *displayAudit) finish(err error) {
	if a.recorded || err == nil || a.service.auditStore == nil {
		return
	}
	a.recorded = true
	reason, extra := displayAuditFailure(err)
	if reason == runtimev1.ReasonCode_AUDIT_RECORD_UNAVAILABLE {
		return
	}
	event := a.event(reason, extra)
	if writeErr := a.service.auditStore.AppendRefusal(event); writeErr != nil && a.service.logger != nil {
		a.service.logger.Error("display refusal was not recorded",
			"operation", a.operation, "audit_disposition", "unrecorded", "error", writeErr)
	}
}

func (s *Service) displayAuditUnavailable(cause error) error {
	return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AUDIT_RECORD_UNAVAILABLE, cause, grpcerr.ReasonOptions{
		Message: "display audit record is unavailable",
	})
}

func displayAuditFailure(err error) (runtimev1.ReasonCode, map[string]any) {
	extra := map[string]any{}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		extra["grpc_code"] = status.FromContextError(err).Code().String()
		return runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, extra
	}
	st, ok := status.FromError(err)
	if !ok {
		extra["grpc_code"] = codes.Internal.String()
		return runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, extra
	}
	extra["grpc_code"] = st.Code().String()
	reason, typed := grpcerr.ExtractReasonCode(err)
	if !typed {
		reason = runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED
	}
	return reason, extra
}
