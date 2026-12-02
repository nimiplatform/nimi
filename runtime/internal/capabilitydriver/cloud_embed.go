package capabilitydriver

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/providerregistry"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	TextEmbedCapabilityContract   = "text.embed"
	CloudEmbedMaxInputsPerRequest = 16
	GeminiEmbedding2ModelID       = "gemini-embedding-2"
	GeminiEmbedding2Dimensions    = 3072
)

type CloudEmbedProtocol string

const (
	CloudEmbedProtocolCompatibleV1  CloudEmbedProtocol = "openai-compatible/embeddings/v1"
	CloudEmbedProtocolGeminiV1      CloudEmbedProtocol = "gemini/embed-content/v1"
	CloudEmbedProtocolCohereV2      CloudEmbedProtocol = "cohere/embed-v5/search/v2"
	CloudEmbedProtocolOpenRouterV1  CloudEmbedProtocol = "openrouter/embeddings/v1"
	CloudEmbedProtocolSiliconFlowV1 CloudEmbedProtocol = "siliconflow/embeddings/v1"
	CloudEmbedProtocolQianfanV2     CloudEmbedProtocol = "qianfan/embeddings/v2"
	CloudEmbedProtocolVolcengineV1  CloudEmbedProtocol = "volcengine/embedding-vision-retrieval/v1"
)

// CloudEmbedTarget is one exact provider/model target interpreted by an
// embedding Driver. It contains no route, credential, endpoint, or Host
// facts.
type CloudEmbedTarget struct {
	provider             string
	providerModelID      string
	remoteModelCatalogID string
	region               string
}

func (t CloudEmbedTarget) Provider() string             { return t.provider }
func (t CloudEmbedTarget) ProviderModelID() string      { return t.providerModelID }
func (t CloudEmbedTarget) RemoteModelCatalogID() string { return t.remoteModelCatalogID }
func (t CloudEmbedTarget) Region() string               { return t.region }

func (t CloudEmbedTarget) Protocol() CloudEmbedProtocol {
	if t.provider == "volcengine" && IsVolcengineEmbeddingModel(t.providerModelID) {
		return CloudEmbedProtocolVolcengineV1
	}
	if t.provider == "qianfan" && t.providerModelID == "embedding-v1" {
		return CloudEmbedProtocolQianfanV2
	}
	if t.provider == "siliconflow" && SiliconFlowEmbedDimensions(t.providerModelID) > 0 {
		return CloudEmbedProtocolSiliconFlowV1
	}
	if t.provider == "openrouter" && OpenRouterEmbedDimensions(t.providerModelID) > 0 {
		return CloudEmbedProtocolOpenRouterV1
	}
	if t.provider == "cohere" && (t.providerModelID == "embed-v5.0-pro" || t.providerModelID == "embed-v5.0-fast") {
		return CloudEmbedProtocolCohereV2
	}
	if t.provider == "gemini" && t.providerModelID == GeminiEmbedding2ModelID {
		return CloudEmbedProtocolGeminiV1
	}
	return CloudEmbedProtocolCompatibleV1
}

func (t CloudEmbedTarget) DefaultDimensions() uint32 {
	if t.Protocol() == CloudEmbedProtocolVolcengineV1 {
		return 2048
	}
	if t.Protocol() == CloudEmbedProtocolQianfanV2 {
		return 384
	}
	if t.Protocol() == CloudEmbedProtocolSiliconFlowV1 {
		return SiliconFlowEmbedDimensions(t.providerModelID)
	}
	if t.Protocol() == CloudEmbedProtocolOpenRouterV1 {
		return OpenRouterEmbedDimensions(t.providerModelID)
	}
	if t.Protocol() == CloudEmbedProtocolCohereV2 {
		return 2048
	}
	if t.Protocol() == CloudEmbedProtocolGeminiV1 {
		return GeminiEmbedding2Dimensions
	}
	return 0
}

// CloudEmbedMappedRequest is the immutable output of Driver request mapping.
type CloudEmbedMappedRequest struct {
	providerModelID    string
	inputs             []string
	imageArtifactIDs   []string
	dimensions         *uint32
	protocol           CloudEmbedProtocol
	defaultDimensions  uint32
	transportBatchSize int
	purpose            runtimev1.TextEmbedPurpose
}

func (r *CloudEmbedMappedRequest) Purpose() runtimev1.TextEmbedPurpose { return r.purpose }

