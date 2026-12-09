package ai

import (
	"context"
	"fmt"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"

	"testing"
)

func admittedDispatchJob(t *testing.T) (*scenarioJobStore, string) {
	t.Helper()
	store, _ := newDurableScenarioJobStoreForFailureTest(t)
	job := completedScenarioJobForIsolationTest("carrier-job")
	job.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
	assembly := cloudAssemblyForIsolationTest(t, job)
	beginCloudCredentialCustodyForTest(t, store, job.JobId)
	if _, created, err := store.createOwnedAndBindCloudAssemblyChecked(job, nil, nil, "carrier-action", assembly); err != nil || !created {
		t.Fatalf("admit actual Job: %v", err)
	}
	if !store.startExecution(job.JobId) {
		t.Fatal("start admitted work")
	}
	if _, _, err := store.transition(job.JobId, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil {
		t.Fatal(err)
	}
	if err := store.markScenarioDispatchPossible(context.Background(), job.JobId); err != nil {
		t.Fatal(err)
	}
	return store, job.JobId
}

func TestJobCountAdmissionDoesNotBlockExistingCancel(t *testing.T) {
	store, id := admittedDispatchJob(t)
	for i := 1; i < scenarioJobOwnerMaximumNonterminal; i++ {
		job := completedScenarioJobForIsolationTest(fmt.Sprintf("count-%d", i))
		job.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
		beginCloudCredentialCustodyForTest(t, store, job.JobId)
		if _, created, err := store.createOwnedAndBindCloudAssemblyChecked(job, nil, nil, "", cloudAssemblyForIsolationTest(t, job)); err != nil || !created {
			t.Fatalf("small current record %d rejected: %v", i, err)
		}
	}
	job := completedScenarioJobForIsolationTest("count-rejected")
	job.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED
	beginCloudCredentialCustodyForTest(t, store, job.JobId)
	if _, created, err := store.createOwnedAndBindCloudAssemblyChecked(job, nil, nil, "", cloudAssemblyForIsolationTest(t, job)); err == nil || created {
		t.Fatal("new Job exceeded count bound")
	}
	canceled, changed, err := store.requestCancel(id, "owner cancel at full task count")
	if err != nil || !changed || canceled.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		t.Fatalf("existing control acquired a new Job slot: %v", err)
	}
	reopened := cloneScenarioJobStoreForReopenTest(t, store)
	actual, ok := reopened.get(id)
	if !ok || actual.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED || actual.GetSubmissionOutcome() == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED {
		t.Fatalf("reopen lost cancellation/dispatch: %v", actual)
	}
}
