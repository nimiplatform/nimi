package ai

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type nativeJobClaimKey struct{}
type nativeJobClaim struct {
	jobID   string
	version uint64
}

var errNativeJobClaimLost = errors.New("native Job work claim is no longer current")

func scenarioNativeObservationAllowed(job *runtimev1.ScenarioJob) bool {
	return !isTerminalScenarioJobStatus(job.GetStatus()) ||
		(job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED && job.GetStopOutcome() == runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED)
}

// Called under the existing writer mutex at mutation, not as a preflight.
func validateNativeJobClaim(record *scenarioJobRecord, work []context.Context) error {
	var claim *nativeJobClaim
	if len(work) > 0 {
		claim, _ = work[0].Value(nativeJobClaimKey{}).(*nativeJobClaim)
	}
	if claim == nil {
		return nil
	}
	if !record.executionStarted || !record.nativeObservation || record.job.GetJobId() != claim.jobID || record.nativeWorkVersion != claim.version {
		return errNativeJobClaimLost
	}
	return nil
}

func (s *scenarioJobStore) hasObservableScenarioJobWork(jobID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r := s.jobs[jobID]
	if r == nil || r.job == nil {
		return false
	}
	if r.resultCandidate != nil {
		return true
	}
	adapter, ok := s.routeRegistry().lookup(r.job.GetRouteDecision())
	if !ok {
		return false
	}
	return adapter.HasObservationWork(r) || adapter.HasTerminalCleanupWork(r)
}

// A Get may admit one finite original-task observation. Its caller can detach
// without cancelling the admitted work; an in-flight claim prevents a second
// Get from starting another query or transfer.
func (s *Service) observeScenarioNativeJob(ctx context.Context, jobID string) error {
	if !s.scenarioJobs.hasObservableScenarioJobWork(jobID) {
		return nil
	}
	admitted, releaseUnused, err := s.admitJobSubmissionWork(ctx)
	if err != nil {
		return err
	}
	defer releaseUnused()
	work, cancel := context.WithCancel(newDetachedAsyncJobContext(admitted))
	permit := jobWorkPermitFromContext(admitted)
	var version uint64
	claim := func() error {
		s.scenarioJobs.mu.Lock()
		defer s.scenarioJobs.mu.Unlock()
		if s.scenarioJobs.runtimeStopping.Load() {
			return runtimeJobStopping()
		}
		r := s.scenarioJobs.jobs[jobID]
		if r == nil || r.job == nil || r.executionStarted || r.pendingTerminal != nil || scenarioJobPublicExpired(r, time.Now()) {
			return nil
		}
		adapter, ok := s.scenarioJobs.routeRegistry().lookup(r.job.GetRouteDecision())
		if !ok {
			return nil
		}
		hasObservationWork := adapter.HasObservationWork(r)
		cleanupPending := adapter.HasTerminalCleanupWork(r)
		if !hasObservationWork && r.resultCandidate == nil && !cleanupPending {
			return nil
		}
		if !scenarioNativeObservationAllowed(r.job) && !cleanupPending {
			return nil
		}
		if !adapter.HasRecoveryHandle(r) && isTerminalScenarioJobStatus(r.job.GetStatus()) && !cleanupPending {
			return nil
		}
		machine, owner := 0, 0
		for _, current := range s.scenarioJobs.jobs {
			if current != nil && current.executionStarted && current.nativeObservation {
				machine++
				if jobCapacityOwner(current) == jobCapacityOwner(r) {
					owner++
				}
			}
		}
		if machine >= 8 || owner >= 2 {
			r.observationIssue = &runtimev1.ScenarioJobObservationIssue{ReasonCode: reasonCodeFromMediaError(jobCapacityError(errScenarioJobCapacity)), ObservedAt: timestamppb.Now()}
			return nil
		}
		r.nativeWorkVersion++
		if r.nativeWorkVersion == 0 {
			return fmt.Errorf("native work generation exhausted")
		}
		version = r.nativeWorkVersion
		r.nativeObservation = true
		s.scenarioJobs.startClaimLocked(r)
		r.cancel = cancel
		if permit != nil {
			permit.jobID = jobID
			permit.adopted.Store(true)
			r.localAppOwner.workPermit = permit
		}
		return nil
	}
	if permit != nil {
		err = permit.authority.WithCurrent(ctx, claim)
	} else {
		err = claim()
	}
	if err != nil || version == 0 {
		cancel()
		return err
	}
	work = context.WithValue(work, nativeJobClaimKey{}, &nativeJobClaim{jobID: jobID, version: version})
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer s.finishScenarioJobExecution(jobID)
		s.runNativeObservation(work, jobID, version)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Service) runNativeObservation(ctx context.Context, jobID string, version uint64) {
	if s.scenarioJobs.hasResultCandidate(jobID) {
		job, _ := s.scenarioJobs.get(jobID)
		if !isTerminalScenarioJobStatus(job.GetStatus()) {
			s.setNativeObservationIssue(jobID, version, s.commitScenarioResultCandidate(ctx, jobID))
			return
		}
	}
	adapter, ok := s.scenarioJobRouteAdapterForJob(jobID)
	if !ok {
		s.setNativeObservationIssue(jobID, version, fmt.Errorf("ScenarioJob route adapter is unavailable"))
		return
	}
	adapter.Observe(ctx, s, jobID, version)
}

