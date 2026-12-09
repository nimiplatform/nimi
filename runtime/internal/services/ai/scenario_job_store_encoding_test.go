package ai

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/protobuf/encoding/protojson"
)

// The direct envelopes must preserve the existing serialized protocol, not
// merely decode to a superficially similar object. Rows come from the same
// canonical row encoder used by the actual writer.
func TestScenarioJobPersistsLateReceiptAndConfirmedCancelWithoutNewTimestamps(t *testing.T) {
	store, _ := newDurableScenarioJobStoreForFailureTest(t)
	job := completedScenarioJobForIsolationTest("late-encoded-receipt")
	job.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
	assembly := cloudAssemblyForIsolationTest(t, job)
	beginCloudCredentialCustodyForTest(t, store, job.JobId)
	if _, created, err := store.createOwnedAndBindCloudAssemblyChecked(job, nil, nil, "", assembly); err != nil || !created {
		t.Fatal(err)
	}
	transitionScenarioJobForDatabaseTest(t, store, job.JobId, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING)
	if err := store.markScenarioDispatchPossible(context.Background(), job.JobId); err != nil {
		t.Fatal(err)
	}
	if _, canceled, err := store.requestCancel(job.JobId, "cancel before receipt"); err != nil || !canceled {
		t.Fatal(err)
	}
	terminalAt := store.jobs[job.JobId].terminalAt
	updatedAt := store.jobs[job.JobId].updatedAt
	origin, _ := nimillm.CanonicalEndpointOrigin(assembly.Connector.Endpoint, true)
	if origin == "" {
		origin = "https://dashscope.aliyuncs.com"
	}
	receipt := &nimillm.AsyncTaskReceipt{Version: nimillm.AsyncTaskReceiptVersion, DialectID: nimillm.DialectDashScopeImages, Capability: "image.generate", TaskID: "original-cached-task", EndpointOrigin: origin, BindingOwner: assembly.Connector.ConnectorID, QueryPathTemplate: "/api/v1/tasks/{task_id}"}
	store.persistenceFailure = func(scenarioJobPersistenceAttempt) error { return errors.New("receipt storage unavailable") }
	if err := store.bindNativeReceipt(job.JobId, receipt, true); err == nil {
		t.Fatal("receipt failure was acknowledged")
	}
	if !store.nativeReceiptNeedsPersistence(job.JobId) {
		t.Fatal("failed receipt was cached as acknowledged")
	}
	store.persistenceFailure = nil
	createLocalScenarioJobForDatabaseTest(t, store, "unrelated-write", "", "")
	if row := persistedJobForTest(t, store, job.JobId); row.NativeReceipt != nil {
		t.Fatal("unrelated write published an unpersisted receipt")
	}
	if err := store.bindNativeReceipt(job.JobId, receipt, true); err != nil {
		t.Fatal(err)
	}
	if row := persistedJobForTest(t, store, job.JobId); row.NativeReceipt == nil || row.NativeReceipt.TaskID != receipt.TaskID {
		t.Fatal("late receipt did not replace cached projection")
	}
	if err := store.confirmNativeStop(context.Background(), job.JobId); err != nil {
		t.Fatal(err)
	}
	row := persistedJobForTest(t, store, job.JobId)
	var final runtimev1.ScenarioJob
	if err := protojson.Unmarshal(row.Job, &final); err != nil {
		t.Fatal(err)
	}
	if final.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED || final.GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED || !row.TerminalAt.Equal(terminalAt) || !row.UpdatedAt.Equal(updatedAt) {
		t.Fatalf("cached cancellation lost its refinement or renewed its clocks: %v", &final)
	}
	assertScenarioJobStoreMirrorsMemory(t, store)
	// The public retention boundary can leave private receipt/custody duties
	// alive. Maintenance has no attempt.JobID and must still refresh this row.
	if err := store.maintainDurableState(time.Now().Add(2 * scenarioJobRetention)); err != nil {
		t.Fatal(err)
	}
	row = persistedJobForTest(t, store, job.JobId)
	if !row.PublicEvicted || row.NativeReceipt == nil || !row.TerminalAt.Equal(terminalAt) {
		t.Fatal("public eviction reused a stale row or discarded private ownership")
	}
}

func persistedJobForTest(t *testing.T, store *scenarioJobStore, id string) scenarioJobDiskRecord {
	t.Helper()
	records, _, _ := durableScenarioJobRowsForTest(t, store.durablePath)
	var row scenarioJobDiskRecord
	if err := json.Unmarshal(records[id], &row); err != nil {
		t.Fatal(err)
	}
	return row
}
