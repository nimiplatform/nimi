package remoteexecution

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const ProviderHTTPEmbedHostID = "remote.provider-http.embed.v1"

// EmbedDispatchAudit carries only safe immutable composition identities.
type EmbedDispatchAudit struct {
	AppID                string
	AccountID            string
	TraceID              string
	CapabilityContract   string
	ImplementationID     string
	DriverID             string
	DriverDialect        string
	ConnectorID          string
	Provider             string
	ProviderModelID      string
	RemoteModelCatalogID string
	Region               string
}

// EmbedHost opens request-scoped credentials and transports one already-mapped
// embedding request. It never selects a route, Connector, provider, model, Driver,
// or fallback.
type EmbedHost interface {
	ExecuteEmbed(context.Context, connector.ConnectorRecord, capabilitydriver.CloudEmbedTarget, *capabilitydriver.CloudEmbedMappedRequest, EmbedDispatchAudit) (capabilitydriver.CloudEmbedTransportResponse, error)
}

// ProviderEmbedHost transports provider embedding dialects through nimillm.
// Credentials exist only in ExecuteEmbed's request-scoped target.
type ProviderEmbedHost struct {
	connectors    *connector.ConnectorStore
	transport     *nimillm.CloudProvider
	audit         auditSink
	allowLoopback bool
}

func NewProviderEmbedHost(connectors *connector.ConnectorStore, transport *nimillm.CloudProvider, audit auditSink, allowLoopback bool) *ProviderEmbedHost {
	return &ProviderEmbedHost{connectors: connectors, transport: transport, audit: audit, allowLoopback: allowLoopback}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-output-contract
func (h *ProviderEmbedHost) ExecuteEmbed(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target capabilitydriver.CloudEmbedTarget,
	request *capabilitydriver.CloudEmbedMappedRequest,
	audit EmbedDispatchAudit,
) (response capabilitydriver.CloudEmbedTransportResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordEmbedDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED); err != nil {
		return capabilitydriver.CloudEmbedTransportResponse{}, err
	}
	if h == nil || h.transport == nil || request == nil || request.ProviderModelID() != target.ProviderModelID() || request.TransportBatchSize() < 1 {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return capabilitydriver.CloudEmbedTransportResponse{}, h.auditedEmbedError(audit, "error", err)
	}
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return capabilitydriver.CloudEmbedTransportResponse{}, h.auditedEmbedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)
	inputs := request.Inputs()
	if ids := request.ImageArtifactIDs(); len(ids) > 0 {
		inputs = ids
	}
	batchSize := request.TransportBatchSize()
	vectors := make([]*structpb.ListValue, 0, len(inputs))
	var inputTokens, outputTokens int64
	completeUsage := true
	dispatchCtx := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	for offset := 0; offset < len(inputs); offset += batchSize {
		if err := ctx.Err(); err != nil {
			return capabilitydriver.CloudEmbedTransportResponse{}, h.auditedEmbedError(audit, dispatchExit(ctx, "error"), err)
		}
		batch := inputs[offset:min(offset+batchSize, len(inputs))]
		attempt := aitelemetry.Begin(ctx)
		values, reportedUsage, err := h.transport.EmbedWithTarget(dispatchCtx, request.ProviderModelID(), batch, request.Dimensions(), request.Protocol(), request.Purpose(), remoteTarget)
		finishCloudAttempt(attempt, reportedUsage, err)
		if err != nil {
			return capabilitydriver.CloudEmbedTransportResponse{}, h.auditedEmbedError(audit, dispatchExit(ctx, "error"), err)
		}
		vectors = append(vectors, values...)
		if reportedUsage == nil {
			completeUsage = false
		} else {
			if reportedUsage.GetInputTokens() > math.MaxInt64-inputTokens || reportedUsage.GetOutputTokens() > math.MaxInt64-outputTokens {
				err := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
				return capabilitydriver.CloudEmbedTransportResponse{}, h.auditedEmbedError(audit, "error", err)
			}
			inputTokens += reportedUsage.GetInputTokens()
			outputTokens += reportedUsage.GetOutputTokens()
		}
	}
	if err := ctx.Err(); err != nil {
		return capabilitydriver.CloudEmbedTransportResponse{}, h.auditedEmbedError(audit, dispatchExit(ctx, "error"), err)
	}
	var usage *runtimev1.UsageStats
	if completeUsage {
		usage = &runtimev1.UsageStats{InputTokens: inputTokens, OutputTokens: outputTokens}
	}
	if err := h.recordEmbedDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED); err != nil {
		return capabilitydriver.CloudEmbedTransportResponse{}, err
	}
	return capabilitydriver.CloudEmbedTransportResponse{Vectors: vectors, Usage: usage}, nil
}

func (h *ProviderEmbedHost) recordEmbedDispatch(audit EmbedDispatchAudit, phase string, reason runtimev1.ReasonCode) error {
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
		"remote_model_catalog_id":  audit.RemoteModelCatalogID,
		"provider_region":          audit.Region,
		"remote_execution_host":    ProviderHTTPEmbedHostID,
		"dispatch_phase":           phase,
		"cancel_semantics":         "best_effort_local_wait_and_transport",
		"provider_stop_guaranteed": false,
		"secret_material":          "absent",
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
		Operation:     "remote_execution_host.embed." + strings.TrimSpace(phase),
		ReasonCode:    reason,
		TraceId:       traceID,
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write remote embedding audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}

func (h *ProviderEmbedHost) auditedEmbedError(audit EmbedDispatchAudit, phase string, cause error) error {
	reason := runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
	if errors.Is(cause, context.Canceled) {
		reason = runtimev1.ReasonCode_ACTION_EXECUTED
	} else if errors.Is(cause, context.DeadlineExceeded) {
		reason = runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	} else if extracted, ok := grpcerr.ExtractReasonCode(cause); ok {
		reason = extracted
	}
	if err := h.recordEmbedDispatch(audit, phase, reason); err != nil {
		return err
	}
	return cause
}
