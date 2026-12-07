package capabilitydriver

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	LlamaRerankRecipeID         = "llama.text-rerank.bge-v2-m3.v1"
	LlamaGenericRerankRecipeID  = "llama.text-rerank.gguf.v1"
	LlamaRerankImplementationID = "local.text.rerank.llama-cpp"
	LlamaRerankDialect          = "llama.cpp/text-rerank/bge-v2-m3/v1"
	LlamaRerankWireDialect      = "llama.rerank"
	RerankerGGUFSlot            = "reranker.gguf"

	llamaRerankDefaultFallbackContext = uint64(8192)
)

func isLlamaRerankRecipeID(recipeID string) bool {
	trimmed := strings.TrimSpace(recipeID)
	if trimmed == "" || trimmed != recipeID {
		return false
	}
	if trimmed == LlamaRerankRecipeID || trimmed == LlamaGenericRerankRecipeID || trimmed == LlamaRerankWireDialect {
		return true
	}
	return strings.HasPrefix(trimmed, "llama.text-rerank.") && len(trimmed) > len("llama.text-rerank.")
}

// LlamaRerankDriver owns the llama.cpp text.rerank primitive using the
// `--reranking` server mode, dynamic `--ctx-size`, and structural classifier-
// head verification without single-model `bge-v2-m3` / 8192 locks.
type LlamaRerankDriver struct{}

var (
	_ CapabilityProfileProjector = LlamaRerankDriver{}
	_ RecipeCatalogDriver        = LlamaRerankDriver{}
)

func (LlamaRerankDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return []RecipeDescriptor{
		{
			RecipeID:           LlamaRerankRecipeID,
			RecipeRevision:     "1",
			Title:              "Document Reranker (llama.cpp)",
			CapabilityContract: capabilityContract,
			Identity:           identity,
			SlotDisplayLabels:  map[string]string{RerankerGGUFSlot: "Document reranker"},
		},
		{
			RecipeID:           LlamaGenericRerankRecipeID,
			RecipeRevision:     "1",
			Title:              "Generic GGUF Reranker (llama.cpp)",
			CapabilityContract: capabilityContract,
			Identity:           identity,
			SlotDisplayLabels:  map[string]string{RerankerGGUFSlot: "Document reranker"},
		},
	}
}

func (LlamaRerankDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (LlamaRerankDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if !isLlamaRerankRecipeID(recipe) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d LlamaRerankDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}

func (d LlamaRerankDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if _, reason := d.ImplementationSupportedFeatures(input.RecipeID); reason != 0 {
		return nil, reason
	}
	if len(input.SupportedFeatures) > 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	if _, reason := parsePortableConfig(input.PortableConfig, false); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, reason
	}
	return []*LocalCapabilityRequirement{llamaRequirement(RerankerGGUFSlot, LocalCapabilityRequirementRoleMain, "gguf", "reranker", "Document reranker")}, 0
}

// ProjectCapabilityProfile implements CapabilityProfileProjector for
// LlamaRerankDriver (D-14).
func (LlamaRerankDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != "text.rerank" {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" && !isLlamaRerankRecipeID(recipeID) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	portable, reason := parsePortableConfig(ctx.PortableConfig, false)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, "", reason
	}

	var bindings []ProfileBindingFacts
	for _, b := range ctx.Bindings {
		if strings.TrimSpace(b.RequirementID) == RerankerGGUFSlot {
			bindings = append(bindings, b)
		}
	}
	if len(bindings) > 1 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}

	var (
		contextWindow     *uint64
		architecture      string
		verificationState = VerificationStateUnverified
	)
	if len(bindings) == 1 {
		b := bindings[0]
		architecture = strings.TrimSpace(b.Architecture)
		if b.ModelContextWindowTokens != nil && *b.ModelContextWindowTokens > 0 {
			effective := *b.ModelContextWindowTokens
			if portable.contextSize > 0 {
				if uint64(portable.contextSize) > effective {
					return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
				}
				effective = uint64(portable.contextSize)
			}
			contextWindow = &effective
		}
		if strings.TrimSpace(ctx.RecipeID) == LlamaRerankRecipeID &&
			architecture == "bert" &&
			b.ModelContextWindowTokens != nil && *b.ModelContextWindowTokens == 8192 &&
			strings.TrimSpace(b.ModelAssetID) != "" &&
			canonicalInvocationSHA256(b.VerifiedContentID, b.EntrySHA256) {
			verificationState = VerificationStateVerified
		}
	}

	spec, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		ContextWindowTokens: contextWindow,
		WireDialect:         LlamaRerankWireDialect,
		Embed:               &EmbedCapabilityProfileSpec{},
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	return spec, verificationState, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func isScalarClassifierWeightShape(shape []uint64, width uint64) bool {
	if width == 0 {
		return false
	}
	return slices.Equal(shape, []uint64{width}) ||
		slices.Equal(shape, []uint64{width, 1}) ||
		slices.Equal(shape, []uint64{1, width})
}