// TransportBatchSize is captured by the exact Driver without changing the
// public request bound or exposing provider-specific controls to consumers.
func (r *CloudEmbedMappedRequest) TransportBatchSize() int {
	if r == nil {
		return 0
	}
	return r.transportBatchSize
}

func (r *CloudEmbedMappedRequest) Protocol() CloudEmbedProtocol {
	if r == nil {
		return ""
	}
	return r.protocol
}

// A native protocol's intrinsic default must agree with the reviewed catalog.
// Zero leaves the default to that catalog's existing compatible contract.
func (r *CloudEmbedMappedRequest) DefaultDimensions() uint32 {
	if r == nil {
		return 0
	}
	return r.defaultDimensions
}

func (r *CloudEmbedMappedRequest) ProviderModelID() string {
	if r == nil {
		return ""
	}
	return r.providerModelID
}

func (r *CloudEmbedMappedRequest) Inputs() []string {
	if r == nil {
		return nil
	}
	return append([]string(nil), r.inputs...)
}

func (r *CloudEmbedMappedRequest) ImageArtifactIDs() []string {
	return append([]string(nil), r.imageArtifactIDs...)
}

func (r *CloudEmbedMappedRequest) InputCount() int {
	return len(r.inputs) + len(r.imageArtifactIDs)
}

func (r *CloudEmbedMappedRequest) Dimensions() *uint32 {
	if r == nil || r.dimensions == nil {
		return nil
	}
	value := *r.dimensions
	return &value
}

// CloudEmbedTransportResponse is the credential-free carrier returned by the
// Remote ExecutionHost before Driver response normalization.
type CloudEmbedTransportResponse struct {
	Vectors []*structpb.ListValue
	Usage   *runtimev1.UsageStats
}

// CloudEmbedResult is the final Runtime-normalized embedding result.
type CloudEmbedResult struct {
	Vectors []*runtimev1.EmbeddingVector
	Usage   *runtimev1.UsageStats
}

// CloudEmbedDriver owns the four cloud embedding layers: target/config
// validation, request mapping, response normalization, and reason-code
// normalization. Route, Host lifecycle, and fallback are absent.
type CloudEmbedDriver interface {
	ValidateTarget(Identity, *structpb.Struct) (CloudEmbedTarget, error)
	MapRequest(CloudEmbedTarget, *runtimev1.TextEmbedScenarioSpec, *structpb.Struct) (*CloudEmbedMappedRequest, error)
	NormalizeResponse(*CloudEmbedMappedRequest, CloudEmbedTransportResponse) (CloudEmbedResult, error)
	NormalizeReason(error) error
}

// CloudEmbedRegistry resolves an admitted provider embedding dialect. It never
// sees Connector custody and cannot become an account or route selector.
type CloudEmbedRegistry struct {
	drivers map[string]CloudEmbedDriver
}

func NewProductionCloudEmbedRegistry() *CloudEmbedRegistry {
	drivers := make(map[string]CloudEmbedDriver)
	for providerID, record := range providerregistry.Records {
		if record.RuntimePlane != "remote" || !record.SupportsEmbed {
			continue
		}
		drivers[providerID] = providerCloudEmbedDriver{provider: providerID}
	}
	return &CloudEmbedRegistry{drivers: drivers}
}

// Resolve validates one exact provider target through its admitted Driver.
func (r *CloudEmbedRegistry) Resolve(identity Identity, rawTarget *structpb.Struct) (CloudEmbedDriver, CloudEmbedTarget, error) {
	provider, ok := exactCloudTargetText(rawTarget, "provider")
	if !ok || r == nil {
		return nil, CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud embedding provider target is required"))
	}
	driver := r.drivers[provider]
	if driver == nil {
		return nil, CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud embedding provider %q has no admitted Driver", provider))
	}
	target, err := driver.ValidateTarget(identity, rawTarget)
	if err != nil {
		return nil, CloudEmbedTarget{}, err
	}
	return driver, target, nil
}

type providerCloudEmbedDriver struct {
	provider string
}

