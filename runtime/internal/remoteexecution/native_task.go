package remoteexecution

import (
	"context"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
)

type NativeTaskHost interface {
	ObserveNativeTask(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.AsyncTaskReceipt, MediaDispatchAudit) (*nimillm.AsyncTaskObservation, bool, error)
	OpenNativeTaskArtifacts(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.AsyncTaskReceipt, *nimillm.AsyncTaskObservation, MediaDispatchAudit) (map[string]*capabilitydriver.ArtifactBody, error)
}

type NativeTaskStopHost interface {
	StopNativeTask(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.AsyncTaskReceipt, MediaDispatchAudit) (nimillm.ProviderTaskCleanupOutcome, error)
}

type NativeTaskResourceCleanupHost interface {
	CleanupNativeTaskResources(context.Context, connector.ConnectorRecord, CloudDialectTarget, *nimillm.AsyncTaskReceipt, MediaDispatchAudit) nimillm.GeminiOmniResourceCleanup
}

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-cloud-video-music
func (h *ProviderMediaHost) CleanupNativeTaskResources(ctx context.Context, captured connector.ConnectorRecord, target CloudDialectTarget, receipt *nimillm.AsyncTaskReceipt, audit MediaDispatchAudit) nimillm.GeminiOmniResourceCleanup {
	result := nimillm.GeminiOmniResourceCleanup{FileState: "unconfirmed", InteractionState: "unconfirmed", ReasonCode: runtimev1.ReasonCode_AI_OUTPUT_INVALID}
	ctx = h.jobOutboundContext(WithAsyncJob(ctx), captured, audit)
	if receipt != nil && receipt.DialectID == nimillm.DialectGeminiOmniVideo && nimillm.ValidateAsyncTaskReceiptShape(receipt) == nil {
		remote, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, captured, target)
		if err == nil {
			dialectTarget := buildDialectTarget(captured, target, remote)
			engine := nimillm.NewAsyncTaskEngine(h.dialectRegistry())
			if engine.ValidateReceipt(dialectTarget, receipt) == nil {
				result = nimillm.CleanupGeminiOmniResources(ctx, nimillm.MediaAdapterConfig{BaseURL: remote.Endpoint, APIKey: remote.APIKey, Headers: cloneRemoteHeaders(remote.Headers), AllowLoopbackEndpoint: h.allowLoopback}, receipt)
			}
			clearDialectTarget(&dialectTarget)
			clearRequestScopedProviderTarget(remote)
		} else {
			result.ReasonCode = mediaReasonCode(err)
		}
	}
	outcome := result.Outcome()
	if err := h.recordDispatch(audit, "resource_cleanup", result.ReasonCode, false, &nimillm.ProviderTaskCleanupObservation{Outcome: outcome, ReasonCode: result.ReasonCode, GeminiResources: &result}); err != nil {
		result.ReasonCode = mediaReasonCode(err)
	}
	return result
}

type FiniteMediaArtifactHost interface {
	OpenFiniteMediaArtifacts(context.Context, connector.ConnectorRecord, CloudDialectTarget, []*runtimev1.ScenarioArtifact, MediaDispatchAudit) (map[string]*capabilitydriver.ArtifactBody, error)
}

func (h *ProviderMediaHost) OpenFiniteMediaArtifacts(ctx context.Context, captured connector.ConnectorRecord, target CloudDialectTarget, artifacts []*runtimev1.ScenarioArtifact, audit MediaDispatchAudit) (map[string]*capabilitydriver.ArtifactBody, error) {
	ctx = h.jobOutboundContext(WithAsyncJob(ctx), captured, audit)
	remote, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, captured, target)
	if err != nil {
		return nil, err
	}
	clearRequestScopedProviderTarget(remote)
	bodies, err := nimillm.OpenFiniteMediaArtifacts(ctx, nimillm.MediaAdapterConfig{AllowLoopbackEndpoint: h.allowLoopback}, artifacts)
	if err != nil {
		return nil, err
	}
	return cloudArtifactBodiesFromNimi(bodies)
}

func (h *ProviderMediaHost) StopNativeTask(ctx context.Context, captured connector.ConnectorRecord, target CloudDialectTarget, receipt *nimillm.AsyncTaskReceipt, audit MediaDispatchAudit) (outcome nimillm.ProviderTaskCleanupOutcome, err error) {
	defer func() {
		reason := runtimev1.ReasonCode_ACTION_EXECUTED
		if err != nil {
			reason = mediaReasonCode(err)
		}
		observation := &nimillm.ProviderTaskCleanupObservation{Outcome: outcome, ReasonCode: reason}
		if auditErr := h.recordDispatch(audit, "canceled", reason, false, observation); auditErr != nil {
			err = auditErr
		}
	}()
	if err := nimillm.ValidateAsyncTaskReceiptShape(receipt); err != nil {
		return nimillm.ProviderTaskCleanupFailed, err
	}
	if target.WireDialect() != "" && receipt.DialectID != target.WireDialect() {
		return nimillm.ProviderTaskCleanupFailed, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if receipt.DialectID == nimillm.DialectGeminiOmniVideo {
		result := h.CleanupNativeTaskResources(ctx, captured, target, receipt, audit)
		if result.Complete() {
			return nimillm.ProviderTaskCleanupUnconfirmed, nil
		}
		return nimillm.ProviderTaskCleanupFailed, grpcerr.WithReasonCode(codes.Unavailable, result.ReasonCode)
	}
	ctx = h.jobOutboundContext(WithAsyncJob(ctx), captured, audit)
	remote, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, captured, target)
	if err != nil {
		return nimillm.ProviderTaskCleanupFailed, err
	}
	defer clearRequestScopedProviderTarget(remote)

	dialectTarget := buildDialectTarget(captured, target, remote)
	defer clearDialectTarget(&dialectTarget)

	engine := nimillm.NewAsyncTaskEngine(h.dialectRegistry())
	return engine.CancelTask(ctx, dialectTarget, receipt)
}

