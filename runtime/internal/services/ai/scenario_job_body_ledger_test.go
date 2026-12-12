package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func makeJobBodySlotsForTest(prefix string, count int, maxBytes int64) []runtimeartifact.JobBodySlot {
	slots := make([]runtimeartifact.JobBodySlot, count)
	for i := range slots {
		slots[i] = runtimeartifact.JobBodySlot{
			ArtifactID: fmt.Sprintf("%s-%02d", prefix, i),
			MaxBytes:   maxBytes,
		}
	}
	return slots
}

func stageBytesIntoJobBodyForTest(t *testing.T, store runtimeartifact.JobBodyStore, jobID, bodyID string, owner *runtimeartifact.ArtifactOwner, mimeType string, payload []byte) {
	t.Helper()
	if err := store.StageJobBody(context.Background(), bodyID, runtimeartifact.ArtifactRecord{
		ProducerJobID: jobID,
		Owner:         owner,
		MimeType:      mimeType,
	}, io.NopCloser(bytes.NewReader(payload))); err != nil {
		t.Fatalf("StageJobBody(%s/%s): %v", jobID, bodyID, err)
	}
}

func newCloudAsyncJobWithInputsForTest(
	t *testing.T,
	svc *Service,
	store *scenarioJobStore,
	bodies *runtimeartifact.DiskStore,
	baseJob *runtimev1.ScenarioJob,
	assembly *cloudResolvedAssembly,
	inputSlots []runtimeartifact.JobBodySlot,
	payload []byte,
) (*runtimev1.ScenarioJob, *runtimeartifact.ArtifactOwner) {
	t.Helper()
	job := cloneScenarioJob(baseJob)
	jobID := job.GetJobId()
	releaseCapture, err := svc.admitPlannedCloudCapture(context.Background(), job, assembly, nil, inputSlots)
	if err != nil {
		t.Fatalf("admitPlannedCloudCapture(%s): %v", jobID, err)
	}
	defer releaseCapture()

	owner := runtimeArtifactOwner(job.GetHead())
	for _, slot := range inputSlots {
		stageBytesIntoJobBodyForTest(t, bodies, jobID, slot.ArtifactID, owner, "image/png", payload)
	}
	if assembly.CredentialCustodyRef == "" {
		ref, refErr := connector.CredentialCustodyRefForJob(jobID)
		if refErr != nil {
			t.Fatal(refErr)
		}
		assembly.CredentialCustodyRef = ref
	}
	if err := store.beginCloudCredentialCustody(jobID, assembly.CredentialCustodyRef); err != nil {
		t.Fatalf("beginCloudCredentialCustody(%s): %v", jobID, err)
	}
	created, published, err := store.createOwnedAndBindCloudAssemblyChecked(job, nil, nil, "", assembly)
	if err != nil || !published || created == nil {
		t.Fatalf("createOwnedAndBindCloudAssemblyChecked(%s): created=%v published=%v err=%v", jobID, created, published, err)
	}
	return created, owner
}

