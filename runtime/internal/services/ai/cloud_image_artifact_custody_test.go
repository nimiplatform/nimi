package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
)

func cloudImageArtifactFixture(t *testing.T) (managedCloudScenarioTestFixture, context.Context) {
	return cloudImageArtifactProviderFixture(t, "gemini", "gemini-3.1-flash-image", "https://generativelanguage.googleapis.com/v1beta")
}

func cloudImageArtifactProviderFixture(t *testing.T, provider, model, endpoint string) (managedCloudScenarioTestFixture, context.Context) {
	t.Helper()
	f := newManagedCloudScenarioTestFixture(t, provider, model, endpoint, Config{})
	intent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "image.generate",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target:       cloudModelTargetForDescriptor(f.descriptor, "image.generate"),
		}},
	}
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig("nimi.realm-persona-studio", intent)); err != nil {
		t.Fatal(err)
	}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: "nimi.realm-persona-studio", RegisteredAppSubject: "protected-app-principal",
		Operation:      accountservice.LocalAppOperationScenarioJobSubmit,
		AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
	})
	return f, ctx
}

func TestCloudOwnedImageCaptureSurvivesOriginalRemovalAndStoreReopen(t *testing.T) {
	for _, target := range []struct{ provider, model, endpoint string }{{"gemini", "gemini-3.1-flash-image", "https://generativelanguage.googleapis.com/v1beta"}, {"flux", "flux-3-image", "https://api.bfl.ai"}, {"flux", "flux-3-image-klein", "https://api.bfl.ai"}} {
		t.Run(target.model, func(t *testing.T) {
			f, ctx := cloudImageArtifactProviderFixture(t, target.provider, target.model, target.endpoint)
			statePath := filepath.Join(t.TempDir(), "state.json")
			store, err := newScenarioJobStoreForLocalStatePath(statePath)
			if err != nil {
				t.Fatal(err)
			}
			f.service.scenarioJobs = store
			host := newControlledRemoteMediaHost(false)
			f.service.remoteMediaHost = host
			t.Cleanup(func() { closeOnce(host.release) })
			payload := l1CarrierPNGBytes(t)
			owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
			putImageArtifactRecordForTest(t, f.service, "owned-image", owner, "image/png", payload)
			response, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "make the bag green",
					Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "owned-image")},
				},
			}})
			if err != nil {
				t.Fatal(err)
			}
			<-host.started
			jobID := response.GetJob().GetJobId()
			assembly, ok := f.service.scenarioJobs.cloudResolvedAssembly(jobID)
			if !ok || assembly == nil {
				t.Fatal("Job lacks durable Cloud capture")
			}
			refs := cloudInputsForSlot(assembly, cloudSlotImageReference)
			if len(refs) != 1 || refs[0].ArtifactID != "owned-image" || refs[0].MIMEType != "image/png" || refs[0].CustodyBodyID == "" {
				t.Fatalf("image capture=%+v", refs)
			}
			media, err := f.service.openResolvedAssemblyMedia(jobID, "cloud", assembly.Inputs, nil)
			if err != nil {
				t.Fatal(err)
			}
			capturedBytes, err := media.Bytes(context.Background(), refs[0])
			if err != nil || string(capturedBytes) != string(payload) {
				t.Fatalf("image capture bytes err=%v", err)
			}
			// The input custody store no longer has the original record. Rehydrating the
			// execution must use the durable JobBodyStore snapshot, never look up mutable input truth.
			if err := f.service.runtimeArtifacts.Delete("owned-image"); err != nil {
				t.Fatal(err)
			}
			reopened := cloneScenarioJobStoreForReopenTest(t, store)
			retained, ok := reopened.cloudResolvedAssembly(jobID)
			if !ok {
				t.Fatal("reopened Job missing")
			}
			effective, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(retained)
			if err != nil {
				t.Fatal(err)
			}
			reopenedMedia, err := f.service.openResolvedAssemblyMedia(jobID, "cloud", effective.resolvedAssembly.Inputs, nil)
			if err != nil {
				t.Fatal(err)
			}
			gotBytes, err := reopenedMedia.Bytes(context.Background(), refs[0])
			if err != nil || string(gotBytes) != string(payload) {
				t.Fatalf("reopened content changed: err=%v", err)
			}
			gotBytes[0] ^= 0xff
			gotBytesAgain, err := reopenedMedia.Bytes(context.Background(), refs[0])
			if err != nil || string(gotBytesAgain) != string(payload) {
				t.Fatalf("restored content aliases stored capture: err=%v", err)
			}
			closeOnce(host.release)
			terminal := waitForScenarioJobTerminalForLocalTextTest(t, f.service, response.GetJob().GetJobId())
			if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
				t.Fatalf("terminal=%v", terminal)
			}
			waitCompletedScenarioJobCleanup(t, f.service, response.GetJob().GetJobId())
		})
	}
}

