package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const testCustomKeylessRoute = runtimev1.RoutePolicy(99)
const testCustomKeylessReceiptAdapter = "test_custom_keyless_adapter"

type testCustomKeylessRouteAdapter struct {
	route           runtimev1.RoutePolicy
	submitCalls     *atomic.Int32
	observeCalls    *atomic.Int32
	afterCancelCall *atomic.Int32
	releaseCalls    *atomic.Int32
	onObserve       func(ctx context.Context, s *Service, jobID string, version uint64)
}

func (a testCustomKeylessRouteAdapter) Route() runtimev1.RoutePolicy {
	return a.route
}

func (a testCustomKeylessRouteAdapter) ValidIntent(intent executionintent.Intent) bool {
	return intent.Route == a.route
}

func (a testCustomKeylessRouteAdapter) Submit(
	ctx context.Context,
	s *Service,
	req *runtimev1.SubmitScenarioJobRequest,
	_ executionintent.Intent,
	mode runtimev1.ExecutionMode,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.SubmitScenarioJobResponse, error) {
	if a.submitCalls != nil {
		a.submitCalls.Add(1)
	}
	now := timestamppb.New(time.Now().UTC())
	job := &runtimev1.ScenarioJob{
		JobId:             "job-custom-" + strings.TrimSpace(req.GetIdempotencyKey()),
		Head:              cloneScenarioHead(req.GetHead()),
		ScenarioType:      req.GetScenarioType(),
		ExecutionMode:     mode,
		RouteDecision:     a.route,
		ModelResolved:     "custom-keyless-target",
		Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
		CreatedAt:         now,
		UpdatedAt:         now,
		TraceId:           "trace-custom-" + strings.TrimSpace(req.GetIdempotencyKey()),
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}
	if job.JobId == "job-custom-" {
		job.JobId = "job-custom-1"
		job.TraceId = "trace-custom-1"
	}
	created, _, err := s.scenarioJobs.createOwnedAndBindChecked(job, func() {}, localAppJobOwnerFromContext(ctx), "")
	if err != nil {
		return nil, err
	}
	return &runtimev1.SubmitScenarioJobResponse{Job: created}, nil
}

func (a testCustomKeylessRouteAdapter) EncodeDiskCapture(_ string, _ *scenarioJobRecord, _ *scenarioJobDiskRecord) error {
	return nil
}

func (a testCustomKeylessRouteAdapter) DecodeDiskCapture(_ *scenarioJobDiskRecord, _ *scenarioJobRecord) error {
	return nil
}

func (a testCustomKeylessRouteAdapter) HasCapturedInputs(_ *scenarioJobRecord) bool {
	return false
}

func (a testCustomKeylessRouteAdapter) ClearCapturedInputs(_ *scenarioJobRecord) func() {
	return nil
}

func (a testCustomKeylessRouteAdapter) ValidatePersistedJob(_ *runtimev1.ScenarioJob) error {
	return nil
}

func (a testCustomKeylessRouteAdapter) ValidateCapturedInputs(_ *scenarioJobRecord) error {
	return nil
}

func (a testCustomKeylessRouteAdapter) AcceptsExecutionOnRunning() bool {
	return false
}

func (a testCustomKeylessRouteAdapter) ValidateNativeReceiptBind(record *scenarioJobRecord, receipt *nimillm.NativeTaskReceipt) error {
	if record.job.GetExecutionMode() != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
		return fmt.Errorf("custom keyless receipt requires ASYNC_JOB")
	}
	if receipt == nil || receipt.Version != 1 || receipt.Adapter != testCustomKeylessReceiptAdapter || strings.TrimSpace(receipt.TaskID) == "" {
		return fmt.Errorf("invalid custom keyless receipt")
	}
	// Deliberately requires neither cloudAssembly nor CredentialCustodyRef.
	return nil
}

