package ai

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
)

// @nimi-authority: rule.nimi.platform.core-protocol.p-caiex-008
// @nimi-authority: rule.nimi.runtime.ai-provider.r001
func requireCloudRequiredFeatures(required []string, resolution *connector.CloudTargetResolution) error {
	if len(required) == 0 {
		return nil
	}
	if resolution == nil || resolution.Target == nil {
		return grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, grpcerr.ReasonOptions{
			Message: "Cloud target does not support the AIConfig required features",
		})
	}
	supported := resolution.DialectFeatures
	if !resolution.DialectFeaturesResolved && strings.TrimSpace(resolution.CapabilityContract) != "" {
		if derived, ok := connector.DeriveCloudDialectFeatures(
			resolution.Target.GetProvider(),
			resolution.CapabilityContract,
			resolution.Target.GetWireDialect(),
			resolution.Target.GetModelId(), resolution.CatalogModel,
		); ok {
			supported = derived
		}
	}
	if localexecution.SupportsRequiredFeatures(required, supported) {
		return nil
	}
	return grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, grpcerr.ReasonOptions{
		Message: "Cloud target does not support the AIConfig required features",
	})
}