func TestScenarioJobInputBodyLedger64Admitted65RejectedAndTerminalCleanup(t *testing.T) {
	pngBytes := l1CarrierPNGBytes(t)
	head := &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"}
	ownerCtx := scenarioJobUserContext(head.GetAppId(), head.GetSubjectUserId())

	for _, terminalMode := range []string{"COMPLETED", "FAILED", "CANCELED"} {
		t.Run(terminalMode, func(t *testing.T) {
			store, _ := newDurableScenarioJobStoreForFailureTest(t)
			bodies, err := runtimeartifact.NewDiskStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			svc := newTestService(nil)
			svc.scenarioJobs = store
			svc.SetRuntimeArtifactStore(bodies)

			// 65 input slots MUST be rejected before reserving any body or capture row.
			overJobID := "job-over-65-" + strings.ToLower(terminalMode)
			overJob := completedScenarioJobForIsolationTest(overJobID)
			overJob.Head = cloneScenarioHead(head)
			overJob.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
			overJob.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED
			overAssembly := cloudAssemblyForIsolationTest(t, overJob)
			if _, err := svc.admitPlannedCloudCapture(context.Background(), overJob, overAssembly, nil, makeJobBodySlotsForTest(overJobID+"-in", 65, int64(len(pngBytes)))); err == nil {
				t.Fatal("65 input body slots were admitted, want rejection")
			}
			store.mu.RLock()
			leakedCapture := len(store.captureRows)
			store.mu.RUnlock()
			if leakedCapture != 0 {
				t.Fatalf("rejected 65-slot capture left %d capture rows behind", leakedCapture)
			}

			// 64 input slots MUST be admitted, persisted, and survive reopen.
			jobID := "job-64-" + strings.ToLower(terminalMode)
			baseJob := completedScenarioJobForIsolationTest(jobID)
			baseJob.Head = cloneScenarioHead(head)
			baseJob.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
			baseJob.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED
			assembly := cloudAssemblyForIsolationTest(t, baseJob)
			inputSlots := makeJobBodySlotsForTest(jobID+"-in", 64, int64(len(pngBytes)))
			_, owner := newCloudAsyncJobWithInputsForTest(t, svc, store, bodies, baseJob, assembly, inputSlots, pngBytes)

			if got := store.inputBodyArtifactIDs(jobID); len(got) != 64 {
				t.Fatalf("inputBodyArtifactIDs len = %d, want 64", len(got))
			}
			if got := store.outputBodyArtifactIDs(jobID); len(got) != 0 {
				t.Fatalf("outputBodyArtifactIDs len = %d, want 0", len(got))
			}

			// Durable document must use split fields and never legacy body_artifact_ids.
			rawDoc, err := inspectScenarioJobRowsForTest(store.durablePath)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Contains(rawDoc, []byte(`"input_body_artifact_ids"`)) {
				t.Fatal("durable record missing input_body_artifact_ids")
			}
			if bytes.Contains(rawDoc, []byte(`"body_artifact_ids"`)) {
				t.Fatal("durable record unexpectedly emitted legacy body_artifact_ids")
			}

			// Output ledger rejects >16 slots and rejects any ID colliding with inputBodyArtifactIDs.
			if err := svc.prepareScenarioBodySlots(context.Background(), jobID, makeJobBodySlotsForTest(jobID+"-out", 17, int64(len(pngBytes)))); err == nil {
				t.Fatal("17 output body slots were admitted, want rejection")
			}
			if err := svc.prepareScenarioBodySlots(context.Background(), jobID, []runtimeartifact.JobBodySlot{{ArtifactID: inputSlots[0].ArtifactID, MaxBytes: int64(len(pngBytes))}}); err == nil {
				t.Fatal("output slot colliding with inputBodyArtifactIDs was admitted")
			}
			// All 64 private inputs remain invisible to public Stat.
			for _, slot := range inputSlots {
				if _, visible := bodies.Stat(slot.ArtifactID); visible {
					t.Fatalf("private input body %s leaked publicly", slot.ArtifactID)
				}
			}

			var publishedOutputID string
			switch terminalMode {
			case "COMPLETED":
				publishedOutputID = jobID + "-result-1"
				if err := svc.prepareScenarioBodySlots(context.Background(), jobID, []runtimeartifact.JobBodySlot{{ArtifactID: publishedOutputID, MaxBytes: int64(len(pngBytes))}}); err != nil {
					t.Fatalf("prepareScenarioBodySlots(output): %v", err)
				}
				stageBytesIntoJobBodyForTest(t, bodies, jobID, publishedOutputID, owner, "image/png", pngBytes)

				// Private input body MUST NEVER be publishable as a Job output.
				if _, changed, err := store.transition(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED, func(job *runtimev1.ScenarioJob) {
					job.Artifacts = []*runtimev1.ScenarioArtifact{{ArtifactId: inputSlots[0].ArtifactID, MimeType: "image/png", SizeBytes: int64(len(pngBytes))}}
				}); err == nil || changed {
					t.Fatalf("transition(COMPLETED) allowed publishing private input body: changed=%v err=%v", changed, err)
				}

				if _, changed, err := svc.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED, func(job *runtimev1.ScenarioJob) {
					job.Artifacts = []*runtimev1.ScenarioArtifact{{ArtifactId: publishedOutputID, MimeType: "image/png", SizeBytes: int64(len(pngBytes))}}
				}); err != nil || !changed {
					t.Fatalf("transitionScenarioJob(COMPLETED): changed=%v err=%v", changed, err)
				}
			case "FAILED":
				unpubOutID := jobID + "-result-1"
				if err := svc.prepareScenarioBodySlots(context.Background(), jobID, []runtimeartifact.JobBodySlot{{ArtifactID: unpubOutID, MaxBytes: int64(len(pngBytes))}}); err != nil {
					t.Fatalf("prepareScenarioBodySlots(output): %v", err)
				}
				stageBytesIntoJobBodyForTest(t, bodies, jobID, unpubOutID, owner, "image/png", pngBytes)
				if _, changed, err := svc.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_FAILED, func(job *runtimev1.ScenarioJob) {
					job.ReasonCode = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
					job.ReasonDetail = "synthetic failure"
				}); err != nil || !changed {
					t.Fatalf("transitionScenarioJob(FAILED): changed=%v err=%v", changed, err)
				}
				if _, complete := bodies.JobBodyStat(jobID, unpubOutID); complete {
					t.Fatal("unpublished output body survived FAILED cleanup")
				}
			case "CANCELED":
				if _, err := svc.CancelScenarioJob(ownerCtx, &runtimev1.CancelScenarioJobRequest{JobId: jobID, Reason: "user canceled"}); err != nil {
					t.Fatalf("CancelScenarioJob: %v", err)
				}
			}

			// Every single one of the 64 private input bodies MUST be deleted on terminal state.
			for _, slot := range inputSlots {
				if _, complete := bodies.JobBodyStat(jobID, slot.ArtifactID); complete {
					t.Fatalf("private input body %s survived %s terminal cleanup", slot.ArtifactID, terminalMode)
				}
				if _, visible := bodies.Stat(slot.ArtifactID); visible {
					t.Fatalf("private input body %s became publicly visible after %s", slot.ArtifactID, terminalMode)
				}
			}
			if got := store.inputBodyArtifactIDs(jobID); len(got) != 0 {
				t.Fatalf("inputBodyArtifactIDs not cleared after %s: %v", terminalMode, got)
			}
			if got := store.outputBodyArtifactIDs(jobID); len(got) != 0 {
				t.Fatalf("outputBodyArtifactIDs not cleared after %s: %v", terminalMode, got)
			}
			if publishedOutputID != "" {
				src, ok := bodies.Open(context.Background(), publishedOutputID)
				if !ok {
					t.Fatalf("published output body %s unavailable after COMPLETED", publishedOutputID)
				}
				data, readErr := io.ReadAll(src.Body)
				_ = src.Body.Close()
				if readErr != nil || !bytes.Equal(data, pngBytes) {
					t.Fatalf("published output body bytes mismatch: err=%v len=%d", readErr, len(data))
				}
			}
		})
	}
}