func (a testCustomKeylessRouteAdapter) ValidatePersistedReceiptAndResult(record *scenarioJobRecord) error {
	if record.nativeReceipt == nil || record.nativeReceiptPending {
		return nil
	}
	if err := a.ValidateNativeReceiptBind(record, record.nativeReceipt); err != nil {
		return err
	}
	return validatePersistedNativeReceiptDispatchFacts(record.job)
}

func (a testCustomKeylessRouteAdapter) ValidateNativeResult(_ *scenarioJobRecord) error {
	return nil
}

func (a testCustomKeylessRouteAdapter) HasRecoveryHandle(record *scenarioJobRecord) bool {
	return record != nil && record.nativeReceipt != nil
}

func (a testCustomKeylessRouteAdapter) HasObservationWork(record *scenarioJobRecord) bool {
	return record != nil && (record.nativeReceipt != nil || record.nativeResult != nil)
}

func (a testCustomKeylessRouteAdapter) HasTerminalCleanupWork(_ *scenarioJobRecord) bool {
	return false
}

func (a testCustomKeylessRouteAdapter) HasPrivateRetentionDuty(_ *scenarioJobRecord) bool {
	return false
}

func (a testCustomKeylessRouteAdapter) Observe(ctx context.Context, s *Service, jobID string, version uint64) {
	if a.observeCalls != nil {
		a.observeCalls.Add(1)
	}
	if a.onObserve != nil {
		a.onObserve(ctx, s, jobID, version)
	}
}

func (a testCustomKeylessRouteAdapter) AfterCancel(_ context.Context, s *Service, job *runtimev1.ScenarioJob) *runtimev1.ScenarioJob {
	if a.afterCancelCall != nil {
		a.afterCancelCall.Add(1)
	}
	if job != nil && isTerminalScenarioJobStatus(job.GetStatus()) {
		s.releaseRouteCredentialCustodyForJob(job.GetJobId())
	}
	return job
}

func (a testCustomKeylessRouteAdapter) ReleaseTerminalCustody(_ *Service, _ string) error {
	if a.releaseCalls != nil {
		a.releaseCalls.Add(1)
	}
	return nil
}

func TestScenarioJobRouteRegistryLookupImmutabilityAndOrdering(t *testing.T) {
	base := defaultScenarioJobRouteRegistry()
	if len(base.adapters) != 3 {
		t.Fatalf("default route count = %d, want 3 (Local, Cloud, External)", len(base.adapters))
	}
	if base.adapters[0].Route() != runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL ||
		base.adapters[1].Route() != runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD ||
		base.adapters[2].Route() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		t.Fatalf("unexpected default route order: %v, %v, %v", base.adapters[0].Route(), base.adapters[1].Route(), base.adapters[2].Route())
	}
	if _, ok := base.lookup(runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED); ok {
		t.Fatal("UNSPECIFIED route must not resolve")
	}
	if _, ok := base.lookup(testCustomKeylessRoute); ok {
		t.Fatal("unregistered route must not resolve in default registry")
	}

	extended := base.withAdapters(testCustomKeylessRouteAdapter{route: testCustomKeylessRoute})
	if _, ok := extended.lookup(testCustomKeylessRoute); !ok {
		t.Fatal("extended registry did not resolve custom route")
	}
	if _, ok := base.lookup(testCustomKeylessRoute); ok {
		t.Fatal("withAdapters mutated base registry")
	}
	if len(base.adapters) != 3 || len(extended.adapters) != 4 {
		t.Fatalf("unexpected lengths base=%d extended=%d", len(base.adapters), len(extended.adapters))
	}
}

