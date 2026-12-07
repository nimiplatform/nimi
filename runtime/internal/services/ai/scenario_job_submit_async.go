package ai

import (
	"context"
	"errors"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func (s *Service) submitScenarioAsyncJob(
	ctx context.Context,
	req *runtimev1.SubmitScenarioJobRequest,
	mode runtimev1.ExecutionMode,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.SubmitScenarioJobResponse, error) {
	intent, err := scenarioExecutionIntentFromContext(ctx, scenarioTargetCapability(req.GetScenarioType()))
	if err != nil {
		return nil, err
	}
	if err := validateSubmitScenarioAsyncJobRequest(req); err != nil {
		return nil, err
	}
	if intent.IsLocal() {
		return nil, localExactMediaUnsupportedError(req.GetScenarioType())
	}
	idempotencyScope, err := buildScenarioJobIdempotencyScope(ctx, req)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{
			Message: "scenario job idempotency scope is invalid",
		})
	}
	if idempotencyScope != "" {
		if existing, ok := s.scenarioJobs.getByIdempotency(idempotencyScope); ok {
			return &runtimev1.SubmitScenarioJobResponse{Job: existing}, nil
		}
	}

	jobID := ulid.Make().String()
	// Exact Cloud implementation, Driver target, defaults, request, and
	// stream behavior are fixed before the Runtime job becomes visible.
	effective, err := s.captureCloudMediaEffectiveInputs(ctx, req.GetHead(), req, mode)
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*runtimev1.SubmitScenarioJobResponse, error) {
		effective.release()
		return nil, err
	}

	// The detached job starts from a sterile context: request metadata may
	// contain caller credentials and must not enter job state. Only the typed
	// authenticated identity below is retained for internal ownership checks.
	jobCtx := newDetachedAsyncJobContext(ctx)
	if s.config.providerPollWait != nil {
		jobCtx = nimillm.WithProviderPollWait(jobCtx, s.config.providerPollWait)
	}
	jobCtx, cancel := context.WithCancel(jobCtx)
	if identity := authn.IdentityFromContext(ctx); identity != nil {
		jobCtx = authn.WithIdentity(jobCtx, &authn.Identity{SubjectUserID: identity.SubjectUserID})
	}

	now := timestamppb.New(time.Now().UTC())
	job := &runtimev1.ScenarioJob{
		JobId:             jobID,
		Head:              cloneScenarioHead(effective.request.GetHead()),
		ScenarioType:      effective.request.GetScenarioType(),
		ExecutionMode:     mode,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ModelResolved:     effective.modelResolved(),
		Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		ProviderJobId:     "",
		ReasonCode:        runtimev1.ReasonCode_ACTION_EXECUTED,
		ReasonDetail:      "",
		RetryCount:        0,
		CreatedAt:         now,
		UpdatedAt:         now,
		NextPollAt:        nil,
		Artifacts:         nil,
		Usage:             nil,
		TraceId:           effective.traceID,
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}
	inputs, inputSlots, err := assignJobInputCustodyIDs(jobID, effective.stagedInputs)
	if err != nil {
		cancel()
		return fail(grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{
			Message: "Cloud ScenarioJob captured input identity could not be assigned",
		}))
	}
	if len(inputs) > 0 {
		effective.resolvedAssembly.Inputs = inputs
	}
	releasePlanned, err := s.admitPlannedCloudCapture(ctx, job, effective.resolvedAssembly, localAppMusicSubmissionFromContext(ctx), inputSlots)
	if err != nil {
		cancel()
		return fail(err)
	}
	defer releasePlanned()
	if err := s.stagePendingJobInputBodies(ctx, jobID, nil, effective.stagedInputs); err != nil {
		cancel()
		if errors.Is(err, runtimeartifact.ErrJobBodyCapacity) {
			return fail(jobCapacityError(err))
		}
		return fail(scenarioJobSubmissionError(err, "Cloud ScenarioJob input custody could not be staged"))
	}
	if err := s.bindCloudCredentialCustody(ctx, jobID, effective.resolvedAssembly); err != nil {
		cancel()
		return fail(cloudCredentialCustodyError(err, "Cloud ScenarioJob credential custody could not be captured"))
	}
	snapshot, created, persistErr := s.scenarioJobs.createOwnedAndBindCapturedInputsChecked(job, cancel, localAppJobOwnerFromContext(ctx), idempotencyScope, nil, effective.resolvedAssembly, true, localAppMusicSubmissionFromContext(ctx))
	if persistErr != nil {
		cancel()
		_ = s.discardPendingCloudCredentialCustody(jobID, effective.resolvedAssembly.CredentialCustodyRef)
		if persistErr == errLocalAppSubmissionConflict || persistErr == errMusicRecoveryCapacity || persistErr == errMusicRecoveryExpired {
			return fail(localAppSubmissionError(persistErr))
		}
		return fail(scenarioJobSubmissionError(persistErr, "ScenarioJob submission could not be persisted"))
	}
	if snapshot == nil {
		cancel()
		_ = s.discardPendingCloudCredentialCustody(jobID, effective.resolvedAssembly.CredentialCustodyRef)
		return fail(grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
	}
	if !created {
		cancel()
		_ = s.discardPendingCloudCredentialCustody(jobID, effective.resolvedAssembly.CredentialCustodyRef)
		effective.release()
		return &runtimev1.SubmitScenarioJobResponse{Job: snapshot}, nil
	}
	effective.release()
	go s.executeScenarioAsyncJob(s.scenarioObservationContext(jobCtx, jobID), jobID)
	return &runtimev1.SubmitScenarioJobResponse{Job: snapshot}, nil
}
