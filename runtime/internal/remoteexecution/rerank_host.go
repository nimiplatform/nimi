package remoteexecution

import (
	"context"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
)

type RerankHost struct {
	Connectors    *connector.ConnectorStore
	Transport     *nimillm.CloudProvider
	Dialects      *nimillm.DialectRegistry
	Audit         auditSink
	AllowLoopback bool
}

func (h *RerankHost) resolveRerankDialect(wireDialect string) (nimillm.RerankDialect, error) {
	if h != nil && h.Dialects != nil {
		return h.Dialects.ResolveRerank(wireDialect)
	}
	return defaultCloudDialectRegistry().ResolveRerank(wireDialect)
}

func (h *RerankHost) Execute(
	ctx context.Context,
	accountID string,
	connectorRecord connector.ConnectorRecord,
	target CloudDialectTarget,
	req *nimillm.RerankRequest,
	media mediacustody.ResolvedMedia,
) (result *nimillm.RerankResponse, err error) {
	if h == nil || req == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	defer observeConnectionFailure(h.Connectors, h.Audit, connectorRecord)(&err)
	dialect, err := h.resolveRerankDialect(target.WireDialect())
	if err != nil {
		return nil, err
	}
	bound, err := requestScopedProviderTarget(ctx, h.Connectors, h.AllowLoopback, accountID, connectorRecord, target)
	if err != nil {
		return nil, err
	}
	defer clearRequestScopedProviderTarget(bound)

	dialectTarget := buildDialectTarget(connectorRecord, target, bound)
	defer clearDialectTarget(&dialectTarget)

	attempt := aitelemetry.Begin(ctx)
	var reportedUsage *runtimev1.UsageStats
	defer func() { finishCloudAttempt(attempt, reportedUsage, err) }()

	dispatchCtx := nimillm.WithOutboundTransportProvider(
		nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) }),
		h.Transport,
	)
	resp, err := dialect.Rerank(dispatchCtx, dialectTarget, req, media)
	if resp != nil {
		reportedUsage = resp.Usage
	}
	return resp, err
}