func (h *ProviderMediaHost) OpenNativeTaskArtifacts(ctx context.Context, captured connector.ConnectorRecord, target CloudDialectTarget, receipt *nimillm.AsyncTaskReceipt, observation *nimillm.AsyncTaskObservation, audit MediaDispatchAudit) (map[string]*capabilitydriver.ArtifactBody, error) {
	if err := nimillm.ValidateAsyncTaskReceiptShape(receipt); err != nil {
		return nil, err
	}
	if target.WireDialect() != "" && receipt.DialectID != target.WireDialect() {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	ctx = h.jobOutboundContext(WithAsyncJob(ctx), captured, audit)
	remote, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, captured, target)
	if err != nil {
		return nil, err
	}
	defer clearRequestScopedProviderTarget(remote)

	dialectTarget := buildDialectTarget(captured, target, remote)
	defer clearDialectTarget(&dialectTarget)

	engine := nimillm.NewAsyncTaskEngine(h.dialectRegistry())
	bodies, err := engine.OpenArtifacts(ctx, dialectTarget, receipt, observation)
	if err != nil {
		return nil, err
	}
	return cloudArtifactBodiesFromNimi(bodies)
}

func (h *ProviderMediaHost) ObserveNativeTask(ctx context.Context, captured connector.ConnectorRecord, target CloudDialectTarget, receipt *nimillm.AsyncTaskReceipt, audit MediaDispatchAudit) (*nimillm.AsyncTaskObservation, bool, error) {
	if err := nimillm.ValidateAsyncTaskReceiptShape(receipt); err != nil {
		return nil, false, err
	}
	if target.WireDialect() != "" && receipt.DialectID != target.WireDialect() {
		return nil, false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	ctx = WithAsyncJob(ctx)
	ctx = h.jobOutboundContext(ctx, captured, audit)
	remote, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, captured, target)
	if err != nil {
		return nil, false, err
	}
	defer clearRequestScopedProviderTarget(remote)

	dialectTarget := buildDialectTarget(captured, target, remote)
	defer clearDialectTarget(&dialectTarget)

	engine := nimillm.NewAsyncTaskEngine(h.dialectRegistry())
	state, obs, err := engine.ObserveTask(ctx, dialectTarget, receipt)
	if err != nil {
		reason, _ := grpcerr.ExtractReasonCode(err)
		terminal := reason == runtimev1.ReasonCode_AI_PROVIDER_TASK_EXPIRED ||
			reason == runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED ||
			reason == runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED
		return obs, terminal, err
	}
	switch state {
	case nimillm.AsyncTaskStatePending, nimillm.AsyncTaskStateRunning:
		return obs, false, nil
	case nimillm.AsyncTaskStateCanceled:
		return obs, true, grpcerr.WithReasonCode(codes.Canceled, runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED)
	case nimillm.AsyncTaskStateFailed:
		return obs, true, asyncObservationFailureError(receipt.DialectID, obs)
	case nimillm.AsyncTaskStateSucceeded:
		return obs, true, nil
	default:
		return nil, false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
}

func asyncObservationFailureError(dialectID string, obs *nimillm.AsyncTaskObservation) error {
	if obs != nil && strings.EqualFold(strings.TrimSpace(obs.ProviderStatus), "expired") {
		return grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TASK_EXPIRED)
	}
	if obs != nil && obs.Diagnostic != nil {
		diag := obs.Diagnostic.Clone()
		if diag.Dialect == "" {
			diag.Dialect = dialectID
		}
		if diag.Layer == aidiagnostic.RejectionLayerUnspecified {
			diag.Layer = aidiagnostic.UpstreamOrEngine
		}
		code := codes.Unavailable
		reason := runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		upperCode := strings.ToUpper(strings.TrimSpace(diag.UpstreamCode))
		lowerMsg := strings.ToLower(strings.TrimSpace(diag.UpstreamMessage))
		switch {
		case strings.Contains(upperCode, "SAFETY") || strings.Contains(upperCode, "MODERATION") || strings.Contains(upperCode, "CONTENT_FILTER") || strings.Contains(upperCode, "CONTENT_POLICY") || strings.Contains(lowerMsg, "content filter") || strings.Contains(lowerMsg, "content policy") || strings.Contains(lowerMsg, "moderation"):
			code = codes.PermissionDenied
			reason = runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED
		case strings.Contains(upperCode, "BUDGET") || strings.Contains(upperCode, "BALANCE") || strings.Contains(upperCode, "RATE_LIMIT") || strings.Contains(upperCode, "QUOTA"):
			code = codes.ResourceExhausted
			reason = runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED
		case strings.Contains(upperCode, "INVALID") || strings.Contains(upperCode, "ASSET"):
			code = codes.InvalidArgument
			reason = runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID
		}
		msg := strings.TrimSpace(diag.UpstreamMessage)
		if msg == "" {
			msg = "provider async task failed"
		}
		return aidiagnostic.New(code, reason, diag, msg)
	}
	return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
}
