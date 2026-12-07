package capabilitydriver

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	llamaEmbedModelAlias = "nimi-selected-local-embedding"

	// LlamaEmbedWireDialect is the canonical D-02 wire dialect projected by
	// LlamaEmbedDriver in CapabilityProfileSpec.
	LlamaEmbedWireDialect = "llama.embed"

	EmbeddingInputNativeV1                  = "llama-native/v1"
	EmbeddingInputNomicV1                   = "nomic-bert/task-prefix/v1"
	EmbeddingInputGemma2V1                  = "embeddinggemma2/search-prefix-mrl/v1"
	EmbeddingRepresentationNativeV1         = "native/v1"
	EmbeddingRepresentationNomicRetrievalV1 = "nomic-retrieval/v1"
	EmbeddingRepresentationGemma2V1         = "embeddinggemma2-retrieval-mrl/v1"
)

func isLlamaEmbedRecipeID(recipeID string) bool {
	trimmed := strings.TrimSpace(recipeID)
	if trimmed == "" || trimmed != recipeID {
		return false
	}
	if trimmed == LlamaEmbedGGUFRecipeID ||
		trimmed == LlamaQwen3EmbedRecipeID ||
		trimmed == LlamaEmbeddingGemma2RecipeID ||
		trimmed == LlamaEmbedWireDialect {
		return true
	}
	return strings.HasPrefix(trimmed, "llama.text-embed.") && len(trimmed) > len("llama.text-embed.")
}

