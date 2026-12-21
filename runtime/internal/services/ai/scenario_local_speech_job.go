package ai

import (
	"context"
	"errors"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type localSpeechSubmissionOrder struct {
	mu     sync.Mutex
	active bool
	queue  []*localSpeechSubmissionTicket
}

type localSpeechSubmissionTicket struct {
	owner   *localSpeechSubmissionOrder
	ready   chan struct{}
	granted bool
	done    bool
}

func (s *Service) submitLocalSpeechScenarioJob(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest, mode runtimev1.ExecutionMode, ignored []*runtimev1.IgnoredScenarioExtension) (*runtimev1.SubmitScenarioJobResponse, error) {
	if err := validateSubmitScenarioAsyncJobRequest(req); err != nil {
		return nil, err
	}
	idempotencyScope, err := buildScenarioJobIdempotencyScope(ctx, req)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	if idempotencyScope != "" {
		if existing, ok := s.scenarioJobs.getByIdempotency(idempotencyScope); ok {
			return &runtimev1.SubmitScenarioJobResponse{Job: existing}, nil
		}
	}

	now := timestamppb.New(time.Now().UTC())
	jobID := ulid.Make().String()
	draft := &runtimev1.ScenarioJob{JobId: jobID, Head: cloneScenarioHead(req.GetHead()), ScenarioType: req.GetScenarioType(), ExecutionMode: mode, RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL, Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED, CreatedAt: now, UpdatedAt: now, TraceId: ulid.Make().String(), ProgressTotalSteps: 1, IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored), SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED}
	ctx, releaseCaptureRow := s.scenarioJobs.captureRowScope(ctx, draft)
	defer releaseCaptureRow()
	// Selection, exact bindings, request defaults, and transcription bytes are
	// fixed before the asynchronous Job becomes visible.
	effective, err := s.captureLocalSpeechEffectiveInputs(ctx, req.GetHead(), req)
	if err != nil {
		return nil, err
	}
	defer releasePendingJobBodyInputs(effective.stagedInputs)
	jobCtx := newDetachedAsyncJobContext(ctx)
	if identity := authn.IdentityFromContext(ctx); identity != nil {
		jobCtx = authn.WithIdentity(jobCtx, &authn.Identity{SubjectUserID: identity.SubjectUserID})
	}
	jobCtx, cancel := context.WithCancel(jobCtx)
	job := cloneScenarioJob(draft)
	job.Head = cloneScenarioHead(effective.head)
	job.ModelResolved = effective.modelResolved()
	job.EffectiveInputIdentity = cloneLoadoutEffectiveInputIdentity(effective.effectiveInputIdentity)
	releaseInputs, stageErr := s.admitAndStageLocalJobInputs(ctx, job, effective.resolvedAssembly, effective.stagedInputs)
	if stageErr != nil {
		cancel()
		cleanupLocalSpeechStagingPaths(effective.stagingPaths)
		if errors.Is(stageErr, runtimeartifact.ErrJobBodyCapacity) {
			return nil, jobCapacityError(stageErr)
		}
		return nil, scenarioJobSubmissionError(stageErr, "ScenarioJob input custody could not be staged")
	}
	defer releaseInputs()
	stored, created, persistErr := s.scenarioJobs.createOwnedAndBindCapturedInputsChecked(job, cancel, localAppJobOwnerFromContext(ctx), idempotencyScope, effective.resolvedAssembly, nil, false, localAppMusicSubmissionFromContext(ctx))
	if persistErr != nil {
		cancel()
		cleanupLocalSpeechStagingPaths(effective.stagingPaths)
		return nil, scenarioJobSubmissionError(persistErr, "ScenarioJob submission could not be persisted")
	}
	if stored == nil {
		cancel()
		cleanupLocalSpeechStagingPaths(effective.stagingPaths)
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if !created {
		cancel()
		cleanupLocalSpeechStagingPaths(effective.stagingPaths)
		return &runtimev1.SubmitScenarioJobResponse{Job: stored}, nil
	}
	ticket := s.localSpeechJobOrder.reserve()
	go s.runLocalSpeechScenarioJob(s.scenarioObservationContext(jobCtx, jobID), jobID, ticket, func() { cleanupLocalSpeechStagingPaths(effective.stagingPaths) })
	return &runtimev1.SubmitScenarioJobResponse{Job: stored}, nil
}

func (s *Service) runLocalSpeechScenarioJob(ctx context.Context, jobID string, ticket *localSpeechSubmissionTicket, cleanupStaging func()) {
	if ticket != nil {
		defer ticket.release()
	}
	if !s.scenarioJobs.startExecution(jobID) {
		if s.scenarioJobs.canCleanUnstartedLocalStaging(jobID) {
			cleanupStaging()
			if err := s.releaseScenarioBodyCandidates(jobID); err != nil {
				s.logScenarioJobPersistenceFailure("unstarted Job body cleanup remains pending", "job_id", jobID, "error", err)
			}
		}
		return
	}
	// The publisher owns these paths even if QUEUED persistence or reconstruction fails.
	defer s.finishScenarioJobExecution(jobID)
	budget := newScenarioJobExecutionBudget(ctx)
	ctx = budget
	defer budget.close()
	defer cleanupStaging()
	if _, ok, transitionErr := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_QUEUED, nil); transitionErr != nil {
		s.failScenarioJobPersistencePrecondition(jobID, scenarioJobQueuedPersistenceFailedReason, transitionErr)
		return
	} else if !ok {
		return
	}
	job, ok := s.scenarioJobs.get(jobID)
	if !ok || job.GetHead() == nil {
		return
	}
	assembly, ok := s.scenarioJobs.resolvedAssembly(jobID)
	if !ok {
		s.finishLocalSpeechJobFailure(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
		return
	}
	effective, err := s.localSpeechEffectiveInputsFromResolvedAssembly(ctx, jobID, assembly)
	if err != nil {
		s.finishLocalSpeechJobFailure(ctx, jobID, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "captured local speech assembly is invalid"}))
		return
	}
	effective.head = cloneScenarioHead(job.GetHead())
	_, err = ticket.wait(ctx)
	if err != nil {
		s.finishLocalSpeechJobFailure(ctx, jobID, err)
		return
	}
	release, acquireResult, err := s.acquireScenarioEndpoint(ctx, effective.head.GetAppId(), assembly.endpointKey())
	if err != nil {
		s.finishLocalSpeechJobFailure(ctx, jobID, schedulerAcquireError(err))
		return
	}
	defer release()
	s.attachQueueWait(ctx, acquireResult)
	s.logQueueWait("scenario_job_local_speech", effective.head.GetAppId(), acquireResult)
	slots := localSpeechBodySlots(jobID, effective)
	onStart := func() error {
		if err := s.prepareScenarioBodySlots(ctx, jobID, slots); err != nil {
			return err
		}
		if _, ok, transitionErr := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); transitionErr != nil {
			s.failScenarioJobPersistencePrecondition(jobID, scenarioJobRunningPersistenceFailedReason, transitionErr)
			return transitionErr
		} else if ok {
			return budget.start(defaultLocalSpeechJobTimeout)
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return context.Canceled
	}
	artifacts, bodies, usage, err := s.executeCapturedLocalSpeech(ctx, effective, onStart)
	budget.stop()
	if err != nil {
		s.finishLocalSpeechJobFailure(ctx, jobID, err)
		return
	}
	if existing, ok := s.scenarioJobs.get(jobID); ok && isTerminalScenarioJobStatus(existing.GetStatus()) {
		capabilitydriver.CloseArtifactBodies(bodies)
		return
	}
	staged, err := s.stageFiniteMediaBodies(ctx, jobID, effective.head, slots, finiteMediaResult{Artifacts: artifacts, ArtifactBodies: bodies, Usage: usage})
	if err != nil {
		s.finishLocalSpeechJobFailure(ctx, jobID, err)
		return
	}
	defer capabilitydriver.CloseArtifactBodies(staged.ArtifactBodies)
	ctx = context.WithValue(ctx, preparedScenarioBodiesKey{}, jobID)
	bound, err := bindRuntimeJobArtifacts(jobID, effective.head, staged.Artifacts)
	var newCustodyIDs []string
	var transcription *runtimev1.SpeechTranscript
	var separation *runtimev1.AudioSeparation
	if err == nil {
		transcription, err = s.captureScenarioTranscriptionResult(ctx, effective.scenarioType, bound, effective.transcribePlan != nil && effective.transcribePlan.Request().GetTimestamps(), effective.transcribePlan != nil && effective.transcribePlan.Request().GetDiarization())
	}
	if err == nil && effective.scenarioType == runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE {
		if len(bound) >= 2 {
			separation = &runtimev1.AudioSeparation{VocalsArtifactId: bound[0].GetArtifactId(), BackgroundArtifactId: bound[1].GetArtifactId()}
			if effective.separatePlan != nil && effective.separatePlan.IncludeInstrumentParts() && len(bound) == 5 {
				separation.InstrumentParts = []*runtimev1.AudioInstrumentPart{
					{Part: runtimev1.AudioInstrumentPartKind_AUDIO_INSTRUMENT_PART_KIND_DRUMS, ArtifactId: bound[2].GetArtifactId()},
					{Part: runtimev1.AudioInstrumentPartKind_AUDIO_INSTRUMENT_PART_KIND_BASS, ArtifactId: bound[3].GetArtifactId()},
					{Part: runtimev1.AudioInstrumentPartKind_AUDIO_INSTRUMENT_PART_KIND_OTHER, ArtifactId: bound[4].GetArtifactId()},
				}
			}
		}
		err = localexecution.ValidateAudioSeparation(separation, bound)
	}
	if err != nil {
		for _, artifactID := range newCustodyIDs {
			s.deleteRuntimeArtifactCandidate(artifactID, "local speech result capture failed")
		}
		s.finishLocalSpeechJobFailure(ctx, jobID, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_INFERENCE_FAILED, err, grpcerr.ReasonOptions{}))
		return
	}
	capabilitydriver.CloseArtifactBodies(staged.ArtifactBodies)
	if _, ok, transitionErr := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED, func(job *runtimev1.ScenarioJob) {
		job.Artifacts = cloneScenarioArtifacts(bound)
		job.Transcription = transcription
		job.AudioSeparation = separation
		job.Usage = usage
		job.ProgressCurrentStep = 1
		job.ProgressTotalSteps = 1
		job.ProgressPercent = 100
		job.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
		job.ReasonDetail = ""
		job.Diagnostic = nil
	}); !ok {
		if s.scenarioJobs.hasResultCandidate(jobID) {
			s.setNativeObservationIssue(jobID, 0, transitionErr)
			return
		}
		for _, artifactID := range newCustodyIDs {
			s.deleteRuntimeArtifactCandidate(artifactID, "local speech job metadata attachment failed")
		}
	}
}

