package capabilitydriver

import (
	"strings"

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

// SupportsCloudRerankProvider reports whether the provider has a supported
// native cloud reranking protocol.
func SupportsCloudRerankProvider(provider string) bool {
	return provider == "cohere" || provider == "dashscope"
}

// SupportsCloudRerankTarget reports whether the provider/model pair can execute
// the requested rerank modality (text-only for Cohere; text or catalog-admitted
// image artifacts for DashScope).
func SupportsCloudRerankTarget(provider, modelID string, hasImageArtifacts bool) bool {
	trimmed := strings.TrimSpace(modelID)
	if trimmed == "" || trimmed != modelID {
		return false
	}
	switch provider {
	case "cohere":
		return !hasImageArtifacts
	case "dashscope":
		return true
	default:
		return false
	}
}

func ResolveCloudRerankTarget(implementation *runtimev1.CapabilityImplementationIdentity, raw, defaults *structpb.Struct) (CloudRerankTarget, error) {
	model, okModel := exactCloudTargetText(raw, "providerModelId")
	catalog, okCatalog := exactCloudTargetText(raw, "remoteModelCatalogId")
	provider, okProvider := exactCloudTargetText(raw, "provider")
	validProvider := SupportsCloudRerankProvider(provider)
	if implementation.GetImplementationId() != provider || implementation.GetDriverId() != "nimillm" || implementation.GetDriverDialect() != provider || !okProvider || !validProvider ||
		!okModel || !okCatalog || len(raw.GetFields()) != 3 || len(defaults.GetFields()) != 0 {
		return CloudRerankTarget{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return CloudRerankTarget{provider: provider, model: model, catalog: catalog}, nil
}
