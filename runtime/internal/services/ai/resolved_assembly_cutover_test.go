package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func distinctiveCutoverPNG(t *testing.T, seed byte) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 24, 24))
	for y := 0; y < 24; y++ {
		for x := 0; x < 24; x++ {
			img.SetRGBA(x, y, color.RGBA{
				R: byte((x*17 + y*31 + int(seed)*13) & 0xff),
				G: byte((x*43 + y*7 + int(seed)*29) & 0xff),
				B: byte((x*11 + y*53 + int(seed)*7) & 0xff),
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode distinctive PNG: %v", err)
	}
	return buf.Bytes()
}

func assertNoRawMediaBytesInJSON(t *testing.T, label string, rawJSON []byte, payload []byte) {
	t.Helper()
	if len(payload) == 0 {
		t.Fatalf("%s: empty test payload", label)
	}
	if bytes.Contains(rawJSON, payload) {
		t.Fatalf("%s contains raw media bytes", label)
	}
	fullB64 := base64.StdEncoding.EncodeToString(payload)
	if bytes.Contains(rawJSON, []byte(fullB64)) {
		t.Fatalf("%s contains base64-encoded media payload", label)
	}
	if len(payload) >= 48 {
		// Check an interior 36-byte aligned slice so shifted base64 encodings are caught too.
		chunkB64 := base64.StdEncoding.EncodeToString(payload[12:48])
		if bytes.Contains(rawJSON, []byte(chunkB64)) {
			t.Fatalf("%s contains interior base64 media chunk", label)
		}
	}
}

func TestCutoverCloudV4ZeroRawMediaBytesAndRehydration(t *testing.T) {
	f, ctx := cloudImageArtifactProviderFixture(t, "gemini", "gemini-3.1-flash-image", "https://generativelanguage.googleapis.com/v1beta")
	root := t.TempDir()
	statePath := filepath.Join(root, "local-state.json")
	store, err := newScenarioJobStoreForLocalStatePath(statePath)
	if err != nil {
		t.Fatal(err)
	}
	diskBodies, err := runtimeartifact.NewDiskStore(filepath.Join(root, "artifacts"))
	if err != nil {
		t.Fatal(err)
	}
	f.service.scenarioJobs = store
	f.service.SetRuntimeArtifactStore(diskBodies)

	host := newControlledRemoteMediaHost(false)
	f.service.remoteMediaHost = host
	t.Cleanup(func() { closeOnce(host.release) })

	payload := distinctiveCutoverPNG(t, 1)
	owner := &runtimeartifact.ArtifactOwner{
		SubjectUserID:        "user-001",
		RegisteredAppSubject: "protected-app-principal",
		AppID:                "nimi.realm-persona-studio",
	}
	putImageArtifactRecordForTest(t, f.service, "cloud-cutover-source", owner, "image/png", payload)

	resp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "stylize into watercolor",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "cloud-cutover-source"),
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
	}
	<-host.started

	jobID := resp.GetJob().GetJobId()
	assembly, ok := store.cloudResolvedAssembly(jobID)
	if !ok || assembly == nil {
		t.Fatal("missing persisted Cloud v4 assembly")
	}
	if assembly.Version != 4 {
		t.Fatalf("Cloud assembly version = %d, want 4", assembly.Version)
	}
	refs := cloudInputsForSlot(assembly, cloudSlotImageReference)
	if len(refs) != 1 || refs[0].ArtifactID != "cloud-cutover-source" || refs[0].CustodyBodyID == "" ||
		refs[0].SHA256 != sha256HexOf(payload) || refs[0].SizeBytes != int64(len(payload)) {
		t.Fatalf("Cloud v3 captured input metadata = %+v", refs)
	}
	bodyID := refs[0].CustodyBodyID
	if _, complete := diskBodies.JobBodyStat(jobID, bodyID); !complete {
		t.Fatalf("private input body %q was not staged in JobBodyStore", bodyID)
	}

	assemblyJSON, err := json.Marshal(assembly)
	if err != nil {
		t.Fatal(err)
	}
	assertNoRawMediaBytesInJSON(t, "Cloud v3 assembly JSON", assemblyJSON, payload)

	diskJSON, err := inspectScenarioJobRowsForTest(store.durablePath)
	if err != nil {
		t.Fatal(err)
	}
	assertNoRawMediaBytesInJSON(t, "Cloud v3 on-disk scenario-jobs.json", diskJSON, payload)

	// Delete the caller's source artifact immediately while the job is active.
	if err := diskBodies.Delete("cloud-cutover-source"); err != nil {
		t.Fatal(err)
	}
	media, err := f.service.openResolvedAssemblyMedia(jobID, "cloud", assembly.Inputs, owner)
	if err != nil {
		t.Fatal(err)
	}
	rehydrated, err := media.Bytes(context.Background(), refs[0])
	if err != nil || !bytes.Equal(rehydrated, payload) {
		t.Fatalf("Cloud v3 JobBodyStore rehydration failed: err=%v len=%d", err, len(rehydrated))
	}

	closeOnce(host.release)
	terminal := waitForScenarioJobTerminalForLocalTextTest(t, f.service, jobID)
	if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("Cloud v3 terminal status = %v", terminal.GetStatus())
	}
	waitCompletedScenarioJobCleanup(t, f.service, jobID)
	if _, exists := diskBodies.JobBodyStat(jobID, bodyID); exists {
		t.Fatalf("Cloud v3 private input body %q leaked after terminal cleanup", bodyID)
	}
}