func hasLlamaRerankerClassifierHead(summary ggufmeta.Summary, arch string, width uint64) bool {
	if width == 0 {
		return false
	}
	// Layout 1: BGE / BERT / XLM-R two-stage scalar cls head.
	if slices.Equal(summary.TensorShapes["cls.weight"], []uint64{width, width}) &&
		isScalarClassifierWeightShape(summary.TensorShapes["cls.output.weight"], width) &&
		slices.Equal(summary.TensorShapes["cls.output.bias"], []uint64{1}) {
		return true
	}
	// Layout 2: Direct single-projection scalar relevance classifier head
	// (Jina / ModernBERT / DeBERTa / Qwen3 / BGE-v2 direct head).
	for _, name := range []string{"cls.weight", "cls.output.weight", "classifier.weight", "score.weight"} {
		if isScalarClassifierWeightShape(summary.TensorShapes[name], width) {
			return true
		}
	}
	// Layout 3: Explicit rank pooling (LLAMA_POOLING_TYPE_RANK = 4) with a
	// scalar head tensor matching embedding width.
	if pooling, ok := summary.Uint64Value(arch + ".pooling_type"); ok && pooling == 4 {
		for _, name := range []string{"cls.weight", "cls.output.weight", "classifier.weight", "score.weight", "output.weight"} {
			if isScalarClassifierWeightShape(summary.TensorShapes[name], width) {
				return true
			}
		}
	}
	return false
}

func (LlamaRerankDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if !input.Entry {
		return nil, nil
	}
	if !isLlamaRerankRecipeID(input.RecipeID) || input.RequirementID != RerankerGGUFSlot || !ggufmeta.IsGGUFExtension(input.RelativePath) {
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
	if summary.HasKey("general.type") {
		modelType, ok := summary.StringValue("general.type")
		if !ok || modelType != "model" {
			return nil, fmt.Errorf("reranker GGUF general.type %q is not a model", modelType)
		}
	}
	arch := ggufmeta.LLMDetectedArchitecture(summary)
	if arch == "" || arch == "clip" {
		return nil, fmt.Errorf("reranker GGUF architecture %q is unsupported", arch)
	}
	width, ok := ggufmeta.LLMEmbeddingLength(summary)
	if !ok || width == 0 {
		return nil, fmt.Errorf("reranker GGUF embedding_length is missing or zero")
	}
	window, ok := ggufmeta.LLMContextLength(summary)
	if !ok || window == 0 {
		return nil, fmt.Errorf("reranker GGUF context_length is missing or zero")
	}
	if !hasLlamaRerankerClassifierHead(summary, arch, width) {
		return nil, fmt.Errorf("GGUF does not declare a scalar relevance classifier head")
	}
	return encodeLlamaGGUFProbe(llamaGGUFProbe{
		Schema:          llamaGGUFProbeSchema,
		RecipeID:        input.RecipeID,
		RequirementID:   input.RequirementID,
		Kind:            runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY,
		Architecture:    arch,
		ContextWindow:   window,
		EmbeddingLength: width,
	})
}

func (d LlamaRerankDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	facts, err := decodeLlamaGGUFProbe(input)
	if err != nil || !isLlamaRerankRecipeID(facts.RecipeID) || facts.RequirementID != RerankerGGUFSlot ||
		strings.TrimSpace(facts.Architecture) == "" || facts.Architecture == "clip" || facts.ContextWindow == 0 {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	projection, reason := validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind:          facts.Kind,
		Engine:        "llama",
		ArtifactRoles: []string{"reranker"},
		FormatProbe:   input.Entry.FormatProbe,
	}, facts.ContextWindow, d.ValidateBinding)
	projection.Architecture = facts.Architecture
	return projection, reason
}

