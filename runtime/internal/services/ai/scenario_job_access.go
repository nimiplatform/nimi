package ai

import (
	"context"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const anonymousScenarioJobOwner = "anonymous"

func normalizeSubmitScenarioJobOwner(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest) (*runtimev1.SubmitScenarioJobRequest, error) {
	return normalizeSubmitScenarioJobOwnerWithProvider(ctx, req, nil)
}

func (s *Service) normalizeSubmitScenarioJobOwner(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest) (*runtimev1.SubmitScenarioJobRequest, error) {
	return normalizeSubmitScenarioJobOwnerWithProvider(ctx, req, s.runtimeAccountProjection)
}

func normalizeSubmitScenarioJobOwnerWithProvider(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest, provider runtimeAccountProjectionProvider) (*runtimev1.SubmitScenarioJobRequest, error) {
	owner, protectedAvatar, err := canonicalScenarioJobOwnerWithProvider(ctx, provider)
	if err != nil {
		return nil, err
	}
	out := cloneSubmitScenarioJobRequest(req)
	if out == nil || out.GetHead() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	out.Head.SubjectUserId = owner
	if protectedAvatar {
		principal, _ := protectedprincipal.FromContext(ctx)
		out.Head.AppId = principal.AppID
	}
	return out, nil
}

func canonicalScenarioJobOwnerWithProvider(ctx context.Context, provider runtimeAccountProjectionProvider) (string, bool, error) {
	if principal, ok := protectedprincipal.FromContext(ctx); ok {
		return principal.AccountID, true, nil
	}
	if owner := localAppJobOwnerFromContext(ctx); owner.valid() {
		return owner.AccountID, false, nil
	}
	if owner, ok := executionintent.RuntimeAccountSubjectFromContext(ctx); ok {
		return owner, false, nil
	}
	if identity := authn.IdentityFromContext(ctx); identity != nil {
		subject := strings.TrimSpace(identity.SubjectUserID)
		if subject == "" {
			return "", false, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
		}
		return subject, false, nil
	}
	return anonymousScenarioJobOwner, false, nil
}

func (s *Service) GetScenarioJob(ctx context.Context, req *runtimev1.GetScenarioJobRequest) (*runtimev1.GetScenarioJobResponse, error) {
	return s.getScenarioJob(ctx, req, true)
}

func (s *Service) getScenarioJob(ctx context.Context, req *runtimev1.GetScenarioJobRequest, observe bool) (*runtimev1.GetScenarioJobResponse, error) {
	if req == nil || strings.TrimSpace(req.GetJobId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	jobID := strings.TrimSpace(req.GetJobId())
	if job, ok := s.scenarioJobs.get(jobID); ok {
		if err := s.authorizeScenarioJob(ctx, job); err != nil {
			return nil, err
		}
		if observe {
			var err error
			job, err = s.reconcileScenarioJob(ctx, jobID, true)
			if err != nil {
				return nil, err
			}
		}
		response := &runtimev1.GetScenarioJobResponse{Job: sanitizeScenarioJobForResponse(job), ObservationIssue: s.scenarioJobs.currentObservationIssue(jobID)}
		if job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			switch job.GetScenarioType() {
			case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT:
				layout, _, found := s.scenarioJobs.completedDocumentResult(jobID)
				if !found || layout == nil {
					return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
				}
				response.Result = &runtimev1.GetScenarioJobResponse_DocumentLayout{DocumentLayout: layout}
			case runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR:
				_, ocr, found := s.scenarioJobs.completedDocumentResult(jobID)
				if !found || ocr == nil {
					return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
				}
				response.Result = &runtimev1.GetScenarioJobResponse_DocumentOcr{DocumentOcr: ocr}
			case runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE:
				result, found := s.scenarioJobs.completedVisionResult(jobID)
				if !found {
					return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
				}
				response.Result = &runtimev1.GetScenarioJobResponse_VisionLocate{VisionLocate: result}
			case runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE:
				asset, reference, found := s.scenarioJobs.completedVoiceResult(jobID)
				if !found || asset.GetAppId() != job.GetHead().GetAppId() || asset.GetSubjectUserId() != job.GetHead().GetSubjectUserId() {
					return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
				}
				response.Result = &runtimev1.GetScenarioJobResponse_VoiceCreate{
					VoiceCreate: &runtimev1.VoiceCreateJobResult{
						Asset:          asset,
						VoiceReference: reference,
					},
				}
			}
		}
		return response, nil
	}
	return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND)
}

