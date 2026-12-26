package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
)

func TestHeadReconstructRequiresOneSourceArtifact(t *testing.T) {
	src := mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "a")
	for _, inputs := range [][]*runtimev1.MediaInputItem{nil, {nil}, {src, src},
		{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_VIDEO, "a")},
		{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "a")},
		{{Role: src.Role, MediaKind: src.MediaKind}},
		{{Role: src.Role, MediaKind: src.MediaKind, Ref: src.Ref, Attributes: &runtimev1.MediaInputAttributes{}}},
		{{Role: src.Role, MediaKind: src.MediaKind, Ref: &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://example.org/input.jpg"}}}},
	} {
		if err := validateHeadReconstructSpec(&runtimev1.HeadReconstructScenarioSpec{Inputs: inputs}); err == nil {
			t.Fatalf("accepted %v", inputs)
		}
	}
	if validateScenarioExecutionMode(runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC) == nil {
		t.Fatal("accepted synchronous reconstruction")
	}
}

// Exercise the protected job and artifact boundary without starting the inference backend.
type faceJobTestHost struct {
	localexecution.VisionExecutionHost
	input  []byte
	result []byte
	fail   bool
}

func (h *faceJobTestHost) ExecuteGNMHead(ctx context.Context, p *capabilitydriver.GNMHeadPlan, start func() error) ([]byte, error) {
	if err := start(); err != nil {
		return nil, err
	}
	if !bytes.Equal(h.input, p.Source) || p.HeadPath == "" || p.OpenXRHeadPath == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if h.fail {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_FACE_TARGET_MISSING)
	}
	return h.result, nil
}

func (h *faceJobTestHost) ExecuteGNMTrack(ctx context.Context, p *capabilitydriver.GNMTrackPlan, start func() error) (localexecution.GNMTrackResult, error) {
	if err := start(); err != nil {
		return localexecution.GNMTrackResult{}, err
	}
	if !bytes.Equal(h.input, p.Source) || p.MapperPath == "" || p.GMRPath == "" {
		return localexecution.GNMTrackResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if h.fail {
		return localexecution.GNMTrackResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_FACE_TARGET_MISSING)
	}
	return localexecution.GNMTrackResult{JSON: h.result, FrameCount: 20, TrackedCount: 19, DurationMs: 1200}, nil
}

func TestProtectedFaceJobCommitsOnePrimaryOrExactFailure(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("Windows x64 recipes")
	}
	t.Run("head", func(t *testing.T) { testFaceJob(t, false) })
	t.Run("motion", func(t *testing.T) { testFaceJob(t, true) })
}