func llamaEmbedPoolingName(poolingType uint64) string {
	switch poolingType {
	case 1:
		return "mean"
	case 2:
		return "cls"
	case 3:
		return "last"
	default:
		return ""
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embeddinggemma2-local-retrieval
func embeddingGemma2ModelContract(summary ggufmeta.Summary) bool {
	if summary.Magic != "GGUF" || (summary.Version < 2 || summary.Version > 3) || summary.TensorCount == 0 || ggufmeta.LLMDetectedArchitecture(summary) != "gemma-embedding2" {
		return false
	}
	for key, want := range map[string]uint64{
		"gemma-embedding2.embedding_length":     512,
		"gemma-embedding2.embedding_length_out": 768,
		"gemma-embedding2.pooling_type":         1,
	} {
		if actual, ok := summary.Uint64Value(key); !ok || actual != want {
			return false
		}
	}
	if contextLen, ok := ggufmeta.LLMContextLength(summary); !ok || contextLen < 8192 {
		return false
	}
	for name, shape := range map[string][]uint64{"output.weight": {512, 768}, "output_norm.weight": {512}} {
		actual := summary.TensorShapes[name]
		if len(actual) != len(shape) {
			return false
		}
		for i, want := range shape {
			if actual[i] != want {
				return false
			}
		}
	}
	return true
}

func embeddingGemma2OutputDimension(request *runtimev1.TextEmbedScenarioSpec) (int, error) {
	if request == nil {
		return 0, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("embedding request is required"))
	}
	if request.Dimensions == nil {
		return 768, nil
	}
	switch request.GetDimensions() {
	case 128, 256, 512, 768:
		return int(request.GetDimensions()), nil
	}
	return 0, invocationError(InvocationFailureUnsupported, fmt.Errorf("EmbeddingGemma 2 admits only 128, 256, 512 or 768 dimensions"))
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embeddinggemma2-local-retrieval
// The model-authored MRL projection follows validation of the entire native
// vector. A non-finite discarded tail or wrong native width still fails.
func (p *EmbedInvocationPlan) ProjectEmbeddingGemma2Vectors(vectors []*runtimev1.EmbeddingVector) ([]*runtimev1.EmbeddingVector, error) {
	if p == nil || p.representationFamily != EmbeddingRepresentationGemma2V1 || p.outputDimension <= 0 || p.outputDimension > 768 || len(vectors) != p.expectedCount {
		return nil, fmt.Errorf("invalid captured EmbeddingGemma 2 projection")
	}
	result := make([]*runtimev1.EmbeddingVector, len(vectors))
	for i, vector := range vectors {
		if len(vector.GetValues()) != 768 {
			return nil, fmt.Errorf("EmbeddingGemma 2 native width mismatch")
		}
		norm := 0.0
		for j, value := range vector.GetValues() {
			if math.IsNaN(value) || math.IsInf(value, 0) {
				return nil, fmt.Errorf("non-finite EmbeddingGemma 2 output")
			}
			if j < p.outputDimension {
				norm = math.Hypot(norm, value)
			}
		}
		if norm == 0 || math.IsInf(norm, 0) {
			return nil, fmt.Errorf("invalid EmbeddingGemma 2 projected norm")
		}
		values := make([]float64, p.outputDimension)
		for j := range values {
			values[j] = vector.Values[j] / norm
		}
		result[i] = &runtimev1.EmbeddingVector{Values: values}
	}
	return result, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-retrieval-purpose
func EmbeddingRepresentation(inputProtocol string, purpose runtimev1.TextEmbedPurpose) (string, string, error) {
	switch purpose {
	case runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED:
		if inputProtocol == EmbeddingInputNativeV1 {
			return EmbeddingRepresentationNativeV1, "", nil
		}
		return "", "", invocationError(InvocationFailureUnsupportedEmbeddingPurpose, fmt.Errorf("selected embedding Model Contract requires explicit retrieval purpose"))
	case runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY:
		if inputProtocol == EmbeddingInputNativeV1 {
			return EmbeddingRepresentationNativeV1, "", nil
		}
		if inputProtocol == EmbeddingInputGemma2V1 {
			prefix := "title: none | text: "
			if purpose == runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY {
				prefix = "task: search result | query: "
			}
			return EmbeddingRepresentationGemma2V1, prefix, nil
		}
		if inputProtocol != EmbeddingInputNomicV1 {
			return "", "", invocationError(InvocationFailureUnsupportedEmbeddingPurpose, fmt.Errorf("selected embedding Model Contract does not admit this retrieval purpose"))
		}
		prefix := "search_document: "
		if purpose == runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY {
			prefix = "search_query: "
		}
		return EmbeddingRepresentationNomicRetrievalV1, prefix, nil
	default:
		return "", "", invocationError(InvocationFailureInvalidRequest, fmt.Errorf("unknown embedding purpose"))
	}
}

// LlamaEmbedDriver owns the llama.cpp text.embed primitive. It derives pooling
// from <arch>.pooling_type and output width from <arch>.embedding_length_out
// (falling back to <arch>.embedding_length) without a closed recipe allowlist.
type LlamaEmbedDriver struct{}

var (
	_ CapabilityProfileProjector = LlamaEmbedDriver{}
	_ RecipeCatalogDriver        = LlamaEmbedDriver{}
)

func (LlamaEmbedDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	switch identity.DriverDialect {
	case LlamaEmbedDriverDialect:
		return []RecipeDescriptor{{
			RecipeID:           LlamaEmbedGGUFRecipeID,
			RecipeRevision:     "1",
			Title:              "GGUF Embedding (llama.cpp)",
			CapabilityContract: capabilityContract,
			Identity:           identity,
			SlotDisplayLabels:  map[string]string{EmbeddingGGUFRequirementID: "Embedding model"},
		}}
	case LlamaQwen3EmbedDialect:
		return []RecipeDescriptor{{
			RecipeID:           LlamaQwen3EmbedRecipeID,
			RecipeRevision:     "1",
			Title:              "Qwen3 Embedding (llama.cpp)",
			CapabilityContract: capabilityContract,
			Identity:           identity,
			DefaultOptions:     map[string]any{"contextSize": float64(8192), "gpuLayers": float64(99)},
			SlotDisplayLabels:  map[string]string{EmbeddingGGUFRequirementID: "Qwen3 embedding model"},
		}}
	case LlamaEmbeddingGemma2Dialect:
		return []RecipeDescriptor{{
			RecipeID:           LlamaEmbeddingGemma2RecipeID,
			RecipeRevision:     "1",
			Title:              "EmbeddingGemma 2 (llama.cpp)",
			CapabilityContract: capabilityContract,
			Identity:           identity,
			DefaultOptions:     map[string]any{"contextSize": float64(8192), "gpuLayers": float64(99)},
			SlotDisplayLabels:  map[string]string{EmbeddingGGUFRequirementID: "EmbeddingGemma 2 model"},
		}}
	default:
		return nil
	}
}

func (LlamaEmbedDriver) ModelAssetFormatProbeBytes(input ModelAssetFormatProbeInput) int64 {
	if input.Entry && isLlamaEmbedRecipeID(input.RecipeID) && input.RequirementID == EmbeddingGGUFRequirementID {
		return MaxDriverAssetFormatProbeBytes
	}
	return MaxAssetFormatProbeBytes
}

func (LlamaEmbedDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if !isLlamaEmbedRecipeID(recipeID) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (LlamaEmbedDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (driver LlamaEmbedDriver) ProjectRecipe(recipeID string, options *structpb.Struct, supportedFeatures []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return driver.Interpret(InterpretInput{RecipeID: recipeID, PortableConfig: options, SupportedFeatures: supportedFeatures})
}

func llamaEmbedVerifiedArchitecture(recipeID, arch string) bool {
	switch strings.TrimSpace(recipeID) {
	case LlamaEmbedGGUFRecipeID:
		return arch == "bert" || arch == "nomic-bert"
	case LlamaQwen3EmbedRecipeID:
		return arch == "qwen3"
	case LlamaEmbeddingGemma2RecipeID:
		return arch == "gemma-embedding2"
	default:
		return false
	}
}

// ProjectCapabilityProfile implements CapabilityProfileProjector for
// LlamaEmbedDriver (D-08, D-14). Curated verified cohorts project
// VerificationStateVerified; arbitrary GGUF embedding architectures project
// VerificationStateUnverified and execute through the exact same pipeline.
func (LlamaEmbedDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != TextEmbedCapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" && !isLlamaEmbedRecipeID(recipeID) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	portable, reason := parsePortableConfig(ctx.PortableConfig, false)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, "", reason
	}

	var embedBindings []ProfileBindingFacts
	for _, binding := range ctx.Bindings {
		if strings.TrimSpace(binding.RequirementID) == EmbeddingGGUFRequirementID {
			embedBindings = append(embedBindings, binding)
		}
	}
	if len(embedBindings) > 1 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}

	var (
		contextWindow     *uint64
		outputDimension   *uint32
		architecture      string
		inputProtocol     string
		verificationState = VerificationStateUnverified
	)
	if len(embedBindings) == 1 {
		b := embedBindings[0]
		architecture = strings.TrimSpace(b.Architecture)
		inputProtocol = strings.TrimSpace(b.EmbeddingInputProtocol)
		if b.EmbeddingDimension != nil && *b.EmbeddingDimension > 0 {
			dim := *b.EmbeddingDimension
			outputDimension = &dim
		}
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
		if llamaEmbedVerifiedArchitecture(ctx.RecipeID, architecture) &&
			strings.TrimSpace(b.ModelAssetID) != "" &&
			canonicalInvocationSHA256(b.VerifiedContentID, b.EntrySHA256) {
			verificationState = VerificationStateVerified
		}
	}

	isGemma2 := inputProtocol == EmbeddingInputGemma2V1 || architecture == "gemma-embedding2" || strings.TrimSpace(ctx.RecipeID) == LlamaEmbeddingGemma2RecipeID
	var purposes []string
	switch {
	case isGemma2, inputProtocol == EmbeddingInputNomicV1, architecture == "nomic-bert":
		purposes = []string{"retrieval_document", "retrieval_query"}
	default:
		purposes = []string{"unspecified", "retrieval_document", "retrieval_query"}
	}
	maxBatch := uint32(LocalEmbedMaxInputsPerRequest)
	spec, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		ContextWindowTokens: contextWindow,
		WireDialect:         LlamaEmbedWireDialect,
		Embed: &EmbedCapabilityProfileSpec{
			OutputDimension:          outputDimension,
			SupportsCustomDimensions: isGemma2,
			SupportedPurposes:        purposes,
			MaxBatchSize:             &maxBatch,
		},
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	return spec, verificationState, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-output-contract
func (driver LlamaEmbedDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	facts, err := decodeLlamaGGUFProbe(input)
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if err != nil || facts.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_EMBEDDING || facts.TemplateIdentity != "" ||
		strings.TrimSpace(facts.Architecture) == "" || facts.Architecture == "clip" ||
		facts.EmbeddingDimension <= 0 || uint64(facts.EmbeddingDimension) > uint64(^uint32(0)>>1) {
		return ModelAssetBindingProjection{}, invalid
	}
	protocol := EmbeddingInputNativeV1
	switch facts.Architecture {
	case "nomic-bert":
		protocol = EmbeddingInputNomicV1
	case "gemma-embedding2":
		if facts.EmbeddingDimension != 768 || facts.ContextWindow < 8192 {
			return ModelAssetBindingProjection{}, invalid
		}
		protocol = EmbeddingInputGemma2V1
	}
	if input.RecipeID == LlamaEmbeddingGemma2RecipeID && protocol != EmbeddingInputGemma2V1 {
		return ModelAssetBindingProjection{}, invalid
	}
	if input.RecipeID == LlamaQwen3EmbedRecipeID && facts.PoolingType != 3 {
		return ModelAssetBindingProjection{}, invalid
	}
	if facts.EmbeddingInputProtocol != protocol {
		return ModelAssetBindingProjection{}, invalid
	}
	projection, reason := validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: facts.Kind, Engine: "llama", ArtifactRoles: []string{"embedding"}, FormatProbe: input.Entry.FormatProbe,
	}, facts.ContextWindow, driver.ValidateBinding)
	projection.EmbeddingDimension = facts.EmbeddingDimension
	projection.EmbeddingInputProtocol = protocol
	projection.EmbeddingPooling = llamaEmbedPoolingName(facts.PoolingType)
	projection.Architecture = facts.Architecture
	return projection, reason
}

func (LlamaEmbedDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if !isLlamaEmbedRecipeID(input.RecipeID) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	_, reason := parsePortableConfig(input.PortableConfig, false)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, reason
	}
	return []*LocalCapabilityRequirement{llamaRequirement(
		EmbeddingGGUFRequirementID,
		LocalCapabilityRequirementRoleMain,
		"gguf",
		"embedding",
		"Embedding model",
	)}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (LlamaEmbedDriver) ValidateBinding(
	requirement *LocalCapabilityRequirement,
	binding *ModelAssetExactBinding,
	asset ModelAssetDescriptor,
) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil ||
		requirement.GetRequirementId() != EmbeddingGGUFRequirementID ||
		binding.GetRequirementId() != requirement.GetRequirementId() {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if binding.GetModelAssetId() == "" || asset.ModelAssetID == "" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	if binding.GetVerifiedContentId() == "" || binding.GetEntrySha256() == "" ||
		asset.VerifiedContentID == "" || asset.EntrySHA256 == "" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_UNVERIFIED
	}
	if binding.GetModelAssetId() != asset.ModelAssetID ||
		binding.GetVerifiedContentId() != asset.VerifiedContentID ||
		binding.GetEntrySha256() != asset.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	if asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_EMBEDDING ||
		asset.Engine != "llama" || !contains(asset.ArtifactRoles, "embedding") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver LlamaEmbedDriver) ValidateCombination(
	requirements []*LocalCapabilityRequirement,
	bindings []*ModelAssetExactBinding,
	assets []ModelAssetDescriptor,
) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 {
		if len(requirements) == 0 || len(bindings) < len(requirements) {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
		}
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if len(bindings) != 1 {
		if len(bindings) == 0 {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
		}
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if len(assets) != 1 {
		if len(assets) == 0 {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
		}
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return driver.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func resolveLlamaEmbedPooling(input EmbedInvocationInput, binding InvocationExactBinding) (string, error) {
	pooling := strings.ToLower(strings.TrimSpace(binding.EmbeddingPooling))
	switch pooling {
	case "mean", "cls", "last":
		return pooling, nil
	case "":
		switch {
		case binding.EmbeddingInputProtocol == EmbeddingInputGemma2V1 ||
			binding.Architecture == "gemma-embedding2" ||
			input.RecipeID == LlamaEmbeddingGemma2RecipeID:
			return "mean", nil
		case input.RecipeID == LlamaQwen3EmbedRecipeID || binding.Architecture == "qwen3":
			return "last", nil
		default:
			return "", nil
		}
	default:
		return "", invocationError(InvocationFailureInvalidBinding, fmt.Errorf("unsupported embedding pooling %q", binding.EmbeddingPooling))
	}
}

func (driver LlamaEmbedDriver) PlanEmbedInvocation(input EmbedInvocationInput) (*EmbedInvocationPlan, error) {
	if !isLlamaEmbedRecipeID(input.RecipeID) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("unknown llama embedding recipe %q", input.RecipeID))
	}
	binding, err := exactLlamaEmbedInvocationBinding(input.ExactBindings)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidBinding, err)
	}
	portable, reason := parsePortableConfig(input.PortableConfig, false)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("llama embedding portable config: %s", reason.String()))
	}
	outputDimension := 0
	request := input.Request
	isGemma2 := binding.EmbeddingInputProtocol == EmbeddingInputGemma2V1 || input.RecipeID == LlamaEmbeddingGemma2RecipeID
	if isGemma2 {
		if binding.EmbeddingInputProtocol != EmbeddingInputGemma2V1 {
			return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("EmbeddingGemma 2 binding protocol mismatch"))
		}
		outputDimension, err = embeddingGemma2OutputDimension(request)
		if err != nil {
			return nil, err
		}
		request = proto.Clone(request).(*runtimev1.TextEmbedScenarioSpec)
		request.Dimensions = nil
	}
	family, prefix, err := EmbeddingRepresentation(binding.EmbeddingInputProtocol, input.Request.GetPurpose())
	if err != nil {
		return nil, err
	}
	requestBody, inputCount, err := llamaEmbedRequestBody(request, prefix)
	if err != nil {
		return nil, err
	}
	contextWindow, err := (LlamaTextDriver{}).TextContextWindow(input.PortableConfig, input.ModelContextWindowTokens)
	if err != nil {
		return nil, err
	}
	if isGemma2 && contextWindow > 8192 {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("EmbeddingGemma 2 context exceeds 8192"))
	}
	pooling, err := resolveLlamaEmbedPooling(input, binding)
	if err != nil {
		return nil, err
	}
	processArgs := []string{
		"--model", binding.AbsolutePath,
		"--alias", llamaEmbedModelAlias,
		"--ctx-size", strconv.FormatUint(contextWindow, 10),
		"--ubatch-size", strconv.FormatUint(contextWindow, 10),
		"--embedding",
	}
	switch pooling {
	case "last":
		processArgs = append(processArgs, "--pooling", "last", "--parallel", "1", "--cache-ram", "0")
	case "mean":
		// Non-causal embedding cannot split a sequence across microbatches.
		// llama.cpp clamps ubatch to batch; both must cover its admitted context.
		processArgs = append(processArgs, "--batch-size", strconv.FormatUint(contextWindow, 10), "--pooling", "mean", "--parallel", "1")
	case "cls":
		processArgs = append(processArgs, "--batch-size", strconv.FormatUint(contextWindow, 10), "--pooling", "cls")
	default:
		processArgs = append(processArgs, "--batch-size", strconv.FormatUint(contextWindow, 10))
	}
	if portable.cacheTypeK != "" {
		processArgs = append(processArgs, "--cache-type-k", portable.cacheTypeK)
	}
	if portable.cacheTypeV != "" {
		processArgs = append(processArgs, "--cache-type-v", portable.cacheTypeV)
	}
	if portable.flashAttention != nil {
		value := "off"
		if *portable.flashAttention {
			value = "on"
		}
		processArgs = append(processArgs, "--flash-attn", value)
	}
	if portable.gpuLayers != nil {
		processArgs = append(processArgs, "--n-gpu-layers", strconv.Itoa(*portable.gpuLayers))
	}

	hash := sha256.New()
	for _, arg := range processArgs {
		_, _ = hash.Write([]byte(arg))
		_, _ = hash.Write([]byte{0})
	}
	for _, value := range invocationExactBindingIdentity(binding) {
		_, _ = hash.Write([]byte(value))
		_, _ = hash.Write([]byte{0})
	}
	for _, source := range input.ExactDependencySources {
		for _, value := range invocationExactDependencySourceIdentity(source) {
			_, _ = hash.Write([]byte(value))
			_, _ = hash.Write([]byte{0})
		}
	}
	return &EmbedInvocationPlan{
		representationFamily: family,
		outputDimension:      outputDimension,
		processKey:           hex.EncodeToString(hash.Sum(nil)),
		processArgs:          processArgs,
		modelFiles:           cloneInvocationExactBindings([]InvocationExactBinding{binding}),
		dependencySources:    cloneInvocationExactDependencySources(input.ExactDependencySources),
		requestPath:          "/v1/embeddings",
		requestBody:          requestBody,
		expectedCount:        inputCount,
	}, nil
}