func (s *Service) CancelScenarioJob(ctx context.Context, req *runtimev1.CancelScenarioJobRequest) (*runtimev1.CancelScenarioJobResponse, error) {
	if req == nil || strings.TrimSpace(req.GetJobId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	jobID := strings.TrimSpace(req.GetJobId())
	if existingJob, exists := s.scenarioJobs.get(jobID); exists {
		if err := s.authorizeScenarioJob(ctx, existingJob); err != nil {
			return nil, err
		}
		if isTerminalScenarioJobStatus(existingJob.GetStatus()) {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_CANCELLABLE)
		}
		var job *runtimev1.ScenarioJob
		var ok bool
		var persistErr error
		for attempt := 1; attempt <= maxScenarioJobTerminalPersistenceAttempts; attempt++ {
			job, ok, persistErr = s.scenarioJobs.requestCancel(jobID, req.GetReason())
			if persistErr == nil {
				break
			}
			s.logScenarioJobPersistenceFailure(
				"scenario job cancellation persistence attempt failed",
				"job_id", jobID,
				"attempt", attempt,
				"max_attempts", maxScenarioJobTerminalPersistenceAttempts,
				"error", persistErr,
			)
		}
		if persistErr != nil {
			s.logScenarioJobPersistenceFailure(
				"SCENARIO JOB CANCELLATION REJECTED; publication gate was not persisted",
				"job_id", jobID,
				"reason", scenarioJobTerminalPersistenceFailedReason,
				"error", persistErr,
			)
			return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, persistErr, grpcerr.ReasonOptions{
				Message: "ScenarioJob cancellation could not be persisted",
			})
		}
		if !ok {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_CANCELLABLE)
		}
		if job != nil {
			if adapter, ok := s.scenarioJobRouteAdapter(job.GetRouteDecision()); ok {
				job = adapter.AfterCancel(ctx, s, job)
			}
			if isTerminalScenarioJobStatus(job.GetStatus()) {
				if cleanupErr := s.releaseScenarioBodyCandidates(jobID); cleanupErr != nil {
					s.logScenarioJobPersistenceFailure("canceled Job body cleanup remains pending", "job_id", jobID, "error", cleanupErr)
				}
			}
		}
		return &runtimev1.CancelScenarioJobResponse{Job: job}, nil
	}
	return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND)
}

// Both authorized observation paths retry retained terminal facts before
// trying to claim finite work. Pending failures never require remote replay.
func (s *Service) reconcileScenarioJob(ctx context.Context, jobID string, observeUnconfirmedStop bool) (*runtimev1.ScenarioJob, error) {
	if err := s.scenarioJobs.retryPendingTerminal(jobID); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "ScenarioJob terminal fact could not be persisted"})
	}
	job, ok := s.scenarioJobs.get(jobID)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND)
	}
	if isTerminalScenarioJobStatus(job.GetStatus()) {
		if err := s.releaseScenarioBodyCandidates(jobID); err != nil {
			s.logScenarioJobPersistenceFailure("Job body cleanup remains pending", "job_id", jobID, "error", err)
		}
		s.releaseRouteCredentialCustodyForJob(jobID)
		if !observeUnconfirmedStop {
			return job, nil
		}
	}
	if scenarioNativeObservationAllowed(job) {
		if err := s.observeScenarioNativeJob(ctx, jobID); err != nil {
			return nil, err
		}
		job, ok = s.scenarioJobs.get(jobID)
		if !ok {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND)
		}
	}
	return job, nil
}