func (d providerCloudEmbedDriver) ValidateTarget(identity Identity, raw *structpb.Struct) (CloudEmbedTarget, error) {
	if !exactCloudIdentity(identity) {
		return CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("cloud embedding implementation identity is incomplete"))
	}
	if raw == nil || len(raw.GetFields()) == 0 {
		return CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider embedding target is required"))
	}
	for key := range raw.GetFields() {
		switch key {
		case "provider", "providerModelId", "remoteModelCatalogId", "region":
		default:
			return CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("embedding target field %q is unsupported", key))
		}
	}
	provider, ok := exactCloudTargetText(raw, "provider")
	if !ok || provider != d.provider {
		return CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider target does not match embedding Driver"))
	}
	record, ok := providerregistry.Lookup(provider)
	if !ok || record.RuntimePlane != "remote" || !record.SupportsEmbed {
		return CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider %q does not implement %s", provider, TextEmbedCapabilityContract))
	}
	providerModelID, ok := exactCloudTargetText(raw, "providerModelId")
	if !ok {
		return CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider embedding model identity is required"))
	}
	remoteModelCatalogID, ok := exactCloudTargetText(raw, "remoteModelCatalogId")
	if !ok {
		return CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("remote embedding model catalog identity is required"))
	}
	region := ""
	if _, present := raw.GetFields()["region"]; present {
		var valid bool
		region, valid = exactCloudTargetText(raw, "region")
		if !valid {
			return CloudEmbedTarget{}, cloudInvocationError(CloudInvocationFailureTarget, fmt.Errorf("provider region is invalid"))
		}
	}
	return CloudEmbedTarget{
		provider:             provider,
		providerModelID:      providerModelID,
		remoteModelCatalogID: remoteModelCatalogID,
		region:               region,
	}, nil
}

func (d providerCloudEmbedDriver) MapRequest(target CloudEmbedTarget, spec *runtimev1.TextEmbedScenarioSpec, defaults *structpb.Struct) (*CloudEmbedMappedRequest, error) {
	if spec != nil {
		switch spec.GetPurpose() {
		case runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY:
			// The reviewed compatible/native Cloud protocols have a legal
			// unchanged operation for these intents. Never inject Nomic prefixes.
		default:
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	if target.provider != d.provider || target.providerModelID == "" || spec == nil {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("cloud embedding request mapping input is incomplete"))
	}
	if defaults != nil && len(defaults.GetFields()) > 0 {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("text.embed defaults are unsupported"))
	}
	if len(spec.GetImageArtifactIds()) > 0 {
		if target.Protocol() != CloudEmbedProtocolCohereV2 && target.Protocol() != CloudEmbedProtocolGeminiV1 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if len(spec.GetInputs()) != 0 || len(spec.GetImageArtifactIds()) > CloudEmbedMaxInputsPerRequest {
			return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("expected a homogeneous batch of at most %d owned images", CloudEmbedMaxInputsPerRequest))
		}
	} else if len(spec.GetInputs()) == 0 {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("text.embed inputs are required"))
	}
	if len(spec.GetInputs()) > CloudEmbedMaxInputsPerRequest {
		return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("text.embed supports at most %d inputs per request", CloudEmbedMaxInputsPerRequest))
	}
	inputs := make([]string, 0, len(spec.GetInputs()))
	for _, input := range spec.GetInputs() {
		trimmed := strings.TrimSpace(input)
		if trimmed == "" {
			return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("text.embed inputs must be non-empty"))
		}
		inputs = append(inputs, trimmed)
		if target.provider == "openrouter" || target.Protocol() == CloudEmbedProtocolSiliconFlowV1 || target.Protocol() == CloudEmbedProtocolQianfanV2 || target.Protocol() == CloudEmbedProtocolVolcengineV1 {
			inputs[len(inputs)-1] = input
		}
		if target.Protocol() == CloudEmbedProtocolQianfanV2 && utf8.RuneCountInString(input) > 1000 {
			return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("Qianfan Embedding-V1 supports at most 1000 characters per input; native 384-token limit remains provider-enforced"))
		}
	}
	var dimensions *uint32
	protocol, defaultDimensions := target.Protocol(), target.DefaultDimensions()
	if spec.Dimensions != nil {
		minimum, limit := nativeCloudEmbeddingDimensionBounds(target.provider, target.providerModelID)
		if limit == 0 || spec.GetDimensions() < minimum || spec.GetDimensions() > limit {
			return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("requested embedding dimensions are unsupported by the selected implementation"))
		}
		if protocol == CloudEmbedProtocolSiliconFlowV1 && !SiliconFlowEmbedDimensionAllowed(target.providerModelID, spec.GetDimensions()) {
			return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("SiliconFlow model output dimension is unsupported"))
		}
		if protocol == CloudEmbedProtocolVolcengineV1 && spec.GetDimensions() != 1024 && spec.GetDimensions() != 2048 {
			return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("Doubao Embedding Vision supports only 1024 or 2048 dimensions"))
		}
		if protocol == CloudEmbedProtocolCohereV2 || protocol == CloudEmbedProtocolOpenRouterV1 && strings.HasPrefix(target.providerModelID, "cohere/") {
			switch spec.GetDimensions() {
			case 256, 512, 768, 1024, 1536, 2048:
			default:
				return nil, cloudInvocationError(CloudInvocationFailureRequest, fmt.Errorf("Cohere Embed 5 output dimension is unsupported"))
			}
		}
		value := spec.GetDimensions()
		dimensions = &value
	}
	// DashScope's reviewed compatible v3/v4 protocol accepts at most ten
	// inputs per HTTP call. Keep the admitted sixteen-input Scenario intact;
	// the Host transports its batches under the same captured target.
	// https://help.aliyun.com/en/model-studio/embedding-interfaces-compatible-with-openai
	transportBatchSize := CloudEmbedMaxInputsPerRequest
	if protocol == CloudEmbedProtocolVolcengineV1 {
		transportBatchSize = 1
	}
	if target.provider == "dashscope" && (target.providerModelID == "text-embedding-v3" || target.providerModelID == "text-embedding-v4") {
		transportBatchSize = 10
	}
	return &CloudEmbedMappedRequest{providerModelID: target.providerModelID, inputs: inputs, imageArtifactIDs: append([]string(nil), spec.GetImageArtifactIds()...), dimensions: dimensions, protocol: protocol, defaultDimensions: defaultDimensions, transportBatchSize: transportBatchSize, purpose: spec.GetPurpose()}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-output-contract
