// @nimi-authority: rule.nimi.runtime.ai-provider.r006

package ai

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// immediateLocalSession holds the purely in-memory ModelAssetUse pinning and
// AI telemetry context for one immediate SYNC or STREAM Local call.
// Immediate calls never create or persist ScenarioJob records.
type immediateLocalSession struct {
	opID    string
	traceID string
	ctx     context.Context
	finish  func(usage *runtimev1.UsageStats)
}

func (s *Service) beginImmediateLocalExecution(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	scenarioType runtimev1.ScenarioType,
	assembly *localResolvedAssembly,
) (*immediateLocalSession, error) {
	if s == nil || head == nil || assembly == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s.isRuntimeStopping() {
		return nil, runtimeJobStopping()
	}
	owner, protectedAvatar, err := canonicalScenarioJobOwnerWithProvider(ctx, s.runtimeAccountProjection)
	if err != nil {
		return nil, err
	}
	appID := strings.TrimSpace(head.GetAppId())
	if protectedAvatar {
		if principal, ok := protectedprincipal.FromContext(ctx); ok {
			appID = principal.AppID
		}
	}
	opID := ulid.Make().String()
	traceID := ulid.Make().String()
	var modelAssetReleases []func()
	if assembly.modelAssetUse != nil {
		use, err := assembly.modelAssetUse.Retain()
		if err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE, err, grpcerr.ReasonOptions{})
		}
		modelAssetReleases = []func(){use.Release}
	} else if s.scenarioJobs != nil {
		releases, err := s.scenarioJobs.acquireModelAssetUsesFor(opID, assembly)
		if err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE, err, grpcerr.ReasonOptions{})
		}
		modelAssetReleases = releases
	}
	if s.isRuntimeStopping() {
		runModelAssetReleases(modelAssetReleases)
		return nil, runtimeJobStopping()
	}
	execCtx := s.immediateObservationContext(ctx, opID, owner, appID, scenarioType, assembly, nil)
	var finished atomic.Bool
	finish := func(usage *runtimev1.UsageStats) {
		if !finished.CompareAndSwap(false, true) {
			return
		}
		if s.aiObservation != nil {
			s.aiObservation.FinishOperation(opID, usage)
		}
		runModelAssetReleases(modelAssetReleases)
	}
	return &immediateLocalSession{
		opID:    opID,
		traceID: traceID,
		ctx:     execCtx,
		finish:  finish,
	}, nil
}

func (s *Service) prepareLocalScenarioJob(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	scenarioType runtimev1.ScenarioType,
	mode runtimev1.ExecutionMode,
	modelResolved string,
	ignored []*runtimev1.IgnoredScenarioExtension,
	effectiveInputIdentity *runtimev1.LoadoutEffectiveInputIdentity,
	assembly *localResolvedAssembly,
	payload ...*embeddingPayload,
) (*runtimev1.ScenarioJob, context.Context, error) {
	if s == nil || head == nil || effectiveInputIdentity == nil || assembly == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	owner, protectedAvatar, err := canonicalScenarioJobOwnerWithProvider(ctx, s.runtimeAccountProjection)
	if err != nil {
		return nil, nil, err
	}
	capturedHead := cloneScenarioHead(head)
	capturedHead.SubjectUserId = owner
	if protectedAvatar {
		normalized := &runtimev1.SubmitScenarioJobRequest{Head: capturedHead}
		normalized, err = s.normalizeSubmitScenarioJobOwner(ctx, normalized)
		if err != nil {
			return nil, nil, err
		}
		capturedHead = normalized.GetHead()
	}
	jobCtx, cancel := context.WithCancel(ctx)
	if identity := authn.IdentityFromContext(ctx); identity != nil {
		jobCtx = authn.WithIdentity(jobCtx, identity)
	}
	now := timestamppb.New(time.Now().UTC())
	job := &runtimev1.ScenarioJob{
		JobId:                  ulid.Make().String(),
		Head:                   capturedHead,
		ScenarioType:           scenarioType,
		ExecutionMode:          mode,
		RouteDecision:          runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
		ModelResolved:          modelResolved,
		Status:                 runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		ReasonCode:             runtimev1.ReasonCode_ACTION_EXECUTED,
		CreatedAt:              now,
		UpdatedAt:              now,
		TraceId:                ulid.Make().String(),
		IgnoredExtensions:      cloneIgnoredScenarioExtensions(ignored),
		EffectiveInputIdentity: effectiveInputIdentity,
	}
	stored, created, persistErr := s.scenarioJobs.createOwnedAndBindAssemblyChecked(
		job, cancel, localAppJobOwnerFromContext(ctx), "", assembly, payload...,
	)
	if persistErr != nil {
		cancel()
		return nil, nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, persistErr, grpcerr.ReasonOptions{
			Message: "captured ResolvedAssembly and ScenarioJob could not be committed atomically",
		})
	}
	if !created || stored == nil {
		cancel()
		return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return stored, s.scenarioObservationContext(jobCtx, stored.GetJobId()), nil
}

func (s *Service) queueImmediateScenarioJob(jobID string) error {
	if _, ok, err := s.transitionScenarioJob(
		jobID,
		runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED,
		runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_QUEUED,
		nil,
	); err != nil {
		s.failScenarioJobPersistencePrecondition(jobID, scenarioJobQueuedPersistenceFailedReason, err)
		return fmt.Errorf("persist immediate local ScenarioJob queue state: %w", err)
	} else if !ok {
		return grpcerr.WithReasonCode(codes.Canceled, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED)
	}
	return nil
}

func (s *Service) startImmediateScenarioJob(jobID string) error {
	if _, ok, err := s.transitionScenarioJob(
		jobID,
		runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING,
		runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING,
		nil,
	); err != nil {
		s.failScenarioJobPersistencePrecondition(jobID, scenarioJobRunningPersistenceFailedReason, err)
		return fmt.Errorf("persist immediate local ScenarioJob running state: %w", err)
	} else if !ok {
		return grpcerr.WithReasonCode(codes.Canceled, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED)
	}
	return nil
}

func (s *Service) completeImmediateScenarioJob(
	jobID string,
	artifacts []*runtimev1.ScenarioArtifact,
	usage *runtimev1.UsageStats,
) error {
	if len(artifacts) > 0 {
		if err := s.storeRuntimeArtifacts(artifacts); err != nil {
			return err
		}
	}
	_, ok, err := s.transitionScenarioJob(
		jobID,
		runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_COMPLETED,
		func(job *runtimev1.ScenarioJob) {
			job.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
			job.ReasonDetail = ""
			job.ReasonMetadata = nil
			job.ProgressPercent = 100
			job.Artifacts = cloneScenarioArtifacts(artifacts)
			job.Usage = usage
		},
	)
	if err != nil {
		return err
	}
	if !ok {
		return grpcerr.WithReasonCode(codes.Canceled, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED)
	}
	return nil
}