func TestScenarioJobRouteAdapterCrossRouteContaminationRejectedOnLoadAndCreate(t *testing.T) {
	localJob, localAssembly := localScenarioJobForPersistenceTest(t, "job-cross-local", "loadout-1", "recipe-1", "1")
	cloudJob := completedScenarioJobForIsolationTest("job-cross-cloud")
	cloudAssembly := cloudAssemblyForIsolationTest(t, cloudJob)

	// In-memory create/validation rejects mixed Local+Cloud captures and wrong-route captures.
	if err := validateScenarioJobCapturedInputsPair(localJob, localAssembly, cloudAssembly); err == nil {
		t.Fatal("expected error when both Local and Cloud captures are present")
	}
	if err := validateScenarioJobCapturedInputsPair(localJob, nil, cloudAssembly); err == nil {
		t.Fatal("expected error when Local job carries Cloud capture")
	}
	if err := validateScenarioJobCapturedInputsPair(cloudJob, localAssembly, nil); err == nil {
		t.Fatal("expected error when Cloud job carries Local capture")
	}

	// Disk reload quarantines a row that has cross-route capture contamination while
	// preserving healthy Local and Cloud sibling wire compatibility.
	localStatePath := filepath.Join(t.TempDir(), "local-state.json")
	store, err := newScenarioJobStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, created, err := store.createOwnedAndBindAssemblyChecked(localJob, func() {}, nil, "", localAssembly); err != nil || !created {
		t.Fatalf("create healthy local job: created=%v err=%v", created, err)
	}
	healthyCloudJob := completedScenarioJobForIsolationTest("job-healthy-cloud")
	healthyCloudJob.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
	healthyCloudAssembly := cloudAssemblyForIsolationTest(t, healthyCloudJob)
	beginCloudCredentialCustodyForTest(t, store, healthyCloudJob.JobId)
	if _, created, err := store.createOwnedAndBindCloudAssemblyChecked(healthyCloudJob, func() {}, nil, "", healthyCloudAssembly); err != nil || !created {
		t.Fatalf("create healthy cloud job: created=%v err=%v", created, err)
	}

	// Verify disk JSON keeps exact backward-compatible field names.
	rawDoc, err := readScenarioJobDocument(scenarioJobStorePathForLocalStatePath(localStatePath))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawDoc), `"resolved_assembly":`) || !strings.Contains(string(rawDoc), `"cloud_resolved_assembly":`) {
		t.Fatalf("disk document missing canonical Local/Cloud assembly fields: %s", string(rawDoc))
	}

	// Inject a poisoned row carrying BOTH resolved_assembly and cloud_resolved_assembly.
	snapshot := healthyScenarioJobRawSnapshotForIsolationTest(t)
	poisonJob := completedScenarioJobForIsolationTest("job-poison-cross-route")
	poisonCloud := cloudAssemblyForIsolationTest(t, poisonJob)
	jobRaw, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(poisonJob)
	if err != nil {
		t.Fatal(err)
	}
	localRaw, err := json.Marshal(localAssembly)
	if err != nil {
		t.Fatal(err)
	}
	cloudRaw, err := json.Marshal(poisonCloud)
	if err != nil {
		t.Fatal(err)
	}
	snapshot.Records = append(snapshot.Records, marshalScenarioJobIsolationRowForTest(t, scenarioJobDiskRecord{
		Job:                   jobRaw,
		ResolvedAssembly:      localRaw,
		CloudResolvedAssembly: cloudRaw,
		CreatedAt:             poisonJob.GetCreatedAt().AsTime(),
		UpdatedAt:             poisonJob.GetUpdatedAt().AsTime(),
		TerminalAt:            poisonJob.GetUpdatedAt().AsTime(),
	}))
	poisonBytes, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	poisonStatePath := filepath.Join(t.TempDir(), "poison-state.json")
	poisonStorePath := scenarioJobStorePathForLocalStatePath(poisonStatePath)
	if err := os.MkdirAll(filepath.Dir(poisonStorePath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(poisonStorePath, poisonBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	reopened, err := newScenarioJobStoreForLocalStatePath(poisonStatePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := reopened.get("job-poison-cross-route"); ok {
		t.Fatal("cross-route contaminated row was not quarantined")
	}
	if len(reopened.IsolationDiagnostics()) != 1 {
		t.Fatalf("expected 1 isolation diagnostic, got %d", len(reopened.IsolationDiagnostics()))
	}
}

func TestScenarioJobRouteAdapterSupportsCustomKeylessRouteLifecycle(t *testing.T) {
	var submits, observes, afterCancels, releases atomic.Int32
	customAdapter := testCustomKeylessRouteAdapter{
		route:           testCustomKeylessRoute,
		submitCalls:     &submits,
		observeCalls:    &observes,
		afterCancelCall: &afterCancels,
		releaseCalls:    &releases,
		onObserve: func(ctx context.Context, s *Service, jobID string, _ uint64) {
			job, ok := s.scenarioJobs.get(jobID)
			if !ok {
				return
			}
			if job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
				_ = s.scenarioJobs.confirmNativeStop(ctx, jobID)
			}
		},
	}
	routes := defaultScenarioJobRouteRegistry().withAdapters(customAdapter)
	localStatePath := filepath.Join(t.TempDir(), "custom-route-state.json")
	store, err := newScenarioJobStoreForLocalStatePathWithRoutes(localStatePath, true, routes)
	if err != nil {
		t.Fatal(err)
	}
	svc := &Service{scenarioJobs: store}
	svc.setScenarioJobRouteRegistry(routes)

	owner := scenarioJobUserContext("nimi.desktop", "user-001")
	submitCtx := executionintent.WithIntent(owner, executionintent.Intent{
		CapabilityContract: "image.generate",
		Route:              testCustomKeylessRoute,
	})

	// 1. Submit dispatches cleanly via the registered route adapter.
	resp, err := svc.SubmitScenarioJob(submitCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:           &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"},
		ScenarioType:   runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		IdempotencyKey: "keyless-restart-uncertain",
		Spec:           &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "aurora"}}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob custom route failed: %v", err)
	}
	if submits.Load() != 1 || resp.GetJob().GetRouteDecision() != testCustomKeylessRoute {
		t.Fatalf("unexpected submit response: submits=%d job=%v", submits.Load(), resp.GetJob())
	}
	uncertainID := resp.GetJob().GetJobId()

	// 2. Entering RUNNING on a networked route keeps SubmissionOutcome=UNKNOWN until
	// dispatch-intent / receipt, and restart without receipt yields OUTCOME_UNCERTAIN.
	runningJob, changed, err := store.transition(uncertainID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil)
	if err != nil || !changed || runningJob.GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN {
		t.Fatalf("running transition = %v changed=%v err=%v", runningJob, changed, err)
	}
	if err := store.markScenarioDispatchPossible(context.Background(), uncertainID); err != nil {
		t.Fatalf("markScenarioDispatchPossible: %v", err)
	}

	// 3. Submit a second job on the same keyless route and bind a receipt WITHOUT any
	// Cloud connector or CredentialCustodyRef.
	resp2, err := svc.SubmitScenarioJob(submitCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:           &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"},
		ScenarioType:   runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		IdempotencyKey: "keyless-with-receipt",
		Spec:           &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "nebula"}}},
	})
	if err != nil {
		t.Fatalf("second SubmitScenarioJob failed: %v", err)
	}
	receiptID := resp2.GetJob().GetJobId()
	if _, changed, err := store.transition(receiptID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil || !changed {
		t.Fatalf("transition second job to RUNNING: changed=%v err=%v", changed, err)
	}
	if err := store.markScenarioDispatchPossible(context.Background(), receiptID); err != nil {
		t.Fatalf("markScenarioDispatchPossible second job: %v", err)
	}
	receipt := &nimillm.NativeTaskReceipt{
		Version:           1,
		Adapter:           testCustomKeylessReceiptAdapter,
		TaskID:            "prompt-123",
		QueryPathTemplate: "/history/{task_id}",
		Artifact:          &runtimev1.ScenarioArtifact{ArtifactId: receiptID + "-result-1", MimeType: "image/png"},
	}
	if err := store.bindNativeReceipt(receiptID, receipt); err != nil {
		t.Fatalf("keyless bindNativeReceipt failed: %v", err)
	}

	// 4. Simulate Runtime restart:
	// - uncertainID (dispatched, no receipt) -> FAILED / AI_EXECUTION_INTERRUPTED / OUTCOME_UNCERTAIN
	// - receiptID (has durable receipt) -> survives restart as RUNNING + ACCEPTED
	reopened, err := newScenarioJobStoreForLocalStatePathWithRoutes(localStatePath, true, routes)
	if err != nil {
		t.Fatalf("reopen custom route store: %v", err)
	}
	reopenedUncertain, ok := reopened.get(uncertainID)
	if !ok || reopenedUncertain.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
		reopenedUncertain.GetReasonCode() != runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED ||
		reopenedUncertain.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
		t.Fatalf("uncertain restart projection = %v ok=%v", reopenedUncertain, ok)
	}
	reopenedWithReceipt, ok := reopened.get(receiptID)
	if !ok || reopenedWithReceipt.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING ||
		reopenedWithReceipt.GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED {
		t.Fatalf("receipt restart projection = %v ok=%v", reopenedWithReceipt, ok)
	}

	// 5. Fresh GetScenarioJob invokes custom route Observe; CancelScenarioJob invokes
	// AfterCancel + ReleaseTerminalCustody; follow-up GetScenarioJob confirms stop.
	restartedSvc := &Service{scenarioJobs: reopened}
	restartedSvc.setScenarioJobRouteRegistry(routes)

	got, err := restartedSvc.GetScenarioJob(owner, &runtimev1.GetScenarioJobRequest{JobId: receiptID})
	if err != nil || got.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING || observes.Load() != 1 {
		t.Fatalf("GetScenarioJob observation = %v err=%v observes=%d", got, err, observes.Load())
	}
	releasesBeforeCancel := releases.Load()
	canceled, err := restartedSvc.CancelScenarioJob(owner, &runtimev1.CancelScenarioJobRequest{JobId: receiptID, Reason: "user stop"})
	if err != nil || canceled.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED ||
		canceled.GetJob().GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
		t.Fatalf("CancelScenarioJob = %v err=%v", canceled, err)
	}
	if afterCancels.Load() != 1 || releases.Load() != releasesBeforeCancel+1 {
		t.Fatalf("expected AfterCancel=1 and ReleaseTerminalCustody delta=1, got %d / %d (before=%d)", afterCancels.Load(), releases.Load(), releasesBeforeCancel)
	}
	reopened.mu.RLock()
	canceledTerminalAt := reopened.jobs[receiptID].terminalAt
	reopened.mu.RUnlock()
	confirmed, err := restartedSvc.GetScenarioJob(owner, &runtimev1.GetScenarioJobRequest{JobId: receiptID})
	if err != nil || confirmed.GetJob().GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED || observes.Load() != 2 {
		t.Fatalf("stop confirmation via route adapter = %v err=%v observes=%d", confirmed, err, observes.Load())
	}
	reopened.mu.RLock()
	confirmedTerminalAt := reopened.jobs[receiptID].terminalAt
	reopened.mu.RUnlock()
	if !confirmedTerminalAt.Equal(canceledTerminalAt) || !confirmed.GetJob().GetUpdatedAt().AsTime().Equal(canceled.GetJob().GetUpdatedAt().AsTime()) {
		t.Fatalf("stop confirmation changed terminal/updated clocks: terminal %v->%v updated %v->%v", canceledTerminalAt, confirmedTerminalAt, canceled.GetJob().GetUpdatedAt().AsTime(), confirmed.GetJob().GetUpdatedAt().AsTime())
	}
}