func TestStageNativeResultPreservesInputBodiesAndPublishesOnlyOutputs(t *testing.T) {
	pngBytes := l1CarrierPNGBytes(t)
	head := &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"}

	store, _ := newDurableScenarioJobStoreForFailureTest(t)
	bodies, err := runtimeartifact.NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := newTestService(nil)
	svc.scenarioJobs = store
	svc.SetRuntimeArtifactStore(bodies)

	jobID := "job-stage-native-split"
	baseJob := completedScenarioJobForIsolationTest(jobID)
	baseJob.Head = cloneScenarioHead(head)
	baseJob.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
	baseJob.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED
	assembly := cloudAssemblyForIsolationTest(t, baseJob)
	// Update captured request to N=2 so native result with 2 outputs validates cleanly.
	req2 := &runtimev1.SubmitScenarioJobRequest{
		Head:          cloneScenarioHead(head),
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "two views", N: testInt32(2)},
		}},
	}
	reqRaw, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(req2)
	if err != nil {
		t.Fatal(err)
	}
	assembly.Request = reqRaw

	inputSlots := makeJobBodySlotsForTest(jobID+"-in", 3, int64(len(pngBytes)))
	_, owner := newCloudAsyncJobWithInputsForTest(t, svc, store, bodies, baseJob, assembly, inputSlots, pngBytes)

	if _, changed, err := store.transition(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil || !changed {
		t.Fatalf("transition(RUNNING): changed=%v err=%v", changed, err)
	}
	if err := store.markScenarioDispatchPossible(context.Background(), jobID); err != nil {
		t.Fatal(err)
	}
	origin, _ := nimillm.CanonicalEndpointOrigin(assembly.Connector.Endpoint, true)
	if origin == "" {
		origin = "https://dashscope.aliyuncs.com"
	}
	if origin == "" {
		origin = "https://dashscope.aliyuncs.com"
	}
	receipt := &nimillm.AsyncTaskReceipt{
		Version:           nimillm.AsyncTaskReceiptVersion,
		DialectID:         nimillm.DialectDashScopeImages,
		Capability:        "image.generate",
		TaskID:            "task-stage-split",
		EndpointOrigin:    origin,
		BindingOwner:      assembly.Connector.ConnectorID,
		QueryPathTemplate: "/api/v1/tasks/{task_id}",
	}
	if err := store.bindNativeReceipt(jobID, receipt); err != nil {
		t.Fatalf("bindNativeReceipt: %v", err)
	}

	// Colliding output ID (reusing an inputBodyArtifactID) must be rejected and rolled back cleanly.
	colliding := &nimillm.AsyncTaskObservation{
		State: nimillm.AsyncTaskStateSucceeded,
		Artifacts: []*runtimev1.ScenarioArtifact{
			{ArtifactId: inputSlots[0].ArtifactID, MimeType: "image/png", Uri: "https://example.invalid/0.png"},
			{ArtifactId: jobID + "-result-2", MimeType: "image/png", Uri: "https://example.invalid/1.png"},
		},
	}
	if err := store.stageNativeResult(context.Background(), jobID, colliding); err == nil {
		t.Fatal("stageNativeResult accepted output colliding with inputBodyArtifactIDs")
	}
	if got := store.inputBodyArtifactIDs(jobID); len(got) != 3 {
		t.Fatalf("failed stageNativeResult mutated inputBodyArtifactIDs: %v", got)
	}

	// Valid stageNativeResult MUST update outputBodyArtifactIDs ONLY and preserve all 3 inputBodyArtifactIDs!
	outID0 := jobID + "-result-1"
	outID1 := jobID + "-result-2"
	observation := &nimillm.AsyncTaskObservation{
		State: nimillm.AsyncTaskStateSucceeded,
		Artifacts: []*runtimev1.ScenarioArtifact{
			{ArtifactId: outID0, MimeType: "image/png", Uri: "https://example.invalid/0.png"},
			{ArtifactId: outID1, MimeType: "image/png", Uri: "https://example.invalid/1.png"},
		},
	}
	if err := store.stageNativeResult(context.Background(), jobID, observation); err != nil {
		t.Fatalf("stageNativeResult: %v", err)
	}

	gotInputs := store.inputBodyArtifactIDs(jobID)
	gotOutputs := store.outputBodyArtifactIDs(jobID)
	if len(gotInputs) != 3 || gotInputs[0] != inputSlots[0].ArtifactID || gotInputs[2] != inputSlots[2].ArtifactID {
		t.Fatalf("stageNativeResult cleared or altered inputBodyArtifactIDs: got=%v", gotInputs)
	}
	if len(gotOutputs) != 2 || gotOutputs[0] != outID0 || gotOutputs[1] != outID1 {
		t.Fatalf("stageNativeResult outputBodyArtifactIDs = %v, want [%s %s]", gotOutputs, outID0, outID1)
	}

	// Verify split ledgers survive disk reopen before completion.
	reopened := cloneScenarioJobStoreForReopenTest(t, store)
	if len(reopened.inputBodyArtifactIDs(jobID)) != 3 || len(reopened.outputBodyArtifactIDs(jobID)) != 2 {
		t.Fatalf("reopen lost split ledgers: in=%v out=%v", reopened.inputBodyArtifactIDs(jobID), reopened.outputBodyArtifactIDs(jobID))
	}

	// Stage output bodies into JobBodyStore, complete job, and verify ONLY outputs are published while ALL inputs are deleted.
	if err := bodies.PrepareJobBodies(jobID, owner, []runtimeartifact.JobBodySlot{
		{ArtifactID: outID0, MaxBytes: int64(len(pngBytes))},
		{ArtifactID: outID1, MaxBytes: int64(len(pngBytes))},
	}); err != nil {
		t.Fatal(err)
	}
	stageBytesIntoJobBodyForTest(t, bodies, jobID, outID0, owner, "image/png", pngBytes)
	stageBytesIntoJobBodyForTest(t, bodies, jobID, outID1, owner, "image/png", pngBytes)

	if _, changed, err := svc.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED, func(job *runtimev1.ScenarioJob) {
		job.Artifacts = []*runtimev1.ScenarioArtifact{
			{ArtifactId: outID0, MimeType: "image/png", SizeBytes: int64(len(pngBytes))},
			{ArtifactId: outID1, MimeType: "image/png", SizeBytes: int64(len(pngBytes))},
		}
	}); err != nil || !changed {
		t.Fatalf("transitionScenarioJob(COMPLETED): changed=%v err=%v", changed, err)
	}

	for _, outID := range []string{outID0, outID1} {
		src, ok := bodies.Open(context.Background(), outID)
		if !ok {
			t.Fatalf("output %s not publicly readable after COMPLETED", outID)
		}
		data, readErr := io.ReadAll(src.Body)
		_ = src.Body.Close()
		if readErr != nil || !bytes.Equal(data, pngBytes) {
			t.Fatalf("output %s bytes mismatch: err=%v", outID, readErr)
		}
	}
	for _, slot := range inputSlots {
		if _, complete := bodies.JobBodyStat(jobID, slot.ArtifactID); complete {
			t.Fatalf("private input body %s survived COMPLETED cleanup", slot.ArtifactID)
		}
		if _, visible := bodies.Stat(slot.ArtifactID); visible {
			t.Fatalf("private input body %s was published publicly", slot.ArtifactID)
		}
	}
	if len(store.inputBodyArtifactIDs(jobID)) != 0 || len(store.outputBodyArtifactIDs(jobID)) != 0 {
		t.Fatalf("ledgers not cleared after COMPLETED cleanup: in=%v out=%v", store.inputBodyArtifactIDs(jobID), store.outputBodyArtifactIDs(jobID))
	}
}

