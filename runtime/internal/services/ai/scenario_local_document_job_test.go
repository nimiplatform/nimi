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
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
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
	if got.GetDocumentOcr().GetImageArtifactId() != "owned-page" {
		t.Fatalf("unexpected Get projection: %v", got)
	}
	replay, err := s.SubmitScenarioJob(ctx, req)
	if err != nil || replay.GetJob().GetJobId() != id {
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
	if got.GetDocumentLayout().GetImageArtifactId() != "layout-page" || len(got.GetDocumentLayout().GetRegions()) != 1 {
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

func TestDocumentLayoutCompletedJobSurvivesRestartReload(t *testing.T) {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	if platform != "windows/amd64" && platform != "darwin/arm64" {
		t.Skipf("document.layout native ORT unsupported on %s", platform)
	}
	const layoutSHA = "fece9af02f618b603ff7921ccec6861d13e7e1f9830e091dfb7e8ad9311e5b21" // pragma: allowlist secret -- public model SHA-256
	root := t.TempDir()
	localStatePath := filepath.Join(root, "local-state.json")
	storePath := scenarioJobStorePathForLocalStatePath(localStatePath)

	pngBytes := l1CarrierPNGBytes(t)
	w, h, err := localexecution.VisionLocateImageSize(pngBytes)
	if err != nil {
		t.Fatal(err)
	}
	archiveSHA := strings.Repeat("1", 64)
	librarySHA := strings.Repeat("2", 64)
	driver := capabilitydriver.LayoutDriver
	spec := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentLayout{
		DocumentLayout: &runtimev1.DocumentLayoutScenarioSpec{ImageArtifactId: "layout-page-reload-1"},
	}}
	specRaw, err := protojson.Marshal(spec)
	if err != nil {
		t.Fatal(err)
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
	layoutResult := &runtimev1.DocumentLayoutResult{
		ImageArtifactId: "layout-page-reload-1",
		Width:           w,
		Height:          h,
		Regions:         regions,
	}
	layoutResultRaw, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(layoutResult)
	if err != nil {
		t.Fatal(err)
	}

	assembly := &localResolvedAssembly{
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
			RequirementRole:   capabilitydriver.LocalCapabilityRequirementRoleMain,
			Presence:          runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
			ModelAssetID:      "layout-model",
			AbsolutePath:      filepath.Join(root, "doclayout.onnx"),
			BundleDir:         root,
			DeclaredFiles:     []string{"doclayout.onnx"},
			VerifiedContentID: "sha256:" + layoutSHA,
			EntrySHA256:       layoutSHA,
		}},
		DependencySources: []localResolvedAssemblyDependencySource{{
			DependencyFamily:       capabilitydriver.BasicPitchONNXRuntimeDependencyFamily,
			DependencyID:           capabilitydriver.BasicPitchONNXRuntimeDependencyID,
			ConsumerScope:          capabilitydriver.DocumentLayoutORTConsumerID,
			SelectedSourceRecordID: "ort-doc-1",
			CanonicalRoot:          filepath.Join(root, "ort"),
			Version:                capabilitydriver.BasicPitchONNXRuntimeSelectedVersion,
			Hashes: map[string]string{
				"archive_sha256": archiveSHA,
				"library_sha256": librarySHA,
			},
		}},
		Request: localResolvedAssemblyRequest{
			Kind:    driver.Contract,
			Payload: specRaw,
		},
		Inputs: []mediacustody.CapturedInput{{
			Role:          mediacustody.RoleSource,
			MediaKind:     mediacustody.MediaKindImage,
			Ordinal:       0,
			SourceKind:    mediacustody.SourceKindArtifact,
			ArtifactID:    "layout-page-reload-1",
			CustodyBodyID: "job-doc-layout-reload-1-in-0",
			MIMEType:      "image/png",
			SHA256:        sha256HexOf(pngBytes),
			SizeBytes:     int64(len(pngBytes)),
		}},
		LoadPlan: localResolvedAssemblyLoadPlan{
			Kind: "document",
			Document: &localResolvedDocumentPlan{
				Width:        w,
				Height:       h,
				LayoutResult: layoutResultRaw,
			},
		},
		ProcessIdentity: localResolvedAssemblyProcessIdentity{
			DriverID:     driver.Identity.DriverID,
			ModelAssetID: "layout-model",
		},
	}
	plannedDoc, err := driver.Plan(driver.Recipe, platform, spec, pngBytes, w, h, resolvedAssemblyExactBindings(assembly), resolvedAssemblyExactDependencySources(assembly))
	if err != nil {
		t.Fatal(err)
	}
	assembly.LoadPlan.Document.ONNXRuntime = plannedDoc.ORT

	assemblyRaw, err := json.Marshal(assembly)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		t.Fatalf("projectResolvedAssemblyEffectiveInputIdentity: %v", err)
	}

	head := &runtimev1.ScenarioRequestHead{AppId: "app.layout", SubjectUserId: "user-001"}
	ctx := withLocalScenarioTestIntent(scenarioJobUserContext(head.AppId, head.SubjectUserId), driver.Contract)
	createdAt := time.Now().UTC().Add(-time.Minute).Truncate(time.Second)
	updatedAt := createdAt.Add(time.Second)

	job := &runtimev1.ScenarioJob{
		JobId:                  "job-doc-layout-reload-1",
		Head:                   cloneScenarioHead(head),
		ScenarioType:           runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT,
		ExecutionMode:          runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Status:                 runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		SubmissionOutcome:      runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
		RouteDecision:          runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
		ModelResolved:          driver.Label,
		ReasonCode:             runtimev1.ReasonCode_ACTION_EXECUTED,
		ProgressPercent:        100,
		TraceId:                "trace-doc-layout-reload-1",
		CreatedAt:              timestamppb.New(createdAt),
		UpdatedAt:              timestamppb.New(updatedAt),
		EffectiveInputIdentity: identity,
	}

	replayReq := &runtimev1.SubmitScenarioJobRequest{
		Head:           head,
		IdempotencyKey: "layout-reload-idem-1",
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
	if err := seedScenarioJobRowsForTest(storePath, snapshotBytes); err != nil {
		t.Fatal(err)
	}

	reloaded, err := newScenarioJobStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatalf("newScenarioJobStoreForLocalStatePath: %v", err)
	}
	if diags := reloaded.IsolationDiagnostics(); len(diags) != 0 {
		t.Fatalf("expected 0 quarantined records, got %+v", diags)
	}
	if reloaded.recoveryIncomplete {
		t.Fatal("expected recoveryIncomplete=false after reloading valid completed layout job")
	}

	svc := newTestService(nil)
	svc.scenarioJobs = reloaded
	got, err := svc.GetScenarioJob(ctx, &runtimev1.GetScenarioJobRequest{JobId: job.JobId})
	if err != nil {
		t.Fatalf("GetScenarioJob: %v", err)
	}
	if got.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("unexpected GetScenarioJob envelope: %+v", got.GetJob())
	}
	layout := got.GetDocumentLayout()
	if layout == nil || layout.GetImageArtifactId() != "layout-page-reload-1" || layout.GetWidth() != w || layout.GetHeight() != h || len(layout.GetRegions()) != 10 {
		t.Fatalf("expected 10-region completed layout result intact, got %+v", layout)
	}
	for i := 0; i < 10; i++ {
		if layout.GetRegions()[i].GetRole() != runtimev1.DocumentRegionRole(i+1) {
			t.Fatalf("region[%d].Role = %v, want %v", i, layout.GetRegions()[i].GetRole(), runtimev1.DocumentRegionRole(i+1))
		}
	}

	loadedJob, ok := reloaded.get(job.JobId)
	if !ok {
		t.Fatalf("reloaded store missing job %q", job.JobId)
	}
	loadedAssembly, ok := reloaded.resolvedAssembly(job.JobId)
	if !ok {
		t.Fatalf("reloaded store missing resolved assembly for %q", job.JobId)
	}
	if err := validateDocumentJobResult(loadedJob, loadedAssembly); err != nil {
		t.Fatalf("validateDocumentJobResult rejected valid completed job: %v", err)
	}
	badAssembly, err := cloneLocalResolvedAssembly(loadedAssembly)
	if err != nil {
		t.Fatal(err)
	}
	badLayout := proto.Clone(layoutResult).(*runtimev1.DocumentLayoutResult)
	badLayout.ImageArtifactId = "wrong-page"
	badAssembly.LoadPlan.Document.LayoutResult, err = (protojson.MarshalOptions{UseProtoNames: true}).Marshal(badLayout)
	if err != nil {
		t.Fatal(err)
	}
	if err := validateDocumentJobResult(loadedJob, badAssembly); err == nil {
		t.Fatal("validateDocumentJobResult accepted mismatched ImageArtifactId on completed job")
	}

	bound, ok := reloaded.getByIdempotency(scope)
	if !ok || bound.GetJobId() != job.JobId {
		t.Fatalf("expected preserved idempotency binding for %q, got ok=%v job=%+v", scope, ok, bound)
	}
	replayed, err := svc.SubmitScenarioJob(ctx, replayReq)
	if err != nil || replayed.GetJob().GetJobId() != job.JobId {
		t.Fatalf("expected idempotent replay of completed job, got resp=%+v err=%v", replayed, err)
	}

	// Legacy v4 assemblies must fail closed (zero legacy read-only upgrade decoders).
	v4Assembly := *assembly
	v4Assembly.Version = 4
	if err := validateLocalResolvedAssembly(&v4Assembly); err == nil {
		t.Fatal("expected v4 localResolvedAssembly to fail closed")
	}
}

