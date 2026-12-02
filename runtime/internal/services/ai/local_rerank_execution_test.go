package ai

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/grpc/codes"
)

type rerankTestHost struct {
	localTextHostStub
	plan *capabilitydriver.RerankInvocationPlan
}

func (h *rerankTestHost) ExecuteRerank(_ context.Context, p *capabilitydriver.RerankInvocationPlan) (*runtimev1.TextRerankOutput, error) {
	h.plan = p
	return &runtimev1.TextRerankOutput{Results: []*runtimev1.RankedDocument{{Index: 1, RelevanceScore: 0.99}, {Index: 0, RelevanceScore: 0.01}}}, nil
}
func TestLocalRerankExecutesCapturedLoadout(t *testing.T) {
	s := newTestService(nil)
	digest := strings.Repeat("a", 64)
	selected := &localexecution.SelectedLocalExecution{
		Configured: true, CapabilityContract: "text.rerank", LoadoutID: "local-rerank", DisplayName: "Document reranking", RecipeID: capabilitydriver.LlamaRerankRecipeID, RecipeRevision: "1",
		DriverIdentity: (&capabilitydriver.Identity{ImplementationID: capabilitydriver.LlamaRerankImplementationID, DriverID: capabilitydriver.LlamaDriverID, DriverDialect: capabilitydriver.LlamaRerankDialect}).Proto(),
		Requirements:   []*runtimev1.LocalCapabilityRequirement{{RequirementId: capabilitydriver.RerankerGGUFSlot}},
		ExactBindings:  []localexecution.ExactBinding{{RequirementID: capabilitydriver.RerankerGGUFSlot, ModelAssetID: "test/reranker", AbsolutePath: filepath.Join(t.TempDir(), "rerank.gguf"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}},
	}
	s.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
	host := &rerankTestHost{}
	s.SetLocalTextExecutionHost(host)
	ctx := withLocalScenarioTestIntent(scenarioJobUserContext("app.rerank", "user-001"), "text.rerank")
	_, err := s.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.rerank", SubjectUserId: "user-001"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextRerank{TextRerank: &runtimev1.TextRerankScenarioSpec{
			Query: "a diagram", ImageArtifactIds: []string{"image-1"},
		}}},
	})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	res, err := s.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{Head: &runtimev1.ScenarioRequestHead{AppId: "app.rerank", SubjectUserId: "user-001"}, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextRerank{TextRerank: &runtimev1.TextRerankScenarioSpec{Query: "星期几", Documents: []string{"窗帘", "周三开门"}}}}})
	if err != nil {
		t.Fatal(err)
	}
	if host.plan == nil || host.plan.ExpectedCount != 2 || res.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL || res.GetOutput().GetTextRerank().Results[0].Index != 1 {
		t.Fatalf("unexpected response %v", res)
	}
	s.scenarioJobs.mu.RLock()
	defer s.scenarioJobs.mu.RUnlock()
	if len(s.scenarioJobs.jobs) != 1 {
		t.Fatal("expected one captured reranking job")
	}
	for _, record := range s.scenarioJobs.jobs {
		if record.resolvedAssembly == nil || record.resolvedAssembly.Request.Kind != "text.rerank" || record.job.Status != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatal("local job did not retain its reranking assembly")
		}
	}
}
