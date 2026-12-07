package remoteexecution

import (
	"context"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func (h *ProviderMediaHost) InspectVoiceAsset(
	ctx context.Context,
	record connector.ConnectorRecord,
	target CloudDialectTarget,
	providerVoiceRef string,
	audit MediaDispatchAudit,
) (response VoiceWorkflowResponse, found bool, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, record)(&executionErr)
	if err := h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return VoiceWorkflowResponse{}, false, err
	}
	providerVoiceRef = strings.TrimSpace(providerVoiceRef)
	if h == nil || providerVoiceRef == "" {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return VoiceWorkflowResponse{}, false, h.auditedError(audit, "error", err)
	}
	voiceDialect, err := h.dialectRegistry().ResolveVoice(target.WireDialect())
	if err != nil {
		return VoiceWorkflowResponse{}, false, h.auditedError(audit, "error", err)
	}
	remote, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, record, target)
	if err != nil {
		return VoiceWorkflowResponse{}, false, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remote)

	dialectTarget := buildDialectTarget(record, target, remote)
	defer clearDialectTarget(&dialectTarget)

	result, inspectErr := voiceDialect.InspectVoice(ctx, dialectTarget, providerVoiceRef)
	if inspectErr != nil {
		if reason, ok := grpcerr.ExtractReasonCode(inspectErr); ok && reason == runtimev1.ReasonCode_AI_VOICE_ASSET_NOT_FOUND {
			if recErr := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); recErr != nil {
				return VoiceWorkflowResponse{}, false, recErr
			}
			return VoiceWorkflowResponse{}, false, nil
		}
		return VoiceWorkflowResponse{}, false, h.auditedError(audit, dispatchExit(ctx, "error"), inspectErr)
	}
	if err := h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return VoiceWorkflowResponse{}, false, err
	}
	if result == nil || strings.EqualFold(strings.TrimSpace(result.State), "missing") || strings.EqualFold(strings.TrimSpace(result.State), "not_found") {
		return VoiceWorkflowResponse{}, false, nil
	}
	response = VoiceWorkflowResponse{ProviderVoiceRef: result.ProviderVoiceRef}
	if !result.ExpiresAt.IsZero() {
		response.ExpiresAt = timestamppb.New(result.ExpiresAt)
	}
	return response, true, nil
}