func nativeCloudEmbeddingDimensionBounds(provider, modelID string) (uint32, uint32) {
	if provider == "volcengine" && IsVolcengineEmbeddingModel(modelID) {
		return 1024, 2048
	}
	if provider == "siliconflow" {
		return 64, SiliconFlowEmbedDimensions(modelID)
	}
	if provider == "openrouter" {
		width := OpenRouterEmbedDimensions(modelID)
		if strings.HasPrefix(modelID, "cohere/") {
			return 256, width
		}
		return 1, width
	}
	if provider == "cohere" && (modelID == "embed-v5.0-pro" || modelID == "embed-v5.0-fast") {
		return 256, 2048
	}
	if provider == "gemini" && modelID == GeminiEmbedding2ModelID {
		return 128, GeminiEmbedding2Dimensions
	}
	if provider != "openai" {
		return 0, 0
	}
	switch modelID {
	case "text-embedding-3-small":
		return 1, 1536
	case "text-embedding-3-large":
		return 1, 3072
	default:
		return 0, 0
	}
}

func (providerCloudEmbedDriver) NormalizeResponse(request *CloudEmbedMappedRequest, response CloudEmbedTransportResponse) (CloudEmbedResult, error) {
	if request == nil || request.InputCount() == 0 || len(response.Vectors) != request.InputCount() {
		return CloudEmbedResult{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider embedding vector count does not match request"))
	}
	vectors := make([]*runtimev1.EmbeddingVector, 0, len(response.Vectors))
	dimension := -1
	for index, raw := range response.Vectors {
		if raw == nil || len(raw.GetValues()) == 0 {
			return CloudEmbedResult{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider embedding vector %d is empty", index))
		}
		if dimension < 0 {
			dimension = len(raw.GetValues())
		} else if len(raw.GetValues()) != dimension {
			return CloudEmbedResult{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider embedding vector dimensions are inconsistent"))
		}
		vector := &runtimev1.EmbeddingVector{Values: make([]float64, 0, len(raw.GetValues()))}
		for _, value := range raw.GetValues() {
			if value == nil {
				return CloudEmbedResult{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider embedding vector contains an invalid value"))
			}
			if _, ok := value.GetKind().(*structpb.Value_NumberValue); !ok {
				return CloudEmbedResult{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider embedding vector contains a non-number value"))
			}
			number := value.GetNumberValue()
			if math.IsNaN(number) || math.IsInf(number, 0) {
				return CloudEmbedResult{}, cloudInvocationError(CloudInvocationFailureResponse, fmt.Errorf("provider embedding vector contains a non-finite value"))
			}
			vector.Values = append(vector.Values, number)
		}
		vectors = append(vectors, vector)
	}
	var usage *runtimev1.UsageStats
	if response.Usage != nil {
		usage, _ = proto.Clone(response.Usage).(*runtimev1.UsageStats)
	}
	return CloudEmbedResult{Vectors: vectors, Usage: usage}, nil
}

func (providerCloudEmbedDriver) NormalizeReason(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) || status.Code(err) == codes.Canceled {
		return grpcerr.WrapWithReasonCode(codes.Canceled, runtimev1.ReasonCode_ACTION_EXECUTED, err, grpcerr.ReasonOptions{Message: "remote embedding execution canceled"})
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return grpcerr.WrapWithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, err, grpcerr.ReasonOptions{Message: "provider embedding request timed out"})
	}
	if metadata, ok := grpcerr.ExtractReasonMetadata(err); ok {
		if statusCode, parseErr := strconv.Atoi(metadata["provider_http_status"]); parseErr == nil && statusCode > 0 {
			reason := CloudEmbedReasonForHTTPStatus(statusCode)
			if existing, exists := grpcerr.ExtractReasonCode(err); exists && cloudEmbedSpecificTransportReason(statusCode, existing) {
				reason = existing
			}
			return grpcerr.WrapWithReasonCode(cloudEmbedReasonGRPCCode(reason), reason, err, grpcerr.ReasonOptions{Metadata: map[string]string{"provider_http_status": strconv.Itoa(statusCode)}})
		}
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		switch reason {
		case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING,
			runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
			runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED:
			return err
		}
	}
	switch status.Code(err) {
	case codes.Unauthenticated, codes.PermissionDenied:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, err, grpcerr.ReasonOptions{})
	case codes.ResourceExhausted:
		return grpcerr.WrapWithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, err, grpcerr.ReasonOptions{})
	case codes.DeadlineExceeded:
		return grpcerr.WrapWithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, err, grpcerr.ReasonOptions{})
	default:
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "provider embedding request failed"})
	}
}

