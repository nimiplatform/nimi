package capabilitydriver

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strconv"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	LlamaRerankRecipeID         = "llama.text-rerank.bge-v2-m3.v1"
	LlamaRerankImplementationID = "local.text.rerank.llama-cpp"
	LlamaRerankDialect          = "llama.cpp/text-rerank/bge-v2-m3/v1"
	RerankerGGUFSlot            = "reranker.gguf"
)

type LlamaRerankDriver struct{}

func (LlamaRerankDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (LlamaRerankDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != LlamaRerankRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d LlamaRerankDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*runtimev1.LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}
func (d LlamaRerankDriver) Interpret(input InterpretInput) ([]*runtimev1.LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if _, reason := d.ImplementationSupportedFeatures(input.RecipeID); reason != 0 {
		return nil, reason
	}
	if len(input.SupportedFeatures) > 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	if len(input.PortableConfig.GetFields()) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return []*runtimev1.LocalCapabilityRequirement{llamaRequirement(RerankerGGUFSlot, runtimev1.LocalCapabilityRequirementRole_LOCAL_CAPABILITY_REQUIREMENT_ROLE_MAIN, "gguf", "reranker", "Document reranker")}, 0
}

func (LlamaRerankDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if !input.Entry {
		return nil, nil
	}
	if input.RecipeID != LlamaRerankRecipeID || input.RequirementID != RerankerGGUFSlot || !ggufmeta.IsGGUFExtension(input.RelativePath) {
		return nil, fmt.Errorf("expected a reranker GGUF entry")
	}
	reader, err := newGGUFProbeReader(source, size, maxStructuredGGUFMetadataBytes)
	if err != nil {
		return nil, err
	}
	summary, err := reader.inspectModel(size)
	if err != nil {
		return nil, err
	}
	arch := ggufmeta.LLMDetectedArchitecture(summary)
	width, _ := summary.Uint64Value("bert.embedding_length")
	window, _ := summary.Uint64Value("bert.context_length")
	if arch != "bert" || width != 1024 || window != 8192 || !slices.Equal(summary.TensorShapes["cls.weight"], []uint64{width, width}) || !slices.Equal(summary.TensorShapes["cls.output.weight"], []uint64{width}) || !slices.Equal(summary.TensorShapes["cls.output.bias"], []uint64{1}) {
		return nil, fmt.Errorf("GGUF does not implement the BGE-M3 scalar relevance classifier")
	}
	return encodeLlamaGGUFProbe(llamaGGUFProbe{Schema: llamaGGUFProbeSchema, RecipeID: input.RecipeID, RequirementID: input.RequirementID, Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, Architecture: arch, ContextWindow: window})
}

func (d LlamaRerankDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	facts, err := decodeLlamaGGUFProbe(input)
	if err != nil || facts.RecipeID != LlamaRerankRecipeID || facts.RequirementID != RerankerGGUFSlot || facts.Architecture != "bert" || facts.ContextWindow != 8192 {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{Kind: facts.Kind, Engine: "llama", ArtifactRoles: []string{"reranker"}, FormatProbe: input.Entry.FormatProbe}, facts.ContextWindow, d.ValidateBinding)
}

func (LlamaRerankDriver) ValidateBinding(req *runtimev1.LocalCapabilityRequirement, b *runtimev1.ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if req.GetRequirementId() != RerankerGGUFSlot || b.GetRequirementId() != RerankerGGUFSlot {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if b.GetModelAssetId() == "" || b.GetModelAssetId() != asset.ModelAssetID {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	if b.GetVerifiedContentId() == "" || b.GetEntrySha256() == "" || b.GetEntrySha256() != asset.EntrySHA256 || b.GetVerifiedContentId() != asset.VerifiedContentID {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	facts, err := decodeLlamaGGUFProbeBytes(asset.FormatProbe)
	if err != nil || facts.RecipeID != LlamaRerankRecipeID || facts.RequirementID != RerankerGGUFSlot || facts.Architecture != "bert" || asset.Engine != "llama" || !contains(asset.ArtifactRoles, "reranker") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return 0
}
func (d LlamaRerankDriver) ValidateCombination(req []*runtimev1.LocalCapabilityRequirement, b []*runtimev1.ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(req) != 1 || len(b) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
	}
	return d.ValidateBinding(req[0], b[0], assets[0])
}

type RerankInvocationPlan struct {
	ProcessKey        string
	ProcessArgs       []string
	ModelFiles        []InvocationExactBinding
	DependencySources []InvocationExactDependencySource
	RequestBody       []byte
	ExpectedCount     int
}

// @nimi-authority: rule.nimi.runtime.ai-provider.document-reranking
func (d LlamaRerankDriver) Plan(recipe string, portable *structpb.Struct, bindings []InvocationExactBinding, deps []InvocationExactDependencySource, request *runtimev1.TextRerankScenarioSpec) (*RerankInvocationPlan, error) {
	if _, reason := d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: portable}); reason != 0 {
		return nil, fmt.Errorf("invalid reranking recipe: %s", reason)
	}
	if len(bindings) != 1 || bindings[0].RequirementID != RerankerGGUFSlot || bindings[0].AbsolutePath == "" || bindings[0].EntrySHA256 == "" || bindings[0].VerifiedContentID == "" {
		return nil, fmt.Errorf("invalid reranker binding")
	}
	if request.GetQuery() == "" || len(request.GetDocuments()) == 0 {
		return nil, fmt.Errorf("empty reranking request")
	}
	body, err := json.Marshal(map[string]any{"query": request.Query, "documents": request.Documents})
	if err != nil {
		return nil, err
	}
	// The non-causal classifier needs a complete sequence in a microbatch.
	context := strconv.Itoa(8192)
	args := []string{"--model", bindings[0].AbsolutePath, "--reranking", "--ctx-size", context, "--batch-size", context, "--ubatch-size", context, "--parallel", "1"}
	hash := sha256.New()
	for _, v := range append(slices.Clone(args), invocationExactBindingIdentity(bindings[0])...) {
		_, _ = fmt.Fprintf(hash, "%s\x00", v)
	}
	for _, dep := range deps {
		for _, v := range invocationExactDependencySourceIdentity(dep) {
			_, _ = fmt.Fprintf(hash, "%s\x00", v)
		}
	}
	return &RerankInvocationPlan{ProcessKey: hex.EncodeToString(hash.Sum(nil)), ProcessArgs: args, ModelFiles: cloneInvocationExactBindings(bindings), DependencySources: cloneInvocationExactDependencySources(deps), RequestBody: body, ExpectedCount: len(request.Documents)}, nil
}
