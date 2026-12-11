package ai

import (
	"fmt"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

func cloneInputCleanup(value *nimillm.InputCleanupResult) *nimillm.InputCleanupResult {
	if value == nil {
		return nil
	}
	copy := *value
	return &copy
}

// This is cleanup lifecycle state in the existing Job journal. Keeping it with
// the original Job prevents repeated DELETEs and loss of the disposition when
// terminal credential custody is released; audit remains a separate observation.
func (s *scenarioJobStore) recordInputCleanup(jobID string, result nimillm.InputCleanupResult) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	record := s.jobs[jobID]
	if record == nil {
		return fmt.Errorf("input cleanup Job is unavailable")
	}
	previous := record.inputCleanup
	if previous != nil && (previous.Scope != "realm_relay" || previous.State != "unconfirmed" || result.Scope != "realm_relay" || result.State == "unconfirmed") {
		return nil
	}
	if result.Scope == "" {
		result.Scope = "provider_upload"
	}
	record.inputCleanup = cloneInputCleanup(&result)
	if err := validateInputCleanupRecord(record); err != nil {
		record.inputCleanup = previous
		return err
	}
	if err := s.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistTransition, JobID: jobID, Status: record.job.GetStatus()}); err != nil {
		record.inputCleanup = previous
		return err
	}
	return nil
}

func (s *scenarioJobStore) currentInputCleanup(jobID string) *nimillm.InputCleanupResult {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if record := s.jobs[jobID]; record != nil {
		return cloneInputCleanup(record.inputCleanup)
	}
	return nil
}

func validateInputCleanupRecord(record *scenarioJobRecord) error {
	if err := validateStagedInputRecord(record); err != nil {
		return err
	}
	if record.inputCleanup == nil {
		return nil
	}
	value := record.inputCleanup
	invalid := fmt.Errorf("invalid input-storage cleanup disposition")
	if record.cloudAssembly == nil {
		return invalid
	}
	if value.Scope != "" && value.Scope != "realm_relay" && value.Scope != "provider_upload" {
		return invalid
	}
	if len(record.stagedInputs) > 0 && value.Scope != "" && record.stagedInputs[0].Mode != value.Scope {
		return invalid
	}
	limit := 16
	if len(record.stagedInputs) == 0 && value.State != "not_required" {
		return invalid
	}
	switch value.State {
	case "not_required", "deleted", "failed", "unconfirmed":
	default:
		return invalid
	}
	total := 0
	for _, n := range []int{value.Deleted, value.Absent, value.Failed, value.Unconfirmed} {
		if n < 0 || n > limit {
			return invalid
		}
		total += n
	}
	if total > limit {
		return invalid
	}
	if len(record.stagedInputs) > 0 && total != len(record.stagedInputs) && value.Scope != "realm_relay" {
		return invalid
	}
	if value.State == "deleted" && (value.Failed+value.Unconfirmed > 0 || value.Deleted+value.Absent == 0) {
		return invalid
	}
	if value.State == "not_required" && total != 0 {
		return invalid
	}
	if _, ok := runtimev1.ReasonCode_name[int32(value.ReasonCode)]; !ok {
		return invalid
	}
	return nil
}

func projectInputCleanup(job *runtimev1.ScenarioJob, record *scenarioJobRecord) {
	value := record.inputCleanup
	if job == nil || value == nil {
		return
	}
	scope := value.Scope
	if scope == "" {
		scope = "provider_upload"
	}
	var state runtimev1.InputCleanupState
	switch value.State {
	case "not_required":
		state = runtimev1.InputCleanupState_INPUT_CLEANUP_STATE_NOT_REQUIRED
	case "deleted":
		state = runtimev1.InputCleanupState_INPUT_CLEANUP_STATE_DELETED
	case "unconfirmed":
		state = runtimev1.InputCleanupState_INPUT_CLEANUP_STATE_UNCONFIRMED
	case "failed":
		state = runtimev1.InputCleanupState_INPUT_CLEANUP_STATE_FAILED
	}
	job.InputCleanup = &runtimev1.InputCleanupDisposition{
		Scope:      scope,
		State:      state,
		ReasonCode: value.ReasonCode,
	}
}
