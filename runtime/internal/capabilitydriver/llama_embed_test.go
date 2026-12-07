package capabilitydriver

import (
	"bytes"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
)

func TestLlamaEmbedDriverProjectsExactEmbeddingSlotAndPlan(t *testing.T) {
	driver := LlamaEmbedDriver{}
	requirements, reason := driver.Interpret(InterpretInput{RecipeID: LlamaEmbedGGUFRecipeID})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) != 1 {
		t.Fatalf("Interpret = requirements=%+v reason=%v", requirements, reason)
	}
	requirement := requirements[0]
	if requirement.GetRequirementId() != EmbeddingGGUFRequirementID ||
		requirement.GetCompatibilityConstraints().GetFields()["artifact_role"].GetStringValue() != "embedding" {
		t.Fatalf("embedding requirement = %+v", requirement)
	}
	digest := strings.Repeat("a", 64)
	binding := &ModelAssetExactBinding{
		RequirementId:     EmbeddingGGUFRequirementID,
		ModelAssetId:      "embedding/test",
		VerifiedContentId: "sha256:" + digest,
		EntrySha256:       digest,
	}
	asset := ModelAssetDescriptor{
		ModelAssetID:      "embedding/test",
		VerifiedContentID: "sha256:" + digest,
		EntrySHA256:       digest,
		Kind:              runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_EMBEDDING,
		Engine:            "llama",
		ArtifactRoles:     []string{"embedding"},
	}
	if reason := driver.ValidateCombination(requirements, []*ModelAssetExactBinding{binding}, []ModelAssetDescriptor{asset}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("ValidateCombination reason = %v", reason)
	}
	plan, err := driver.PlanEmbedInvocation(EmbedInvocationInput{
		RecipeID:                 LlamaEmbedGGUFRecipeID,
		ModelContextWindowTokens: 8192,
		ExactBindings: []InvocationExactBinding{{
			EmbeddingInputProtocol: EmbeddingInputNativeV1,
			RequirementID:          EmbeddingGGUFRequirementID,
			ModelAssetID:           "embedding/test",
			AbsolutePath:           filepath.Join(t.TempDir(), "embedding.gguf"),
			VerifiedContentID:      "sha256:" + digest,
			EntrySHA256:            digest,
		}},
		Request: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{" first ", "second"}},
	})
	if err != nil {
		t.Fatalf("PlanEmbedInvocation: %v", err)
	}
	if plan.ProcessKey() == "" || plan.RequestPath() != "/v1/embeddings" || plan.ExpectedCount() != 2 {
		t.Fatalf("embedding plan = key=%q path=%q count=%d", plan.ProcessKey(), plan.RequestPath(), plan.ExpectedCount())
	}
	if !contains(plan.ProcessArgs(), "--embedding") {
		t.Fatalf("embedding process args = %v", plan.ProcessArgs())
	}
	if !containsAdjacent(plan.ProcessArgs(), "--batch-size", "8192") || !containsAdjacent(plan.ProcessArgs(), "--ubatch-size", "8192") {
		t.Fatalf("embedding process physical batch does not cover the admitted context window: %v", plan.ProcessArgs())
	}
	var request map[string]any
	if err := json.Unmarshal(plan.RequestBody(), &request); err != nil {
		t.Fatalf("decode request: %v", err)
	}
	inputs, ok := request["input"].([]any)
	if !ok || len(inputs) != 2 || inputs[0] != "first" || inputs[1] != "second" || request["encoding_format"] != "float" {
		t.Fatalf("embedding request = %#v", request)
	}
}

func containsAdjacent(values []string, key string, value string) bool {
	for index := 0; index+1 < len(values); index++ {
		if values[index] == key && values[index+1] == value {
			return true
		}
	}
	return false
}

func TestLocalEmbeddingRejectsDimensionsWithoutDroppingTheOption(t *testing.T) {
	for _, value := range []uint32{0, 1, 768} {
		_, _, err := llamaEmbedRequestBody(&runtimev1.TextEmbedScenarioSpec{Inputs: []string{"hello"}, Dimensions: &value}, "")
		var failure *InvocationError
		if !errors.As(err, &failure) || failure.Kind != InvocationFailureUnsupported {
			t.Fatalf("unsupported Local dimensions %d: %v", value, err)
		}
	}
}

func TestProductionRegistryResolvesOnlyExactLlamaEmbedIdentity(t *testing.T) {
	identity := Identity{
		ImplementationID: LlamaEmbedImplementationID,
		DriverID:         LlamaDriverID,
		DriverDialect:    LlamaEmbedDriverDialect,
	}
	driver, reason := NewProductionRegistry().Resolve(TextEmbedCapabilityContract, identity)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
		t.Fatalf("Resolve(text.embed) = driver=%T reason=%v", driver, reason)
	}
	if _, ok := driver.(EmbedInvocationDriver); !ok {
		t.Fatalf("resolved driver %T is not EmbedInvocationDriver", driver)
	}
	wrong := identity
	wrong.DriverDialect = LlamaDriverDialect
	if _, reason := NewProductionRegistry().Resolve(TextEmbedCapabilityContract, wrong); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
		t.Fatalf("wrong dialect reason = %v", reason)
	}
}