func testFaceJob(t *testing.T, tracking bool) {
	contract, recipe, consumer := capabilitydriver.GNMHeadContract, capabilitydriver.GNMHeadRecipeID, capabilitydriver.GNMHeadConsumerID
	ident := (capabilitydriver.GNMHeadDriver{}).Identity()
	var driver capabilitydriver.RecipeDriver = capabilitydriver.GNMHeadDriver{}
	mime, want := "image/png", "model/gltf-binary"
	input := l1CarrierPNGBytes(t)
	kind := runtimev1.MediaKind_MEDIA_KIND_IMAGE
	if tracking {
		contract, recipe, consumer = capabilitydriver.GNMTrackContract, capabilitydriver.GNMTrackRecipeID, capabilitydriver.GNMTrackConsumerID
		ident = (capabilitydriver.GNMTrackDriver{}).Identity()
		driver = capabilitydriver.GNMTrackDriver{}
		mime, want = "video/mp4", "application/json"
		input, kind = append(textVideoTestMP4(), "\x00\x00\x00\x09moovx\x00\x00\x00\x09mdatx"...), runtimev1.MediaKind_MEDIA_KIND_VIDEO
	}
	reqs, reason := driver.ProjectRecipe(recipe, nil, nil)
	if reason != 0 {
		t.Fatal(reason)
	}
	root := t.TempDir()
	sel := &localexecution.SelectedLocalExecution{LoadoutID: "portrait", DisplayName: "Face", CapabilityContract: contract, RecipeID: recipe, RecipeRevision: "1", DriverIdentity: ident.Proto(), Requirements: reqs, Configured: true}
	digest := sha256HexOf([]byte("model"))
	for _, r := range reqs {
		key := r.GetRequirementId()
		files := []string{"head.npz"}
		if key == "glr" || key == "gmr" || key == "mapper" {
			files = []string{"model.tflite", "metadata.json"}
		}
		dir := filepath.Join(root, key)
		sel.ExactBindings = append(sel.ExactBindings, localexecution.ExactBinding{RequirementID: key, RequirementRole: r.Role, AbsolutePath: filepath.Join(dir, files[0]), BundleDir: dir, DeclaredFiles: files, ModelAssetID: key, VerifiedContentID: "sha256:" + digest, EntrySHA256: digest})
	}
	sel.ExactDependencySources = []localexecution.ExactDependencySource{{DependencyFamily: "python.package-set", DependencyID: "gnm", ConsumerScope: consumer, SelectedSourceRecordID: "source", CanonicalRoot: root, Version: digest, Hashes: map[string]string{"profile_digest": digest, "driver_bundle_sha256": digest}}}
	for _, fail := range []bool{false, true} {
		svc := newTestService(nil)
		if err := overwriteAIConfigStoreForTest(t.Context(), svc.aiConfigStore, "account-1", appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent(contract))); err != nil {
			t.Fatal(err)
		}
		host := &faceJobTestHost{input: input, result: []byte("owned result"), fail: fail}
		svc.SetLocalVisionExecutionHost(host)
		svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: sel})
		uploaded, err := streamTestMedia(svc, localAppMediaUploadContext(), mime, host.input)
		if err != nil {
			t.Fatal(err)
		}
		source := mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, kind, uploaded.GetArtifactId())
		request := &runtimev1.SubmitLocalAppScenarioJobRequest{ClientSubmissionId: "portrait"}
		if tracking {
			request.Spec = &runtimev1.SubmitLocalAppScenarioJobRequest_VisionFaceTrack{VisionFaceTrack: &runtimev1.FaceTrackScenarioSpec{Inputs: []*runtimev1.MediaInputItem{source}}}
		} else {
			request.Spec = &runtimev1.SubmitLocalAppScenarioJobRequest_VisionHeadReconstruct{VisionHeadReconstruct: &runtimev1.HeadReconstructScenarioSpec{Inputs: []*runtimev1.MediaInputItem{source}}}
		}
		submitCtx := localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
		submitted, err := svc.SubmitLocalAppScenarioJob(submitCtx, request)
		if err != nil {
			t.Fatal(err)
		}
		terminal := waitForScenarioJobTerminalForLocalTextTest(t, svc, submitted.Job.JobId)
		getCtx := localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
		response, err := svc.GetLocalAppScenarioJob(getCtx, &runtimev1.GetLocalAppScenarioJobRequest{ClientSubmissionId: "portrait"})
		if err != nil {
			t.Fatal(err)
		}
		job := response.GetJob()
		if fail {
			if job.GetReasonCode() != runtimev1.ReasonCode_AI_FACE_TARGET_MISSING || len(job.Artifacts) != 0 {
				t.Fatalf("missing face lost: %v", job)
			}
			continue
		}
		if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(job.Artifacts) != 1 {
			t.Fatalf("job %v projected as %v", terminal, job)
		}
		artifact := job.Artifacts[0]
		if artifact.MimeType != want || artifact.ArtifactRole != runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY || artifact.Sha256 != sha256HexOf(host.result) {
			t.Fatalf("unexpected artifact %v", artifact)
		}
		if tracking && (job.GetFaceTrackSummary().GetFrameCount() != 20 || job.GetFaceTrackSummary().GetTrackedCount() != 19 || job.GetFaceTrackSummary().GetDurationMs() != 1200 || artifact.FrameCount != 0) {
			t.Fatalf("wrong motion summary: %v", job)
		}
		body, err := svc.ReadLocalAppArtifact(localAppArtifactReadContext(), &runtimev1.ReadLocalAppArtifactRequest{ArtifactId: artifact.ArtifactId})
		if err != nil || !bytes.Equal(body.GetBytes(), host.result) {
			t.Fatalf("read committed result: %v", err)
		}
		if tracking {
			checkMotionRecovery(t, svc.scenarioJobs, job.JobId)
		}
	}
}

// Ordinary and protected readers must agree on which terminal results survive a restart.
func checkMotionRecovery(t *testing.T, store *scenarioJobStore, id string) {
	t.Helper()
	store.mu.RLock()
	row, err := scenarioJobDiskRecordFor(id, store.jobs[id], true)
	store.mu.RUnlock()
	if err != nil {
		t.Fatal(err)
	}
	original := row.Job
	for _, mutate := range []func(*runtimev1.ScenarioJob){
		nil,
		func(job *runtimev1.ScenarioJob) { job.FaceTrackSummary = nil },
		func(job *runtimev1.ScenarioJob) { job.FaceTrackSummary.DurationMs = maxLocalAppSafeInteger + 1 },
		func(job *runtimev1.ScenarioJob) { job.Artifacts[0].Sha256 = "A" + job.Artifacts[0].Sha256[1:] },
	} {
		intact := mutate == nil
		if !intact {
			var job runtimev1.ScenarioJob
			if err := protojson.Unmarshal(original, &job); err != nil {
				t.Fatal(err)
			}
			mutate(&job)
			row.Job, err = (protojson.MarshalOptions{UseProtoNames: true}).Marshal(&job)
			if err != nil {
				t.Fatal(err)
			}
		}
		state := filepath.Join(t.TempDir(), "state.json")
		db := scenarioJobStorePathForLocalStatePath(state)
		if err := os.MkdirAll(filepath.Dir(db), 0700); err != nil {
			t.Fatal(err)
		}
		data, err := json.Marshal(scenarioJobDiskSnapshot{Version: scenarioJobDiskStoreVersion, Records: []scenarioJobDiskRecord{row}})
		if err != nil {
			t.Fatal(err)
		}
		if err := seedScenarioJobRowsForTest(db, data); err != nil {
			t.Fatal(err)
		}
		reopened, err := newScenarioJobStoreForLocalStatePath(state)
		if err != nil {
			t.Fatal(err)
		}
		job, found := reopened.get(id)
		if found != intact || (found && job.GetFaceTrackSummary().GetTrackedCount() != 19) || (!found && len(reopened.IsolationDiagnostics()) == 0) {
			t.Fatalf("motion recovery: intact=%t found=%t diagnostics=%v", intact, found, reopened.IsolationDiagnostics())
		}
	}
}
