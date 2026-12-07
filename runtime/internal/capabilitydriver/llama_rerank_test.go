package capabilitydriver

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"google.golang.org/protobuf/types/known/structpb"
)

func buildRerankerGGUFForTest(t *testing.T, arch string, ctxLen, width uint32, pooling *uint32, tensors map[string][]uint64) []byte {
	t.Helper()
	var buf bytes.Buffer
	buf.WriteString("GGUF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(3))
	_ = binary.Write(&buf, binary.LittleEndian, uint64(len(tensors)))
	kvCount := uint64(3)
	if pooling != nil {
		kvCount++
	}
	_ = binary.Write(&buf, binary.LittleEndian, kvCount)
	writeStr := func(s string) {
		_ = binary.Write(&buf, binary.LittleEndian, uint64(len(s)))
		buf.WriteString(s)
	}
	writeKV := func(k string, vt ggufmeta.ValueType, v any) {
		writeStr(k)
		_ = binary.Write(&buf, binary.LittleEndian, uint32(vt))
		if vt == ggufmeta.ValueTypeString {
			writeStr(v.(string))
		} else {
			_ = binary.Write(&buf, binary.LittleEndian, v)
		}
	}
	writeKV("general.architecture", ggufmeta.ValueTypeString, arch)
	writeKV(arch+".context_length", ggufmeta.ValueTypeUint32, ctxLen)
	writeKV(arch+".embedding_length", ggufmeta.ValueTypeUint32, width)
	if pooling != nil {
		writeKV(arch+".pooling_type", ggufmeta.ValueTypeUint32, *pooling)
	}
	var offset uint64
	for name, dims := range tensors {
		writeStr(name)
		_ = binary.Write(&buf, binary.LittleEndian, uint32(len(dims)))
		elems := uint64(1)
		for _, d := range dims {
			_ = binary.Write(&buf, binary.LittleEndian, d)
			elems *= d
		}
		// F32 = 0
		_ = binary.Write(&buf, binary.LittleEndian, uint32(0))
		_ = binary.Write(&buf, binary.LittleEndian, offset)
		offset += elems * 4
	}
	// Align tensor data start to 32 bytes and pad enough bytes for tensor data.
	rem := buf.Len() % 32
	if rem != 0 {
		buf.Write(make([]byte, 32-rem))
	}
	buf.Write(make([]byte, int(offset)))
	return buf.Bytes()
}

func TestRerankPlanBindsProcessToWeightsAndPreservesDocumentOrder(t *testing.T) {
	d := LlamaRerankDriver{}
	binding := InvocationExactBinding{RequirementID: RerankerGGUFSlot, ModelAssetID: "bge", VerifiedContentID: "content-a", EntrySHA256: "digest-a", AbsolutePath: "asset.gguf"}
	req := &runtimev1.TextRerankScenarioSpec{Query: "时间", Documents: []string{"无关", "周三", "周三"}}
	first, err := d.Plan(LlamaRerankRecipeID, nil, []InvocationExactBinding{binding}, nil, req)
	if err != nil {
		t.Fatal(err)
	}
	if !contains(first.ProcessArgs, "--reranking") {
		t.Fatalf("missing --reranking in %v", first.ProcessArgs)
	}
	if first.ExpectedCount != 3 || !bytes.Contains(first.RequestBody, []byte(`["无关","周三","周三"]`)) {
		t.Fatalf("lost candidates: %s", first.RequestBody)
	}
	req.Query = "开门"
	second, err := d.Plan(LlamaRerankRecipeID, nil, []InvocationExactBinding{binding}, nil, req)
	if err != nil || second.ProcessKey != first.ProcessKey || bytes.Equal(second.RequestBody, first.RequestBody) {
		t.Fatal("query changed the resident model or reused previous request")
	}
	binding.VerifiedContentID = "content-b"
	changed, err := d.Plan(LlamaRerankRecipeID, nil, []InvocationExactBinding{binding}, nil, req)
	if err != nil || changed.ProcessKey == first.ProcessKey {
		t.Fatal("model identity did not change the resident process key")
	}
}

func TestRerankSupportsGenericClassifierDynamicContextAndProfile(t *testing.T) {
	d := LlamaRerankDriver{}
	rankPool := uint32(4)
	// Non-BGE-M3 architecture (jina-reranker), width 768, dynamic ctx 4096, direct classifier head.
	data := buildRerankerGGUFForTest(t, "jina-reranker", 4096, 768, &rankPool, map[string][]uint64{
		"classifier.weight": {768, 1},
	})
	probe, err := d.ProbeModelAsset(ModelAssetFormatProbeInput{
		Entry:         true,
		RecipeID:      LlamaGenericRerankRecipeID,
		RequirementID: RerankerGGUFSlot,
		RelativePath:  "jina-reranker.gguf",
	}, bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatalf("generic reranker probe failed: %v", err)
	}
	reqs, reason := d.ProjectRecipe(LlamaGenericRerankRecipeID, nil, nil)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(reqs) != 1 {
		t.Fatalf("ProjectRecipe: %v %v", reqs, reason)
	}
	digest := strings.Repeat("e", 64)
	binding := &ModelAssetExactBinding{
		RequirementId:     RerankerGGUFSlot,
		ModelAssetId:      "jina-rerank",
		VerifiedContentId: "sha256:" + digest,
		EntrySha256:       digest,
	}
	proj, reason := d.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID:    LlamaGenericRerankRecipeID,
		Requirement: reqs[0],
		Binding:     binding,
		Entry:       ModelAssetFileFact{RelativePath: "jina-reranker.gguf", SizeBytes: int64(len(data)), FormatProbe: probe},
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || proj.ModelContextWindowTokens != 4096 || proj.Architecture != "jina-reranker" {
		t.Fatalf("generic reranker binding projection = %+v reason=%v", proj, reason)
	}

	// PlanWithContextWindow derives dynamic --ctx-size from model capacity or portable override.
	portable, _ := structpb.NewStruct(map[string]any{"contextSize": 2048, "gpuLayers": 32})
	plan, err := d.PlanWithContextWindow(
		LlamaGenericRerankRecipeID,
		portable,
		4096,
		[]InvocationExactBinding{{
			RequirementID:     RerankerGGUFSlot,
			ModelAssetID:      binding.ModelAssetId,
			AbsolutePath:      "/models/jina-reranker.gguf",
			VerifiedContentID: binding.VerifiedContentId,
			EntrySHA256:       binding.EntrySha256,
		}},
		nil,
		&runtimev1.TextRerankScenarioSpec{Query: "q", Documents: []string{"a", "b"}},
	)
	if err != nil {
		t.Fatalf("PlanWithContextWindow: %v", err)
	}
	if !contains(plan.ProcessArgs, "--reranking") ||
		!containsAdjacent(plan.ProcessArgs, "--ctx-size", "2048") ||
		!containsAdjacent(plan.ProcessArgs, "--batch-size", "2048") ||
		!containsAdjacent(plan.ProcessArgs, "--n-gpu-layers", "32") {
		t.Fatalf("unexpected reranker args: %v", plan.ProcessArgs)
	}

	// Profile projects UNVERIFIED for generic reranker, accurate ContextWindowTokens, canonical WireDialect.
	profile, state, profReason := d.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: "text.rerank",
		RecipeID:           LlamaGenericRerankRecipeID,
		PortableConfig:     portable,
		Bindings:           []ProfileBindingFacts{ProfileBindingFactsFromProjection(RerankerGGUFSlot, proj)},
	})
	if profReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || state != VerificationStateUnverified {
		t.Fatalf("profile state=%q reason=%v", state, profReason)
	}
	if profile.WireDialect != LlamaRerankWireDialect || profile.ContextWindowTokens == nil || *profile.ContextWindowTokens != 2048 {
		t.Fatalf("unexpected rerank profile = %+v", profile)
	}
}

func TestEmbeddingModelIsNotAReranker(t *testing.T) {
	data := buildStructuralLLMGGUFForTest(t, "bert", "model", 8192, 1024, 0, "", "")
	_, err := (LlamaRerankDriver{}).ProbeModelAsset(ModelAssetFormatProbeInput{Entry: true, RecipeID: LlamaRerankRecipeID, RequirementID: RerankerGGUFSlot, RelativePath: "model.gguf"}, bytes.NewReader(data), int64(len(data)))
	if err == nil {
		t.Fatal("ordinary BERT file was admitted as a scalar relevance classifier")
	}
}