func TestCutoverLocalV5ZeroRawMediaBytesAndRehydration(t *testing.T) {
	t.Run("image_instruction_edit", func(t *testing.T) {
		root := t.TempDir()
		statePath := filepath.Join(root, "local-state.json")
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		diskBodies, err := runtimeartifact.NewDiskStore(filepath.Join(root, "artifacts"))
		if err != nil {
			t.Fatal(err)
		}
		svc := newTestService(nil)
		svc.scenarioJobs = store
		svc.SetRuntimeArtifactStore(diskBodies)
		installLocalAppImageArtifactTestExecution(t, svc, "cutover-local-image-v5")
		host := &localImageHostStub{
			entered:    make(chan struct{}),
			allowStart: make(chan struct{}),
		}
		t.Cleanup(func() { closeOnce(host.allowStart) })
		svc.SetLocalImageExecutionHost(host)

		payload := distinctiveCutoverPNG(t, 2)
		uploaded, err := svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{
			Bytes: payload, MimeType: "image/png",
		})
		if err != nil {
			t.Fatalf("UploadLocalAppArtifact: %v", err)
		}

		resp, err := svc.SubmitLocalAppScenarioJob(
			localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
			&runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
					ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
						Prompt: "turn the sky into sunset",
						Inputs: []*runtimev1.MediaInputItem{
							mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploaded.GetArtifactId()),
						},
					},
				},
			},
		)
		if err != nil {
			t.Fatalf("SubmitLocalAppScenarioJob(local image): %v", err)
		}
		<-host.entered

		jobID := resp.GetJob().GetJobId()
		assembly, ok := store.resolvedAssembly(jobID)
		if !ok || assembly == nil {
			t.Fatal("missing persisted Local v5 image assembly")
		}
		if assembly.Version != 5 {
			t.Fatalf("Local image assembly version = %d, want 5", assembly.Version)
		}
		if len(assembly.Inputs) != 1 || assembly.Inputs[0].CustodyBodyID == "" ||
			assembly.Inputs[0].SHA256 != sha256HexOf(payload) || assembly.Inputs[0].SizeBytes != int64(len(payload)) {
			t.Fatalf("Local v5 image inputs = %+v", assembly.Inputs)
		}
		bodyID := assembly.Inputs[0].CustodyBodyID
		if _, complete := diskBodies.JobBodyStat(jobID, bodyID); !complete {
			t.Fatalf("Local v5 image input body %q not staged", bodyID)
		}

		assemblyJSON, err := json.Marshal(assembly)
		if err != nil {
			t.Fatal(err)
		}
		assertNoRawMediaBytesInJSON(t, "Local v5 image assembly JSON", assemblyJSON, payload)

		diskJSON, err := inspectScenarioJobRowsForTest(store.durablePath)
		if err != nil {
			t.Fatal(err)
		}
		assertNoRawMediaBytesInJSON(t, "Local v5 image on-disk scenario-jobs.json", diskJSON, payload)

		// Delete original source artifact before rehydrating from JobBodyStore.
		if err := diskBodies.Delete(uploaded.GetArtifactId()); err != nil {
			t.Fatal(err)
		}
		rehydrated, err := svc.localImageEffectiveInputsFromResolvedAssembly(context.Background(), jobID, assembly)
		if err != nil {
			t.Fatalf("rehydrate Local v5 image assembly: %v", err)
		}
		editPlan, ok := rehydrated.plan.RequestPlan().(capabilitydriver.StableDiffusionCPPInstructionEditRequestPlan)
		if !ok || !bytes.Equal(editPlan.SourceImage().ImageBytes, payload) {
			t.Fatal("Local v5 rehydrated source image bytes mismatch")
		}

		closeOnce(host.allowStart)
		terminal := waitForScenarioJobTerminalForLocalTextTest(t, svc, jobID)
		if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("Local v5 image terminal status = %v", terminal.GetStatus())
		}
		waitCompletedScenarioJobCleanup(t, svc, jobID)
		if _, exists := diskBodies.JobBodyStat(jobID, bodyID); exists {
			t.Fatalf("Local v5 image private input body %q leaked after terminal cleanup", bodyID)
		}
	})

	t.Run("video_reference_image", func(t *testing.T) {
		root := t.TempDir()
		statePath := filepath.Join(root, "local-state.json")
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		diskBodies, err := runtimeartifact.NewDiskStore(filepath.Join(root, "artifacts"))
		if err != nil {
			t.Fatal(err)
		}
		svc := newTestService(nil)
		svc.scenarioJobs = store
		svc.SetRuntimeArtifactStore(diskBodies)
		svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedVideoExecutionForTest(t, "cutover-local-video-v5")})
		host := &localVideoHostStub{
			entered:    make(chan struct{}),
			allowStart: make(chan struct{}),
		}
		t.Cleanup(func() { closeOnce(host.allowStart) })
		svc.SetLocalVideoExecutionHost(host)
		svc.SetLocalVideoMediaPipeline(&videoMediaPipelineStub{})

		payload := distinctiveCutoverPNG(t, 3)
		if err := diskBodies.Put("local-video-frame-v5", runtimeartifact.ArtifactRecord{
			MimeType: "image/png",
			Bytes:    payload,
			Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.local", SubjectUserID: "anonymous"},
		}); err != nil {
			t.Fatal(err)
		}

		req := localVideoJobRequestForTest(64, 64, 5)
		req.Head.SubjectUserId = "anonymous"
		spec := req.GetSpec().GetVideoGenerate()
		spec.Mode = runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE
		spec.Inputs = append(spec.Inputs, mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "local-video-frame-v5"))

		resp, err := svc.SubmitScenarioJob(localVideoIntentContext(scenarioJobUserContext("app.local", "anonymous")), req)
		if err != nil {
			t.Fatalf("SubmitScenarioJob(local video): %v", err)
		}
		<-host.entered

		jobID := resp.GetJob().GetJobId()
		assembly, ok := store.resolvedAssembly(jobID)
		if !ok || assembly == nil {
			t.Fatal("missing persisted Local v5 video assembly")
		}
		if assembly.Version != 5 {
			t.Fatalf("Local video assembly version = %d, want 5", assembly.Version)
		}
		if len(assembly.Inputs) != 1 || assembly.Inputs[0].CustodyBodyID == "" ||
			assembly.Inputs[0].SHA256 != sha256HexOf(payload) {
			t.Fatalf("Local v5 video inputs = %+v", assembly.Inputs)
		}
		bodyID := assembly.Inputs[0].CustodyBodyID

		assemblyJSON, err := json.Marshal(assembly)
		if err != nil {
			t.Fatal(err)
		}
		assertNoRawMediaBytesInJSON(t, "Local v5 video assembly JSON", assemblyJSON, payload)

		diskJSON, err := inspectScenarioJobRowsForTest(store.durablePath)
		if err != nil {
			t.Fatal(err)
		}
		assertNoRawMediaBytesInJSON(t, "Local v5 video on-disk scenario-jobs.json", diskJSON, payload)

		if err := diskBodies.Delete("local-video-frame-v5"); err != nil {
			t.Fatal(err)
		}
		rehydrated, err := svc.localVideoEffectiveInputsFromResolvedAssembly(context.Background(), jobID, assembly)
		if err != nil {
			t.Fatalf("rehydrate Local v5 video assembly: %v", err)
		}
		refImg, ok := rehydrated.plan.ReferenceImage()
		if !ok || !bytes.Equal(refImg.ImageBytes, payload) {
			t.Fatal("Local v5 video rehydrated reference image bytes mismatch")
		}

		closeOnce(host.allowStart)
		terminal := waitForScenarioJobTerminalForLocalTextTest(t, svc, jobID)
		if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("Local v5 video terminal status = %v", terminal.GetStatus())
		}
		waitCompletedScenarioJobCleanup(t, svc, jobID)
		if _, exists := diskBodies.JobBodyStat(jobID, bodyID); exists {
			t.Fatalf("Local v5 video private input body %q leaked after terminal cleanup", bodyID)
		}
	})
}