// CloudEmbedReasonForHTTPStatus is the embedding Driver reason table.
func CloudEmbedReasonForHTTPStatus(statusCode int) runtimev1.ReasonCode {
	switch {
	case statusCode == http.StatusUnauthorized || statusCode == http.StatusForbidden:
		return runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED
	case statusCode == http.StatusTooManyRequests:
		return runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED
	case statusCode == http.StatusRequestTimeout || statusCode == http.StatusGatewayTimeout:
		return runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	case statusCode == http.StatusNotFound:
		return runtimev1.ReasonCode_AI_MODEL_NOT_FOUND
	case statusCode == http.StatusBadRequest || statusCode == http.StatusConflict ||
		statusCode == http.StatusRequestEntityTooLarge || statusCode == http.StatusUnsupportedMediaType ||
		statusCode == http.StatusUnprocessableEntity:
		return runtimev1.ReasonCode_AI_INPUT_INVALID
	case statusCode >= 500 && statusCode <= 599:
		return runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
	default:
		return runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
	}
}

func cloudEmbedSpecificTransportReason(statusCode int, reason runtimev1.ReasonCode) bool {
	if statusCode >= 500 || statusCode == http.StatusRequestTimeout || statusCode == http.StatusGatewayTimeout || statusCode == http.StatusTooManyRequests {
		return false
	}
	switch reason {
	case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
		runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
		runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
		runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED,
		runtimev1.ReasonCode_AI_INPUT_INVALID:
		return true
	default:
		return false
	}
}

func cloudEmbedReasonGRPCCode(reason runtimev1.ReasonCode) codes.Code {
	switch reason {
	case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN:
		return codes.FailedPrecondition
	case runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED:
		return codes.ResourceExhausted
	case runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
		return codes.DeadlineExceeded
	case runtimev1.ReasonCode_AI_MODEL_NOT_FOUND:
		return codes.NotFound
	case runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED:
		return codes.PermissionDenied
	case runtimev1.ReasonCode_AI_INPUT_INVALID,
		runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED:
		return codes.InvalidArgument
	default:
		return codes.Internal
	}
}