func TestScenarioJobPrivateInputSurvivesSourceArtifactDeletion(t *testing.T) {
	pngBytes := l1CarrierPNGBytes(t)
	head := &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"}
	owner := runtimeArtifactOwner(head)

	statePath := filepath.Join(t.TempDir(), "local-state.json")
	artifactRoot := t.TempDir()
	store, err := newScenarioJobStoreForLocalStatePath(statePath)
	if err != nil {
		t.Fatal(err)
	}
	bodies, err := runtimeartifact.NewDiskStore(artifactRoot)
	if err != nil {
		t.Fatal(err)
	}
	svc := newTestService(nil)
	svc.scenarioJobs = store
	svc.SetRuntimeArtifactStore(bodies)

	// Store caller source artifact, copy it into JobBodyStore input slot, then delete the source artifact.
	if err := bodies.Put("caller-source-img", runtimeartifact.ArtifactRecord{
		MimeType: "image/png",
		Owner:    owner,
		Bytes:    pngBytes,
	}); err != nil {
		t.Fatal(err)
	}
	jobID := "job-source-deleted"
	baseJob := completedScenarioJobForIsolationTest(jobID)
	baseJob.Head = cloneScenarioHead(head)
	baseJob.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
	baseJob.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED
	assembly := cloudAssemblyForIsolationTest(t, baseJob)
	inputSlot := runtimeartifact.JobBodySlot{ArtifactID: jobID + "-in-0", MaxBytes: int64(len(pngBytes))}

	releaseCapture, err := svc.admitPlannedCloudCapture(context.Background(), baseJob, assembly, nil, []runtimeartifact.JobBodySlot{inputSlot})
	if err != nil {
		t.Fatal(err)
	}
	defer releaseCapture()

	src, ok := bodies.Open(context.Background(), "caller-source-img")
	if !ok {
		t.Fatal("caller source artifact unavailable")
	}
	if err := bodies.StageJobBody(context.Background(), inputSlot.ArtifactID, runtimeartifact.ArtifactRecord{
		ProducerJobID: jobID,
		Owner:         owner,
		MimeType:      "image/png",
	}, src.Body); err != nil {
		t.Fatal(err)
	}
	beginCloudCredentialCustodyForTest(t, store, jobID)
	if _, created, err := store.createOwnedAndBindCloudAssemblyChecked(baseJob, nil, nil, "", assembly); err != nil || !created {
		t.Fatalf("create job: created=%v err=%v", created, err)
	}

	// Caller deletes the original source artifact immediately after submission.
	if err := bodies.Delete("caller-source-img"); err != nil {
		t.Fatalf("delete source artifact: %v", err)
	}
	if _, visible := bodies.Stat("caller-source-img"); visible {
		t.Fatal("source artifact still visible after delete")
	}

	// OpenJobBody and BorrowJobBodyFile both still work cleanly after source deletion
	// while the job is active in-process.
	openedPre, ok := bodies.OpenJobBody(context.Background(), jobID, inputSlot.ArtifactID)
	if !ok {
		t.Fatal("OpenJobBody failed after source deletion")
	}
	gotPreOpen, err := io.ReadAll(openedPre.Body)
	_ = openedPre.Body.Close()
	if err != nil || !bytes.Equal(gotPreOpen, pngBytes) {
		t.Fatalf("OpenJobBody pre-restart bytes mismatch: err=%v len=%d", err, len(gotPreOpen))
	}

	// Transition to RUNNING with a persisted recovery receipt (State B) so the
	// in-flight job remains non-terminal across restart, and verify its private
	// input body survives both source deletion and restart reconciliation.
	if _, changed, err := store.transition(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil || !changed {
		t.Fatalf("transition RUNNING: changed=%v err=%v", changed, err)
	}
	if err := store.markScenarioDispatchPossible(context.Background(), jobID); err != nil {
		t.Fatalf("markScenarioDispatchPossible: %v", err)
	}
	origin, _ := nimillm.CanonicalEndpointOrigin(assembly.Connector.Endpoint, true)
	if origin == "" {
		origin = "https://dashscope.aliyuncs.com"
	}
	if err := store.bindNativeReceipt(jobID, &nimillm.AsyncTaskReceipt{
		Version:           nimillm.AsyncTaskReceiptVersion,
		DialectID:         nimillm.DialectDashScopeImages,
		Capability:        "image.generate",
		TaskID:            "source-deleted-task-1",
		EndpointOrigin:    origin,
		BindingOwner:      assembly.Connector.ConnectorID,
		QueryPathTemplate: "/api/v1/tasks/{task_id}",
	}); err != nil {
		t.Fatalf("bindNativeReceipt: %v", err)
	}

	// Simulate restart: reopen both stores and reconcile.
	reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(statePath)
	if err != nil {
		t.Fatal(err)
	}
	reopenedBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
	if err != nil {
		t.Fatal(err)
	}
	restartedSvc := newTestService(nil)
	restartedSvc.scenarioJobs = reopenedStore
	restartedSvc.SetRuntimeArtifactStore(reopenedBodies)
	if err := restartedSvc.ReconcileNativeBodyPublications(); err != nil {
		t.Fatal(err)
	}

	// OpenJobBody and BorrowJobBodyFile both still work cleanly after source deletion & restart.
	opened, ok := reopenedBodies.OpenJobBody(context.Background(), jobID, inputSlot.ArtifactID)
	if !ok {
		t.Fatal("OpenJobBody failed after source deletion and restart")
	}
	gotOpen, err := io.ReadAll(opened.Body)
	_ = opened.Body.Close()
	if err != nil || !bytes.Equal(gotOpen, pngBytes) {
		t.Fatalf("OpenJobBody bytes mismatch: err=%v len=%d", err, len(gotOpen))
	}

	borrowedPath, releaseBorrow, err := reopenedBodies.BorrowJobBodyFile(context.Background(), jobID, inputSlot.ArtifactID)
	if err != nil {
		t.Fatalf("BorrowJobBodyFile failed after source deletion and restart: %v", err)
	}
	gotBorrow, err := os.ReadFile(borrowedPath)
	releaseBorrow()
	if err != nil || !bytes.Equal(gotBorrow, pngBytes) {
		t.Fatalf("BorrowJobBodyFile bytes mismatch: err=%v len=%d", err, len(gotBorrow))
	}
}

func TestLegacySingleBodyArtifactIDsRestartFailsAndCleansUpWithoutBlindRedispatch(t *testing.T) {
	pngBytes := l1CarrierPNGBytes(t)
	head := &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"}
	owner := runtimeArtifactOwner(head)

	t.Run("legacy body_artifact_ids row quarantines cleanly without losing siblings", func(t *testing.T) {
		statePath := filepath.Join(t.TempDir(), "local-state.json")
		durablePath := scenarioJobStorePathForLocalStatePath(statePath)

		badJob := completedScenarioJobForIsolationTest("job-legacy-body-field")
		badJob.Head = cloneScenarioHead(head)
		badJobRaw, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(badJob)
		if err != nil {
			t.Fatal(err)
		}
		legacyRowMap := map[string]any{
			"body_artifact_ids": []string{"legacy-1"},
			"job":               json.RawMessage(badJobRaw),
			"created_at":        badJob.GetCreatedAt().AsTime(),
			"updated_at":        badJob.GetUpdatedAt().AsTime(),
			"terminal_at":       badJob.GetUpdatedAt().AsTime(),
		}
		legacyRowRaw, err := json.Marshal(legacyRowMap)
		if err != nil {
			t.Fatal(err)
		}
		snapshot := healthyScenarioJobRawSnapshotForIsolationTest(t)
		snapshot.Records = append(snapshot.Records, legacyRowRaw)
		raw, err := json.Marshal(snapshot)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Dir(durablePath), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := seedScenarioJobRowsForTest(durablePath, raw); err != nil {
			t.Fatal(err)
		}

		reopened, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		if _, exists := reopened.get("job-legacy-body-field"); exists {
			t.Fatal("legacy body_artifact_ids row was loaded instead of quarantined")
		}
		if _, exists := reopened.get("job-healthy-a"); !exists {
			t.Fatal("healthy sibling job was lost when quarantining legacy row")
		}
		if len(reopened.IsolationDiagnostics()) == 0 {
			t.Fatal("expected quarantine isolation diagnostic for legacy body_artifact_ids row")
		}
		_ = pngBytes
		_ = owner
	})
}

func TestThreeStateCrashRecoveryWithInputBodyLedger(t *testing.T) {
	pngBytes := l1CarrierPNGBytes(t)
	head := &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"}
	ownerCtx := scenarioJobUserContext(head.GetAppId(), head.GetSubjectUserId())

	t.Run("state_a_frozen_pre_dispatch_fails_cleanly_and_releases_resources", func(t *testing.T) {
		var creates atomic.Int32
		b64PNG := base64.StdEncoding.EncodeToString(pngBytes)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			creates.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, b64PNG)
		}))
		defer server.Close()

		statePath := filepath.Join(t.TempDir(), "local-state.json")
		artifactRoot := t.TempDir()
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-image-2.6-flare", server.URL, Config{AllowLoopbackEndpoint: true})
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		bodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		f.service.scenarioJobs = store
		f.service.SetRuntimeArtifactStore(bodies)

		// Capture real Cloud effective inputs + seal credential custody, and stage 2 input bodies from caller source artifacts.
		req := &runtimev1.SubmitScenarioJobRequest{
			Head:         cloneScenarioHead(head),
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "crash pre-dispatch fails cleanly"},
			}},
		}
		effective, err := f.service.captureCloudMediaEffectiveInputs(withCloudScenarioTestIntent(ownerCtx, "image.generate", f.targetRef), head, req, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB)
		if err != nil {
			t.Fatalf("captureCloudMediaEffectiveInputs: %v", err)
		}
		defer effective.release()

		owner := runtimeArtifactOwner(head)
		for _, srcID := range []string{"src-a-0", "src-a-1"} {
			if err := bodies.Put(srcID, runtimeartifact.ArtifactRecord{MimeType: "image/png", Owner: owner, Bytes: pngBytes}); err != nil {
				t.Fatal(err)
			}
		}

		jobID := "job-crash-state-a"
		now := timestamppb.New(time.Now().UTC())
		job := &runtimev1.ScenarioJob{
			JobId:             jobID,
			Head:              cloneScenarioHead(head),
			ScenarioType:      runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			ExecutionMode:     runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			ModelResolved:     effective.modelResolved(),
			Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED,
			ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
			CreatedAt:         now,
			UpdatedAt:         now,
			TraceId:           effective.traceID,
		}
		inputSlots := makeJobBodySlotsForTest(jobID+"-in", 2, int64(len(pngBytes)))
		releaseCapture, err := f.service.admitPlannedCloudCapture(context.Background(), job, effective.resolvedAssembly, nil, inputSlots)
		if err != nil {
			t.Fatalf("admitPlannedCloudCapture: %v", err)
		}
		defer releaseCapture()
		for i, slot := range inputSlots {
			src, ok := bodies.Open(context.Background(), fmt.Sprintf("src-a-%d", i))
			if !ok {
				t.Fatalf("open source src-a-%d failed", i)
			}
			if err := bodies.StageJobBody(context.Background(), slot.ArtifactID, runtimeartifact.ArtifactRecord{
				ProducerJobID: jobID,
				Owner:         owner,
				MimeType:      "image/png",
			}, src.Body); err != nil {
				t.Fatal(err)
			}
		}
		if err := f.service.bindCloudCredentialCustody(context.Background(), jobID, effective.resolvedAssembly); err != nil {
			t.Fatalf("bindCloudCredentialCustody: %v", err)
		}
		custodyRef := effective.resolvedAssembly.CredentialCustodyRef
		if _, created, err := store.createOwnedAndBindCapturedInputsChecked(job, nil, nil, "", nil, effective.resolvedAssembly, true, nil); err != nil || !created {
			t.Fatalf("create job: created=%v err=%v", created, err)
		}
		if creates.Load() != 0 {
			t.Fatalf("expected 0 provider calls before crash, got %d", creates.Load())
		}

		// Simulate Runtime crash & restart before dispatch.
		reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(statePath)
		if err != nil {
			t.Fatal(err)
		}
		reopenedBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		restartedSvc := newTestService(nil)
		restartedSvc.config = f.service.config
		restartedSvc.connStore = f.service.connStore
		restartedSvc.remoteMediaHost = f.service.remoteMediaHost
		restartedSvc.capabilityDrivers = f.service.capabilityDrivers
		restartedSvc.scenarioJobs = reopenedStore
		restartedSvc.SetRuntimeArtifactStore(reopenedBodies)

		if err := restartedSvc.ReconcileNativeBodyPublications(); err != nil {
			t.Fatal(err)
		}
		if err := restartedSvc.releaseRecoveredTerminalCloudCredentialCustody(); err != nil {
			t.Fatal(err)
		}

		recovered, ok := reopenedStore.get(jobID)
		if !ok || recovered.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
			recovered.GetReasonCode() != runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED ||
			recovered.GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED ||
			recovered.GetInterruption().GetCause() != runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_RUNTIME_RESTART ||
			recovered.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_CALLER_MAY_RESUBMIT ||
			!recovered.GetDiagnostic().GetRetryable() {
			t.Fatalf("state a pre-dispatch recovery = %+v ok=%v, want FAILED/AI_EXECUTION_INTERRUPTED/NOT_DISPATCHED/CALLER_MAY_RESUBMIT/Retryable=true", recovered, ok)
		}
		if reopenedStore.startExecution(jobID) || creates.Load() != 0 {
			t.Fatalf("failed pre-dispatch job allowed execution: creates=%d", creates.Load())
		}
		for _, slot := range inputSlots {
			if _, complete := reopenedBodies.JobBodyStat(jobID, slot.ArtifactID); complete {
				t.Fatalf("state a private input body %s leaked after startup cleanup", slot.ArtifactID)
			}
			if _, visible := reopenedBodies.Stat(slot.ArtifactID); visible {
				t.Fatalf("state a private input body %s was published publicly", slot.ArtifactID)
			}
		}
		if len(reopenedStore.inputBodyArtifactIDs(jobID)) != 0 {
			t.Fatalf("state a inputBodyArtifactIDs not cleared: %v", reopenedStore.inputBodyArtifactIDs(jobID))
		}
		if secret, err := f.service.connStore.LoadCredentialCustody(custodyRef); err != nil || secret != "" {
			t.Fatalf("state a sealed credential leaked after startup cleanup: secret=%q err=%v", secret, err)
		}
	})

	t.Run("state_b_dispatched_with_persisted_receipt_polls_without_resubmitting", func(t *testing.T) {
		var creates, queries, downloads atomic.Int32
		var endpoint string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.Method == http.MethodPost:
				creates.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprint(w, `{"output":{"task_id":"crash-receipt-b","task_status":"PENDING"}}`)
			case r.Method == http.MethodGet && r.URL.Path == "/api/v1/tasks/crash-receipt-b":
				queries.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprintf(w, `{"output":{"task_id":"crash-receipt-b","task_status":"SUCCEEDED","results":[{"url":"%s/result.png"}]}}`, endpoint)
			case r.Method == http.MethodGet && r.URL.Path == "/result.png":
				downloads.Add(1)
				w.Header().Set("Content-Type", "image/png")
				_, _ = w.Write(pngBytes)
			default:
				http.NotFound(w, r)
			}
		}))
		defer server.Close()
		endpoint = server.URL

		statePath := filepath.Join(t.TempDir(), "local-state.json")
		artifactRoot := t.TempDir()
		f := newManagedCloudScenarioTestFixture(t, "dashscope", "wan2.7-image-pro", endpoint, Config{AllowLoopbackEndpoint: true})
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		bodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		f.service.scenarioJobs = store
		f.service.SetRuntimeArtifactStore(bodies)

		req := &runtimev1.SubmitScenarioJobRequest{
			Head:         cloneScenarioHead(head),
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "poll persisted receipt"},
			}},
		}
		effective, err := f.service.captureCloudMediaEffectiveInputs(withCloudScenarioTestIntent(ownerCtx, "image.generate", f.targetRef), head, req, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB)
		if err != nil {
			t.Fatal(err)
		}
		defer effective.release()

		jobID := "job-crash-state-b"
		now := timestamppb.New(time.Now().UTC())
		job := &runtimev1.ScenarioJob{
			JobId:             jobID,
			Head:              cloneScenarioHead(head),
			ScenarioType:      runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			ExecutionMode:     runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			ModelResolved:     effective.modelResolved(),
			Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED,
			ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
			CreatedAt:         now,
			UpdatedAt:         now,
			TraceId:           effective.traceID,
		}
		inputSlots := makeJobBodySlotsForTest(jobID+"-in", 2, int64(len(pngBytes)))
		releaseCapture, err := f.service.admitPlannedCloudCapture(context.Background(), job, effective.resolvedAssembly, nil, inputSlots)
		if err != nil {
			t.Fatal(err)
		}
		defer releaseCapture()
		owner := runtimeArtifactOwner(head)
		for _, slot := range inputSlots {
			stageBytesIntoJobBodyForTest(t, bodies, jobID, slot.ArtifactID, owner, "image/png", pngBytes)
		}
		if err := f.service.bindCloudCredentialCustody(context.Background(), jobID, effective.resolvedAssembly); err != nil {
			t.Fatal(err)
		}
		if _, created, err := store.createOwnedAndBindCapturedInputsChecked(job, nil, nil, "", nil, effective.resolvedAssembly, true, nil); err != nil || !created {
			t.Fatalf("create job: created=%v err=%v", created, err)
		}
		if _, changed, err := store.transition(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil || !changed {
			t.Fatal(err)
		}
		if err := store.markScenarioDispatchPossible(context.Background(), jobID); err != nil {
			t.Fatal(err)
		}
		origin, _ := nimillm.CanonicalEndpointOrigin(effective.resolvedAssembly.Connector.Endpoint, true)
		receipt := &nimillm.AsyncTaskReceipt{
			Version:           nimillm.AsyncTaskReceiptVersion,
			DialectID:         nimillm.DialectDashScopeImages,
			Capability:        "image.generate",
			TaskID:            "crash-receipt-b",
			EndpointOrigin:    origin,
			BindingOwner:      effective.resolvedAssembly.Connector.ConnectorID,
			QueryPathTemplate: "/api/v1/tasks/{task_id}",
		}
		if err := store.bindNativeReceipt(jobID, receipt); err != nil {
			t.Fatalf("bindNativeReceipt: %v", err)
		}

		// Simulate crash & restart after receipt persistence.
		reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(statePath)
		if err != nil {
			t.Fatal(err)
		}
		reopenedBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		restartedSvc := newTestService(nil)
		restartedSvc.config = f.service.config
		restartedSvc.connStore = f.service.connStore
		restartedSvc.remoteMediaHost = f.service.remoteMediaHost
		restartedSvc.capabilityDrivers = f.service.capabilityDrivers
		restartedSvc.scenarioJobs = reopenedStore
		restartedSvc.SetRuntimeArtifactStore(reopenedBodies)

		if err := restartedSvc.ReconcileNativeBodyPublications(); err != nil {
			t.Fatal(err)
		}
		if err := restartedSvc.releaseRecoveredTerminalCloudCredentialCustody(); err != nil {
			t.Fatal(err)
		}

		// Pre-Get state: still RUNNING + ACCEPTED, receipt preserved, input bodies preserved.
		mid, ok := reopenedStore.get(jobID)
		if !ok || mid.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING ||
			mid.GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED {
			t.Fatalf("receipt-backed job did not survive restart as RUNNING/ACCEPTED: %+v ok=%v", mid, ok)
		}
		if gotReceipt := reopenedStore.originalNativeReceipt(jobID); gotReceipt == nil || gotReceipt.TaskID != "crash-receipt-b" {
			t.Fatalf("receipt lost on restart: %+v", gotReceipt)
		}
		if len(reopenedStore.inputBodyArtifactIDs(jobID)) != 2 {
			t.Fatalf("input bodies lost before completion: %v", reopenedStore.inputBodyArtifactIDs(jobID))
		}

		// GetScenarioJob polls the SAME remote task without calling POST create!
		resp, err := restartedSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			t.Fatalf("GetScenarioJob after restart: %v", err)
		}
		if resp.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(resp.GetJob().GetArtifacts()) != 1 {
			t.Fatalf("expected COMPLETED after polling persisted receipt, got %+v issue=%+v", resp.GetJob(), resp.GetObservationIssue())
		}
		waitCompletedScenarioJobCleanup(t, restartedSvc, jobID)

		if creates.Load() != 0 || queries.Load() != 1 || downloads.Load() != 1 {
			t.Fatalf("unexpected remote IO counts: creates=%d (want 0) queries=%d (want 1) downloads=%d (want 1)", creates.Load(), queries.Load(), downloads.Load())
		}
		outID := resp.GetJob().GetArtifacts()[0].GetArtifactId()
		if outID != jobID+"-result-1" {
			t.Fatalf("output artifact id = %q, want %q", outID, jobID+"-result-1")
		}
		if _, visible := reopenedBodies.Stat(outID); !visible {
			t.Fatalf("published output %s not visible", outID)
		}
		for _, slot := range inputSlots {
			if _, complete := reopenedBodies.JobBodyStat(jobID, slot.ArtifactID); complete {
				t.Fatalf("private input body %s leaked after receipt-recovery completion", slot.ArtifactID)
			}
			if _, visible := reopenedBodies.Stat(slot.ArtifactID); visible {
				t.Fatalf("private input body %s was published publicly", slot.ArtifactID)
			}
		}
	})

	t.Run("state_c_cloud_dispatched_without_receipt_settles_outcome_uncertain_and_cleans_inputs", func(t *testing.T) {
		var creates atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			creates.Add(1)
			http.Error(w, "unexpected blind re-dispatch", http.StatusInternalServerError)
		}))
		defer server.Close()

		statePath := filepath.Join(t.TempDir(), "local-state.json")
		artifactRoot := t.TempDir()
		f := newManagedCloudScenarioTestFixture(t, "dashscope", "wan2.7-image-pro", server.URL, Config{AllowLoopbackEndpoint: true})
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		bodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		f.service.scenarioJobs = store
		f.service.SetRuntimeArtifactStore(bodies)

		req := &runtimev1.SubmitScenarioJobRequest{
			Head:         cloneScenarioHead(head),
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "crash after dispatch without receipt"},
			}},
		}
		effective, err := f.service.captureCloudMediaEffectiveInputs(withCloudScenarioTestIntent(ownerCtx, "image.generate", f.targetRef), head, req, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB)
		if err != nil {
			t.Fatal(err)
		}
		defer effective.release()

		jobID := "job-crash-state-c-cloud"
		now := timestamppb.New(time.Now().UTC())
		job := &runtimev1.ScenarioJob{
			JobId:             jobID,
			Head:              cloneScenarioHead(head),
			ScenarioType:      runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			ExecutionMode:     runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			ModelResolved:     effective.modelResolved(),
			Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED,
			ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
			CreatedAt:         now,
			UpdatedAt:         now,
			TraceId:           effective.traceID,
		}
		inputSlots := makeJobBodySlotsForTest(jobID+"-in", 3, int64(len(pngBytes)))
		releaseCapture, err := f.service.admitPlannedCloudCapture(context.Background(), job, effective.resolvedAssembly, nil, inputSlots)
		if err != nil {
			t.Fatal(err)
		}
		defer releaseCapture()
		owner := runtimeArtifactOwner(head)
		for _, slot := range inputSlots {
			stageBytesIntoJobBodyForTest(t, bodies, jobID, slot.ArtifactID, owner, "image/png", pngBytes)
		}
		if err := f.service.bindCloudCredentialCustody(context.Background(), jobID, effective.resolvedAssembly); err != nil {
			t.Fatal(err)
		}
		if _, created, err := store.createOwnedAndBindCapturedInputsChecked(job, nil, nil, "", nil, effective.resolvedAssembly, true, nil); err != nil || !created {
			t.Fatalf("create job: created=%v err=%v", created, err)
		}
		if _, changed, err := store.transition(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil || !changed {
			t.Fatal(err)
		}
		// Mark dispatch intent crossed, then crash BEFORE any receipt is persisted.
		if err := store.markScenarioDispatchPossible(context.Background(), jobID); err != nil {
			t.Fatal(err)
		}

		reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(statePath)
		if err != nil {
			t.Fatal(err)
		}
		reopenedBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		restartedSvc := newTestService(nil)
		restartedSvc.config = f.service.config
		restartedSvc.connStore = f.service.connStore
		restartedSvc.remoteMediaHost = f.service.remoteMediaHost
		restartedSvc.scenarioJobs = reopenedStore
		restartedSvc.SetRuntimeArtifactStore(reopenedBodies)

		if err := restartedSvc.ReconcileNativeBodyPublications(); err != nil {
			t.Fatal(err)
		}
		if err := restartedSvc.releaseRecoveredTerminalCloudCredentialCustody(); err != nil {
			t.Fatal(err)
		}

		resp, err := restartedSvc.GetScenarioJob(ownerCtx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			t.Fatalf("GetScenarioJob(state c): %v", err)
		}
		got := resp.GetJob()
		if got.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
			got.GetReasonCode() != runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED ||
			got.GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN ||
			got.GetInterruption().GetCause() != runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_RUNTIME_RESTART ||
			got.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN ||
			got.GetDiagnostic().GetRetryable() {
			t.Fatalf("unexpected state c recovery projection: %+v", got)
		}
		if reopenedStore.startExecution(jobID) || creates.Load() != 0 {
			t.Fatalf("uncertain job allowed blind re-dispatch: creates=%d", creates.Load())
		}
		for _, slot := range inputSlots {
			if _, complete := reopenedBodies.JobBodyStat(jobID, slot.ArtifactID); complete {
				t.Fatalf("state c private input body %s leaked after OUTCOME_UNCERTAIN cleanup", slot.ArtifactID)
			}
			if _, visible := reopenedBodies.Stat(slot.ArtifactID); visible {
				t.Fatalf("state c private input body %s became public", slot.ArtifactID)
			}
		}
		if len(reopenedStore.inputBodyArtifactIDs(jobID)) != 0 {
			t.Fatalf("state c inputBodyArtifactIDs not cleared: %v", reopenedStore.inputBodyArtifactIDs(jobID))
		}
	})

	t.Run("state_c_external_receipt_pending_settles_outcome_uncertain_and_cleans_inputs", func(t *testing.T) {
		statePath := filepath.Join(t.TempDir(), "local-state.json")
		artifactRoot := t.TempDir()
		store, err := newScenarioJobStoreForLocalStatePath(statePath)
		if err != nil {
			t.Fatal(err)
		}
		bodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		svc := newTestService(nil)
		svc.scenarioJobs = store
		svc.SetRuntimeArtifactStore(bodies)

		jobID := "job-crash-state-c-external"
		now := timestamppb.New(time.Now().UTC())
		extJob := &runtimev1.ScenarioJob{
			JobId:             jobID,
			Head:              cloneScenarioHead(head),
			ScenarioType:      runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			ExecutionMode:     runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
			Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED,
			ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
			CreatedAt:         now,
			UpdatedAt:         now,
			TraceId:           "trace-" + jobID,
		}
		extAssembly := &externalResolvedAssembly{
			Version:   externalResolvedAssemblyVersion,
			AccountID: head.GetSubjectUserId(),
			Capture: &externalexec.ExternalExecutionCapture{
				ExecutorID:         "exec-comfy-1",
				ResolvedOrigin:     "http://127.0.0.1:8188",
				AdapterKind:        externalexec.AdapterComfyUIServer,
				Locality:           externalexec.LocalitySameHost,
				AuthKind:           externalexec.AuthNone,
				TargetID:           "workflow-1",
				CapabilityContract: "image.generate",
				Media: &externalexec.MediaJobCapture{
					FrozenAPIPromptJSON: `{"1":{"class_type":"CheckpointLoaderSimple"}}`,
				},
			},
			Receipt:        &externalexec.ExternalJobReceipt{RemoteJobID: "pending-unacked-1", SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN},
			ReceiptPending: true,
		}

		inputSlots := makeJobBodySlotsForTest(jobID+"-in", 2, int64(len(pngBytes)))
		captureRecord := &scenarioJobRecord{
			job:              cloneScenarioJob(extJob),
			externalAssembly: extAssembly,
			createdAt:        now.AsTime(),
			updatedAt:        now.AsTime(),
		}
		_, releaseCapture := store.captureRowScope(context.Background(), extJob)
		defer releaseCapture()
		if err := svc.admitScenarioCaptureRow(captureRecord, inputSlots); err != nil {
			t.Fatalf("admitScenarioCaptureRow(external): %v", err)
		}
		owner := runtimeArtifactOwner(head)
		for _, slot := range inputSlots {
			stageBytesIntoJobBodyForTest(t, bodies, jobID, slot.ArtifactID, owner, "image/png", pngBytes)
		}
		if _, created, err := store.createOwnedAndBindCapturedInputsWithCustodyModeChecked(extJob, nil, nil, "", nil, nil, extAssembly, false, nil, nil); err != nil || !created {
			t.Fatalf("create external job: created=%v err=%v", created, err)
		}
		if _, changed, err := store.transition(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil || !changed {
			t.Fatal(err)
		}
		if err := store.markScenarioDispatchPossible(context.Background(), jobID); err != nil {
			t.Fatal(err)
		}

		reopenedStore, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(statePath)
		if err != nil {
			t.Fatal(err)
		}
		reopenedBodies, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatal(err)
		}
		restartedSvc := newTestService(nil)
		restartedSvc.scenarioJobs = reopenedStore
		restartedSvc.SetRuntimeArtifactStore(reopenedBodies)
		if err := restartedSvc.ReconcileNativeBodyPublications(); err != nil {
			t.Fatal(err)
		}

		got, ok := reopenedStore.get(jobID)
		if !ok || got.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
			got.GetReasonCode() != runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED ||
			got.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN ||
			got.GetDiagnostic().GetRetryable() {
			t.Fatalf("external ReceiptPending job = %+v ok=%v, want FAILED/OUTCOME_UNCERTAIN/Retryable=false", got, ok)
		}
		if reopenedStore.startExecution(jobID) {
			t.Fatal("external ReceiptPending job allowed blind re-dispatch")
		}
		for _, slot := range inputSlots {
			if _, complete := reopenedBodies.JobBodyStat(jobID, slot.ArtifactID); complete {
				t.Fatalf("external ReceiptPending input body %s leaked after cleanup", slot.ArtifactID)
			}
		}
		if len(reopenedStore.inputBodyArtifactIDs(jobID)) != 0 {
			t.Fatalf("external ReceiptPending inputBodyArtifactIDs not cleared: %v", reopenedStore.inputBodyArtifactIDs(jobID))
		}
	})
}
