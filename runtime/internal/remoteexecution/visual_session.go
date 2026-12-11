package remoteexecution

import (
	"context"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
)

func (h *ProviderRealtimeHost) OpenVisualSession(ctx context.Context, models *catalog.Resolver, accountID, connectorID, capability string, model *runtimev1.CloudModelTarget, input nimillm.VisualSessionInput) (nimillm.VisualControl, *runtimev1.VisualPresentation, error) {
	captured, raw, err := connector.ResolveAccountCloudTargetWithRealtimeCredential(h.connectors, models, accountID, capability, connectorID, model)
	if err != nil {
		return nil, nil, err
	}
	defer clear(raw)
	credential, err := connector.ResolveCredential(captured.Record, string(raw))
	if err != nil {
		return nil, nil, err
	}
	wire, err := connector.CloudDialectRegistry().Resolve(captured.Target.GetWireDialect(), capability)
	if err != nil {
		return nil, nil, err
	}
	driver, ok := wire.(nimillm.VisualSessionDialect)
	if !ok {
		return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	target := nimillm.DialectTarget{Provider: captured.Target.GetProvider(), ModelID: captured.Target.GetModelId(), ProviderBindingID: captured.ProviderBindingID(), ConnectorID: captured.Record.ConnectorID, Endpoint: captured.Record.Endpoint, APIKey: credential.APIKey, AllowLoopback: h.allowLoopback}
	return driver.OpenVisual(ctx, target, input)
}
