package ai

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

const (
	maxScenarioInputBodySlots  = 64
	maxScenarioOutputBodySlots = 16
)

func validateScenarioBodyIDList(ids []string, limit int, kind string) error {
	if len(ids) > limit {
		return fmt.Errorf("Job %s body set exceeds its admitted count", kind)
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if id == "" || id != strings.TrimSpace(id) || len(id) > 160 || seen[id] {
			return fmt.Errorf("Job %s body slot identity is invalid", kind)
		}
		seen[id] = true
	}
	return nil
}

func validateScenarioInputBodyIDs(ids []string) error {
	return validateScenarioBodyIDList(ids, maxScenarioInputBodySlots, "input")
}

func validateScenarioOutputBodyIDs(ids []string) error {
	return validateScenarioBodyIDList(ids, maxScenarioOutputBodySlots, "output")
}

func validateScenarioBodyLedgers(inputIDs, outputIDs []string) error {
	if err := validateScenarioInputBodyIDs(inputIDs); err != nil {
		return err
	}
	if err := validateScenarioOutputBodyIDs(outputIDs); err != nil {
		return err
	}
	if len(inputIDs) == 0 || len(outputIDs) == 0 {
		return nil
	}
	inputs := make(map[string]struct{}, len(inputIDs))
	for _, id := range inputIDs {
		inputs[id] = struct{}{}
	}
	for _, id := range outputIDs {
		if _, collision := inputs[id]; collision {
			return fmt.Errorf("Job input and output body ledgers cannot share artifact identity %q", id)
		}
	}
	return nil
}

func (s *Service) prepareScenarioBodySlots(ctx context.Context, jobID string, slots []runtimeartifact.JobBodySlot) error {
	store, ok := s.runtimeArtifacts.(runtimeartifact.JobBodyStore)
	if !ok {
		return fmt.Errorf("Job body custody owner unavailable")
	}
	return s.scenarioJobs.withJobWorkAuthority(jobID, func() error {
		s.scenarioJobs.mu.Lock()
		defer s.scenarioJobs.mu.Unlock()
		r := s.scenarioJobs.jobs[jobID]
		if r == nil || isTerminalScenarioJobStatus(r.job.GetStatus()) || ctx.Err() != nil {
			return fmt.Errorf("Job body admission is closed")
		}
		ids := make([]string, 0, len(slots))
		for _, slot := range slots {
			ids = append(ids, slot.ArtifactID)
		}
		if err := validateScenarioBodyLedgers(r.inputBodyArtifactIDs, ids); err != nil {
			return err
		}
		if len(r.outputBodyArtifactIDs) > 0 {
			for _, id := range ids {
				found := false
				for _, owned := range r.outputBodyArtifactIDs {
					if owned == id {
						found = true
						break
					}
				}
				if !found {
					return fmt.Errorf("Job output body set cannot grow after admission")
				}
			}
			return store.PrepareJobBodies(jobID, s.runtimeArtifactOwnerForJobRecord(r), slots)
		}
		r.outputBodyArtifactIDs = ids
		s.scenarioJobs.jobBodies = store
		if err := s.scenarioJobs.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistTransition, JobID: jobID, Status: r.job.GetStatus()}); err != nil {
			r.outputBodyArtifactIDs = nil
			return err
		}
		owner := s.runtimeArtifactOwnerForJobRecord(r)
		err := store.PrepareJobBodies(jobID, owner, slots)
		if errors.Is(err, runtimeartifact.ErrJobBodyCapacity) {
			return jobCapacityError(err)
		}
		return err
	})
}

func (s *Service) runtimeArtifactOwnerForJobRecord(record *scenarioJobRecord) *runtimeartifact.ArtifactOwner {
	if owner := record.localAppOwner; owner.valid() {
		return &runtimeartifact.ArtifactOwner{SubjectUserID: owner.AccountID, RegisteredAppSubject: owner.RegisteredAppSubject, AppID: owner.ProducerAppID}
	}
	return runtimeArtifactOwner(record.job.GetHead())
}