func exactLlamaEmbedInvocationBinding(values []InvocationExactBinding) (InvocationExactBinding, error) {
	if len(values) != 1 {
		return InvocationExactBinding{}, fmt.Errorf("llama embedding invocation requires exactly one binding")
	}
	binding := values[0]
	if binding.RequirementID != EmbeddingGGUFRequirementID ||
		binding.ModelAssetID == "" || binding.ModelAssetID != strings.TrimSpace(binding.ModelAssetID) ||
		binding.VerifiedContentID == "" || binding.VerifiedContentID != strings.TrimSpace(binding.VerifiedContentID) ||
		binding.EntrySHA256 == "" || binding.EntrySHA256 != strings.TrimSpace(binding.EntrySHA256) ||
		!canonicalInvocationSHA256(binding.VerifiedContentID, binding.EntrySHA256) ||
		!filepath.IsAbs(binding.AbsolutePath) || filepath.Clean(binding.AbsolutePath) != binding.AbsolutePath {
		return InvocationExactBinding{}, fmt.Errorf("llama embedding invocation binding is not exact")
	}
	return cloneInvocationExactBindings([]InvocationExactBinding{binding})[0], nil
}

func llamaEmbedRequestBody(spec *runtimev1.TextEmbedScenarioSpec, prefix string) ([]byte, int, error) {
	if spec == nil || len(spec.GetInputs()) == 0 {
		return nil, 0, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.embed inputs are required"))
	}
	if spec.Dimensions != nil {
		return nil, 0, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected Local embedding recipe does not admit dimensions"))
	}
	if len(spec.GetInputs()) > LocalEmbedMaxInputsPerRequest {
		return nil, 0, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.embed supports at most %d inputs per request", LocalEmbedMaxInputsPerRequest))
	}
	inputs := make([]string, 0, len(spec.GetInputs()))
	for _, input := range spec.GetInputs() {
		trimmed := strings.TrimSpace(input)
		if trimmed == "" {
			return nil, 0, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.embed inputs must be non-empty"))
		}
		if prefix == "" {
			inputs = append(inputs, trimmed)
		} else {
			inputs = append(inputs, prefix+input)
		}
	}
	payload, err := json.Marshal(map[string]any{
		"input":           inputs,
		"model":           llamaEmbedModelAlias,
		"encoding_format": "float",
	})
	if err != nil {
		return nil, 0, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("encode llama embedding request: %w", err))
	}
	return payload, len(inputs), nil
}
