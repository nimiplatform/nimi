package localservice

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/services/ai"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/metadata"
)

func TestGNMRecipesAndEnvironments(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	probe := localRuntimeProbeRAM
	localRuntimeProbeRAM = func() (int64, int64) { return 16 << 30, 12 << 30 }
	t.Cleanup(func() { localRuntimeProbeRAM = probe })
	svc := newLocalEnvironmentTestService(t)
	t.Cleanup(svc.Close)
	setNvidiaGPUProbeForTest(t, true)
	for _, task := range []struct{ contract, recipe string }{
		{capabilitydriver.GNMHeadContract, capabilitydriver.GNMHeadRecipeID},
		{capabilitydriver.GNMTrackContract, capabilitydriver.GNMTrackRecipeID},
	} {
		response, err := svc.ListLoadoutRecipes(t.Context(), &runtimev1.ListLoadoutRecipesRequest{CapabilityContract: task.contract})
		if err != nil || len(response.GetRecipes()) != 1 {
			t.Fatalf("recipe for %s: %v %v", task.contract, response, err)
		}
		recipe := response.Recipes[0]
		if len(recipe.Slots) != 4 || recipe.GetRecipeId() != task.recipe {
			t.Fatalf("missing four-slot recipe: %s", task.recipe)
		}
		for _, slot := range recipe.Slots {
			if len(slot.GetRecommendedVariantIds()) != 1 || len(slot.GetRecommendedContentIds()) != 1 {
				t.Errorf("%s needs one install suggestion for %s, got %v", task.contract, slot.SlotId, slot.GetRecommendedVariantIds())
			}
		}
	}
	host := localEnvironmentHostProfileFromDeviceProfile(localEnvironmentNvidiaProfile())
	pack, consumer, ok := localEnvironmentTargetForDriver(capabilitydriver.GNMHeadDriver{}, host)
	if !ok || pack != "local-gnm-head" || consumer != engine.GNMHeadConsumerID || localPythonAcceleratorPlane(consumer, host) != "cpu" {
		t.Fatalf("unexpected environment %s %s %v", pack, consumer, ok)
	}
	pack, consumer, ok = localEnvironmentTargetForDriver(capabilitydriver.GNMTrackDriver{}, host)
	if !ok || pack != "local-vision" || consumer != engine.GNMTrackConsumerID || localPythonAcceleratorPlane(consumer, host) != "cuda" {
		t.Fatalf("unexpected motion environment %s %s %v", pack, consumer, ok)
	}
	host.GPUAvailable = false
	if _, _, ok = localEnvironmentTargetForDriver(capabilitydriver.GNMTrackDriver{}, host); ok {
		t.Fatal("offered tracking with no NVIDIA GPU")
	}
	setUnsupportedGPUProbeForTest(t)
	for _, contract := range []string{capabilitydriver.GNMTrackContract, capabilitydriver.GNMHeadContract} {
		response, err := svc.ListLoadoutRecipes(t.Context(), &runtimev1.ListLoadoutRecipesRequest{CapabilityContract: contract})
		if err != nil || len(response.GetRecipes()) != 1 {
			t.Fatalf("recipe without NVIDIA GPU for %s: %v %v", contract, response, err)
		}
		blocked := response.Recipes[0].Applicability == runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED
		if blocked != (contract == capabilitydriver.GNMTrackContract) {
			t.Fatalf("wrong CPU-only availability for %s: %v", contract, response.Recipes[0].Applicability)
		}
	}
	if entry := safeModelAssetEntry([]*runtimev1.ModelAssetFile{{RelativePath: "metadata.json"}, {RelativePath: "model.tflite"}}); entry != "model.tflite" {
		t.Fatalf("metadata replaced checkpoint: %s", entry)
	}
}

func TestGNMHeadPrepareRealAssets(t *testing.T) {
	exerciseGNMJob(t, false, os.Getenv("NIMI_GNM_LIVE_JOB_JPEG"))
}

func TestGNMTrackingPrepareRealAssets(t *testing.T) {
	exerciseGNMJob(t, true, os.Getenv("NIMI_GNM_LIVE_JOB_MP4"))
}

