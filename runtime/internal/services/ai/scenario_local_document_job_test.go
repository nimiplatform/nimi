package ai

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

type emptyPageRecognizer struct{}

func (emptyPageRecognizer) ExecuteDocumentPage(_ context.Context, plan *capabilitydriver.DocumentPlan, start func() error) (*runtimev1.DocumentLayoutResult, *runtimev1.DocumentOcrResult, error) {
	if err := start(); err != nil {
		return nil, nil, err
	}
	return nil, &runtimev1.DocumentOcrResult{ImageArtifactId: plan.ArtifactID, Width: plan.Width, Height: plan.Height}, nil
}

func TestDocumentPageResultOnlyReturnedByGet(t *testing.T) {
	s := newTestService(nil)
	driver := capabilitydriver.OCRDriver
	requirements, _ := driver.ProjectRecipe(driver.Recipe, nil, nil)
	digest := strings.Repeat("a", 64)
	selected := &localexecution.SelectedLocalExecution{
		Configured: true, LoadoutID: "ocr", CapabilityContract: driver.Contract, RecipeID: driver.Recipe, RecipeRevision: "1",
		DriverIdentity: driver.Identity.Proto(), Requirements: requirements,
		ExactBindings: []localexecution.ExactBinding{{RequirementID: capabilitydriver.DocumentSlot, ModelAssetID: "languages",
			AbsolutePath: filepath.Join(t.TempDir(), "eng.traineddata"), VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}},
		ExactDependencySources: []localexecution.ExactDependencySource{{DependencyFamily: "python.package-set",
			ConsumerScope: capabilitydriver.DocumentConsumerID, SelectedSourceRecordID: "ocr-profile", Version: digest,
			CanonicalRoot: t.TempDir(), Hashes: map[string]string{"profile_digest": digest, "driver_bundle_sha256": digest}}},
	}
	s.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
	s.SetLocalDocumentExecutionHost(emptyPageRecognizer{})
	head := &runtimev1.ScenarioRequestHead{AppId: "app.ocr", SubjectUserId: "user-001"}
	ctx := withLocalScenarioTestIntent(scenarioJobUserContext(head.AppId, head.SubjectUserId), driver.Contract)
	putImageArtifactRecordForTest(t, s, "owned-page", runtimeArtifactOwner(head), "image/png", l1CarrierPNGBytes(t))
	req := &runtimev1.SubmitScenarioJobRequest{Head: head, IdempotencyKey: "page-1", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "owned-page", Languages: []string{"eng"}},
		}},
	}
	submitted, err := s.SubmitScenarioJob(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	id := submitted.GetJob().GetJobId()
	got := waitForScenarioJobStatus(t, s, ctx, id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if got.GetDocumentOcr().GetImageArtifactId() != "owned-page" || got.GetJob().GetDocumentOcr() != nil {
		t.Fatalf("unexpected Get projection: %v", got)
	}
	replay, err := s.SubmitScenarioJob(ctx, req)
	if err != nil || replay.GetJob().GetJobId() != id || replay.GetJob().GetDocumentOcr() != nil {
		t.Fatalf("unexpected replay: %v, %v", replay, err)
	}
}
