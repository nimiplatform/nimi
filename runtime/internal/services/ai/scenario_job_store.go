package ai

import (
	"context"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
)

func (s *Service) SubmitScenarioJob(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest) (*runtimev1.SubmitScenarioJobResponse, error) {
	ctx, releaseModelAssets := localexecution.WithModelAssetUseScope(ctx)
	defer releaseModelAssets()

	if req == nil || req.GetHead() == nil || req.GetSpec() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	// @nimi-authority: rule.nimi.runtime.service-operations.r066
	if req.GetHead().GetTimeoutMs() != 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	var ownerErr error
	req, ownerErr = s.normalizeSubmitScenarioJobOwner(ctx, req)
	if ownerErr != nil {
		return nil, ownerErr
	}
	mode := req.GetExecutionMode()
	if mode == runtimev1.ExecutionMode_EXECUTION_MODE_UNSPECIFIED {
		mode = runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB
	}
	if err := validateScenarioExecutionMode(req.GetScenarioType(), mode); err != nil {
		return nil, err
	}
	if mode != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if appID, voiceChild := accountservice.AgentVoiceJobExecutionApp(ctx); voiceChild &&
		(req.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE || req.GetHead().GetAppId() != appID) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	ctx, releaseUnadoptedWork, workErr := s.admitJobSubmissionWork(ctx)
	if workErr != nil {
		return nil, workErr
	}
	defer releaseUnadoptedWork()
	s.reconcileExpiredScenarioResources()
	// Validate the route-neutral request before resolving any configured
	// resource. An invalid request must not touch a Local Loadout or Cloud
	// Connector merely to discover the error it already carries.
	if err := validateSubmitScenarioAsyncJobRequest(req); err != nil {
		return nil, err
	}
	ignored, err := classifyScenarioExtensions(req.GetScenarioType(), req.GetExtensions())
	if err != nil {
		return nil, err
	}
	var intentErr error
	ctx, intent, intentErr := s.resolveScenarioExecutionIntent(ctx, req.GetHead(), scenarioTargetCapability(req.GetScenarioType()))
	if intentErr != nil {
		return nil, intentErr
	}
	// Privacy redline: speech_transcribe.local_only = true must fail closed on
	// non-Local targets before any capture or upstream dispatch (upstream_requests == 0).
	if transcribe := req.GetSpec().GetSpeechTranscribe(); transcribe != nil && transcribe.GetLocalOnly() && !intent.IsLocal() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	idempotencyScope, err := buildScenarioJobIdempotencyScope(ctx, req)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{
			Message: "scenario job idempotency scope is invalid",
		})
	}
	releaseIdentity, err := s.scenarioJobs.claimScenarioIdempotency(ctx, idempotencyScope)
	if err != nil {
		return nil, err
	}
	defer releaseIdentity()
	if idempotencyScope != "" {
		if existing, ok := s.scenarioJobs.getByIdempotency(idempotencyScope); ok {
			return &runtimev1.SubmitScenarioJobResponse{Job: sanitizeScenarioJobForResponse(existing)}, nil
		}
	}
	if err := s.scenarioJobs.admitNewScenarioAction(); err != nil {
		return nil, err
	}
	ctx, releaseCapture, err := s.scenarioJobs.admitScenarioCapture(ctx)
	if err != nil {
		return nil, err
	}
	defer releaseCapture()
	ctx, intent, intentErr = s.captureScenarioExecutionIntent(ctx, req.GetHead(), scenarioTargetCapability(req.GetScenarioType()))
	if intentErr != nil {
		return nil, intentErr
	}
	if err := s.reportScenarioSpendDisclosure(ctx, req.GetHead(), req.GetScenarioType()); err != nil {
		return nil, err
	}
	adapter, ok := s.scenarioJobRouteAdapter(intent.Route)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	return adapter.Submit(ctx, s, req, intent, mode, ignored)
}