func (order *localSpeechSubmissionOrder) reserve() *localSpeechSubmissionTicket {
	ticket := &localSpeechSubmissionTicket{owner: order, ready: make(chan struct{})}
	order.mu.Lock()
	if !order.active && len(order.queue) == 0 {
		order.active = true
		ticket.granted = true
		close(ticket.ready)
	} else {
		order.queue = append(order.queue, ticket)
	}
	order.mu.Unlock()
	return ticket
}

func (ticket *localSpeechSubmissionTicket) wait(ctx context.Context) (func(), error) {
	if ticket == nil || ticket.owner == nil {
		return nil, context.Canceled
	}
	if ctx == nil {
		ctx = context.Background()
	}
	select {
	case <-ticket.ready:
		if err := ctx.Err(); err != nil {
			ticket.release()
			return nil, err
		}
	case <-ctx.Done():
		ticket.release()
		return nil, ctx.Err()
	}
	return ticket.release, nil
}

func (ticket *localSpeechSubmissionTicket) release() {
	if ticket == nil || ticket.owner == nil {
		return
	}
	order := ticket.owner
	order.mu.Lock()
	defer order.mu.Unlock()
	if ticket.done {
		return
	}
	ticket.done = true
	if !ticket.granted {
		for index, queued := range order.queue {
			if queued != ticket {
				continue
			}
			copy(order.queue[index:], order.queue[index+1:])
			order.queue[len(order.queue)-1] = nil
			order.queue = order.queue[:len(order.queue)-1]
			return
		}
		return
	}
	order.active = false
	if len(order.queue) == 0 {
		return
	}
	next := order.queue[0]
	copy(order.queue, order.queue[1:])
	order.queue[len(order.queue)-1] = nil
	order.queue = order.queue[:len(order.queue)-1]
	order.active = true
	next.granted = true
	close(next.ready)
}

