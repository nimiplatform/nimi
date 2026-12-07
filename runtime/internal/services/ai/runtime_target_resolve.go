package ai

import (
	"context"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func applyCloudTargetResolution(target *nimillm.RemoteTarget, res *connector.CloudTargetResolution) {
	if target == nil || res == nil {
		return
	}
	target.ConnectorID = strings.TrimSpace(res.Record.ConnectorID)
	if res.Target != nil {
		target.ProviderModelID = strings.TrimSpace(res.Target.GetModelId())
		target.WireDialect = strings.TrimSpace(res.Target.GetWireDialect())
		target.ProviderBindingID = strings.TrimSpace(res.Target.GetProviderBindingId())
		if provider := strings.TrimSpace(res.Target.GetProvider()); provider != "" {
			target.ProviderType = provider
		}
	}
	if res.AzureDeployment != "" {
		target.AzureDeploymentName = res.AzureDeployment
	}
	if res.BedrockInvocation != "" {
		target.BedrockInvocationModelID = res.BedrockInvocation
	}
}

func scenarioTargetSubjectUserID(ctx context.Context, head *runtimev1.ScenarioRequestHead) string {
	if identity := authn.IdentityFromContext(ctx); identity != nil && strings.TrimSpace(identity.SubjectUserID) != "" {
		return strings.TrimSpace(identity.SubjectUserID)
	}
	if head != nil {
		return strings.TrimSpace(head.GetSubjectUserId())
	}
	return ""
}