func TestCloudOwnedImageRejectsForeignAndWrongMimeBeforeJob(t *testing.T) {
	for _, target := range []struct{ provider, model, endpoint string }{{"gemini", "gemini-3.1-flash-image", "https://generativelanguage.googleapis.com/v1beta"}, {"flux", "flux-3-image", "https://api.bfl.ai"}, {"flux", "flux-3-image-klein", "https://api.bfl.ai"}} {
		t.Run(target.model, func(t *testing.T) {
			f, ctx := cloudImageArtifactProviderFixture(t, target.provider, target.model, target.endpoint)
			owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
			foreign := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "another-app", AppID: owner.AppID}
			putImageArtifactRecordForTest(t, f.service, "foreign-image", foreign, "image/png", l1CarrierPNGBytes(t))
			putImageArtifactRecordForTest(t, f.service, "wrong-mime", owner, "image/jpeg", l1CarrierPNGBytes(t))
			putImageArtifactRecordForTest(t, f.service, "truncated-image", owner, "image/png", l1CarrierPNGBytes(t)[:33])
			for _, tc := range []struct {
				id     string
				code   codes.Code
				reason runtimev1.ReasonCode
			}{
				{"missing-image", codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN},
				{"foreign-image", codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN},
				{"wrong-mime", codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH},
				{"truncated-image", codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH},
			} {
				response, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
					ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
						Prompt: "edit",
						Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, tc.id)},
					},
				}})
				if response != nil {
					t.Fatalf("rejected image returned Job: %v", response)
				}
				assertLocalAppTextCandidateError(t, err, tc.code, tc.reason)
			}
			if len(f.service.scenarioJobs.jobs) != 0 {
				t.Fatal("invalid image created Jobs")
			}
		})
	}
}

type countedCloudCaptureStore struct {
	*runtimeartifact.MemoryStore
	opens atomic.Int32
}

func (s *countedCloudCaptureStore) Open(ctx context.Context, id string) (*runtimeartifact.ArtifactSource, bool) {
	if id == "owned-image" {
		s.opens.Add(1)
	}
	return s.MemoryStore.Open(ctx, id)
}

func (s *countedCloudCaptureStore) OpenChecked(ctx context.Context, id string, check func(runtimeartifact.ArtifactRecord) error) (*runtimeartifact.ArtifactSource, error) {
	if id == "owned-image" {
		s.opens.Add(1)
	}
	return s.MemoryStore.OpenChecked(ctx, id, check)
}