func (s *Service) finishLocalSpeechJobFailure(ctx context.Context, jobID string, err error) {
	if existing, ok := s.scenarioJobs.get(jobID); ok && isTerminalScenarioJobStatus(existing.GetStatus()) {
		return
	}
	jobStatus := runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED
	eventType := runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_FAILED
	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok {
		reason = runtimev1.ReasonCode_AI_LOCAL_EXECUTION_INFERENCE_FAILED
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT
		eventType = runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_TIMEOUT
		reason = runtimev1.ReasonCode_AI_EXECUTION_RESOURCE_LIMIT_EXCEEDED
	} else if (errors.Is(ctx.Err(), context.Canceled) || errors.Is(err, context.Canceled) || status.Code(err) == codes.Canceled) && s.scenarioJobs.cancellationRequested(jobID) {
		jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED
		eventType = runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_CANCELED
		reason = runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED
	}
	_, _, _ = s.transitionScenarioJob(jobID, jobStatus, eventType, func(job *runtimev1.ScenarioJob) {
		job.ReasonCode = reason
		job.ReasonDetail = sanitizeScenarioJobReasonDetail(err, reason)
		if jobStatus == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
			job.Diagnostic = nil
		} else {
			job.Diagnostic = scenarioJobDiagnostic(err, reason)
		}
		if job.ProgressPercent >= 100 {
			job.ProgressPercent = 99
		}
	})
}
