// Package remoteexecution owns Remote ExecutionHost lifecycle and transport.
// It consumes an already-authorized immutable composition and never selects a
// route, implementation, provider, model, or fallback.
package remoteexecution

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const ProviderHTTPTextHostID = "remote.provider-http.text.v1"

// TextDispatchAudit carries only safe immutable composition identities.
type TextDispatchAudit struct {
	AppID              string
	AccountID          string
	TraceID            string
	CapabilityContract string
	ImplementationID   string
	DriverID           string
	DriverDialect      string
	ConnectorID        string
	Provider           string
	ProviderModelID    string
	WireDialect        string
	Region             string
}

// TextHost is the Remote ExecutionHost seam consumed by Runtime AI. It resolves
// request-scoped credentials and transports one exact Cloud L2 TextDialect
// request without ever selecting a route, provider, model, or fallback.
type TextHost interface {
	ExecuteText(
		ctx context.Context,
		connectorRecord connector.ConnectorRecord,
		target CloudDialectTarget,
		req *nimillm.TextRequest,
		media mediacustody.ResolvedMedia,
		audit TextDispatchAudit,
	) (*nimillm.TextResponse, error)
	StreamText(
		ctx context.Context,
		connectorRecord connector.ConnectorRecord,
		target CloudDialectTarget,
		req *nimillm.TextRequest,
		media mediacustody.ResolvedMedia,
		emit nimillm.TextStreamEmitter,
		audit TextDispatchAudit,
	) error
}

type auditSink interface {
	AppendEventChecked(*runtimev1.AuditEventRecord) error
}

// ProviderTextHost transports canonical L2 TextDialects through nimillm while
// keeping credentials confined to one method invocation.
type ProviderTextHost struct {
	connectors    *connector.ConnectorStore
	transport     *nimillm.CloudProvider
	dialects      *nimillm.DialectRegistry
	audit         auditSink
	allowLoopback bool
}

func NewProviderTextHost(connectors *connector.ConnectorStore, transport *nimillm.CloudProvider, audit auditSink, allowLoopback bool) *ProviderTextHost {
	return &ProviderTextHost{connectors: connectors, transport: transport, audit: audit, allowLoopback: allowLoopback}
}

// WithDialectRegistry binds an explicit L2 DialectRegistry to ProviderTextHost.
func (h *ProviderTextHost) WithDialectRegistry(reg *nimillm.DialectRegistry) *ProviderTextHost {
	if h != nil {
		h.dialects = reg
	}
	return h
}

func (h *ProviderTextHost) resolveTextDialect(wireDialect string) (nimillm.TextDialect, error) {
	if h != nil && h.dialects != nil {
		return h.dialects.ResolveText(wireDialect)
	}
	return defaultCloudDialectRegistry().ResolveText(wireDialect)
}

func (h *ProviderTextHost) ExecuteText(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.TextRequest,
	media mediacustody.ResolvedMedia,
	audit TextDispatchAudit,
) (response *nimillm.TextResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return nil, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return nil, h.auditedError(audit, "error", err)
	}
	dialect, err := h.resolveTextDialect(target.WireDialect())
	if err != nil {
		return nil, h.auditedError(audit, "error", err)
	}
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return nil, h.auditedError(audit, "error", err)
	}
	// Remove all reachable credential references as soon as transport returns.
	defer clearRequestScopedProviderTarget(remoteTarget)

	// Enforce ChatGPT Plan account-level entitlement before sending upstream.
	if connector.IsChatGPTPlanRecord(connectorRecord) && h.transport != nil {
		listed, listErr := h.transport.ChatGPTPlanAccountModels(ctx, remoteTarget)
		if listErr != nil {
			return nil, h.auditedError(audit, "error", listErr)
		}
		if _, ok := listed[target.ProviderModelID()]; !ok {
			err := grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, connector.AIConfigAccountModelMissingReason, grpcerr.ReasonOptions{
				ActionHint: "select_available_model",
			})
			return nil, h.auditedError(audit, "error", err)
		}
	}

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	dispatchCtx := nimillm.WithOutboundTransportProvider(
		nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) }),
		h.transport,
	)
	res, err := dialect.GenerateSync(dispatchCtx, dialectTarget, req, media)
	nimillm.ProviderTextTimingFromContext(ctx).Finish(err)
	if res != nil {
		reportedUsage = res.Usage
	}
	if err != nil {
		return res, h.auditedError(audit, dispatchExit(ctx, "error"), err)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return nil, err
	}
	return res, nil
}

