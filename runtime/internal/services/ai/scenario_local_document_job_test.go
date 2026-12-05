package ai

import (
	"context"
	"encoding/json"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/protobuf/proto"
)

type emptyPageRecognizer struct {
	lastPlan *capabilitydriver.DocumentPlan
}

func (r *emptyPageRecognizer) ExecuteDocumentPage(_ context.Context, plan *capabilitydriver.DocumentPlan, start func() error) (*runtimev1.DocumentLayoutResult, *runtimev1.DocumentOcrResult, error) {
	r.lastPlan = plan
	if err := start(); err != nil {
		return nil, nil, err
	}
	if plan.Contract == "document.layout" {
		return &runtimev1.DocumentLayoutResult{
			ImageArtifactId: plan.ArtifactID,
			Width:           plan.Width,
			Height:          plan.Height,
			Regions: []*runtimev1.DocumentLayoutRegion{{
				Role:       runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_TITLE,
				Box:        &runtimev1.VisionLocateBox{X1: 0.1, Y1: 0.1, X2: 0.9, Y2: 0.25},
				Confidence: proto.Float64(0.95),
			}},
		}, nil, nil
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
	s.SetLocalDocumentExecutionHost(&emptyPageRecognizer{})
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

func TestDocumentLayoutJobCapturesAndRehydratesORTPlan(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	if platform != "windows/amd64" && platform != "darwin/arm64" {
		t.Skipf("document.layout native ORT unsupported on %s", platform)
	}
	const layoutSHA = "fece9af02f618b603ff7921ccec6861d13e7e1f9830e091dfb7e8ad9311e5b21" // pragma: allowlist secret -- public model SHA-256
	s := newTestService(nil)
	driver := capabilitydriver.LayoutDriver
	requirements, _ := driver.ProjectRecipeForHost(driver.Recipe, nil, nil, platform)
	ortRoot := t.TempDir()
	modelPath := filepath.Join(t.TempDir(), "doclayout.onnx")
	archiveSHA := strings.Repeat("1", 64)
	librarySHA := strings.Repeat("2", 64)
	selected := &localexecution.SelectedLocalExecution{
		Configured: true, LoadoutID: "layout", CapabilityContract: driver.Contract, RecipeID: driver.Recipe, RecipeRevision: "1",
		DriverIdentity: driver.Identity.Proto(), Requirements: requirements,
		ExactBindings: []localexecution.ExactBinding{{
			RequirementID:     capabilitydriver.DocumentSlot,
			ModelAssetID:      "layout-model",
			AbsolutePath:      modelPath,
			BundleDir:         filepath.Dir(modelPath),
			VerifiedContentID: "sha256:" + layoutSHA,
			EntrySHA256:       layoutSHA,
		}},
		ExactDependencySources: []localexecution.ExactDependencySource{{
			DependencyFamily:       capabilitydriver.BasicPitchONNXRuntimeDependencyFamily,
			DependencyID:           capabilitydriver.BasicPitchONNXRuntimeDependencyID,
			ConsumerScope:          capabilitydriver.DocumentLayoutORTConsumerID,
			SelectedSourceRecordID: "ort-doc-1",
			CanonicalRoot:          ortRoot,
			Version:                capabilitydriver.BasicPitchONNXRuntimeSelectedVersion,
			Hashes: map[string]string{
				"archive_sha256": archiveSHA,
				"library_sha256": librarySHA,
			},
		}},
	}
	s.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
	host := &emptyPageRecognizer{}
	s.SetLocalDocumentExecutionHost(host)

	head := &runtimev1.ScenarioRequestHead{AppId: "app.layout", SubjectUserId: "user-001"}
	ctx := withLocalScenarioTestIntent(scenarioJobUserContext(head.AppId, head.SubjectUserId), driver.Contract)
	putImageArtifactRecordForTest(t, s, "layout-page", runtimeArtifactOwner(head), "image/png", l1CarrierPNGBytes(t))
	req := &runtimev1.SubmitScenarioJobRequest{
		Head:           head,
		IdempotencyKey: "layout-page-1",
		ScenarioType:   runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentLayout{
			DocumentLayout: &runtimev1.DocumentLayoutScenarioSpec{ImageArtifactId: "layout-page"},
		}},
	}
	submitted, err := s.SubmitScenarioJob(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	id := submitted.GetJob().GetJobId()
	got := waitForScenarioJobStatus(t, s, ctx, id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if got.GetDocumentLayout().GetImageArtifactId() != "layout-page" || len(got.GetDocumentLayout().GetRegions()) != 1 || got.GetJob().GetDocumentLayout() != nil {
		t.Fatalf("unexpected Get layout projection: %v", got)
	}
	if host.lastPlan == nil || host.lastPlan.ORT == nil || host.lastPlan.ORT.ConsumerID != capabilitydriver.DocumentLayoutORTConsumerID || host.lastPlan.ORT.ModelPath != modelPath || host.lastPlan.ProfileRoot != "" {
		t.Fatalf("unexpected executed layout plan: %+v", host.lastPlan)
	}

	// Verify persisted assembly JSON round-trip and tamper rejection.
	assembly, ok := s.scenarioJobs.resolvedAssembly(id)
	if !ok || assembly.LoadPlan.Document == nil || assembly.LoadPlan.Document.ONNXRuntime == nil {
		t.Fatalf("resolved assembly missing captured document ORT plan: ok=%v", ok)
	}
	raw, err := json.Marshal(assembly)
	if err != nil {
		t.Fatal(err)
	}
	var roundTripped localResolvedAssembly
	if err := json.Unmarshal(raw, &roundTripped); err != nil {
		t.Fatal(err)
	}
	rebuilt, err := documentPlanFromAssembly(&roundTripped)
	if err != nil {
		t.Fatalf("documentPlanFromAssembly round-trip failed: %v", err)
	}
	if !reflect.DeepEqual(rebuilt.ORT, host.lastPlan.ORT) {
		t.Fatalf("rebuilt ORT plan = %+v, want %+v", rebuilt.ORT, host.lastPlan.ORT)
	}

	tamperedHash := roundTripped
	tamperedDoc := *roundTripped.LoadPlan.Document
	tamperedORT := *roundTripped.LoadPlan.Document.ONNXRuntime
	tamperedORT.LibrarySHA256 = strings.Repeat("9", 64)
	tamperedDoc.ONNXRuntime = &tamperedORT
	tamperedHash.LoadPlan.Document = &tamperedDoc
	if _, err := documentPlanFromAssembly(&tamperedHash); err == nil {
		t.Fatal("expected tampered ORT library hash to fail closed on recovery")
	}

	tamperedProfile := roundTripped
	tamperedDoc2 := *roundTripped.LoadPlan.Document
	tamperedDoc2.ProfileDigest = strings.Repeat("a", 64)
	tamperedProfile.LoadPlan.Document = &tamperedDoc2
	if _, err := documentPlanFromAssembly(&tamperedProfile); err == nil {
		t.Fatal("expected injected Python ProfileDigest on layout assembly to fail closed")
	}
}