func (s *Service) runCloudNativeObservation(ctx context.Context, jobID string, version uint64) {
	// A retained response may need only local processing. The transport
	// checks the original slot if another remote action is actually needed.
	if s.scenarioJobs.nativeReceiptNeedsPersistence(jobID) {
		if err := s.publishScenarioNativeReceipt(jobID, s.scenarioJobs.originalNativeReceipt(jobID)); err != nil {
			s.setNativeObservationIssue(jobID, version, err)
			return
		}
	}

	host, ok := s.remoteMediaHost.(remoteexecution.NativeTaskHost)
	if !ok {
		s.setNativeObservationIssue(jobID, version, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE))
		return
	}
	assembly, exists := s.scenarioJobs.cloudResolvedAssembly(jobID)
	if !exists {
		s.setNativeObservationIssue(jobID, version, fmt.Errorf("original captured input is unavailable"))
		return
	}
	effective, err := s.cloudMediaEffectiveInputsFromResolvedAssembly(assembly)
	if err != nil {
		slog.Warn("native media observation failed", "stage", "restore_inputs", "job_id", jobID, "reason", reasonCodeFromMediaError(err).String())
		s.setNativeObservationIssue(jobID, version, err)
		return
	}
	defer effective.release()
	if job, ok := s.scenarioJobs.get(jobID); ok && len(s.scenarioJobs.currentPikaUploads(jobID)) > 0 && isTerminalScenarioJobStatus(job.GetStatus()) && (job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED || job.GetStopOutcome() != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED) {
		s.cleanupPikaJobInputs(ctx, jobID, effective, false)
		return
	}
	if job, ok := s.scenarioJobs.get(jobID); ok && isTerminalScenarioJobStatus(job.GetStatus()) && s.scenarioJobs.hasRelayInputs(jobID) {
		s.cleanupRelayJobResources(ctx, jobID, effective)
		if s.scenarioJobs.originalNativeReceipt(jobID) == nil {
			return
		}
	}
	relayHandled := false
	defer func() {
		if !relayHandled {
			if job, ok := s.scenarioJobs.get(jobID); ok && isTerminalScenarioJobStatus(job.GetStatus()) {
				s.cleanupRelayJobResources(ctx, jobID, effective)
			}
		}
	}()
	if job, ok := s.scenarioJobs.get(jobID); ok && job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		s.runNativeStopObservation(ctx, jobID, version, effective)
		return
	}
	resourcesHandled := false
	defer func() {
		if !resourcesHandled {
			s.cleanupCanceledGeminiOmniJob(ctx, jobID, effective)
		}
	}()
	response := s.scenarioJobs.currentNativeResult(jobID)
	previousResult := response
	receipt := s.scenarioJobs.originalNativeReceipt(jobID)
	refresh := receipt != nil && (response == nil || !s.nativeBodiesComplete(jobID, response))
	// Soundverse completed results carry stable Library file IDs, not expiring
	// download URLs. Renew the authorized URL from that captured file on body
	// acquisition; another status response must not substitute a different file.
	if receipt != nil && receipt.DialectID == nimillm.DialectSoundverseMusic && response != nil {
		refresh = false
	}
	if receipt == nil && response == nil {
		s.setNativeObservationIssue(jobID, version, fmt.Errorf("original result is unavailable"))
		return
	}
	if refresh {
		query, cancelQuery := context.WithTimeout(ctx, 30*time.Second)
		observed, terminal, err := host.ObserveNativeTask(query, effective.connector, effective.target, s.scenarioJobs.originalNativeReceipt(jobID), effective.dispatchAudit())
		cancelQuery()
		if err != nil {
			slog.Warn("native media observation failed", "stage", "provider_query", "job_id", jobID, "reason", reasonCodeFromMediaError(err).String(), "terminal", terminal)
			if terminal && previousResult == nil {
				if len(s.scenarioJobs.currentPikaUploads(jobID)) > 0 {
					s.cleanupPikaJobInputs(ctx, jobID, effective, true)
				}
				if receipt.DialectID == nimillm.DialectGeminiOmniVideo {
					s.cleanupGeminiOmniJobResources(ctx, effective, receipt)
				}
				if s.aiObservation != nil {
					s.aiObservation.ObserveOperationOutcome(jobID, nil, runtimev1.DesktopAICloudAttemptOutcome_DESKTOP_AI_CLOUD_ATTEMPT_OUTCOME_FAILED, reasonCodeFromMediaError(err))
				}
				s.finishScenarioAsyncJobFailure(ctx, jobID, effective, err)
			} else {
				s.setNativeObservationIssue(jobID, version, err)
			}
			return
		}
		s.setNativeObservationIssue(jobID, version, nil)
		if !terminal {
			return
		}
		normalizeAsyncObservationArtifactIDs(jobID, observed)
		response = observed
		if s.aiObservation != nil {
			s.aiObservation.ObserveOperationOutcome(jobID, observed.Usage, runtimev1.DesktopAICloudAttemptOutcome_DESKTOP_AI_CLOUD_ATTEMPT_OUTCOME_SUCCEEDED, runtimev1.ReasonCode_ACTION_EXECUTED)
		}
	}
	required := requiredScenarioBodyCount(effective.request, cloudAssemblySurface(effective.resolvedAssembly))
	if len(response.Artifacts) != required {
		slog.Warn("native media observation failed", "stage", "required_output_set", "job_id", jobID, "expected", required, "observed", len(response.Artifacts))
		s.setNativeObservationIssue(jobID, version, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
		return
	}
	if refresh {
		// An original-task query may renew locators for missing bodies. Already
		// complete slots retain the exact descriptor paired with their bytes.
		if previousResult != nil {
			if err := s.preserveCompleteNativeSlots(jobID, previousResult, response); err != nil {
				s.setNativeObservationIssue(jobID, version, err)
				return
			}
		}
		if err := s.scenarioJobs.withJobWorkAuthority(jobID, func() error { return s.scenarioJobs.stageNativeResult(ctx, jobID, response) }); err != nil {
			slog.Warn("native media observation failed", "stage", "persist_native_result", "job_id", jobID, "reason", reasonCodeFromMediaError(err).String())
			s.setNativeObservationIssue(jobID, version, err)
			return
		}
	}
	transport, err := s.prepareNativeBodies(ctx, jobID, effective, host, response)
	if err != nil {
		// Distinguish recoverable local codec absence (keep RUNNING + observation
		// issue) from terminal invalid final provider audio bytes (transition to
		// terminal FAILED with structured diagnostic).
		if effective.request.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE &&
			ctx.Err() == nil &&
			isTerminalInvalidCloudMusicBytesError(err) {
			s.finishScenarioAsyncJobFailure(ctx, jobID, effective, invalidCloudMusicOutput(err))
			return
		}
		s.setNativeObservationIssue(jobID, version, err)
		return
	}
	defer capabilitydriver.CloseArtifactBodies(transport.ArtifactBodies)
	if len(s.scenarioJobs.currentPikaUploads(jobID)) > 0 {
		cleanup := s.cleanupPikaJobInputs(ctx, jobID, effective, true)
		if cleanup.State != "not_required" {
			for _, artifact := range transport.Artifacts {
				if artifact.Metadata == nil {
					artifact.Metadata = &structpb.Struct{Fields: map[string]*structpb.Value{}}
				}
				if artifact.Metadata.Fields == nil {
					artifact.Metadata.Fields = map[string]*structpb.Value{}
				}
				artifact.Metadata.Fields["provider_input_cleanup"] = structpb.NewStringValue(cleanup.State)
				artifact.Metadata.Fields["provider_input_cleanup_reason"] = structpb.NewStringValue(cleanup.ReasonCode.String())
			}
		}
	}
	if s.scenarioJobs.hasRelayInputs(jobID) {
		cleanup := s.cleanupRelayJobResources(ctx, jobID, effective)
		relayHandled = true
		for _, artifact := range transport.Artifacts {
			if artifact.Metadata == nil {
				artifact.Metadata = &structpb.Struct{Fields: map[string]*structpb.Value{}}
			}
			if artifact.Metadata.Fields == nil {
				artifact.Metadata.Fields = map[string]*structpb.Value{}
			}
			artifact.Metadata.Fields["relay_input_cleanup"] = structpb.NewStringValue(cleanup.State)
			artifact.Metadata.Fields["relay_input_cleanup_reason"] = structpb.NewStringValue(cleanup.ReasonCode.String())
		}
	}
	if receipt != nil && receipt.DialectID == nimillm.DialectGeminiOmniVideo {
		cleanup := s.cleanupGeminiOmniJobResources(ctx, effective, receipt)
		resourcesHandled = true
		for _, artifact := range transport.Artifacts {
			if artifact.Metadata == nil {
				artifact.Metadata = &structpb.Struct{Fields: map[string]*structpb.Value{}}
			}
			if artifact.Metadata.Fields == nil {
				artifact.Metadata.Fields = map[string]*structpb.Value{}
			}
			artifact.Metadata.Fields["provider_file_cleanup"] = structpb.NewStringValue(cleanup.FileState)
			artifact.Metadata.Fields["provider_interaction_cleanup"] = structpb.NewStringValue(cleanup.InteractionState)
			artifact.Metadata.Fields["provider_cleanup_reason"] = structpb.NewStringValue(cleanup.ReasonCode.String())
		}
	}
	err = s.commitScenarioAsyncJobResult(context.WithValue(ctx, preparedScenarioBodiesKey{}, jobID), jobID, effective, transport)
	if isInvalidCloudMusicOutput(err) {
		s.finishScenarioAsyncJobFailure(ctx, jobID, effective, err)
		return
	}
	s.setNativeObservationIssue(jobID, version, err)
}

