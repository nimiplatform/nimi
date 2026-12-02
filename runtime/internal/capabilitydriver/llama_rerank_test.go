package capabilitydriver

import (
	"bytes"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestRerankPlanBindsProcessToWeightsAndPreservesDocumentOrder(t *testing.T) {
	d := LlamaRerankDriver{}
	binding := InvocationExactBinding{RequirementID: RerankerGGUFSlot, ModelAssetID: "bge", VerifiedContentID: "content-a", EntrySHA256: "digest-a", AbsolutePath: "asset.gguf"}
	req := &runtimev1.TextRerankScenarioSpec{Query: "时间", Documents: []string{"无关", "周三", "周三"}}
	first, err := d.Plan(LlamaRerankRecipeID, nil, []InvocationExactBinding{binding}, nil, req)
	if err != nil {
		t.Fatal(err)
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

func TestEmbeddingModelIsNotAReranker(t *testing.T) {
	data := buildStructuralLLMGGUFForTest(t, "bert", "model", 8192, 1024, 0, "", "")
	_, err := (LlamaRerankDriver{}).ProbeModelAsset(ModelAssetFormatProbeInput{Entry: true, RecipeID: LlamaRerankRecipeID, RequirementID: RerankerGGUFSlot, RelativePath: "model.gguf"}, bytes.NewReader(data), int64(len(data)))
	if err == nil {
		t.Fatal("ordinary BERT file was admitted as a scalar relevance classifier")
	}
}