func TestCloudActionLookupAvoidsRecaptureWithoutWholeRowReservation(t *testing.T) {
	f, ctx := cloudImageArtifactFixture(t)
	store, err := newScenarioJobStoreForLocalStatePath(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	f.service.scenarioJobs = store
	bodies := &countedCloudCaptureStore{MemoryStore: runtimeartifact.NewMemoryStore()}
	f.service.SetRuntimeArtifactStore(bodies)
	host := newControlledRemoteMediaHost(true)
	f.service.SetRemoteMediaExecutionHost(host)
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
	putImageArtifactRecordForTest(t, f.service, "owned-image", owner, "image/png", l1CarrierPNGBytes(t))
	request := func(id string) *runtimev1.SubmitLocalAppScenarioJobRequest {
		return &runtimev1.SubmitLocalAppScenarioJobRequest{ClientSubmissionId: id, Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "edit",
			Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "owned-image")},
		}}}
	}
	first, err := f.service.SubmitLocalAppScenarioJob(ctx, request("first-action"))
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-host.started:
	case <-time.After(3 * time.Second):
		t.Fatal("first admitted work did not reach Host")
	}
	id := first.GetJob().GetJobId()
	defer func() {
		_, _, _ = store.requestCancel(id, "fixture done")
		closeOnce(host.allowCancelExit)
		waitCompletedScenarioJobCleanup(t, f.service, id)
	}()
	before := bodies.opens.Load()
	retry, err := f.service.SubmitLocalAppScenarioJob(ctx, request("first-action"))
	if err != nil || retry.GetJob().GetJobId() != id || bodies.opens.Load() != before {
		t.Fatal("known action did not remain a pure lookup")
	}
	response, err := f.service.SubmitLocalAppScenarioJob(ctx, request("second-action"))
	if err != nil || response.GetJob().GetJobId() == id || bodies.opens.Load() <= before {
		t.Fatalf("independent action was blocked by future result reservation: %v", err)
	}
	secondID := response.GetJob().GetJobId()
	_, _, _ = store.requestCancel(secondID, "fixture done")
	f.service.releaseCloudCredentialCustodyForJob(secondID)
	closeOnce(host.allowCancelExit)
	waitCompletedScenarioJobCleanup(t, f.service, secondID)
}

func TestCloudOrderedOwnedImagesCaptureAndRecovery(t *testing.T) {
	for _, model := range []string{"gemini-3.1-flash-image", "gemini-3-pro-image"} {
		t.Run(model, func(t *testing.T) { testCloudOrderedOwnedImagesCaptureAndRecovery(t, model) })
	}
}

func testCloudOrderedOwnedImagesCaptureAndRecovery(t *testing.T, model string) {
	f, ctx := cloudImageArtifactProviderFixture(t, "gemini", model, "https://generativelanguage.googleapis.com/v1beta")
	store, err := newScenarioJobStoreForLocalStatePath(filepath.Join(t.TempDir(), "jobs.json"))
	if err != nil {
		t.Fatal(err)
	}
	f.service.scenarioJobs = store
	host := newControlledRemoteMediaHost(false)
	f.service.remoteMediaHost = host
	t.Cleanup(func() { closeOnce(host.release) })
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
	payload := l1CarrierPNGBytes(t)
	for _, id := range []string{"first", "second", "third"} {
		putImageArtifactRecordForTest(t, f.service, id, owner, "image/png", payload)
	}
	foreign := *owner
	foreign.RegisteredAppSubject = "other-app"
	putImageArtifactRecordForTest(t, f.service, "foreign", &foreign, "image/png", payload)
	gif, err := base64.StdEncoding.DecodeString("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
	if err != nil {
		t.Fatal(err)
	}
	putImageArtifactRecordForTest(t, f.service, "gif-portrait", owner, "image/gif", gif)
	submit := func(ids ...string) (*runtimev1.SubmitLocalAppScenarioJobResponse, error) {
		inputs := make([]*runtimev1.MediaInputItem, 0, len(ids))
		for _, id := range ids {
			inputs = append(inputs, mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id))
		}
		return f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "combine both references", Inputs: inputs,
			}},
		})
	}
	response, err := submit("first", "foreign")
	if response != nil || len(store.jobs) != 0 {
		t.Fatal("foreign second reference produced a job")
	}
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
	response, err = submit("gif-portrait", "second")
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
	if response != nil || len(store.jobs) != 0 {
		t.Fatal("an unsupported GIF reference produced a Job")
	}
	tooMany := make([]string, 65)
	for i := range tooMany {
		tooMany[i] = "first"
	}
	response, err = submit(tooMany...)
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	if response != nil || len(store.jobs) != 0 {
		t.Fatal("excessive reference count published a Job")
	}
	order := []string{"third", "first", "second"}
	response, err = submit(order...)
	if err != nil {
		t.Fatal(err)
	}
	<-host.started
	for _, id := range order {
		if err := f.service.runtimeArtifacts.Delete(id); err != nil {
			t.Fatal(err)
		}
	}
	jobID := response.GetJob().GetJobId()
	retained, ok := cloneScenarioJobStoreForReopenTest(t, store).cloudResolvedAssembly(jobID)
	if !ok {
		t.Fatal("missing durable capture")
	}
	effective, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(retained)
	if err != nil {
		t.Fatal(err)
	}
	refs := cloudInputsForSlot(effective.resolvedAssembly, cloudSlotOrderedImageReference)
	if len(refs) != len(order) {
		t.Fatal("incomplete recovered references")
	}
	reopenedMedia, err := f.service.openResolvedAssemblyMedia(jobID, "cloud", effective.resolvedAssembly.Inputs, nil)
	if err != nil {
		t.Fatal(err)
	}
	for idx, reference := range refs {
		gotBytes, err := reopenedMedia.Bytes(context.Background(), reference)
		if err != nil || reference.ArtifactID != order[idx] || string(gotBytes) != string(payload) {
			t.Fatalf("recovered reference %d differs from the ordered input: err=%v", idx, err)
		}
	}
	retained.Inputs[0], retained.Inputs[1] = retained.Inputs[1], retained.Inputs[0]
	if _, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(retained); err == nil {
		t.Fatal("accepted reordered capture")
	}
	closeOnce(host.release)
	if terminal := waitForScenarioJobTerminalForLocalTextTest(t, f.service, jobID); terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("ordered image job failed: %v", terminal)
	}
	waitCompletedScenarioJobCleanup(t, f.service, jobID)
}