func isTerminalInvalidCloudMusicBytesError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, audiomedia.ErrCodecUnavailable) ||
		reasonCodeFromMediaError(err) == runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE {
		return false
	}
	if isInvalidCloudMusicOutput(err) || errors.Is(err, audiomedia.ErrInvalidAudio) {
		return true
	}
	if reasonCodeFromMediaError(err) == runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		if diag := aidiagnostic.ExtractProto(err); diag != nil &&
			diag.GetLayer() == runtimev1.RejectionLayer_REJECTION_LAYER_WIRE_DECODE &&
			diag.GetField() == "audio" {
			return true
		}
	}
	return false
}

func (s *Service) cleanupCanceledGeminiOmniJob(ctx context.Context, jobID string, effective *cloudMediaEffectiveInputs) {
	job, ok := s.scenarioJobs.get(jobID)
	if !ok || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		return
	}
	receipt := s.scenarioJobs.originalNativeReceipt(jobID)
	if receipt != nil && receipt.DialectID == nimillm.DialectGeminiOmniVideo {
		s.cleanupGeminiOmniJobResources(ctx, effective, receipt)
	}
}

func (s *Service) cleanupRelayJobResources(ctx context.Context, jobID string, effective *cloudMediaEffectiveInputs) (result nimillm.InputCleanupResult) {
	records := s.scenarioJobs.currentStagedInputs(jobID)
	if len(records) == 0 || records[0].Mode != "realm_relay" {
		return nimillm.InputCleanupResult{State: "not_required", ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}
	}
	if previous := s.scenarioJobs.currentInputCleanup(jobID); previous != nil && previous.State != "unconfirmed" {
		return *previous
	}
	defer func() {
		if err := s.scenarioJobs.recordInputCleanup(jobID, result); err != nil {
			s.logScenarioJobPersistenceFailure("Relay input cleanup disposition could not be persisted", "job_id", jobID, "error", err)
			result.State = "unconfirmed"
			result.ReasonCode = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
		}
	}()
	host, ok := s.remoteMediaHost.(interface {
		CleanupRelayInputs(context.Context, remoteexecution.MediaDispatchAudit, []nimillm.StagedInputRecord) nimillm.InputCleanupResult
	})
	if !ok || effective.resolvedAssembly == nil {
		return nimillm.InputCleanupResult{Scope: "realm_relay", State: "unconfirmed", Unconfirmed: len(records), ReasonCode: runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED}
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
	defer cancel()
	audit := effective.dispatchAudit()
	audit.JobID = jobID
	return host.CleanupRelayInputs(cleanup, audit, records)
}

func normalizeAsyncObservationArtifactIDs(jobID string, obs *nimillm.AsyncTaskObservation) {
	if obs == nil || len(obs.Artifacts) == 0 {
		return
	}
	var remappedURIs map[string]string
	if len(obs.ArtifactURIs) > 0 {
		remappedURIs = make(map[string]string, len(obs.ArtifactURIs))
	}
	for i, art := range obs.Artifacts {
		if art == nil {
			continue
		}
		oldID := art.GetArtifactId()
		newID := fmt.Sprintf("%s-result-%d", jobID, i+1)
		art.ArtifactId = newID
		if remappedURIs != nil {
			if uri, ok := obs.ArtifactURIs[oldID]; ok {
				remappedURIs[newID] = uri
			} else if uri, ok := obs.ArtifactURIs[newID]; ok {
				remappedURIs[newID] = uri
			}
		}
	}
	if remappedURIs != nil {
		obs.ArtifactURIs = remappedURIs
	}
}

// Complete bodies already belong to Runtime. A bounded cleanup failure is
// recorded separately and cannot turn an acquired video into a fake failure.
func (s *Service) cleanupGeminiOmniJobResources(ctx context.Context, effective *cloudMediaEffectiveInputs, receipt *nimillm.AsyncTaskReceipt) nimillm.GeminiOmniResourceCleanup {
	host, ok := s.remoteMediaHost.(remoteexecution.NativeTaskResourceCleanupHost)
	if !ok {
		return nimillm.GeminiOmniResourceCleanup{FileState: "unconfirmed", InteractionState: "unconfirmed", ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE}
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	return host.CleanupNativeTaskResources(cleanup, effective.connector, effective.target, receipt, effective.dispatchAudit())
}

func (s *Service) runNativeStopObservation(ctx context.Context, jobID string, version uint64, effective *cloudMediaEffectiveInputs) {
	host, ok := s.remoteMediaHost.(remoteexecution.NativeTaskStopHost)
	if !ok {
		return
	}
	stop, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	outcome, err := host.StopNativeTask(stop, effective.connector, effective.target, s.scenarioJobs.originalNativeReceipt(jobID), effective.dispatchAudit())
	if outcome == nimillm.ProviderTaskCleanupCanceled && err == nil {
		if s.aiObservation != nil {
			s.aiObservation.ObserveOperationOutcome(jobID, nil, runtimev1.DesktopAICloudAttemptOutcome_DESKTOP_AI_CLOUD_ATTEMPT_OUTCOME_CANCELLED, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED)
		}
		err = s.scenarioJobs.withJobWorkAuthority(jobID, func() error {
			return s.scenarioJobs.confirmNativeStop(ctx, jobID)
		})
	}
	if len(s.scenarioJobs.currentPikaUploads(jobID)) > 0 {
		s.cleanupPikaJobInputs(ctx, jobID, effective, outcome == nimillm.ProviderTaskCleanupCanceled && err == nil)
	}
	s.setNativeObservationIssue(jobID, version, err)
}

// Stop proof refines the existing terminal fact. It cannot replace its cause,
// reopen publication, refresh its terminal time or renew public retention.
func (s *scenarioJobStore) confirmNativeStop(ctx context.Context, jobID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.jobs[jobID]
	if r == nil {
		return errNativeJobClaimLost
	}
	if err := validateNativeJobClaim(r, []context.Context{ctx}); err != nil {
		return err
	}
	if r.job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED || !s.routeRegistry().hasRecoveryHandle(r) {
		return nil
	}
	previous := r.job.StopOutcome
	previousSubmission := r.job.SubmissionOutcome
	// A fresh original-task stop proof can refine an earlier UNKNOWN Cancel
	// after its late receipt was retained privately. The terminal cause and
	// clocks remain fixed; only now-proved common facts become definite.
	r.job.SubmissionOutcome = runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED
	r.job.StopOutcome = runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED
	if err := s.persistDurableJobsLocked(scenarioJobPersistenceAttempt{Operation: scenarioJobPersistTransition, JobID: jobID, Status: r.job.GetStatus()}); err != nil {
		r.job.StopOutcome = previous
		r.job.SubmissionOutcome = previousSubmission
		return err
	}
	return nil
}

func (s *Service) setNativeObservationIssue(jobID string, version uint64, err error) {
	s.scenarioJobs.mu.Lock()
	defer s.scenarioJobs.mu.Unlock()
	r := s.scenarioJobs.jobs[jobID]
	if r == nil || !r.executionStarted || r.nativeWorkVersion != version {
		return
	}
	r.observationIssue = nil
	if err != nil {
		reason := reasonCodeFromMediaError(err)
		if reason == runtimev1.ReasonCode_ACTION_EXECUTED {
			reason = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		}
		r.observationIssue = &runtimev1.ScenarioJobObservationIssue{ReasonCode: reason, ObservedAt: timestamppb.Now()}
	}
}

func (s *scenarioJobStore) currentObservationIssue(jobID string) *runtimev1.ScenarioJobObservationIssue {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r := s.jobs[jobID]
	if r == nil || r.observationIssue == nil {
		return nil
	}
	return proto.Clone(r.observationIssue).(*runtimev1.ScenarioJobObservationIssue)
}
