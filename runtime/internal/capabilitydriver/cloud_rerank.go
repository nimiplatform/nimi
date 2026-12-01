package capabilitydriver

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
)

// CloudRerankTarget identifies the exact catalog model reviewed for Cohere's v2 protocol.
type CloudRerankTarget struct{ model, catalog string }

func (t CloudRerankTarget) Provider() string             { return "cohere" }
func (t CloudRerankTarget) ProviderModelID() string      { return t.model }
func (t CloudRerankTarget) RemoteModelCatalogID() string { return t.catalog }

func ResolveCloudRerankTarget(implementation *runtimev1.CapabilityImplementationIdentity, raw, defaults *structpb.Struct) (CloudRerankTarget, error) {
	model, okModel := exactCloudTargetText(raw, "providerModelId")
	catalog, okCatalog := exactCloudTargetText(raw, "remoteModelCatalogId")
	provider, okProvider := exactCloudTargetText(raw, "provider")
	if implementation.GetImplementationId() != "cohere" || implementation.GetDriverId() != "nimillm" || implementation.GetDriverDialect() != "cohere" || !okProvider || provider != "cohere" ||
		!okModel || model != "rerank-v5.0-pro" || !okCatalog || len(raw.GetFields()) != 3 || len(defaults.GetFields()) != 0 {
		return CloudRerankTarget{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return CloudRerankTarget{model: model, catalog: catalog}, nil
}
