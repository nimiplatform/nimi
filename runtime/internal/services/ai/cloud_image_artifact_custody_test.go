package ai

import (
	"context"
	"path/filepath"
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
	intent := cloudVoiceAIConfigIntent(t, f.connectorID, f.descriptor)
	intent.CapabilityContract = "image.generate"
	intent.GetCloud().Implementation = &runtimev1.CapabilityImplementationIdentity{
		ImplementationId: "cloud.image.generate." + provider, DriverId: "nimi.runtime.driver." + provider, DriverDialect: "provider/media-v1",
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
				ImageGenerate: &runtimev1.LocalAppImageGenerateScenarioSpec{Prompt: "make the bag green", ReferenceImageArtifactId: "owned-image"},
			}})
			if err != nil {
				t.Fatal(err)
			}
			<-host.started
			assembly, ok := f.service.scenarioJobs.cloudResolvedAssembly(response.GetJob().GetJobId())
			if !ok || assembly == nil {
				t.Fatal("Job lacks durable Cloud capture")
			}
			if got := assembly.ImageReference; got == nil || got.ArtifactID != "owned-image" || string(got.Bytes) != string(payload) || got.MIMEType != "image/png" {
				t.Fatalf("image capture=%+v", got)
			}
			// The input custody store no longer has the original record. Rehydrating the
			// execution must use the durable snapshot, never look up mutable input truth.
			if err := f.service.runtimeArtifacts.Delete("owned-image"); err != nil {
				t.Fatal(err)
			}
			reopened := cloneScenarioJobStoreForReopenTest(t, store)
			retained, ok := reopened.cloudResolvedAssembly(response.GetJob().GetJobId())
			if !ok {
				t.Fatal("reopened Job missing")
			}
			effective, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(retained)
			if err != nil {
				t.Fatal(err)
			}
			if string(effective.resolvedAssembly.ImageReference.Bytes) != string(payload) {
				t.Fatal("reopened content changed")
			}
			effective.resolvedAssembly.ImageReference.Bytes[0] ^= 0xff
			if string(retained.ImageReference.Bytes) != string(payload) {
				t.Fatal("restored content aliases stored capture")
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
					ImageGenerate: &runtimev1.LocalAppImageGenerateScenarioSpec{Prompt: "edit", ReferenceImageArtifactId: tc.id},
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
		return &runtimev1.SubmitLocalAppScenarioJobRequest{ClientSubmissionId: id, Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.LocalAppImageGenerateScenarioSpec{Prompt: "edit", ReferenceImageArtifactId: "owned-image"}}}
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
	f, ctx := cloudImageArtifactFixture(t)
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
	for _, id := range []string{"first", "second"} {
		putImageArtifactRecordForTest(t, f.service, id, owner, "image/png", payload)
	}
	foreign := *owner
	foreign.RegisteredAppSubject = "other-app"
	putImageArtifactRecordForTest(t, f.service, "foreign", &foreign, "image/png", payload)
	submit := func(ids ...string) (*runtimev1.SubmitLocalAppScenarioJobResponse, error) {
		return f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.LocalAppImageGenerateScenarioSpec{
				Prompt: "combine both references", ReferenceImageArtifactIds: ids,
			}},
		})
	}
	response, err := submit("first", "foreign")
	if response != nil || len(store.jobs) != 0 {
		t.Fatal("foreign second reference produced a job")
	}
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
	response, err = submit("second", "first")
	if err != nil {
		t.Fatal(err)
	}
	<-host.started
	for _, id := range []string{"first", "second"} {
		if err := f.service.runtimeArtifacts.Delete(id); err != nil {
			t.Fatal(err)
		}
	}
	retained, ok := cloneScenarioJobStoreForReopenTest(t, store).cloudResolvedAssembly(response.GetJob().GetJobId())
	if !ok {
		t.Fatal("missing durable capture")
	}
	effective, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(retained)
	if err != nil {
		t.Fatal(err)
	}
	refs := effective.resolvedAssembly.OrderedImageReferences
	if len(refs) != 2 || refs[0].ArtifactID != "second" || refs[1].ArtifactID != "first" || string(refs[1].Bytes) != string(payload) {
		t.Fatal("recovered images differ from the ordered inputs")
	}
	retained.OrderedImageReferences[0], retained.OrderedImageReferences[1] = retained.OrderedImageReferences[1], retained.OrderedImageReferences[0]
	if _, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(retained); err == nil {
		t.Fatal("accepted reordered capture")
	}
	closeOnce(host.release)
	waitForScenarioJobTerminalForLocalTextTest(t, f.service, response.GetJob().GetJobId())
}
