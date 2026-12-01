package remoteexecution

import (
	"context"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
)

type RerankHost struct {
	Connectors    *connector.ConnectorStore
	Transport     *nimillm.CloudProvider
	Audit         auditSink
	AllowLoopback bool
}

func (h *RerankHost) Execute(ctx context.Context, accountID string, connectorRecord connector.ConnectorRecord, target capabilitydriver.CloudRerankTarget, spec *runtimev1.TextRerankScenarioSpec) (result *runtimev1.TextRerankOutput, err error) {
	if h == nil || h.Transport == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	defer observeConnectionFailure(h.Connectors, h.Audit, connectorRecord)(&err)
	bound, err := requestScopedProviderTarget(ctx, h.Connectors, h.AllowLoopback, accountID, connectorRecord, target)
	if err != nil {
		return nil, err
	}
	defer clearRequestScopedProviderTarget(bound)
	attempt := aitelemetry.Begin(ctx)
	defer func() { finishCloudAttempt(attempt, nil, err) }()
	return h.Transport.RerankWithTarget(nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) }), spec, bound)
}