func TestDocumentOCRNormalizesBCP47AndSplitsInputVsLoadErrors(t *testing.T) {
	s := newTestService(nil)
	driver := capabilitydriver.OCRDriver
	requirements, _ := driver.ProjectRecipe(driver.Recipe, nil, nil)
	digest := strings.Repeat("b", 64)
	selected := &localexecution.SelectedLocalExecution{
		Configured: true, LoadoutID: "ocr-bcp47", CapabilityContract: driver.Contract, RecipeID: driver.Recipe, RecipeRevision: "1",
		DriverIdentity: driver.Identity.Proto(), Requirements: requirements,
		ExactBindings: []localexecution.ExactBinding{{
			RequirementID: capabilitydriver.DocumentSlot, ModelAssetID: "languages-zh-en",
			AbsolutePath:      filepath.Join(t.TempDir(), "eng.traineddata"),
			DeclaredFiles:     []string{"eng.traineddata", "chi_sim.traineddata"},
			VerifiedContentID: "sha256:" + digest, EntrySHA256: digest,
		}},
		ExactDependencySources: []localexecution.ExactDependencySource{{
			DependencyFamily: "python.package-set", ConsumerScope: capabilitydriver.DocumentConsumerID,
			SelectedSourceRecordID: "ocr-profile", Version: digest, CanonicalRoot: t.TempDir(),
			Hashes: map[string]string{"profile_digest": digest, "driver_bundle_sha256": digest},
		}},
	}
	resolver := &mutableLocalExecutionResolver{projection: selected}
	s.SetLocalExecutionResolver(resolver)
	host := &emptyPageRecognizer{}
	s.SetLocalDocumentExecutionHost(host)

	head := &runtimev1.ScenarioRequestHead{AppId: "app.esearch", SubjectUserId: "user-001"}
	ctx := withLocalScenarioTestIntent(scenarioJobUserContext(head.AppId, head.SubjectUserId), driver.Contract)
	putImageArtifactRecordForTest(t, s, "ocr-page-1", runtimeArtifactOwner(head), "image/png", l1CarrierPNGBytes(t))

	// 1. Standard BCP-47 / ISO-639-1 languages normalize to Tesseract codes for execution.
	submitted, err := s.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head: head, IdempotencyKey: "ocr-bcp47-ok", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "ocr-page-1", Languages: []string{"en", "zh-CN"}},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob BCP-47: %v", err)
	}
	got := waitForScenarioJobStatus(t, s, ctx, submitted.GetJob().GetJobId(), runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if got.GetDocumentOcr().GetImageArtifactId() != "ocr-page-1" {
		t.Fatalf("unexpected OCR result: %v", got)
	}
	if host.lastPlan == nil || !reflect.DeepEqual(host.lastPlan.Languages, []string{"eng", "chi_sim"}) {
		t.Fatalf("executed plan languages = %v, want [eng chi_sim]", host.lastPlan)
	}

	// 2. Requested language absent from OCR model returns InvalidArgument + AI_INPUT_INVALID.
	_, err = s.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head: head, IdempotencyKey: "ocr-missing-lang", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "ocr-page-1", Languages: []string{"fr"}},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); status.Code(err) != codes.InvalidArgument || !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("missing OCR language error = (%v, %v), want (InvalidArgument, AI_INPUT_INVALID)", status.Code(err), reason)
	}

	// 3. Missing document.page.python execution profile retains FailedPrecondition + AI_LOCAL_EXECUTION_LOAD_FAILED.
	noProfile := *selected
	noProfile.ExactDependencySources = nil
	resolver.projection = &noProfile
	_, err = s.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head: head, IdempotencyKey: "ocr-missing-profile", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_DocumentOcr{
			DocumentOcr: &runtimev1.DocumentOcrScenarioSpec{ImageArtifactId: "ocr-page-1", Languages: []string{"en"}},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); status.Code(err) != codes.FailedPrecondition || !ok || reason != runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED {
		t.Fatalf("missing Python profile error = (%v, %v), want (FailedPrecondition, AI_LOCAL_EXECUTION_LOAD_FAILED)", status.Code(err), reason)
	}
}