// A real invocation is opt-in. The caller runs in process against its own
// temporary data root. This does not establish a protected Home session.
func exerciseGNMJob(t *testing.T, tracking bool, mediaPath string) {
	t.Helper()
	root := os.Getenv("NIMI_GNM_TEST_MODELS")
	if root == "" || runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("requires Google GNM v4 weights on Windows x64")
	}
	svc := newLocalEnvironmentTestService(t)
	t.Cleanup(svc.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Minute)
	defer cancel()
	dataRoot := svc.runtimeDataRoot
	manager, err := engine.NewManager(slog.Default(), engine.ManagedRoots{Environments: filepath.Join(dataRoot, "environments"), Dependencies: filepath.Join(dataRoot, "dependencies")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	manager.SetRuntimeWorkRoot(filepath.Join(dataRoot, "work"))
	svc.SetEngineManager(engine.NewServiceAdapter(manager))
	defer func() {
		if err := manager.StopAll(context.Background()); err != nil {
			t.Error(err)
		}
	}()
	req := &runtimev1.PrepareLoadoutRequest{CapabilityContract: capabilitydriver.GNMHeadContract, RecipeId: capabilitydriver.GNMHeadRecipeID, DisplayName: "3D head"}
	lastSlot, lastPath := "openxr_head", "gnm-v4/v4_0/gnm_openxr_head.npz"
	if tracking {
		req.CapabilityContract, req.RecipeId, req.DisplayName = capabilitydriver.GNMTrackContract, capabilitydriver.GNMTrackRecipeID, "Facial motion"
		lastSlot, lastPath = "mapper", "gnm-expression-mapper-v4/v4_0/tflite/gnm_head_pca_to_openxr"
	}
	for _, m := range []struct{ slot, path string }{
		{"glr", "glr-v4/v4_0/tflite/glr_head_small"},
		{"gmr", "gmr-v4/v4_0/tflite/gmr_head"},
		{"head", "gnm-v4/v4_0/gnm_head.npz"},
		{lastSlot, lastPath},
	} {
		source := filepath.Join(root, m.path)
		// Exercise a separately selected compatible distribution with the
		// same compiled Driver and recommendation catalog.
		if alternative := os.Getenv("NIMI_GNM_TEST_GLR_DIR"); m.slot == "glr" && alternative != "" {
			source = alternative
		}
		asset := importModelAssetForTest(t, svc, source, m.slot)
		req.ModelAxes = append(req.ModelAxes, &runtimev1.LoadoutModelAxisInput{SlotId: m.slot, ModelAssetId: asset.ModelAssetId, ExpectedContentId: asset.ContentId})
	}
	proposal, err := svc.PrepareLoadout(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	for _, axis := range proposal.ProposedLoadout.ModelAxes {
		if !axis.RecipeCompatible || axis.Resolution != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_CONFIGURED {
			t.Fatalf("unusable model %s: %v", axis.SlotId, axis)
		}
	}
	loadout := commitLoadoutForTest(t, svc, ctx, proposal.PrepareId, false)
	plan, err := svc.ResolveLocalEnvironmentPlan(ctx, &runtimev1.ResolveLocalEnvironmentPlanRequest{CandidateLoadoutId: loadout.LoadoutId})
	if err != nil || plan.GetPlan() == nil {
		t.Fatalf("environment plan: %v %v", plan, err)
	}

	if mediaPath == "" {
		return
	}
	// Optional: materialize dependencies and run a real submission in an isolated store.
	resolution := &runtimev1.ResolveLocalEnvironmentPlanRequest{CandidateLoadoutId: loadout.LoadoutId}
	applied, err := svc.ApplyLocalEnvironmentPlan(ctx, &runtimev1.ApplyLocalEnvironmentPlanRequest{Resolution: resolution, ExpectedPlanId: plan.GetPlan().GetPlanId(), Confirmed: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, j := range applied.GetJobs() {
		for {
			st, ok := svc.localEnvironmentDependencyJob(j.JobId)
			if st.State == localEnvironmentStateReadyManaged || st.State == localEnvironmentStateReadySystem {
				t.Log("ready", st.DependencyFamily)
				break
			}
			if !ok || localEnvironmentDependencyJobTerminal(st.State) {
				t.Fatalf("prepare %s: %+v", j.JobId, st)
			}
			select {
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			case <-time.After(150 * time.Millisecond):
			}
		}
	}
	if _, err = svc.SelectLoadout(ctx, &runtimev1.SelectLoadoutRequest{CapabilityContract: req.CapabilityContract, LoadoutId: loadout.LoadoutId, ConfirmedMachineImpact: true}); err != nil {
		t.Fatal(err)
	}
	checkSelection := func(t *testing.T, expected runtimev1.LoadoutValidationState) {
		t.Helper()
		current, found, err := svc.ProjectSelectedLocalLoadout(ctx, req.CapabilityContract)
		if err != nil || !found || current.LoadoutID != loadout.LoadoutId || current.ValidationState != expected {
			t.Fatalf("selected %s: found=%v state=%s reasons=%v error=%v", req.CapabilityContract, found, current.ValidationState, current.Reasons, err)
		}
	}
	ready := runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED
	checkSelection(t, ready)
	t.Run("GPU unavailable", func(t *testing.T) {
		setUnsupportedGPUProbeForTest(t)
		if tracking {
			checkSelection(t, runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED)
		} else {
			checkSelection(t, ready)
		}
	})
	checkSelection(t, ready)
	service, err := ai.New(slog.Default(), nil, nil, config.Config{LocalStatePath: filepath.Join(dataRoot, "ai.json")})
	if err != nil {
		t.Fatal(err)
	}
	service.SetLocalExecutionResolver(svc)
	service.SetLocalVisionExecutionHost(engine.NewVisionExecutionHost(manager))
	const appID = "gnm-integration"
	const user = "portrait-owner"
	owner := authn.WithIdentity(metadata.NewIncomingContext(ctx, metadata.Pairs("x-nimi-app-id", appID)), &authn.Identity{SubjectUserID: user})
	intent := executionintent.WithIntent(owner, executionintent.Intent{CapabilityContract: req.CapabilityContract, LocalLoadoutRef: loadout.LoadoutId, Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL})
	media, err := os.ReadFile(mediaPath)
	if err != nil {
		t.Fatal(err)
	}
	store, err := runtimeartifact.NewDiskStore(filepath.Join(dataRoot, "artifacts"))
	if err != nil {
		t.Fatal(err)
	}
	service.SetRuntimeArtifactStore(store)
	mime, expected := "image/jpeg", "model/gltf-binary"
	source := &runtimev1.MediaInputItem{Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE, Ref: &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "source"}}}
	request := &runtimev1.SubmitScenarioJobRequest{Head: &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: user}, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB, Spec: &runtimev1.ScenarioSpec{}}
	if tracking {
		mime, expected = "video/mp4", "application/json"
		source.MediaKind = runtimev1.MediaKind_MEDIA_KIND_VIDEO
		request.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_VISION_FACE_TRACK
		request.Spec.Spec = &runtimev1.ScenarioSpec_VisionFaceTrack{VisionFaceTrack: &runtimev1.FaceTrackScenarioSpec{Inputs: []*runtimev1.MediaInputItem{source}}}
	} else {
		request.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HEAD_RECONSTRUCT
		request.Spec.Spec = &runtimev1.ScenarioSpec_VisionHeadReconstruct{VisionHeadReconstruct: &runtimev1.HeadReconstructScenarioSpec{Inputs: []*runtimev1.MediaInputItem{source}}}
	}
	if err := store.Put("source", runtimeartifact.ArtifactRecord{Owner: &runtimeartifact.ArtifactOwner{AppID: appID, SubjectUserID: user}, MimeType: mime, SizeBytes: int64(len(media)), Bytes: media}); err != nil {
		t.Fatal(err)
	}
	submitted, err := service.SubmitScenarioJob(intent, request)
	if err != nil {
		t.Fatal(err)
	}
	for {
		result, err := service.GetScenarioJob(owner, &runtimev1.GetScenarioJobRequest{JobId: submitted.Job.JobId})
		if err != nil {
			t.Fatal(err)
		}
		switch job := result.GetJob(); job.GetStatus() {
		case runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED:
			if len(job.Artifacts) != 1 || job.Artifacts[0].MimeType != expected || job.EffectiveInputIdentity == nil {
				t.Fatalf("invalid output %v", job)
			}
			a := job.Artifacts[0]
			got, ok := store.Get(a.ArtifactId)
			if !ok || len(got.Bytes) == 0 || int64(len(got.Bytes)) != a.SizeBytes {
				t.Fatal("missing committed result in artifact storage")
			}
			if tracking {
				var clip struct{ Frames []struct{ Status string } }
				if err := json.Unmarshal(got.Bytes, &clip); err != nil {
					t.Fatal(err)
				}
				var tracked uint32
				for _, f := range clip.Frames {
					if f.Status == "tracked" {
						tracked++
					}
				}
				if tracked == 0 || job.GetFaceTrackSummary().GetTrackedCount() != tracked || int(job.GetFaceTrackSummary().GetFrameCount()) != len(clip.Frames) {
					t.Fatal("summary and trajectory disagree")
				}
				t.Log(job.GetFaceTrackSummary())
			} else if !bytes.HasPrefix(got.Bytes, []byte("glTF")) {
				t.Fatal("not a GLB")
			}
			t.Logf("committed %d bytes %s", a.SizeBytes, a.Sha256)
			return
		case runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED:
			t.Fatalf("reconstruction did not finish: %v", job)
		}
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(250 * time.Millisecond):
		}
	}
}