func (h *ProviderTextHost) StreamText(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.TextRequest,
	media mediacustody.ResolvedMedia,
	emit nimillm.TextStreamEmitter,
	audit TextDispatchAudit,
) (executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return err
	}
	if h == nil || req == nil || emit == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return h.auditedError(audit, "error", err)
	}
	dialect, err := h.resolveTextDialect(target.WireDialect())
	if err != nil {
		return h.auditedError(audit, "error", err)
	}
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	// Enforce ChatGPT Plan account-level entitlement before sending upstream.
	if connector.IsChatGPTPlanRecord(connectorRecord) && h.transport != nil {
		listed, listErr := h.transport.ChatGPTPlanAccountModels(ctx, remoteTarget)
		if listErr != nil {
			return h.auditedError(audit, "error", listErr)
		}
		if _, ok := listed[target.ProviderModelID()]; !ok {
			err := grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, connector.AIConfigAccountModelMissingReason, grpcerr.ReasonOptions{
				ActionHint: "select_available_model",
			})
			return h.auditedError(audit, "error", err)
		}
	}

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, executionErr) }()

	dispatchCtx := nimillm.WithOutboundTransportProvider(
		nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) }),
		h.transport,
	)
	timing := nimillm.ProviderTextTimingFromContext(ctx)
	wrappedEmit := &usageCapturingTextStreamEmitter{inner: emit, timing: timing}
	err = dialect.GenerateStream(dispatchCtx, dialectTarget, req, media, wrappedEmit)
	timing.Finish(err)
	reportedUsage = wrappedEmit.usage
	if err != nil {
		return h.auditedError(audit, dispatchExit(ctx, "error"), err)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return err
	}
	return nil
}

func (h *ProviderTextHost) recordDispatch(audit TextDispatchAudit, phase string, reason runtimev1.ReasonCode, providerStopGuaranteed bool) error {
	if h == nil || h.audit == nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	payload, err := structpb.NewStruct(map[string]any{
		"ai_config_route":          "cloud",
		"capability_contract":      audit.CapabilityContract,
		"implementation_id":        audit.ImplementationID,
		"driver_id":                audit.DriverID,
		"driver_dialect":           audit.DriverDialect,
		"connector_id":             audit.ConnectorID,
		"provider":                 audit.Provider,
		"provider_model_id":        audit.ProviderModelID,
		"wire_dialect":             audit.WireDialect,
		"provider_region":          audit.Region,
		"remote_execution_host":    ProviderHTTPTextHostID,
		"dispatch_phase":           phase,
		"cancel_semantics":         "best_effort_local_wait_and_transport",
		"provider_stop_guaranteed": providerStopGuaranteed,
	})
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	traceID := strings.TrimSpace(audit.TraceID)
	if traceID == "" {
		traceID = ulid.Make().String()
	}
	if err := h.audit.AppendEventChecked(&runtimev1.AuditEventRecord{
		AppId:         strings.TrimSpace(audit.AppID),
		SubjectUserId: strings.TrimSpace(audit.AccountID),
		Domain:        "runtime.ai",
		Operation:     "remote_execution_host." + strings.TrimSpace(phase),
		ReasonCode:    reason,
		TraceId:       traceID,
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write remote execution audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}

func (h *ProviderTextHost) auditedError(audit TextDispatchAudit, phase string, cause error) error {
	if err := h.recordDispatch(audit, phase, reasonCode(cause), false); err != nil {
		return err
	}
	return cause
}

func dispatchExit(ctx context.Context, defaultPhase string) string {
	if ctx != nil && ctx.Err() != nil {
		return "canceled"
	}
	return defaultPhase
}

func reasonCode(err error) runtimev1.ReasonCode {
	if errors.Is(err, context.Canceled) {
		return runtimev1.ReasonCode_ACTION_EXECUTED
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		return reason
	}
	return runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
}