var scenarioJobSubscribeObserveBackoff = []time.Duration{
	1 * time.Second,
	2 * time.Second,
	3 * time.Second,
	5 * time.Second,
}

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-execution-scope
// startScenarioJobSubscriptionObservation drives bounded finite reconciliation
// for native async Jobs strictly while an authorized SubscribeScenarioJobEvents
// stream stays open. Closing the stream or reaching a terminal Job status stops
// further rounds immediately; no permanent background poller exists.
func (s *Service) startScenarioJobSubscriptionObservation(parent context.Context, jobID string) context.CancelFunc {
	obsCtx, cancel := context.WithCancel(parent)
	go func() {
		defer cancel()
		step := 0
		for {
			if obsCtx.Err() != nil {
				return
			}
			job, err := s.reconcileScenarioJob(obsCtx, jobID, false)
			if err != nil {
				if obsCtx.Err() != nil {
					return
				}
				if code := status.Code(err); code == codes.PermissionDenied || code == codes.Unauthenticated || code == codes.NotFound {
					return
				}
			} else if isTerminalScenarioJobStatus(job.GetStatus()) {
				return
			}
			delays := scenarioJobSubscribeObserveBackoff
			if len(delays) == 0 {
				delays = []time.Duration{time.Second}
			}
			delay := delays[len(delays)-1]
			if step < len(delays) {
				delay = delays[step]
				step++
			}
			timer := time.NewTimer(delay)
			select {
			case <-obsCtx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
	}()
	return cancel
}

func (s *Service) SubscribeScenarioJobEvents(req *runtimev1.SubscribeScenarioJobEventsRequest, stream grpc.ServerStreamingServer[runtimev1.ScenarioJobEvent]) error {
	if req == nil || strings.TrimSpace(req.GetJobId()) == "" {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	jobID := strings.TrimSpace(req.GetJobId())
	job, exists := s.scenarioJobs.get(jobID)
	if !exists {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND)
	}
	if err := s.authorizeScenarioJob(stream.Context(), job); err != nil {
		return err
	}
	subID, ch, backlog, terminal, ok := s.scenarioJobs.subscribe(jobID, 32)
	if ok {
		defer s.scenarioJobs.unsubscribe(jobID, subID)
		for _, event := range backlog {
			if err := stream.Send(sanitizeScenarioJobEventForResponse(event)); err != nil {
				return err
			}
		}
		if terminal {
			return nil
		}
		stopObservation := s.startScenarioJobSubscriptionObservation(stream.Context(), jobID)
		defer stopObservation()
		for {
			select {
			case <-stream.Context().Done():
				if err := rpcctx.ContextDoneError(stream.Context()); err == nil {
					return nil
				}
				return rpcctx.ContextDoneError(stream.Context())
			case event, open := <-ch:
				if !open {
					return nil
				}
				if err := stream.Send(sanitizeScenarioJobEventForResponse(event)); err != nil {
					return err
				}
				if isTerminalScenarioJobEvent(event.GetEventType()) {
					return nil
				}
			}
		}
	}
	return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND)
}

func (s *Service) GetScenarioArtifacts(ctx context.Context, req *runtimev1.GetScenarioArtifactsRequest) (*runtimev1.GetScenarioArtifactsResponse, error) {
	if req == nil || strings.TrimSpace(req.GetJobId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	jobID := strings.TrimSpace(req.GetJobId())
	job, artifacts, traceID, ok := s.scenarioJobs.listArtifacts(jobID)
	if ok {
		if err := s.authorizeScenarioJob(ctx, job); err != nil {
			return nil, err
		}
		if err := scenarioArtifactsTerminalFailure(job); err != nil {
			return nil, err
		}
		responseArtifacts := sanitizeScenarioArtifactsForResponse(job, artifacts)
		if job.GetScenarioType() == runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE && responseArtifacts == nil {
			responseArtifacts = []*runtimev1.ScenarioArtifact{}
		}
		output := buildScenarioOutputFromArtifacts(job, responseArtifacts)
		return &runtimev1.GetScenarioArtifactsResponse{
			JobId:     jobID,
			Artifacts: responseArtifacts,
			TraceId:   traceID,
			Output:    output,
		}, nil
	}
	return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND)
}

func scenarioArtifactsTerminalFailure(job *runtimev1.ScenarioJob) error {
	if job.GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED &&
		job.GetReasonCode() == runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED)
	}
	return nil
}

func (s *Service) authorizeScenarioJob(ctx context.Context, job *runtimev1.ScenarioJob) error {
	if _, localAppCall := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localAppCall {
		if job.GetHead() == nil {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		jobID := strings.TrimSpace(job.GetJobId())
		if owner, ok := s.scenarioJobs.localAppOwner(jobID); ok {
			return authorizeLocalAppJobOwner(ctx, owner)
		}
		// Historical Local App Jobs without an immutable subject-bound owner
		// are a hard cut and cannot fall back to AppID or ScenarioRequestHead.
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	return authorizeScenarioJob(ctx, job)
}

func authorizeScenarioJob(ctx context.Context, job *runtimev1.ScenarioJob) error {
	head := job.GetHead()
	expectedAppID := strings.TrimSpace(head.GetAppId())
	expectedSubject := strings.TrimSpace(head.GetSubjectUserId())
	if expectedAppID == "" || expectedSubject == "" {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	appID := incomingAppID(ctx)
	if appID == "" || expectedAppID != appID {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	if principal, ok := protectedprincipal.FromContext(ctx); ok {
		if expectedAppID != principal.AppID || !principal.Owns(expectedSubject) {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		return nil
	}
	if identity := authn.IdentityFromContext(ctx); identity != nil {
		actualSubject := strings.TrimSpace(identity.SubjectUserID)
		if actualSubject == "" || expectedSubject != actualSubject {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		return nil
	}
	if expectedSubject != anonymousScenarioJobOwner {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	return nil
}

func isTerminalScenarioJobEvent(eventType runtimev1.ScenarioJobEventType) bool {
	switch eventType {
	case runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED,
		runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_FAILED,
		runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_CANCELED,
		runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_TIMEOUT:
		return true
	default:
		return false
	}
}
