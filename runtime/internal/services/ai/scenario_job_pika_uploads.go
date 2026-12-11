package ai

import (
	"fmt"
	"github.com/google/uuid"
	"strconv"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.r108
// Upload storage custody is separate from generation acceptance. Registering a
// private hosted locator never changes the public Job or its terminal clock.
func (s *scenarioJobStore) recordPikaUpload(jobID string, upload nimillm.PikaInputUpload) error {
	receipt, err := nimillm.PikaStagingReceipt(upload)
	if err != nil {
		return err
	}
	return s.recordStagedInput(jobID, receipt)
}

func (s *Service) relayInputRecorder(jobID string) func(nimillm.StagedInputRecord) error {
	return func(r nimillm.StagedInputRecord) error {
		if !r.PutComplete {
			return s.scenarioJobs.withJobWorkAuthority(jobID, func() error { return s.scenarioJobs.recordStagedInput(jobID, r) })
		}
		return s.scenarioJobs.recordStagedInput(jobID, r)
	}
}

func (s *scenarioJobStore) recordStagedInput(jobID string, upload nimillm.StagedInputRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.jobs[jobID]
	if r == nil || r.job == nil || r.cloudAssembly == nil || !r.executionStarted || r.nativeObservation {
		return fmt.Errorf("staged input has no original executing Job")
	}
	if upload.Mode == "provider_upload" && !upload.ProviderManagedExpiry {
		for _, input := range cloudInputsForSlot(r.cloudAssembly, cloudSlotVideoMediaReference) {
			index := input.Ordinal
			if raw := input.Attributes["content_index"]; raw != "" {
				n, err := strconv.Atoi(raw)
				if err != nil {
					return err
				}
				index = n
			}
			if index == upload.ContentIndex {
				upload.SHA256 = normalizeHexSHA256(input.SHA256)
				break
			}
		}
	}
	previous := append([]nimillm.StagedInputRecord(nil), r.stagedInputs...)
	found := false
	for i, current := range r.stagedInputs {
		if current.ContentIndex != upload.ContentIndex {
			continue
		}
		if current.ProviderOrigin != upload.ProviderOrigin || current.StagingID != upload.StagingID || current.Mode != upload.Mode || current.ProviderManagedExpiry != upload.ProviderManagedExpiry || current.SHA256 != upload.SHA256 || current.PutComplete && !upload.PutComplete {
			return fmt.Errorf("staged input changed original storage identity")
		}
		r.stagedInputs[i] = upload
		found = true
		break
	}
	if !found {
		if upload.PutComplete || isTerminalScenarioJobStatus(r.job.GetStatus()) || r.publicEvicted || r.inputCleanup != nil {
			return fmt.Errorf("staged input admission is closed")
		}
		r.stagedInputs = append(r.stagedInputs, upload)
	}
	if err := validateStagedInputRecord(r); err != nil {
		r.stagedInputs = previous
		return err
	}
	if err := s.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistTransition, JobID: jobID, Status: r.job.GetStatus()}); err != nil {
		r.stagedInputs = previous
		return err
	}
	return nil
}

func (s *scenarioJobStore) currentPikaUploads(jobID string) []nimillm.PikaInputUpload {
	var out []nimillm.PikaInputUpload
	for _, r := range s.currentStagedInputs(jobID) {
		if r.Mode == "provider_upload" && !r.ProviderManagedExpiry {
			out = append(out, r.PikaUpload())
		}
	}
	return out
}
func (s *scenarioJobStore) currentStagedInputs(jobID string) []nimillm.StagedInputRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if r := s.jobs[jobID]; r != nil {
		return append([]nimillm.StagedInputRecord(nil), r.stagedInputs...)
	}
	return nil
}
func validateStagedInputRecord(r *scenarioJobRecord) error {
	if len(r.stagedInputs) == 0 {
		return nil
	}
	invalid := fmt.Errorf("invalid original staged media receipt")
	if r.cloudAssembly == nil || len(r.stagedInputs) > 16 || r.inputCleanup == nil && r.cloudAssembly.CredentialCustodyRef == "" {
		return invalid
	}
	seen := map[int]bool{}
	for _, u := range r.stagedInputs {
		if u.ContentIndex < 0 || seen[u.ContentIndex] {
			return invalid
		}
		seen[u.ContentIndex] = true
		switch u.Mode {
		case "provider_upload":
			if u.ProviderManagedExpiry {
				if nimillm.ValidateAsyncTaskID(u.StagingID) != nil || !isValidHexSHA256(u.SHA256) {
					return invalid
				}
				if u.ExpiresAt != "" {
					if _, err := time.Parse(time.RFC3339Nano, u.ExpiresAt); err != nil {
						return invalid
					}
				}
				found := false
				for _, input := range r.cloudAssembly.Inputs {
					if input.Attributes["content_index"] == strconv.Itoa(u.ContentIndex) && normalizeHexSHA256(input.SHA256) == u.SHA256 {
						found = true
						break
					}
				}
				if !found {
					return invalid
				}
				continue
			}
			if r.cloudAssembly.Connector.Provider != "pika" || r.dispatchPossible == nil || len(r.stagedInputs) > 12 || strings.ContainsAny(u.StagingID, "?#") || nimillm.ValidatePikaInputUpload(u.PikaUpload()) != nil {
				return invalid
			}
			found := false
			for _, input := range cloudInputsForSlot(r.cloudAssembly, cloudSlotVideoMediaReference) {
				index := input.Ordinal
				if raw := input.Attributes["content_index"]; raw != "" {
					v, err := strconv.Atoi(raw)
					if err != nil {
						return invalid
					}
					index = v
				}
				if index == u.ContentIndex {
					found = true
					break
				}
			}
			if !found {
				return invalid
			}
		case "realm_relay":
			id, err := uuid.Parse(u.StagingID)
			if err != nil || id.Version() != 4 || id.String() != u.StagingID {
				return invalid
			}
			if _, err := time.Parse(time.RFC3339Nano, u.ExpiresAt); err != nil {
				return invalid
			}
			if !isValidHexSHA256(u.SHA256) {
				return invalid
			}
			found := false
			for _, input := range r.cloudAssembly.Inputs {
				if input.SourceKind == "artifact" && strings.TrimPrefix(input.SHA256, "sha256:") == u.SHA256 {
					found = true
					break
				}
			}
			if !found {
				return invalid
			}
		default:
			return invalid
		}
	}
	return nil
}

func (s *scenarioJobStore) hasRelayInputs(jobID string) bool {
	for _, record := range s.currentStagedInputs(jobID) {
		if record.Mode == "realm_relay" {
			return true
		}
	}
	return false
}