func buildCustomEmbeddingGGUFProbe(t *testing.T, arch string, ctxLen, embedLen, embedLenOut, pooling uint32, hasOut, hasPooling bool) []byte {
	t.Helper()
	var probe bytes.Buffer
	probe.WriteString("GGUF")
	mustWriteLlamaProbeValue(t, &probe, uint32(3))
	mustWriteLlamaProbeValue(t, &probe, uint64(0))
	kvCount := uint64(3)
	if hasOut {
		kvCount++
	}
	if hasPooling {
		kvCount++
	}
	mustWriteLlamaProbeValue(t, &probe, kvCount)
	writeKV := func(key string, valueType ggufmeta.ValueType, value any) {
		writeLlamaProbeString(t, &probe, key)
		mustWriteLlamaProbeValue(t, &probe, uint32(valueType))
		if valueType == ggufmeta.ValueTypeString {
			writeLlamaProbeString(t, &probe, value.(string))
		} else {
			mustWriteLlamaProbeValue(t, &probe, value)
		}
	}
	writeKV("general.architecture", ggufmeta.ValueTypeString, arch)
	writeKV(arch+".context_length", ggufmeta.ValueTypeUint32, ctxLen)
	writeKV(arch+".embedding_length", ggufmeta.ValueTypeUint32, embedLen)
	if hasOut {
		writeKV(arch+".embedding_length_out", ggufmeta.ValueTypeUint32, embedLenOut)
	}
	if hasPooling {
		writeKV(arch+".pooling_type", ggufmeta.ValueTypeUint32, pooling)
	}
	return probe.Bytes()
}

func TestLlamaEmbedGenericKVOutputWidthPoolingAndProfile(t *testing.T) {
	driver := LlamaEmbedDriver{}
	reqs, reason := driver.ProjectRecipe(LlamaEmbedGGUFRecipeID, nil, nil)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 1 {
		t.Fatalf("ProjectRecipe: %v %v", reqs, reason)
	}
	digest := strings.Repeat("d", 64)
	binding := &ModelAssetExactBinding{
		RequirementId:     EmbeddingGGUFRequirementID,
		ModelAssetId:      "custom/jina-embed",
		VerifiedContentId: "sha256:" + digest,
		EntrySha256:       digest,
	}

	// Custom architecture with embedding_length_out (1024) != embedding_length (768) and pooling_type=2 (cls).
	ggufBytes := buildCustomEmbeddingGGUFProbe(t, "jina-bert-v2", 16384, 768, 1024, 2, true, true)
	proj, reason := projectLlamaBindingForTest(driver, ModelAssetBindingInput{
		RecipeID:    LlamaEmbedGGUFRecipeID,
		Requirement: reqs[0],
		Binding:     binding,
		Entry:       ModelAssetFileFact{RelativePath: "jina.gguf", SizeBytes: int64(len(ggufBytes)), FormatProbe: ggufBytes},
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("custom arch projection failed: %v", reason)
	}
	if proj.EmbeddingDimension != 1024 || proj.ModelContextWindowTokens != 16384 || proj.EmbeddingPooling != "cls" || proj.Architecture != "jina-bert-v2" {
		t.Fatalf("unexpected projection = %+v", proj)
	}

	// Plan must derive --pooling cls from GGUF KV without recipe switch.
	plan, err := driver.PlanEmbedInvocation(EmbedInvocationInput{
		RecipeID:                 LlamaEmbedGGUFRecipeID,
		ModelContextWindowTokens: proj.ModelContextWindowTokens,
		ExactBindings: []InvocationExactBinding{{
			EmbeddingInputProtocol: proj.EmbeddingInputProtocol,
			EmbeddingPooling:       proj.EmbeddingPooling,
			Architecture:           proj.Architecture,
			RequirementID:          EmbeddingGGUFRequirementID,
			ModelAssetID:           binding.ModelAssetId,
			AbsolutePath:           filepath.Join(t.TempDir(), "jina.gguf"),
			VerifiedContentID:      binding.VerifiedContentId,
			EntrySHA256:            binding.EntrySha256,
		}},
		Request: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"hello world"}},
	})
	if err != nil {
		t.Fatalf("PlanEmbedInvocation: %v", err)
	}
	if !containsAdjacent(plan.ProcessArgs(), "--pooling", "cls") || !containsAdjacent(plan.ProcessArgs(), "--batch-size", "16384") {
		t.Fatalf("unexpected process args: %v", plan.ProcessArgs())
	}

	// Profile projects UNVERIFIED for unknown arch, accurate OutputDimension & ContextWindowTokens.
	profile, state, profReason := driver.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: TextEmbedCapabilityContract,
		RecipeID:           LlamaEmbedGGUFRecipeID,
		Bindings:           []ProfileBindingFacts{ProfileBindingFactsFromProjection(EmbeddingGGUFRequirementID, proj)},
	})
	if profReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || state != VerificationStateUnverified {
		t.Fatalf("profile state=%q reason=%v", state, profReason)
	}
	if profile.WireDialect != LlamaEmbedWireDialect || profile.Embed == nil || profile.Embed.OutputDimension == nil || *profile.Embed.OutputDimension != 1024 ||
		profile.ContextWindowTokens == nil || *profile.ContextWindowTokens != 16384 {
		t.Fatalf("unexpected profile = %+v", profile)
	}

	// Rank pooling (4) must be rejected for embedding models.
	rankGGUF := buildCustomEmbeddingGGUFProbe(t, "bert", 8192, 1024, 0, 4, false, true)
	if _, reason := projectLlamaBindingForTest(driver, ModelAssetBindingInput{
		RecipeID:    LlamaEmbedGGUFRecipeID,
		Requirement: reqs[0],
		Binding:     binding,
		Entry:       ModelAssetFileFact{RelativePath: "rank.gguf", SizeBytes: int64(len(rankGGUF)), FormatProbe: rankGGUF},
	}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
		t.Fatalf("rank pooling_type=4 was admitted as embedding: %v", reason)
	}
}
