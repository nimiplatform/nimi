package ai

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-space-identity
// This is vector compatibility metadata, not an execution or configuration key.
// Hashing captured semantics lets Apps compare spaces without exposing their
// private composition or re-embedding every indexed document to compare it.
func embeddingSpaceID(kind, connectorRef string, vectors []*runtimev1.EmbeddingVector, parts ...proto.Message) (string, error) {
	if len(vectors) == 0 || len(vectors[0].GetValues()) == 0 {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	dimensions := len(vectors[0].GetValues())
	for _, vector := range vectors {
		if len(vector.GetValues()) != dimensions {
			return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
	}
	return embeddingSpaceIDForDimensions(kind, connectorRef, dimensions, parts...)
}

func embeddingSpaceIDForDimensions(kind, connectorRef string, dimensions int, parts ...proto.Message) (string, error) {
	if dimensions <= 0 {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	encoded := make([][]byte, 0, len(parts))
	for _, part := range parts {
		value, err := (proto.MarshalOptions{Deterministic: true}).Marshal(part)
		if err != nil {
			return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		if len(value) == 0 {
			value = nil
		}
		encoded = append(encoded, value)
	}
	payload, err := json.Marshal(struct {
		Kind         string
		ConnectorRef string
		Dimensions   int
		Parts        [][]byte
	}{kind, connectorRef, dimensions, encoded})
	if err != nil {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	digest := sha256.Sum256(payload)
	return "emb-v1-" + hex.EncodeToString(digest[:]), nil
}

func localEmbeddingSpaceID(effective *localEmbedEffectiveInputs, vectors []*runtimev1.EmbeddingVector) (string, error) {
	if effective == nil || effective.effectiveInputIdentity == nil {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	parts, err := localEmbeddingSpaceParts(effective.effectiveInputIdentity, effective.plan.RepresentationFamily())
	if err != nil {
		return "", err
	}
	return embeddingSpaceID("local", "", vectors, parts...)
}

// Description and execution must hash the same representation semantics.
func localEmbeddingSpaceParts(input *runtimev1.LoadoutEffectiveInputIdentity, family string) ([]proto.Message, error) {
	identity := normalizedEmbeddingIdentity(input)
	if family == capabilitydriver.EmbeddingRepresentationNomicRetrievalV1 || family == capabilitydriver.EmbeddingRepresentationGemma2V1 {
		semantics, _ := structpb.NewStruct(map[string]any{"embeddingRepresentation": family})
		return []proto.Message{identity, semantics}, nil
	}
	if family != capabilitydriver.EmbeddingRepresentationNativeV1 {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return []proto.Message{identity}, nil
}

func localEmbeddingIdentitySpaceID(input *runtimev1.LoadoutEffectiveInputIdentity, vectors []*runtimev1.EmbeddingVector) (string, error) {
	identity := normalizedEmbeddingIdentity(input)
	return embeddingSpaceID("local", "", vectors, identity)
}

func normalizedEmbeddingIdentity(input *runtimev1.LoadoutEffectiveInputIdentity) *runtimev1.LoadoutEffectiveInputIdentity {
	identity := proto.Clone(input).(*runtimev1.LoadoutEffectiveInputIdentity)
	// A new Loadout or re-import of identical content does not change its space.
	identity.LoadoutId = ""
	for _, axis := range identity.ModelAxes {
		axis.ModelAssetId = ""
	}
	return identity
}

func cloudEmbeddingSpaceID(effective *cloudEmbedEffectiveInputs, vectors []*runtimev1.EmbeddingVector) (string, error) {
	return embeddingSpaceID("cloud", effective.connector.ConnectorID, vectors, cloudEmbeddingSpaceParts(effective)...)
}

func cloudEmbeddingSpaceParts(effective *cloudEmbedEffectiveInputs) []proto.Message {
	// Catalog identity admits the captured target, but its provider-wide
	// inventory revision does not change this model's embedding semantics.
	target := proto.Clone(effective.rawTarget).(*structpb.Struct)
	delete(target.Fields, "remoteModelCatalogId")
	connectorTarget := &structpb.Struct{Fields: map[string]*structpb.Value{
		"endpoint": structpb.NewStringValue(connector.ResolveEndpoint(
			effective.connector.Provider, strings.TrimSpace(effective.connector.Endpoint))),
		"authKind":            structpb.NewStringValue(effective.connector.AuthKind.String()),
		"providerAuthProfile": structpb.NewStringValue(effective.connector.ProviderAuthProfile),
	}}
	if effective.connector.Provider == "azure" {
		connectorTarget.Fields["azureDeployment"] = structpb.NewStringValue(connector.AzureDeploymentForModel(effective.connector.AzureDeployments, target.GetFields()["providerModelId"].GetStringValue()))
	}
	// Native mapping introduces different captured semantics from the earlier
	// compatible transport, while omission and explicit native width still agree.
	if protocol := effective.target.Protocol(); protocol == capabilitydriver.CloudEmbedProtocolGeminiV1 || protocol == capabilitydriver.CloudEmbedProtocolCohereV2 || protocol == capabilitydriver.CloudEmbedProtocolOpenRouterV1 || protocol == capabilitydriver.CloudEmbedProtocolSiliconFlowV1 || protocol == capabilitydriver.CloudEmbedProtocolQianfanV2 || protocol == capabilitydriver.CloudEmbedProtocolVolcengineV1 {
		connectorTarget.Fields["embeddingProtocol"] = structpb.NewStringValue(string(protocol))
	}
	return []proto.Message{effective.implementation, target, effective.defaults, connectorTarget}
}

func externalEmbeddingSpaceID(
	capture *externalexec.ExternalExecutionCapture,
	observedDigest string,
	vectors []*runtimev1.EmbeddingVector,
) (string, error) {
	if capture == nil {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	executorID := strings.TrimSpace(capture.ExecutorID)
	adapterKind := strings.TrimSpace(string(capture.AdapterKind))
	driverDialect := strings.TrimSpace(capture.DriverDialect)
	if driverDialect == "" {
		driverDialect = strings.TrimSpace(capture.AdapterKind.DriverDialect())
	}
	if driverDialect == "" {
		driverDialect = adapterKind
	}
	modelName := ""
	digest := strings.TrimSpace(observedDigest)
	truncate := false
	if capture.Embed != nil {
		modelName = strings.TrimSpace(capture.Embed.ModelName)
		if digest == "" {
			digest = strings.TrimSpace(capture.Embed.ModelDigest)
		}
		truncate = capture.Embed.Truncate
	}
	if modelName == "" {
		modelName = strings.TrimSpace(capture.TargetID)
	}
	if executorID == "" || adapterKind == "" || modelName == "" || digest == "" {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	semantics := &structpb.Struct{Fields: map[string]*structpb.Value{
		"adapterKind":             structpb.NewStringValue(adapterKind),
		"driverDialect":           structpb.NewStringValue(driverDialect),
		"modelName":               structpb.NewStringValue(modelName),
		"modelDigest":             structpb.NewStringValue(digest),
		"truncate":                structpb.NewBoolValue(truncate),
		"embeddingRepresentation": structpb.NewStringValue(capabilitydriver.EmbeddingRepresentationNativeV1),
	}}
	return embeddingSpaceID("external", executorID, vectors, semantics)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-output-contract
func validateEmbeddingOutput(vectors []*runtimev1.EmbeddingVector, count, dimension int) error {
	invalid := func() error { return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID) }
	if count <= 0 || dimension <= 0 || len(vectors) != count {
		return invalid()
	}
	for _, vector := range vectors {
		if len(vector.GetValues()) != dimension {
			return invalid()
		}
		for _, value := range vector.GetValues() {
			if math.IsNaN(value) || math.IsInf(value, 0) {
				return invalid()
			}
		}
	}
	return nil
}