func distinctLargePNGForTest(t *testing.T, seed int64, side int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, side, side))
	rng := rand.New(rand.NewSource(seed))
	for y := 0; y < side; y++ {
		for x := 0; x < side; x++ {
			img.SetNRGBA(x, y, color.NRGBA{
				R: uint8(rng.Intn(256)),
				G: uint8(rng.Intn(256)),
				B: uint8(rng.Intn(256)),
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode test png: %v", err)
	}
	return buf.Bytes()
}

func TestGemini14ImageAsyncJobUsesJobBodyStoreKeepsJournalTinyAndCleansUp(t *testing.T) {
	const imageCount = 14
	rawImages := make([][]byte, imageCount)
	expectedB64 := make([]string, imageCount)
	var totalRawBytes int64
	for i := 0; i < imageCount; i++ {
		rawImages[i] = distinctLargePNGForTest(t, int64(100+i), 256)
		expectedB64[i] = base64.StdEncoding.EncodeToString(rawImages[i])
		totalRawBytes += int64(len(rawImages[i]))
	}
	if totalRawBytes < 2<<20 {
		t.Fatalf("test fixture too small (%d bytes); need multi-MiB input set", totalRawBytes)
	}

	outputPNG := l1CarrierPNGBytes(t)
	var providerCalls atomic.Int32
	providerGate := make(chan struct{})
	providerEntered := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.Contains(r.URL.Path, ":generateContent") {
			t.Errorf("unexpected provider call: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		select {
		case providerEntered <- struct{}{}:
		default:
		}
		<-providerGate
		providerCalls.Add(1)
		var body struct {
			Contents []struct {
				Parts []struct {
					Text       string `json:"text"`
					InlineData *struct {
						MIMEType string `json:"mimeType"`
						Data     string `json:"data"`
					} `json:"inlineData"`
				} `json:"parts"`
			} `json:"contents"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode Gemini request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if len(body.Contents) != 1 || len(body.Contents[0].Parts) != 1+imageCount {
			t.Errorf("unexpected Gemini parts count: %+v", len(body.Contents[0].Parts))
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		for i := 0; i < imageCount; i++ {
			part := body.Contents[0].Parts[i+1]
			if part.InlineData == nil || part.InlineData.MIMEType != "image/png" || part.InlineData.Data != expectedB64[i] {
				t.Errorf("Gemini inlineData[%d] mismatch or out of order", i)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"candidates": []any{
				map[string]any{
					"finishReason": "STOP",
					"content": map[string]any{
						"parts": []any{
							map[string]any{
								"inlineData": map[string]any{
									"mimeType": "image/png",
									"data":     base64.StdEncoding.EncodeToString(outputPNG),
								},
							},
						},
					},
				},
			},
		})
	}))
	defer server.Close()
	t.Cleanup(func() { closeOnce(providerGate) })

	f := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-3.1-flash-image", server.URL+"/v1beta", Config{AllowLoopbackEndpoint: true})
	intent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "image.generate",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target:       cloudModelTargetForDescriptor(f.descriptor, "image.generate"),
		}},
	}
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig("nimi.realm-persona-studio", intent)); err != nil {
		t.Fatal(err)
	}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: "nimi.realm-persona-studio", RegisteredAppSubject: "protected-app-principal",
		Operation:      accountservice.LocalAppOperationScenarioJobSubmit,
		AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
	})

	stateRoot := t.TempDir()
	statePath := filepath.Join(stateRoot, "local-state.json")
	jobStore, err := newScenarioJobStoreForLocalStatePath(statePath)
	if err != nil {
		t.Fatal(err)
	}
	diskBodies, err := runtimeartifact.NewDiskStore(filepath.Join(stateRoot, "runtime-artifacts"))
	if err != nil {
		t.Fatal(err)
	}
	f.service.scenarioJobs = jobStore
	f.service.SetRuntimeArtifactStore(diskBodies)

	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
	inputIDs := make([]string, imageCount)
	mediaInputs := make([]*runtimev1.MediaInputItem, 0, imageCount)
	for i := 0; i < imageCount; i++ {
		inputIDs[i] = "gemini-ref-" + string(rune('a'+i))
		putImageArtifactRecordForTest(t, f.service, inputIDs[i], owner, "image/png", rawImages[i])
		mediaInputs = append(mediaInputs, mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, inputIDs[i]))
	}

	resp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "combine all 14 references",
				Inputs: mediaInputs,
			},
		},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob 14 images: %v", err)
	}
	jobID := resp.GetJob().GetJobId()

	select {
	case <-providerEntered:
	case <-time.After(5 * time.Second):
		t.Fatal("14-image Gemini job did not reach provider")
	}

	// 1. Assert scenario-jobs.json stays tiny (< 64 KiB) despite > 2 MiB of raw input images.
	journalStat, err := os.Stat(jobStore.durablePath)
	if err != nil {
		t.Fatalf("stat scenario-jobs.json: %v", err)
	}
	if journalStat.Size() >= 64<<10 {
		t.Fatalf("scenario-jobs.json bloated to %d bytes for %d bytes of inputs; want < 64 KiB", journalStat.Size(), totalRawBytes)
	}

	// 2. Delete ALL 14 caller original artifacts while Job is in flight.
	for _, origID := range inputIDs {
		if err := diskBodies.Delete(origID); err != nil {
			t.Fatalf("delete caller artifact %q: %v", origID, err)
		}
	}

	// 3. Verify metadata-only storage, private visibility, and Runtime restart survival.
	assembly, ok := jobStore.cloudResolvedAssembly(jobID)
	refs := cloudInputsForSlot(assembly, cloudSlotOrderedImageReference)
	if !ok || len(refs) != imageCount {
		t.Fatalf("expected %d ordered image references, got %d", imageCount, len(refs))
	}
	jobBodyIDs := make([]string, imageCount)
	for i, ref := range refs {
		if ref.CustodyBodyID == "" || ref.SizeBytes != int64(len(rawImages[i])) {
			t.Fatalf("ref[%d] not stored via JobBodyStore metadata: %+v", i, ref)
		}
		jobBodyIDs[i] = ref.CustodyBodyID
		// Private input bodies MUST NOT be publicly readable via Store.Open.
		if src, visible := diskBodies.Open(context.Background(), ref.CustodyBodyID); visible {
			_ = src.Body.Close()
			t.Fatalf("private input body %q leaked to public Store.Open", ref.CustodyBodyID)
		}
	}

	// Reopen DiskStore on the same directory (read-only verification of on-disk persistence)
	// AND verify metadata reload from a cloned scenario-jobs.json snapshot after caller Delete.
	reopenedDisk, err := runtimeartifact.NewDiskStore(filepath.Join(stateRoot, "runtime-artifacts"))
	if err != nil {
		t.Fatal(err)
	}
	reopenedJobs := cloneScenarioJobStoreForReopenTest(t, jobStore)
	reopenedAssembly, ok := reopenedJobs.cloudResolvedAssembly(jobID)
	reopenedRefs := cloudInputsForSlot(reopenedAssembly, cloudSlotOrderedImageReference)
	if !ok || len(reopenedRefs) != imageCount {
		t.Fatalf("reopened snapshot lost ordered image references: ok=%v got=%d", ok, len(reopenedRefs))
	}
	reopenedSvc := &Service{
		scenarioJobs:     reopenedJobs,
		runtimeArtifacts: reopenedDisk,
	}
	reopenedMedia, err := reopenedSvc.openResolvedAssemblyMedia(jobID, "cloud", reopenedAssembly.Inputs, nil)
	if err != nil {
		t.Fatalf("openResolvedAssemblyMedia(reopened): %v", err)
	}
	for i, bodyID := range jobBodyIDs {
		got, err := reopenedMedia.Bytes(context.Background(), reopenedRefs[i])
		if err != nil || !bytes.Equal(got, rawImages[i]) {
			t.Fatalf("reopened DiskStore input body %q bytes diverged after caller Delete: err=%v", bodyID, err)
		}
	}

	// 4. Release provider to complete the 14-image job + output artifact publication.
	closeOnce(providerGate)
	terminal := waitForScenarioJobTerminalForLocalTextTest(t, f.service, jobID)
	if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("expected COMPLETED 14-image Gemini job, got %+v", terminal)
	}
	if providerCalls.Load() != 1 {
		t.Fatalf("expected 1 provider call, got %d", providerCalls.Load())
	}
	if len(terminal.GetArtifacts()) != 1 {
		t.Fatalf("expected 1 published output artifact, got %d", len(terminal.GetArtifacts()))
	}
	waitCompletedScenarioJobCleanup(t, f.service, jobID)

	// 5. All 14 private input bodies MUST be deleted and NEVER published as output artifacts.
	for _, bodyID := range jobBodyIDs {
		if src, ok := diskBodies.Open(context.Background(), bodyID); ok {
			_ = src.Body.Close()
			t.Fatalf("input body %q was leaked/published after completion", bodyID)
		}
		if src, ok := diskBodies.OpenJobBody(context.Background(), jobID, bodyID); ok {
			_ = src.Body.Close()
			t.Fatalf("input body %q was not deleted after completion", bodyID)
		}
	}
	// Output artifact IS published and intact.
	outSrc, ok := diskBodies.Open(context.Background(), terminal.GetArtifacts()[0].GetArtifactId())
	if !ok {
		t.Fatalf("published output artifact %q missing", terminal.GetArtifacts()[0].GetArtifactId())
	}
	_ = outSrc.Body.Close()
}

func TestCloudJobBodyStoreTamperedInputFailsClosedAtDispatchAndReconcilesOrphans(t *testing.T) {
	f, ctx := cloudImageArtifactFixture(t)
	stateRoot := t.TempDir()
	jobStore, err := newScenarioJobStoreForLocalStatePath(filepath.Join(stateRoot, "local-state.json"))
	if err != nil {
		t.Fatal(err)
	}
	artifactsDir := filepath.Join(stateRoot, "runtime-artifacts")
	diskBodies, err := runtimeartifact.NewDiskStore(artifactsDir)
	if err != nil {
		t.Fatal(err)
	}
	f.service.scenarioJobs = jobStore
	f.service.SetRuntimeArtifactStore(diskBodies)
	host := newControlledRemoteMediaHost(false)
	f.service.remoteMediaHost = host
	t.Cleanup(func() { closeOnce(host.release) })

	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
	payload := l1CarrierPNGBytes(t)
	putImageArtifactRecordForTest(t, f.service, "owned-image", owner, "image/png", payload)

	resp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "tamper test",
				Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "owned-image")},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	<-host.started
	jobID := resp.GetJob().GetJobId()

	assembly, ok := jobStore.cloudResolvedAssembly(jobID)
	refs := cloudInputsForSlot(assembly, cloudSlotImageReference)
	if !ok || len(refs) != 1 || refs[0].CustodyBodyID == "" {
		t.Fatal("missing JobBodyStore image reference")
	}
	effective, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	defer effective.release()

	// Corrupt all staged payload .bin files under runtime-artifacts/payloads/.
	payloadDir := filepath.Join(artifactsDir, "payloads")
	entries, err := os.ReadDir(payloadDir)
	if err != nil {
		t.Fatal(err)
	}
	tampered := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".bin") {
			continue
		}
		p := filepath.Join(payloadDir, entry.Name())
		raw, err := os.ReadFile(p)
		if err != nil || len(raw) == 0 {
			continue
		}
		raw[0] ^= 0xff
		if err := os.WriteFile(p, raw, 0600); err != nil {
			t.Fatal(err)
		}
		tampered++
	}
	if tampered == 0 {
		t.Fatal("expected at least one staged payload file to tamper")
	}

	// Materialization MUST fail closed on SHA-256 verification before dispatch!
	tamperedMedia, _, err := f.service.openCloudMediaResolvedInputs(effective)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tamperedMedia.Close() }()
	if _, err := tamperedMedia.Bytes(context.Background(), effective.resolvedAssembly.Inputs[0]); err == nil {
		t.Fatal("tampered JobBodyStore input passed SHA-256 verification at dispatch")
	}

	closeOnce(host.release)
	_ = waitForScenarioJobTerminalForLocalTextTest(t, f.service, jobID)
	waitCompletedScenarioJobCleanup(t, f.service, jobID)

	// Orphan unpublished input body from a crashed pre-publication capture MUST be deleted on ReconcileNativeBodyPublications.
	orphanJobID := "orphan-crashed-job"
	orphanBodyID := orphanJobID + "-input-1"
	if err := diskBodies.PrepareJobBodies(orphanJobID, owner, []runtimeartifact.JobBodySlot{{ArtifactID: orphanBodyID, MaxBytes: int64(len(payload))}}); err != nil {
		t.Fatal(err)
	}
	if err := diskBodies.StageJobBody(context.Background(), orphanBodyID, runtimeartifact.ArtifactRecord{
		ProducerJobID: orphanJobID, Owner: owner, MimeType: "image/png", SizeBytes: int64(len(payload)),
	}, ioNopCloserBytes(payload)); err != nil {
		t.Fatal(err)
	}
	if src, ok := diskBodies.OpenJobBody(context.Background(), orphanJobID, orphanBodyID); !ok {
		t.Fatal("expected staged orphan input body to exist before reconciliation")
	} else {
		_ = src.Body.Close()
	}
	if err := f.service.ReconcileNativeBodyPublications(); err != nil {
		t.Fatalf("ReconcileNativeBodyPublications: %v", err)
	}
	if src, ok := diskBodies.OpenJobBody(context.Background(), orphanJobID, orphanBodyID); ok {
		_ = src.Body.Close()
		t.Fatal("orphan unpublished input body survived ReconcileNativeBodyPublications")
	}
}

func ioNopCloserBytes(data []byte) *bytesReadCloser {
	return &bytesReadCloser{Reader: bytes.NewReader(data)}
}

type bytesReadCloser struct {
	*bytes.Reader
}

func (*bytesReadCloser) Close() error { return nil }