type gatedExternalCustodyStore struct {
	*runtimeartifact.DiskStore
	sourceArtifactID string
	failOnSourceRead atomic.Bool
	openBodyOnce     sync.Once
	openBodyEntered  chan string
	allowOpenBody    chan struct{}
	sourceReadErr    atomic.Pointer[string]
}

func (g *gatedExternalCustodyStore) recordForbiddenSourceRead(op, id string) {
	if id == g.sourceArtifactID && g.failOnSourceRead.Load() {
		msg := fmt.Sprintf("unexpected post-submission source artifact read via %s(%q)", op, id)
		g.sourceReadErr.Store(&msg)
	}
}

func (g *gatedExternalCustodyStore) Get(id string) (runtimeartifact.ArtifactRecord, bool) {
	g.recordForbiddenSourceRead("Get", id)
	return g.DiskStore.Get(id)
}

func (g *gatedExternalCustodyStore) Open(ctx context.Context, id string) (*runtimeartifact.ArtifactSource, bool) {
	g.recordForbiddenSourceRead("Open", id)
	return g.DiskStore.Open(ctx, id)
}

func (g *gatedExternalCustodyStore) OpenChecked(ctx context.Context, id string, check func(runtimeartifact.ArtifactRecord) error) (*runtimeartifact.ArtifactSource, error) {
	g.recordForbiddenSourceRead("OpenChecked", id)
	return g.DiskStore.OpenChecked(ctx, id, check)
}

func (g *gatedExternalCustodyStore) OpenJobBody(ctx context.Context, jobID, artifactID string) (*runtimeartifact.ArtifactSource, bool) {
	g.openBodyOnce.Do(func() {
		g.openBodyEntered <- artifactID
		select {
		case <-g.allowOpenBody:
		case <-ctx.Done():
		}
	})
	return g.DiskStore.OpenJobBody(ctx, jobID, artifactID)
}

