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
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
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

// EmbedHost opens request-scoped credentials and transports one canonical L2
// EmbedDialect request. It never selects a route, Connector, provider, model,
// or fallback.
type EmbedHost interface {
	ExecuteEmbed(
		ctx context.Context,
		connectorRecord connector.ConnectorRecord,
		target CloudDialectTarget,
		req *nimillm.EmbedRequest,
		media mediacustody.ResolvedMedia,
		audit EmbedDispatchAudit,
	) (*nimillm.EmbedResponse, error)
}

// ProviderEmbedHost transports canonical L2 EmbedDialects through nimillm.
// Credentials exist only in ExecuteEmbed's request-scoped target.
type ProviderEmbedHost struct {
	connectors    *connector.ConnectorStore
	transport     *nimillm.CloudProvider
	dialects      *nimillm.DialectRegistry
	audit         auditSink
	allowLoopback bool
}

func NewProviderEmbedHost(connectors *connector.ConnectorStore, transport *nimillm.CloudProvider, audit auditSink, allowLoopback bool) *ProviderEmbedHost {
	return &ProviderEmbedHost{connectors: connectors, transport: transport, audit: audit, allowLoopback: allowLoopback}
}

func (h *ProviderEmbedHost) resolveEmbedDialect(wireDialect string) (nimillm.EmbedDialect, error) {
	if h != nil && h.dialects != nil {
		return h.dialects.ResolveEmbed(wireDialect)
	}
	return defaultCloudDialectRegistry().ResolveEmbed(wireDialect)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-output-contract
func (h *ProviderEmbedHost) ExecuteEmbed(
	ctx context.Context,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.EmbedRequest,
	media mediacustody.ResolvedMedia,
	audit EmbedDispatchAudit,
) (response *nimillm.EmbedResponse, executionErr error) {
	defer observeConnectionFailure(h.connectors, h.audit, connectorRecord)(&executionErr)
	if err := h.recordEmbedDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED); err != nil {
		return nil, err
	}
	if h == nil || req == nil {
		err := grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		return nil, h.auditedEmbedError(audit, "error", err)
	}
	dialect, err := h.resolveEmbedDialect(target.WireDialect())
	if err != nil {
		return nil, h.auditedEmbedError(audit, "error", err)
	}
	remoteTarget, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, connectorRecord, target)
	if err != nil {
		return nil, h.auditedEmbedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remoteTarget)

	dialectTarget := buildDialectTarget(connectorRecord, target, remoteTarget)
	defer clearDialectTarget(&dialectTarget)

	dispatchCtx := nimillm.WithOutboundTransportProvider(
		nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) }),
		h.transport,
	)
	surface := dialect.Surface(dialectTarget.Quirks)
	maxBatch := surface.MaxBatchSize
	hasMedia := media != nil && (len(media.ByRole(mediacustody.RoleReference)) > 0 || len(media.ByRole(mediacustody.RoleSource)) > 0)
	if maxBatch <= 0 || hasMedia || len(req.Texts) <= maxBatch {
		attempt := aitelemetry.Begin(ctx)
		resp, err := dialect.Embed(dispatchCtx, dialectTarget, req, media)
		var usage *runtimev1.UsageStats
		if resp != nil {
			usage = resp.Usage
		}
		finishCloudAttempt(attempt, usage, err)
		if err != nil {
			return nil, h.auditedEmbedError(audit, dispatchExit(ctx, "error"), err)
		}
		if err := ctx.Err(); err != nil {
			return nil, h.auditedEmbedError(audit, dispatchExit(ctx, "error"), err)
		}
		if err := h.recordEmbedDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED); err != nil {
			return nil, err
		}
		return resp, nil
	}

	vectors := make([][]float64, 0, len(req.Texts))
	var (
		inputTokens  int64
		outputTokens int64
		dimension    int
		traceID      string
	)
	completeUsage := true
	for offset := 0; offset < len(req.Texts); offset += maxBatch {
		if err := ctx.Err(); err != nil {
			return nil, h.auditedEmbedError(audit, dispatchExit(ctx, "error"), err)
		}
		batchReq := *req
		batchReq.Texts = req.Texts[offset:min(offset+maxBatch, len(req.Texts))]
		attempt := aitelemetry.Begin(ctx)
		batchResp, err := dialect.Embed(dispatchCtx, dialectTarget, &batchReq, nil)
		var reportedUsage *runtimev1.UsageStats
		if batchResp != nil {
			reportedUsage = batchResp.Usage
		}
		finishCloudAttempt(attempt, reportedUsage, err)
		if err != nil {
			return nil, h.auditedEmbedError(audit, dispatchExit(ctx, "error"), err)
		}
		if batchResp == nil || len(batchResp.Vectors) != len(batchReq.Texts) {
			err := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
			return nil, h.auditedEmbedError(audit, "error", err)
		}
		for _, vec := range batchResp.Vectors {
			if len(vec) == 0 {
				err := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
				return nil, h.auditedEmbedError(audit, "error", err)
			}
			if dimension == 0 {
				dimension = len(vec)
			} else if len(vec) != dimension {
				err := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
				return nil, h.auditedEmbedError(audit, "error", err)
			}
		}
		if batchResp.Dimension > 0 && dimension > 0 && batchResp.Dimension != dimension {
			err := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
			return nil, h.auditedEmbedError(audit, "error", err)
		}
		vectors = append(vectors, batchResp.Vectors...)
		if dimension == 0 && batchResp.Dimension > 0 {
			dimension = batchResp.Dimension
		}
		if traceID == "" {
			traceID = batchResp.TraceID
		}
		if reportedUsage == nil {
			completeUsage = false
		} else {
			if reportedUsage.GetInputTokens() > math.MaxInt64-inputTokens || reportedUsage.GetOutputTokens() > math.MaxInt64-outputTokens {
				err := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
				return nil, h.auditedEmbedError(audit, "error", err)
			}
			inputTokens += reportedUsage.GetInputTokens()
			outputTokens += reportedUsage.GetOutputTokens()
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, h.auditedEmbedError(audit, dispatchExit(ctx, "error"), err)
	}
	var usage *runtimev1.UsageStats
	if completeUsage {
		usage = &runtimev1.UsageStats{InputTokens: inputTokens, OutputTokens: outputTokens}
	}
	if err := h.recordEmbedDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED); err != nil {
		return nil, err
	}
	return &nimillm.EmbedResponse{
		Vectors:   vectors,
		Dimension: dimension,
		Usage:     usage,
		TraceID:   traceID,
	}, nil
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
		"wire_dialect":             audit.WireDialect,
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