func (LlamaRerankDriver) ValidateBinding(req *LocalCapabilityRequirement, b *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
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
	if err != nil || !isLlamaRerankRecipeID(facts.RecipeID) || facts.RequirementID != RerankerGGUFSlot ||
		strings.TrimSpace(facts.Architecture) == "" || facts.Architecture == "clip" || facts.ContextWindow == 0 ||
		asset.Engine != "llama" || !contains(asset.ArtifactRoles, "reranker") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return 0
}

func (d LlamaRerankDriver) ValidateCombination(req []*LocalCapabilityRequirement, b []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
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
	return d.PlanWithContextWindow(recipe, portable, 0, bindings, deps, request)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.document-reranking
func (d LlamaRerankDriver) PlanWithContextWindow(recipe string, portable *structpb.Struct, modelContextWindowTokens uint64, bindings []InvocationExactBinding, deps []InvocationExactDependencySource, request *runtimev1.TextRerankScenarioSpec) (*RerankInvocationPlan, error) {
	if _, reason := d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: portable}); reason != 0 {
		return nil, fmt.Errorf("invalid reranking recipe: %s", reason)
	}
	if len(bindings) != 1 || bindings[0].RequirementID != RerankerGGUFSlot || bindings[0].AbsolutePath == "" || bindings[0].EntrySHA256 == "" || bindings[0].VerifiedContentID == "" {
		return nil, fmt.Errorf("invalid reranker binding")
	}
	if request.GetQuery() == "" || len(request.GetDocuments()) == 0 {
		return nil, fmt.Errorf("empty reranking request")
	}
	parsedPortable, reason := parsePortableConfig(portable, false)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, fmt.Errorf("invalid reranking portable config: %s", reason)
	}
	contextWindow := modelContextWindowTokens
	if parsedPortable.contextSize > 0 {
		requested := uint64(parsedPortable.contextSize)
		if contextWindow > 0 && requested > contextWindow {
			return nil, fmt.Errorf("configured reranker contextSize %d exceeds model capacity %d", requested, contextWindow)
		}
		contextWindow = requested
	}
	if contextWindow == 0 {
		contextWindow = llamaRerankDefaultFallbackContext
	}
	body, err := json.Marshal(map[string]any{"query": request.Query, "documents": request.Documents})
	if err != nil {
		return nil, err
	}
	// The non-causal classifier needs a complete sequence in a microbatch.
	contextStr := strconv.FormatUint(contextWindow, 10)
	args := []string{
		"--model", bindings[0].AbsolutePath,
		"--reranking",
		"--ctx-size", contextStr,
		"--batch-size", contextStr,
		"--ubatch-size", contextStr,
		"--parallel", "1",
	}
	if parsedPortable.cacheTypeK != "" {
		args = append(args, "--cache-type-k", parsedPortable.cacheTypeK)
	}
	if parsedPortable.cacheTypeV != "" {
		args = append(args, "--cache-type-v", parsedPortable.cacheTypeV)
	}
	if parsedPortable.flashAttention != nil {
		value := "off"
		if *parsedPortable.flashAttention {
			value = "on"
		}
		args = append(args, "--flash-attn", value)
	}
	if parsedPortable.gpuLayers != nil {
		args = append(args, "--n-gpu-layers", strconv.Itoa(*parsedPortable.gpuLayers))
	}
	hash := sha256.New()
	for _, v := range append(slices.Clone(args), invocationExactBindingIdentity(bindings[0])...) {
		_, _ = fmt.Fprintf(hash, "%s\x00", v)
	}
	for _, dep := range deps {
		for _, v := range invocationExactDependencySourceIdentity(dep) {
			_, _ = fmt.Fprintf(hash, "%s\x00", v)
		}
	}
	return &RerankInvocationPlan{
		ProcessKey:        hex.EncodeToString(hash.Sum(nil)),
		ProcessArgs:       args,
		ModelFiles:        cloneInvocationExactBindings(bindings),
		DependencySources: cloneInvocationExactDependencySources(deps),
		RequestBody:       body,
		ExpectedCount:     len(request.Documents),
	}, nil
}
