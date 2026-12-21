package ai

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// @nimi-authority: rule.nimi.runtime.service-operations.r036
func (s *Service) submitLocalDocumentJob(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest, mode runtimev1.ExecutionMode, ignored []*runtimev1.IgnoredScenarioExtension) (*runtimev1.SubmitScenarioJobResponse, error) {
	scope, err := buildScenarioJobIdempotencyScope(ctx, req)
	if err != nil {
		return nil, err
	}
	if scope != "" {
		if job, ok := s.scenarioJobs.getByIdempotency(scope); ok {
			return &runtimev1.SubmitScenarioJobResponse{Job: job}, nil
		}
	}
	effective, err := s.captureDocumentInputs(ctx, req.GetHead(), req.GetSpec())
	if err != nil {
		return nil, err
	}
	defer releasePendingJobBodyInputs(effective.stagedInputs)
	jobCtx, cancel := context.WithCancel(newDetachedAsyncJobContext(ctx))
	now := timestamppb.Now()
	jobID := ulid.Make().String()
	job := &runtimev1.ScenarioJob{
		JobId: jobID, ScenarioType: req.ScenarioType, ExecutionMode: mode, Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		Head: cloneScenarioHead(req.Head), CreatedAt: now, UpdatedAt: now, TraceId: ulid.Make().String(),
		RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL, ModelResolved: effective.displayName, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		EffectiveInputIdentity: effective.identity, IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}
	releaseInputs, stageErr := s.admitAndStageLocalJobInputs(ctx, job, effective.assembly, effective.stagedInputs)
	if stageErr != nil {
		cancel()
		if errors.Is(stageErr, runtimeartifact.ErrJobBodyCapacity) {
			return nil, jobCapacityError(stageErr)
		}
		return nil, scenarioJobSubmissionError(stageErr, "Document input custody could not be staged")
	}
	defer releaseInputs()
	stored, created, err := s.scenarioJobs.createOwnedAndBindCapturedInputsChecked(job, cancel, localAppJobOwnerFromContext(ctx), scope, effective.assembly, nil, false, localAppMusicSubmissionFromContext(ctx))
	if err != nil {
		cancel()
		return nil, scenarioJobSubmissionError(err, "Document submission could not be persisted")
	}
	if !created {
		cancel()
		return &runtimev1.SubmitScenarioJobResponse{Job: stored}, nil
	}
	ticket := s.localDocumentJobOrder.reserve()
	go s.runLocalDocumentJob(s.scenarioObservationContext(jobCtx, jobID), jobID, ticket)
	return &runtimev1.SubmitScenarioJobResponse{Job: stored}, nil
}

func (s *Service) runLocalDocumentJob(ctx context.Context, jobID string, ticket *localMediaSubmissionTicket) {
	defer ticket.release()
	if !s.scenarioJobs.startExecution(jobID) {
		_ = s.releaseScenarioBodyCandidates(jobID)
		return
	}
	defer s.finishScenarioJobExecution(jobID)
	budget := newScenarioJobExecutionBudget(ctx)
	ctx = budget
	defer budget.close()
	if _, ok, err := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_QUEUED, nil); err != nil {
		s.failScenarioJobPersistencePrecondition(jobID, scenarioJobQueuedPersistenceFailedReason, err)
		return
	} else if !ok {
		return
	}
	assembly, ok := s.scenarioJobs.resolvedAssembly(jobID)
	if !ok {
		s.finishLocalSpeechJobFailure(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
		return
	}
	plan, err := s.documentPlanForExecution(ctx, jobID, assembly)
	if err != nil {
		s.finishLocalSpeechJobFailure(ctx, jobID, err)
		return
	}
	if err := ticket.wait(ctx); err != nil {
		s.finishLocalSpeechJobFailure(ctx, jobID, err)
		return
	}
	job, ok := s.scenarioJobs.get(jobID)
	if !ok {
		return
	}
	var schedulerRelease func()
	defer func() {
		if schedulerRelease != nil {
			schedulerRelease()
		}
	}()
	onStart := func() error {
		release, err := s.acquireAsyncScenarioJobLease(ctx, job.GetHead().GetAppId(), assembly.endpointKey(), "scenario_job_local_document")
		if err != nil {
			return err
		}
		if _, ok, err := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); err != nil {
			release()
			s.failScenarioJobPersistencePrecondition(jobID, scenarioJobRunningPersistenceFailedReason, err)
			return err
		} else if !ok {
			release()
			return context.Canceled
		}
		schedulerRelease = release
		ticket.release()
		return budget.start(120 * time.Second)
	}
	layout, ocr, err := s.localDocumentHost.load().ExecuteDocumentPage(ctx, plan, onStart)
	budget.stop()
	if err == nil {
		err = ctx.Err()
	}
	if err == nil {
		err = localexecution.ValidateDocumentResults(plan, layout, ocr)
	}
	if err != nil {
		var executionErr *localexecution.ExecutionError
		if errors.As(err, &executionErr) {
			err = localExecutionError(err)
		}
		s.finishLocalSpeechJobFailure(ctx, jobID, err)
		return
	}
	_ = s.completeDocumentJob(ctx, jobID, layout, ocr)
}

func (s *Service) completeDocumentJob(ctx context.Context, id string, layout *runtimev1.DocumentLayoutResult, ocr *runtimev1.DocumentOcrResult) error {
	var layoutRaw, ocrRaw json.RawMessage
	opts := protojson.MarshalOptions{UseProtoNames: true}
	if layout != nil {
		raw, err := opts.Marshal(layout)
		if err != nil {
			return err
		}
		layoutRaw = raw
	}
	if ocr != nil {
		raw, err := opts.Marshal(ocr)
		if err != nil {
			return err
		}
		ocrRaw = raw
	}
	trimmedID := strings.TrimSpace(id)
	_, transitioned, err := s.transitionScenarioJob(id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED, func(job *runtimev1.ScenarioJob) {
		if rec := s.scenarioJobs.jobs[trimmedID]; rec != nil && rec.resolvedAssembly != nil && rec.resolvedAssembly.LoadPlan.Document != nil {
			rec.resolvedAssembly.LoadPlan.Document.LayoutResult = layoutRaw
			rec.resolvedAssembly.LoadPlan.Document.OcrResult = ocrRaw
		}
		job.ProgressPercent = 100
		job.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
		job.ReasonDetail = ""
	}, ctx)
	if err != nil || !transitioned {
		s.scenarioJobs.mu.Lock()
		if rec := s.scenarioJobs.jobs[trimmedID]; rec != nil && rec.job != nil && !isTerminalScenarioJobStatus(rec.job.GetStatus()) && rec.resolvedAssembly != nil && rec.resolvedAssembly.LoadPlan.Document != nil {
			rec.resolvedAssembly.LoadPlan.Document.LayoutResult = nil
			rec.resolvedAssembly.LoadPlan.Document.OcrResult = nil
		}
		s.scenarioJobs.mu.Unlock()
	}
	return err
}

func (s *scenarioJobStore) completedDocumentResult(jobID string) (*runtimev1.DocumentLayoutResult, *runtimev1.DocumentOcrResult, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	record := s.jobs[strings.TrimSpace(jobID)]
	if record == nil || record.resolvedAssembly == nil || validateDocumentJobResult(record.job, record.resolvedAssembly) != nil {
		return nil, nil, false
	}
	layout, ocr, err := decodeDocumentResultsFromAssembly(record.resolvedAssembly)
	if err != nil || (layout == nil && ocr == nil) {
		return nil, nil, false
	}
	return cloneDocumentLayoutResult(layout), cloneDocumentOcrResult(ocr), true
}
