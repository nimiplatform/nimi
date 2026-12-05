package ai

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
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

func TestDocumentLayoutLegacyCompletedJobSurvivesUpgradeReload(t *testing.T) {
	const layoutSHA = "fece9af02f618b603ff7921ccec6861d13e7e1f9830e091dfb7e8ad9311e5b21" // pragma: allowlist secret -- public model SHA-256
	root := t.TempDir()
	localStatePath := filepath.Join(root, "local-state.json")
	storePath := scenarioJobStorePathForLocalStatePath(localStatePath)

	pngBytes := l1CarrierPNGBytes(t)
	w, h, err := localexecution.VisionLocateImageSize(pngBytes)
	if err != nil {
		t.Fatal(err)
	}
	profileDigest := strings.Repeat("a", 64)
	driverDigest := strings.Repeat("b", 64)
	driver := capabilitydriver.LayoutDriver
	spec := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentLayout{
		DocumentLayout: &runtimev1.DocumentLayoutScenarioSpec{ImageArtifactId: "legacy-page-1"},
	}}
	specRaw, err := protojson.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}

	legacyAssembly := &localResolvedAssembly{
		Version:            localResolvedAssemblyVersion,
		LoadoutID:          "layout",
		CapabilityContract: driver.Contract,
		RecipeID:           driver.Recipe,
		RecipeRevision:     "1",
		DriverIdentity: localResolvedAssemblyDriverIdentity{
			ImplementationID: driver.Identity.ImplementationID,
			DriverID:         driver.Identity.DriverID,
			DriverDialect:    driver.Identity.DriverDialect,
		},
		ModelAxes: []localResolvedAssemblyModelAxis{{
			RequirementID:     capabilitydriver.DocumentSlot,
			RequirementRole:   runtimev1.LocalCapabilityRequirementRole_LOCAL_CAPABILITY_REQUIREMENT_ROLE_MAIN,
			Presence:          runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
			ModelAssetID:      "layout-model",
			AbsolutePath:      filepath.Join(root, "doclayout.onnx"),
			BundleDir:         root,
			DeclaredFiles:     []string{"doclayout.onnx"},
			VerifiedContentID: "sha256:" + layoutSHA,
			EntrySHA256:       layoutSHA,
		}},
		DependencySources: []localResolvedAssemblyDependencySource{{
			DependencyFamily:       "python.package-set",
			DependencyID:           "python-profile." + profileDigest,
			ConsumerScope:          capabilitydriver.DocumentConsumerID,
			SelectedSourceRecordID: "legacy-layout-profile",
			CanonicalRoot:          filepath.Join(root, "py-profile"),
			Version:                profileDigest,
			Hashes: map[string]string{
				"profile_digest":       profileDigest,
				"driver_bundle_sha256": driverDigest,
			},
		}},
		Request: localResolvedAssemblyRequest{
			Kind:        driver.Contract,
			Payload:     specRaw,
			BinaryInput: pngBytes,
		},
		LoadPlan: localResolvedAssemblyLoadPlan{
			Kind: "document",
			Document: &localResolvedDocumentPlan{
				Width:         w,
				Height:        h,
				ProfileDigest: profileDigest,
				DriverDigest:  driverDigest,
				ONNXRuntime:   nil,
			},
		},
		ProcessIdentity: localResolvedAssemblyProcessIdentity{
			DriverID:     driver.Identity.DriverID,
			ModelAssetID: "layout-model",
		},
	}

	identity, err := projectResolvedAssemblyEffectiveInputIdentity(legacyAssembly)
	if err != nil {
		t.Fatalf("projectResolvedAssemblyEffectiveInputIdentity(legacyAssembly): %v", err)
	}

	regions := make([]*runtimev1.DocumentLayoutRegion, 0, 10)
	for i := 0; i < 10; i++ {
		y1 := float64(i) * 0.09
		regions = append(regions, &runtimev1.DocumentLayoutRegion{
			Role:       runtimev1.DocumentRegionRole(i + 1),
			Box:        &runtimev1.VisionLocateBox{X1: 0.05, Y1: y1, X2: 0.95, Y2: y1 + 0.08},
			Confidence: proto.Float64(0.95 - 0.02*float64(i)),
		})
	}

	head := &runtimev1.ScenarioRequestHead{AppId: "app.layout", SubjectUserId: "user-001"}
	ctx := withLocalScenarioTestIntent(scenarioJobUserContext(head.AppId, head.SubjectUserId), driver.Contract)
	createdAt := time.Now().UTC().Add(-time.Minute).Truncate(time.Second)
	updatedAt := createdAt.Add(time.Second)

	job := &runtimev1.ScenarioJob{
		JobId:                  "job-legacy-doc-layout-1",
		Head:                   cloneScenarioHead(head),
		ScenarioType:           runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT,
		ExecutionMode:          runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Status:                 runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		SubmissionOutcome:      runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
		RouteDecision:          runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
		ModelResolved:          driver.Label,
		ReasonCode:             runtimev1.ReasonCode_ACTION_EXECUTED,
		ProgressPercent:        100,
		TraceId:                "trace-legacy-doc-layout-1",
		CreatedAt:              timestamppb.New(createdAt),
		UpdatedAt:              timestamppb.New(updatedAt),
		EffectiveInputIdentity: identity,
		DocumentLayout: &runtimev1.DocumentLayoutResult{
			ImageArtifactId: "legacy-page-1",
			Width:           w,
			Height:          h,
			Regions:         regions,
		},
	}

	replayReq := &runtimev1.SubmitScenarioJobRequest{
		Head:           head,
		IdempotencyKey: "legacy-layout-idem-1",
		ScenarioType:   runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT,
		ExecutionMode:  runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec:           spec,
	}
	scope, err := buildScenarioJobIdempotencyScope(ctx, replayReq)
	if err != nil {
		t.Fatal(err)
	}

	jobRaw, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(job)
	if err != nil {
		t.Fatal(err)
	}
	assemblyRaw, err := json.Marshal(legacyAssembly)
	if err != nil {
		t.Fatal(err)
	}
	snapshot := scenarioJobDiskSnapshot{
		Version: scenarioJobDiskStoreVersion,
		Records: []scenarioJobDiskRecord{{
			Job:              jobRaw,
			ResolvedAssembly: assemblyRaw,
			CreatedAt:        createdAt,
			UpdatedAt:        updatedAt,
			TerminalAt:       updatedAt,
		}},
		Idempotency: []scenarioJobDiskIdempotencyEntry{{
			ScopeKey: scope,
			JobID:    job.JobId,
			BoundAt:  createdAt,
		}},
	}
	snapshotBytes, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(storePath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(storePath, append(snapshotBytes, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}

	reloaded, err := newScenarioJobStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatalf("newScenarioJobStoreForLocalStatePath: %v", err)
	}
	// (a) 0 quarantined records.
	if diags := reloaded.IsolationDiagnostics(); len(diags) != 0 {
		t.Fatalf("expected 0 quarantined records, got %+v", diags)
	}
	if reloaded.recoveryIncomplete {
		t.Fatal("expected recoveryIncomplete=false after reloading valid legacy completed layout job")
	}

	// (b) GetScenarioJob returns the completed 10-region layout result intact.
	svc := newTestService(nil)
	svc.scenarioJobs = reloaded
	got, err := svc.GetScenarioJob(ctx, &runtimev1.GetScenarioJobRequest{JobId: job.JobId})
	if err != nil {
		t.Fatalf("GetScenarioJob: %v", err)
	}
	if got.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || got.GetJob().GetDocumentLayout() != nil {
		t.Fatalf("unexpected GetScenarioJob envelope: %+v", got.GetJob())
	}
	layout := got.GetDocumentLayout()
	if layout == nil || layout.GetImageArtifactId() != "legacy-page-1" || layout.GetWidth() != w || layout.GetHeight() != h || len(layout.GetRegions()) != 10 {
		t.Fatalf("expected 10-region completed layout result intact, got %+v", layout)
	}
	for i := 0; i < 10; i++ {
		if layout.GetRegions()[i].GetRole() != runtimev1.DocumentRegionRole(i+1) {
			t.Fatalf("region[%d].Role = %v, want %v", i, layout.GetRegions()[i].GetRole(), runtimev1.DocumentRegionRole(i+1))
		}
	}

	// Verify validateDocumentJobResult validates the completed legacy job intact and still rejects mismatched results.
	loadedJob, ok := reloaded.get(job.JobId)
	if !ok {
		t.Fatalf("reloaded store missing job %q", job.JobId)
	}
	loadedAssembly, ok := reloaded.resolvedAssembly(job.JobId)
	if !ok {
		t.Fatalf("reloaded store missing resolved assembly for %q", job.JobId)
	}
	if err := validateDocumentJobResult(loadedJob, loadedAssembly); err != nil {
		t.Fatalf("validateDocumentJobResult rejected valid legacy completed job: %v", err)
	}
	badJob := cloneScenarioJob(loadedJob)
	badJob.DocumentLayout.ImageArtifactId = "wrong-page"
	if err := validateDocumentJobResult(badJob, loadedAssembly); err == nil {
		t.Fatal("validateDocumentJobResult accepted mismatched ImageArtifactId on legacy completed job")
	}

	// (c) Idempotency binding is preserved.
	bound, ok := reloaded.getByIdempotency(scope)
	if !ok || bound.GetJobId() != job.JobId {
		t.Fatalf("expected preserved idempotency binding for %q, got ok=%v job=%+v", scope, ok, bound)
	}
	replayed, err := svc.SubmitScenarioJob(ctx, replayReq)
	if err != nil || replayed.GetJob().GetJobId() != job.JobId || replayed.GetJob().GetDocumentLayout() != nil {
		t.Fatalf("expected idempotent replay of legacy completed job, got resp=%+v err=%v", replayed, err)
	}

	// (d) Attempting documentPlanFromAssembly on the legacy assembly still fails closed (no legacy Python execution path).
	if loadedAssembly.LoadPlan.Document == nil || loadedAssembly.LoadPlan.Document.ONNXRuntime != nil {
		t.Fatalf("expected legacy assembly without ONNXRuntime, got %+v", loadedAssembly.LoadPlan.Document)
	}
	if _, err := documentPlanFromAssembly(loadedAssembly); err == nil {
		t.Fatal("expected documentPlanFromAssembly to fail closed on legacy Python layout assembly")
	}
}