func TestCutoverExternalV2ZeroRawBytesAndCustodyReadAfterSourceDelete(t *testing.T) {
	var (
		mu              sync.Mutex
		gotUploadedData []byte
	)
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/object_info":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(e2eDefaultComfyObjectInfo()))
		case r.URL.Path == "/ws":
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			_ = conn.Close()
		case r.Method == http.MethodPost && r.URL.Path == "/upload/image":
			if err := r.ParseMultipartForm(10 << 20); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			subf := r.FormValue("subfolder")
			file, _, err := r.FormFile("image")
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			data, _ := io.ReadAll(file)
			_ = file.Close()
			mu.Lock()
			gotUploadedData = data
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"name":"uploaded_ref.png","subfolder":"%s","type":"input"}`, subf)
		case r.Method == http.MethodPost && r.URL.Path == "/prompt":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"prompt_id":"cutover-ext-p1","number":1,"node_errors":{}}`))
		case strings.HasPrefix(r.URL.Path, "/history/"):
			pid := strings.TrimPrefix(r.URL.Path, "/history/")
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"%s":{"status":{"completed":true,"status_str":"success"},"outputs":{"9":{"images":[{"filename":"cutover_out.png","subfolder":"","type":"output"}]}}}}`, pid)
		case r.URL.Path == "/view":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(e2ePNGBytes2)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stack := newE2EStack(t, nil)
	diskBodies, err := runtimeartifact.NewDiskStore(filepath.Join(stack.dir, "artifacts"))
	if err != nil {
		t.Fatal(err)
	}
	const sourceArtID = "ext-cutover-source"
	gated := &gatedExternalCustodyStore{
		DiskStore:        diskBodies,
		sourceArtifactID: sourceArtID,
		openBodyEntered:  make(chan string, 1),
		allowOpenBody:    make(chan struct{}),
	}
	t.Cleanup(func() { closeOnce(gated.allowOpenBody) })
	stack.aiSvc.SetRuntimeArtifactStore(gated)

	desktopCtx := e2eDesktopPrincipalContext("acct-cutover")
	ownerCtx := scenarioJobUserContext("app.cutover", "acct-cutover")
	execResp, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
		DisplayName: "Cutover ComfyUI",
		AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
		Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
		BaseUrl:     srv.URL,
		AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
	})
	if err != nil {
		t.Fatalf("CreateExternalExecutor: %v", err)
	}
	execID := execResp.GetExecutor().GetExecutorId()
	i2iTargetID := e2eSaveI2IComfyTarget(t, stack.extSvc, desktopCtx, execID)

	payload := distinctiveCutoverPNG(t, 4)
	if err := diskBodies.Put(sourceArtID, runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Bytes:    payload,
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app.cutover", SubjectUserID: "acct-cutover"},
	}); err != nil {
		t.Fatal(err)
	}

	i2iCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.ImageGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   i2iTargetID,
	})
	submitted, err := stack.aiSvc.SubmitScenarioJob(i2iCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.cutover", SubjectUserId: "acct-cutover"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "stylize with custody body",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, sourceArtID),
				},
			},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob(external i2i): %v", err)
	}
	jobID := submitted.GetJob().GetJobId()

	// Wait until ComfyUI invokes OpenInputArtifact -> JobBodyStore.OpenJobBody,
	// BEFORE it reads a single byte!
	var openedBodyID string
	select {
	case openedBodyID = <-gated.openBodyEntered:
	case <-time.After(5 * time.Second):
		t.Fatal("ComfyUI did not invoke OpenJobBody via CustodyBodyID")
	}

	extAssembly, ok := stack.aiSvc.scenarioJobs.externalResolvedAssembly(jobID)
	if !ok || extAssembly == nil {
		t.Fatal("missing persisted External v2 assembly")
	}
	if extAssembly.Version != 2 {
		t.Fatalf("External assembly version = %d, want 2", extAssembly.Version)
	}
	if len(extAssembly.Inputs) != 1 || extAssembly.Inputs[0].ArtifactID != sourceArtID ||
		extAssembly.Inputs[0].CustodyBodyID != openedBodyID || openedBodyID == sourceArtID {
		t.Fatalf("External v2 Inputs = %+v openedBodyID=%q", extAssembly.Inputs, openedBodyID)
	}

	assemblyJSON, err := json.Marshal(extAssembly)
	if err != nil {
		t.Fatal(err)
	}
	assertNoRawMediaBytesInJSON(t, "External v2 assembly JSON", assemblyJSON, payload)

	diskJSON, err := inspectScenarioJobRowsForTest(stack.aiSvc.scenarioJobs.durablePath)
	if err != nil {
		t.Fatal(err)
	}
	assertNoRawMediaBytesInJSON(t, "External v2 on-disk scenario-jobs.json", diskJSON, payload)

	// Delete the caller's original RuntimeArtifact BEFORE OpenJobBody returns.
	if err := diskBodies.Delete(sourceArtID); err != nil {
		t.Fatalf("Delete source artifact: %v", err)
	}
	if _, exists := diskBodies.Get(sourceArtID); exists {
		t.Fatal("original source artifact still exists after Delete")
	}
	gated.failOnSourceRead.Store(true)

	closeOnce(gated.allowOpenBody)

	done := waitForScenarioJobStatus(t, stack.aiSvc, ownerCtx, jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	if len(done.GetJob().GetArtifacts()) != 1 {
		t.Fatalf("External v2 completed without output artifact: %+v", done.GetJob())
	}
	if errMsg := gated.sourceReadErr.Load(); errMsg != nil {
		t.Fatal(*errMsg)
	}
	mu.Lock()
	uploaded := append([]byte(nil), gotUploadedData...)
	mu.Unlock()
	if !bytes.Equal(uploaded, payload) {
		t.Fatalf("ComfyUI uploaded bytes mismatch: got len=%d want len=%d", len(uploaded), len(payload))
	}

	waitCompletedScenarioJobCleanup(t, stack.aiSvc, jobID)
	if _, exists := diskBodies.JobBodyStat(jobID, openedBodyID); exists {
		t.Fatalf("External v2 private input body %q leaked after terminal cleanup", openedBodyID)
	}
}

func reserveAndStageJobBodyForTest(
	t *testing.T,
	store *runtimeartifact.DiskStore,
	jobID string,
	bodyID string,
	owner *runtimeartifact.ArtifactOwner,
	mimeType string,
	payload []byte,
) {
	t.Helper()
	if err := store.PrepareJobBodies(jobID, owner, []runtimeartifact.JobBodySlot{{
		ArtifactID: bodyID,
		MaxBytes:   int64(len(payload)),
	}}); err != nil {
		t.Fatalf("PrepareJobBodies(%s/%s): %v", jobID, bodyID, err)
	}
	stageBytesIntoJobBodyForTest(t, store, jobID, bodyID, owner, mimeType, payload)
}

func mutateDiskScenarioRecordAssemblyForTest(
	t *testing.T,
	durablePath string,
	jobID string,
	field string,
	mutate func(recMap map[string]any, asmMap map[string]any),
) {
	t.Helper()
	raw, err := inspectScenarioJobRowsForTest(durablePath)
	if err != nil {
		t.Fatalf("read scenario-jobs.json: %v", err)
	}
	lines := bytes.Split(bytes.TrimSpace(raw), []byte("\n"))
	if len(lines) == 0 {
		t.Fatal("empty scenario-jobs.json")
	}
	var doc map[string]any
	if err := json.Unmarshal(lines[0], &doc); err != nil {
		t.Fatalf("unmarshal base scenario-jobs.json: %v", err)
	}
	byID := map[string]map[string]any{}
	var order []string
	upsert := func(rec map[string]any) {
		jobMap, ok := rec["job"].(map[string]any)
		if !ok {
			return
		}
		id, _ := jobMap["job_id"].(string)
		if id == "" {
			return
		}
		if _, seen := byID[id]; !seen {
			order = append(order, id)
		}
		byID[id] = rec
	}
	if records, ok := doc["records"].([]any); ok {
		for _, entry := range records {
			if rec, ok := entry.(map[string]any); ok {
				upsert(rec)
			}
		}
	}
	for _, jline := range lines[1:] {
		jline = bytes.TrimSpace(jline)
		if len(jline) == 0 {
			continue
		}
		var entry map[string]any
		if err := json.Unmarshal(jline, &entry); err != nil {
			t.Fatalf("unmarshal journal line: %v", err)
		}
		if recs, ok := entry["records"].([]any); ok {
			for _, item := range recs {
				if jrec, ok := item.(map[string]any); ok {
					if rec, ok := jrec["record"].(map[string]any); ok {
						upsert(rec)
					}
				}
			}
		}
		if deleted, ok := entry["deleted_jobs"].([]any); ok {
			for _, idVal := range deleted {
				if id, ok := idVal.(string); ok {
					delete(byID, id)
				}
			}
		}
	}
	targetRec, ok := byID[jobID]
	if !ok {
		t.Fatalf("job %q not found in scenario-jobs.json", jobID)
	}
	asmMap, ok := targetRec[field].(map[string]any)
	if !ok {
		t.Fatalf("job %q missing assembly field %q", jobID, field)
	}
	mutate(targetRec, asmMap)
	folded := make([]any, 0, len(order))
	for _, id := range order {
		if rec, ok := byID[id]; ok {
			folded = append(folded, rec)
		}
	}
	doc["records"] = folded
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatalf("marshal mutated scenario-jobs.json: %v", err)
	}
	encoded = append(encoded, '\n')
	if err := seedScenarioJobRowsForTest(durablePath, encoded); err != nil {
		t.Fatalf("write mutated scenario-jobs.json: %v", err)
	}
}

func TestLegacyAssemblyQuarantineOnRestartAllThreePlanes(t *testing.T) {
	t.Run("cloud_v2_without_receipt_quarantines_cleanly", func(t *testing.T) {
		f, ctx := cloudImageArtifactProviderFixture(t, "gemini", "gemini-3.1-flash-image", "https://generativelanguage.googleapis.com/v1beta")
		root := t.TempDir()
		statePath := filepath.Join(root, "local-state.json")
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		artifactRoot := filepath.Join(root, "artifacts")
		diskBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		f.service.scenarioJobs = store
		f.service.SetRuntimeArtifactStore(diskBodies)
		host := newControlledRemoteMediaHost(true)
		f.service.remoteMediaHost = host
		t.Cleanup(func() { closeOnce(host.allowCancelExit) })

		payload := distinctiveCutoverPNG(t, 11)
		owner := &runtimeartifact.ArtifactOwner{
			SubjectUserID:        "user-001",
			RegisteredAppSubject: "protected-app-principal",
			AppID:                "nimi.realm-persona-studio",
		}
		putImageArtifactRecordForTest(t, f.service, "legacy-v2-img", owner, "image/png", payload)
		resp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "legacy v2 edit",
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "legacy-v2-img"),
					},
				},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		<-host.started
		jobID := resp.GetJob().GetJobId()
		assembly, _ := store.cloudResolvedAssembly(jobID)
		bodyID := assembly.Inputs[0].CustodyBodyID

		// Snapshot the durable store into an isolated restart directory and downgrade
		// the persisted Cloud assembly to retired v2 with raw base64 image bytes.
		restartRoot := t.TempDir()
		restartState := filepath.Join(restartRoot, "local-state.json")
		restartDir := filepath.Join(restartRoot, scenarioJobDiskStoreDirName)
		if err := os.MkdirAll(restartDir, 0o700); err != nil {
			t.Fatal(err)
		}
		snap, err := inspectScenarioJobRowsForTest(store.durablePath)
		if err != nil {
			t.Fatal(err)
		}
		restartDurable := filepath.Join(restartDir, scenarioJobDiskStoreFileName)
		if err := seedScenarioJobRowsForTest(restartDurable, snap); err != nil {
			t.Fatal(err)
		}
		mutateDiskScenarioRecordAssemblyForTest(t, restartDurable, jobID, "cloud_resolved_assembly", func(_ map[string]any, m map[string]any) {
			m["version"] = 2
			delete(m, "inputs")
			delete(m, "wire_dialect")
			delete(m, "provider_binding_id")
			delete(m, "target_synthesis_model_id")
			m["image_reference"] = map[string]any{
				"artifact_id": "legacy-v2-img",
				"mime_type":   "image/png",
				"bytes":       base64.StdEncoding.EncodeToString(payload),
			}
		})

		// Copy staged private input body into restart artifact store.
		restartBodies, err := runtimeartifact.NewDiskStore(filepath.Join(restartRoot, "artifacts"))
		if err != nil {
			t.Fatal(err)
		}
		reserveAndStageJobBodyForTest(t, restartBodies, jobID, bodyID, owner, "image/png", payload)

		// Cancel original in-flight worker so cleanup finishes cleanly.
		_, _, _ = store.requestCancel(jobID, "test shutdown")
		closeOnce(host.allowCancelExit)
		waitScenarioJobWorkExit(t, store, jobID)

		// Zero-legacy hard cut: retired Cloud v2 assemblies fail strict decode and are
		// quarantined out of the live ScenarioJob store rather than decoded by a shim.
		reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(restartState)
		if err != nil {
			t.Fatalf("reopen legacy Cloud v2 store: %v", err)
		}
		if !reopenedStore.recoveryIncomplete {
			t.Fatal("retired Cloud v2 record did not trigger record quarantine / recoveryIncomplete")
		}
		diags := reopenedStore.IsolationDiagnostics()
		if len(diags) != 1 || diags[0].ReasonCode != scenarioJobRecordQuarantinedReason || diags[0].RecordID != jobID {
			t.Fatalf("retired Cloud v2 diagnostics = %+v, want 1 quarantined record for %q", diags, jobID)
		}
		restartedSvc := newTestService(nil)
		restartedSvc.scenarioJobs = reopenedStore
		restartedSvc.SetRuntimeArtifactStore(restartBodies)
		if err := restartedSvc.ReconcileNativeBodyPublications(); err != nil {
			t.Fatalf("ReconcileNativeBodyPublications: %v", err)
		}

		if got, ok := reopenedStore.get(jobID); ok {
			t.Fatalf("retired Cloud v2 record leaked into live store: %+v", got)
		}
		if reopenedStore.startExecution(jobID) {
			t.Fatal("retired Cloud v2 allowed blind re-dispatch")
		}
		rewritten, err := inspectScenarioJobRowsForTest(reopenedStore.durablePath)
		if err != nil {
			t.Fatal(err)
		}
		assertNoRawMediaBytesInJSON(t, "rewritten live snapshot after Cloud v2 quarantine", rewritten, payload)
	})

	t.Run("cloud_v2_with_receipt_quarantines_and_blocks_replay", func(t *testing.T) {
		var creates, queries atomic.Int32
		outPNG := distinctiveCutoverPNG(t, 12)
		var endpoint string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/result.png" {
				w.Header().Set("Content-Type", "image/png")
				_, _ = w.Write(outPNG)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			if r.Method == http.MethodPost {
				creates.Add(1)
				_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "legacy_v2_receipt_req"})
				return
			}
			q := queries.Add(1)
			if q == 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{"status": "pending"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"request_id": "legacy_v2_receipt_req",
				"status":     "done",
				"data":       []any{map[string]any{"url": endpoint + "/result.png"}},
			})
		}))
		defer server.Close()
		endpoint = server.URL

		f := newManagedCloudScenarioTestFixture(t, "xai", "grok-imagine-image-2.0", server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
		root := t.TempDir()
		statePath := filepath.Join(root, "local-state.json")
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		artifactRoot := filepath.Join(root, "artifacts")
		diskBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		f.service.scenarioJobs = store
		f.service.SetRuntimeArtifactStore(diskBodies)

		ownerCtx := scenarioJobUserContext("app-v2-obs", "user-001")
		req := &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app-v2-obs", SubjectUserId: "user-001"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "a lighthouse", N: proto.Int32(1)},
			}},
		}
		submitted, err := f.service.SubmitScenarioJob(withCloudScenarioTestIntent(ownerCtx, "image.generate", f.targetRef), req)
		if err != nil {
			t.Fatal(err)
		}
		jobID := submitted.GetJob().GetJobId()
		waitNativeReceiptHandoff(t, f.service, jobID)
		waitScenarioJobWorkExit(t, store, jobID)
		if creates.Load() != 1 {
			t.Fatalf("initial creates = %d, want 1", creates.Load())
		}

		// Downgrade persisted Cloud assembly to retired v2 with raw media bytes.
		legacyPayload := distinctiveCutoverPNG(t, 13)
		legacyBodyID := jobID + "-in-0"
		reserveAndStageJobBodyForTest(t, diskBodies, jobID, legacyBodyID, &runtimeartifact.ArtifactOwner{AppID: "app-v2-obs", SubjectUserID: "user-001"}, "image/png", legacyPayload)
		mutateDiskScenarioRecordAssemblyForTest(t, store.durablePath, jobID, "cloud_resolved_assembly", func(rec map[string]any, m map[string]any) {
			rec["input_body_artifact_ids"] = []string{legacyBodyID}
			m["version"] = 2
			delete(m, "inputs")
			delete(m, "wire_dialect")
			delete(m, "provider_binding_id")
			delete(m, "target_synthesis_model_id")
			m["image_reference"] = map[string]any{
				"artifact_id": "legacy-ref",
				"mime_type":   "image/png",
				"bytes":       base64.StdEncoding.EncodeToString(legacyPayload),
			}
		})

		reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(statePath)
		if err != nil {
			t.Fatalf("reopen Cloud v2 receipt store: %v", err)
		}
		if !reopenedStore.recoveryIncomplete {
			t.Fatal("retired Cloud v2 with receipt did not trigger record quarantine / recoveryIncomplete")
		}
		diags := reopenedStore.IsolationDiagnostics()
		if len(diags) != 1 || diags[0].ReasonCode != scenarioJobRecordQuarantinedReason || diags[0].RecordID != jobID {
			t.Fatalf("retired Cloud v2 receipt diagnostics = %+v, want 1 quarantined record for %q", diags, jobID)
		}
		if _, ok := reopenedStore.cloudResolvedAssembly(jobID); ok {
			t.Fatal("retired Cloud v2 receipt assembly leaked into live store")
		}
		if reopenedStore.startExecution(jobID) {
			t.Fatal("retired Cloud v2 receipt job allowed blind re-dispatch")
		}
		rewritten, err := inspectScenarioJobRowsForTest(reopenedStore.durablePath)
		if err != nil {
			t.Fatal(err)
		}
		assertNoRawMediaBytesInJSON(t, "rewritten live snapshot after Cloud v2 receipt quarantine", rewritten, legacyPayload)

		// Restarted service treats quarantined v2 record as absent and never replays upstream creates.
		f.service.scenarioJobs = reopenedStore
		reopenedBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		f.service.SetRuntimeArtifactStore(reopenedBodies)
		if _, err := f.service.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: jobID}); status.Code(err) != codes.NotFound {
			t.Fatalf("GetScenarioJob on quarantined Cloud v2 record = %v, want NotFound", err)
		}
		if creates.Load() != 1 {
			t.Fatalf("quarantined Cloud v2 record replayed create: creates=%d", creates.Load())
		}
	})

	t.Run("local_v4_isolates_cleanly_strips_raw_bytes_and_preserves_healthy_v5", func(t *testing.T) {
		root := t.TempDir()
		statePath := filepath.Join(root, "local-state.json")
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		artifactRoot := filepath.Join(root, "artifacts")
		diskBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		svc := newTestService(nil)
		svc.scenarioJobs = store
		svc.SetRuntimeArtifactStore(diskBodies)
		installLocalAppImageArtifactTestExecution(t, svc, "cutover-v4-legacy")
		host := &localImageHostStub{entered: make(chan struct{}), allowStart: make(chan struct{})}
		t.Cleanup(func() { closeOnce(host.allowStart) })
		svc.SetLocalImageExecutionHost(host)

		payloadV4 := distinctiveCutoverPNG(t, 21)
		payloadV5 := distinctiveCutoverPNG(t, 22)
		upV4, err := svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{Bytes: payloadV4, MimeType: "image/png"})
		if err != nil {
			t.Fatal(err)
		}
		upV5, err := svc.UploadLocalAppArtifact(localAppArtifactUploadContext(), &runtimev1.UploadLocalAppArtifactRequest{Bytes: payloadV5, MimeType: "image/png"})
		if err != nil {
			t.Fatal(err)
		}
		submitCtx := localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)

		// First submit and complete a healthy v5 sibling job.
		closeOnce(host.allowStart)
		respV5, err := svc.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "healthy v5", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, upV5.GetArtifactId())}},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		healthyV5ID := respV5.GetJob().GetJobId()
		_ = waitForScenarioJobTerminalForLocalTextTest(t, svc, healthyV5ID)
		waitCompletedScenarioJobCleanup(t, svc, healthyV5ID)

		// Now submit a second job held in-flight, snapshot to restart dir, and downgrade it to Local v4 with raw bytes!
		host2 := &localImageHostStub{entered: make(chan struct{}), allowStart: make(chan struct{}), allowCancelExit: make(chan struct{})}
		t.Cleanup(func() { closeOnce(host2.allowStart); closeOnce(host2.allowCancelExit) })
		svc.SetLocalImageExecutionHost(host2)
		respV4, err := svc.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "legacy v4", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, upV4.GetArtifactId())}},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		<-host2.entered
		legacyV4ID := respV4.GetJob().GetJobId()
		asmV4, _ := store.resolvedAssembly(legacyV4ID)
		v4BodyID := asmV4.Inputs[0].CustodyBodyID

		restartRoot := t.TempDir()
		restartState := filepath.Join(restartRoot, "local-state.json")
		restartDir := filepath.Join(restartRoot, scenarioJobDiskStoreDirName)
		if err := os.MkdirAll(restartDir, 0o700); err != nil {
			t.Fatal(err)
		}
		snap, err := inspectScenarioJobRowsForTest(store.durablePath)
		if err != nil {
			t.Fatal(err)
		}
		restartDurable := filepath.Join(restartDir, scenarioJobDiskStoreFileName)
		if err := seedScenarioJobRowsForTest(restartDurable, snap); err != nil {
			t.Fatal(err)
		}
		mutateDiskScenarioRecordAssemblyForTest(t, restartDurable, legacyV4ID, "resolved_assembly", func(_ map[string]any, m map[string]any) {
			m["version"] = 4
			delete(m, "inputs")
			if reqMap, ok := m["request"].(map[string]any); ok {
				reqMap["binary_input"] = base64.StdEncoding.EncodeToString(payloadV4)
				reqMap["reference_input"] = base64.StdEncoding.EncodeToString(payloadV4)
			}
			if lp, ok := m["load_plan"].(map[string]any); ok {
				if img, ok := lp["image"].(map[string]any); ok {
					if rp, ok := img["request_plan"].(map[string]any); ok {
						rp["source_image"] = base64.StdEncoding.EncodeToString(payloadV4)
					}
				}
			}
		})

		restartBodies, err := runtimeartifact.NewDiskStore(filepath.Join(restartRoot, "artifacts"))
		if err != nil {
			t.Fatal(err)
		}
		owner := &runtimeartifact.ArtifactOwner{
			SubjectUserID:        "account-1",
			RegisteredAppSubject: "principal-1",
			AppID:                "nimi.realm-persona-studio",
		}
		reserveAndStageJobBodyForTest(t, restartBodies, legacyV4ID, v4BodyID, owner, "image/png", payloadV4)

		_, _, _ = store.requestCancel(legacyV4ID, "test shutdown")
		closeOnce(host2.allowCancelExit)
		waitScenarioJobWorkExit(t, store, legacyV4ID)

		reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(restartState)
		if err != nil {
			t.Fatalf("reopen legacy Local v4 store: %v", err)
		}
		if !reopenedStore.recoveryIncomplete {
			t.Fatal("retired Local v4 record did not trigger quarantine / recoveryIncomplete")
		}
		diags := reopenedStore.IsolationDiagnostics()
		if len(diags) != 1 || diags[0].ReasonCode != scenarioJobRecordQuarantinedReason || diags[0].RecordID != legacyV4ID {
			t.Fatalf("retired Local v4 diagnostics = %+v, want 1 quarantined record for %q", diags, legacyV4ID)
		}
		if _, ok := reopenedStore.get(legacyV4ID); ok {
			t.Fatalf("retired Local v4 record leaked into live store")
		}
		if reopenedStore.startExecution(legacyV4ID) {
			t.Fatal("retired Local v4 allowed blind re-dispatch")
		}
		gotV5, ok := reopenedStore.get(healthyV5ID)
		if !ok || gotV5.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("healthy sibling v5 job affected by v4 quarantine: %+v ok=%v", gotV5, ok)
		}
		rewritten, err := inspectScenarioJobRowsForTest(reopenedStore.durablePath)
		if err != nil {
			t.Fatal(err)
		}
		assertNoRawMediaBytesInJSON(t, "rewritten Local snapshot after v4 quarantine", rewritten, payloadV4)
	})

	t.Run("external_v0_and_v1_without_receipt_quarantine_cleanly", func(t *testing.T) {
		for _, tc := range []struct {
			name    string
			version any // nil -> omit "version" (v0); 1 -> explicit v1
		}{
			{name: "versionless_v0", version: nil},
			{name: "explicit_v1", version: 1},
		} {
			t.Run(tc.name, func(t *testing.T) {
				root := t.TempDir()
				statePath := filepath.Join(root, "local-state.json")
				store, err := newScenarioJobStoreForLocalStatePath(statePath)
				if err != nil {
					t.Fatal(err)
				}
				artifactRoot := filepath.Join(root, "artifacts")
				diskBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
				if err != nil {
					t.Fatal(err)
				}
				svc := newTestService(nil)
				svc.scenarioJobs = store
				svc.SetRuntimeArtifactStore(diskBodies)

				head := &runtimev1.ScenarioRequestHead{AppId: "app.ext.legacy", SubjectUserId: "acct-ext-legacy"}
				jobID := "job-ext-legacy-" + tc.name
				payload := distinctiveCutoverPNG(t, 31)
				now := time.Now().UTC()

				extJob := &runtimev1.ScenarioJob{
					JobId:             jobID,
					Head:              cloneScenarioHead(head),
					ScenarioType:      runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
					ExecutionMode:     runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
					RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
					Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
					SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED,
					ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
					TraceId:           "trace-" + jobID,
				}
				extAsm := &externalResolvedAssembly{
					Version:   externalResolvedAssemblyVersion,
					AccountID: head.GetSubjectUserId(),
					Capture: &externalexec.ExternalExecutionCapture{
						ExecutorID:         "exec-legacy",
						ResolvedOrigin:     "http://127.0.0.1:8188",
						AdapterKind:        externalexec.AdapterComfyUIServer,
						Locality:           externalexec.LocalitySameHost,
						AuthKind:           externalexec.AuthNone,
						TargetID:           "wf-legacy",
						CapabilityContract: "image.generate",
						Media:              &externalexec.MediaJobCapture{FrozenAPIPromptJSON: `{"1":{"class_type":"SaveImage"}}`},
					},
					Receipt:        &externalexec.ExternalJobReceipt{RemoteJobID: "pending-unacked", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN},
					ReceiptPending: true,
				}
				slots := makeJobBodySlotsForTest(jobID+"-in", 1, int64(len(payload)))
				bodyID := slots[0].ArtifactID
				captureRec := &scenarioJobRecord{job: cloneScenarioJob(extJob), externalAssembly: extAsm, createdAt: now, updatedAt: now}
				_, release := store.captureRowScope(context.Background(), extJob)
				if err := svc.admitScenarioCaptureRow(captureRec, slots); err != nil {
					release()
					t.Fatal(err)
				}
				stageBytesIntoJobBodyForTest(t, diskBodies, jobID, bodyID, runtimeArtifactOwner(head), "image/png", payload)
				if _, created, err := store.createOwnedAndBindCapturedInputsWithCustodyModeChecked(extJob, nil, nil, "", nil, nil, extAsm, false, nil, nil); err != nil || !created {
					release()
					t.Fatalf("create external fixture: created=%v err=%v", created, err)
				}
				release()
				if _, _, err := store.transition(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil {
					t.Fatal(err)
				}

				mutateDiskScenarioRecordAssemblyForTest(t, store.durablePath, jobID, "external_resolved_assembly", func(_ map[string]any, m map[string]any) {
					if tc.version == nil {
						delete(m, "version")
					} else {
						m["version"] = tc.version
					}
					delete(m, "inputs")
				})

				reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(statePath)
				if err != nil {
					t.Fatalf("reopen legacy external %s store: %v", tc.name, err)
				}
				if !reopenedStore.recoveryIncomplete {
					t.Fatalf("retired external %s record did not trigger quarantine / recoveryIncomplete", tc.name)
				}
				if _, ok := reopenedStore.get(jobID); ok {
					t.Fatalf("retired external %s record leaked into live store", tc.name)
				}
				if reopenedStore.startExecution(jobID) {
					t.Fatalf("retired external %s allowed blind re-dispatch", tc.name)
				}
			})
		}
	})

	t.Run("external_v0_and_v1_with_receipt_quarantine_and_block_replay", func(t *testing.T) {
		for _, tc := range []struct {
			name    string
			version any
		}{
			{name: "versionless_v0", version: nil},
			{name: "explicit_v1", version: 1},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var promptPosts atomic.Int32
				var historyPolls atomic.Int32
				var readyToComplete atomic.Bool
				outPNG := distinctiveCutoverPNG(t, 32)
				upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					switch {
					case r.URL.Path == "/object_info":
						w.Header().Set("Content-Type", "application/json")
						_, _ = w.Write([]byte(e2eDefaultComfyObjectInfo()))
					case r.URL.Path == "/ws":
						conn, err := upgrader.Upgrade(w, r, nil)
						if err != nil {
							return
						}
						_ = conn.Close()
					case r.Method == http.MethodPost && r.URL.Path == "/prompt":
						promptPosts.Add(1)
						w.Header().Set("Content-Type", "application/json")
						_, _ = w.Write([]byte(`{"prompt_id":"legacy-ext-obs-1","number":1,"node_errors":{}}`))
					case strings.HasPrefix(r.URL.Path, "/history/"):
						pid := strings.TrimPrefix(r.URL.Path, "/history/")
						historyPolls.Add(1)
						w.Header().Set("Content-Type", "application/json")
						if !readyToComplete.Load() {
							_, _ = w.Write([]byte(`{}`))
							return
						}
						_, _ = fmt.Fprintf(w, `{"%s":{"status":{"completed":true,"status_str":"success"},"outputs":{"9":{"images":[{"filename":"legacy_obs_out.png","subfolder":"","type":"output"}]}}}}`, pid)
					case r.URL.Path == "/view":
						w.Header().Set("Content-Type", "image/png")
						_, _ = w.Write(outPNG)
					default:
						http.NotFound(w, r)
					}
				}))
				defer srv.Close()

				stack := newE2EStack(t, nil)
				artifactRoot := filepath.Join(stack.dir, "artifacts")
				diskBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
				if err != nil {
					t.Fatal(err)
				}
				stack.aiSvc.SetRuntimeArtifactStore(diskBodies)

				desktopCtx := e2eDesktopPrincipalContext("acct-obs")
				ownerCtx := scenarioJobUserContext("app.obs", "acct-obs")
				execResp, err := stack.extSvc.CreateExternalExecutor(desktopCtx, &runtimev1.CreateExternalExecutorRequest{
					DisplayName: "Obs ComfyUI",
					AdapterKind: runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER,
					Locality:    runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST,
					BaseUrl:     srv.URL,
					AuthKind:    runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE,
				})
				if err != nil {
					t.Fatal(err)
				}
				execID := execResp.GetExecutor().GetExecutorId()
				targetID := e2eSaveBasicComfyTarget(t, stack.extSvc, desktopCtx, execID)

				submitCtx := executionintent.WithIntent(ownerCtx, executionintent.Intent{
					CapabilityContract:  aicapabilities.ImageGenerate,
					Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
					ExternalExecutorRef: execID,
					ExternalTargetRef:   targetID,
				})
				submitted, err := stack.aiSvc.SubmitScenarioJob(submitCtx, &runtimev1.SubmitScenarioJobRequest{
					Head:         &runtimev1.ScenarioRequestHead{AppId: "app.obs", SubjectUserId: "acct-obs"},
					ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
					Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
						ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "legacy receipt obs"},
					}},
				})
				if err != nil {
					t.Fatal(err)
				}
				jobID := submitted.GetJob().GetJobId()

				// Wait until receipt is durably published (and worker has yielded or is polling /history).
				deadline := time.Now().Add(5 * time.Second)
				for {
					asm, ok := stack.aiSvc.scenarioJobs.externalResolvedAssembly(jobID)
					if ok && asm != nil && asm.Receipt != nil && !asm.ReceiptPending && historyPolls.Load() > 0 {
						break
					}
					if time.Now().After(deadline) {
						t.Fatal("timed out waiting for external receipt publication")
					}
					time.Sleep(10 * time.Millisecond)
				}
				// Stop original worker cleanly so we can snapshot and simulate restart.
				if err := stack.aiSvc.DrainRuntimeJobs(context.Background()); err != nil {
					t.Fatal(err)
				}
				if promptPosts.Load() != 1 {
					t.Fatalf("initial prompt POSTs = %d, want 1", promptPosts.Load())
				}

				// Downgrade persisted external assembly to legacy v0/v1 while preserving valid Receipt.
				legacyBodyID := jobID + "-in-0"
				reserveAndStageJobBodyForTest(t, diskBodies, jobID, legacyBodyID, &runtimeartifact.ArtifactOwner{AppID: "app.obs", SubjectUserID: "acct-obs"}, "image/png", outPNG)
				mutateDiskScenarioRecordAssemblyForTest(t, stack.aiSvc.scenarioJobs.durablePath, jobID, "external_resolved_assembly", func(rec map[string]any, m map[string]any) {
					rec["input_body_artifact_ids"] = []string{legacyBodyID}
					if tc.version == nil {
						delete(m, "version")
					} else {
						m["version"] = tc.version
					}
					delete(m, "inputs")
				})

				reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(stack.localStatePath)
				if err != nil {
					t.Fatalf("reopen legacy external %s receipt store: %v", tc.name, err)
				}
				if !reopenedStore.recoveryIncomplete {
					t.Fatalf("retired external %s receipt did not trigger quarantine / recoveryIncomplete", tc.name)
				}
				if _, ok := reopenedStore.externalResolvedAssembly(jobID); ok {
					t.Fatalf("retired external %s receipt assembly leaked into live store", tc.name)
				}
				if reopenedStore.startExecution(jobID) {
					t.Fatalf("retired external %s receipt job allowed blind re-dispatch", tc.name)
				}
				if promptPosts.Load() != 1 {
					t.Fatalf("retired external %s replayed POST /prompt: count=%d", tc.name, promptPosts.Load())
				}
			})
		}
	})

	t.Run("unknown_future_assembly_version_still_quarantines", func(t *testing.T) {
		root := t.TempDir()
		statePath := filepath.Join(root, "local-state.json")
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		svc := newTestService(nil)
		svc.scenarioJobs = store
		if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1",
			appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent("image.generate"))); err != nil {
			t.Fatal(err)
		}
		svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedImageExecutionForTest(t, "cutover-future-ver")})
		host := &localImageHostStub{}
		svc.SetLocalImageExecutionHost(host)

		resp, err := svc.SubmitLocalAppScenarioJob(
			localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
			&runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
					ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "future version test"},
				},
			},
		)
		if err != nil {
			t.Fatal(err)
		}
		jobID := resp.GetJob().GetJobId()
		_ = waitForScenarioJobTerminalForLocalTextTest(t, svc, jobID)
		waitCompletedScenarioJobCleanup(t, svc, jobID)

		mutateDiskScenarioRecordAssemblyForTest(t, store.durablePath, jobID, "resolved_assembly", func(_ map[string]any, m map[string]any) {
			m["version"] = 999
		})

		reopened, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(statePath)
		if err != nil {
			t.Fatalf("reopen corrupt future version store: %v", err)
		}
		if !reopened.recoveryIncomplete {
			t.Fatal("unknown future assembly version 999 did not trigger quarantine / recoveryIncomplete")
		}
		if _, ok := reopened.get(jobID); ok {
			t.Fatal("quarantined version 999 record remained active in store")
		}
	})
}
