package capabilitydriver

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
)

// CloudRerankTarget identifies the exact catalog model and its native reranking protocol.
type CloudRerankTarget struct{ provider, model, catalog string }

func (t CloudRerankTarget) Provider() string             { return t.provider }
func (t CloudRerankTarget) ProviderModelID() string      { return t.model }
func (t CloudRerankTarget) RemoteModelCatalogID() string { return t.catalog }

func ResolveCloudRerankTarget(implementation *runtimev1.CapabilityImplementationIdentity, raw, defaults *structpb.Struct) (CloudRerankTarget, error) {
	model, okModel := exactCloudTargetText(raw, "providerModelId")
	catalog, okCatalog := exactCloudTargetText(raw, "remoteModelCatalogId")
	provider, okProvider := exactCloudTargetText(raw, "provider")
	validModel := (provider == "cohere" && model == "rerank-v5.0-pro") || (provider == "dashscope" && model == "qwen3-vl-rerank")
	if implementation.GetImplementationId() != provider || implementation.GetDriverId() != "nimillm" || implementation.GetDriverDialect() != provider || !okProvider || !validModel ||
		!okModel || !okCatalog || len(raw.GetFields()) != 3 || len(defaults.GetFields()) != 0 {
		return CloudRerankTarget{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return CloudRerankTarget{provider: provider, model: model, catalog: catalog}, nil
}
