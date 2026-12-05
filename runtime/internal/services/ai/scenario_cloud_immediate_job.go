// @nimi-authority: rule.nimi.runtime.ai-provider.r006

package ai

import (
	"context"
	"strings"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// immediateCloudSession holds the purely in-memory custody, dispatch tracking,
// and AI telemetry context for one immediate SYNC or STREAM Cloud call.
// Immediate calls never create or persist ScenarioJob records.
type immediateCloudSession struct {
	opID       string
	traceID    string
	custodyRef string
	connector  connector.ConnectorRecord
	ctx        context.Context
	finish     func(usage *runtimev1.UsageStats)
}

func (s *Service) beginImmediateCloudExecution(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	scenarioType runtimev1.ScenarioType,
	assembly *cloudResolvedAssembly,
) (*immediateCloudSession, error) {
	if s == nil || head == nil || assembly == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s.isRuntimeStopping() {
		return nil, runtimeJobStopping()
	}
	markImmediateCloudExecution(ctx)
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
	if err := s.bindImmediateCloudCredentialCustody(ctx, opID, assembly); err != nil {
		return nil, cloudCredentialCustodyError(err, "Cloud execution credential custody could not be captured")
	}
	custodyRef := assembly.CredentialCustodyRef
	if s.isRuntimeStopping() {
		_ = s.releaseCloudCredentialCustody(custodyRef)
		assembly.CredentialCustodyRef = ""
		return nil, runtimeJobStopping()
	}
	execCtx := remoteexecution.WithImmediateDispatchObserver(ctx, func() {
		markImmediateCloudDispatchPossible(ctx)
	})
	execCtx = s.immediateObservationContext(execCtx, opID, owner, appID, scenarioType, nil, assembly)
	var finished atomic.Bool
	finish := func(usage *runtimev1.UsageStats) {
		if !finished.CompareAndSwap(false, true) {
			return
		}
		if s.aiObservation != nil {
			s.aiObservation.FinishOperation(opID, usage)
		}
		if releaseErr := s.releaseCloudCredentialCustody(custodyRef); releaseErr != nil {
			s.logScenarioJobPersistenceFailure(
				"immediate Cloud execution ephemeral credential custody could not be released",
				"op_id", opID,
				"error", releaseErr,
			)
		}
	}
	return &immediateCloudSession{
		opID:       opID,
		traceID:    assembly.TraceID,
		custodyRef: custodyRef,
		connector:  connectorRecordWithCredentialCustody(cloneConnectorRecord(assembly.Connector), custodyRef),
		ctx:        execCtx,
		finish:     finish,
	}, nil
}

// prepareCloudScenarioJob persists a durable Cloud ScenarioJob with sealed
// credential custody (used by two-phase Memory embedding and durable flows).
func (s *Service) prepareCloudScenarioJob(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	scenarioType runtimev1.ScenarioType,
	mode runtimev1.ExecutionMode,
	modelResolved string,
	ignored []*runtimev1.IgnoredScenarioExtension,
	assembly *cloudResolvedAssembly,
	payload ...*embeddingPayload,
) (*runtimev1.ScenarioJob, context.Context, error) {
	if s == nil || head == nil || assembly == nil {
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
		JobId: ulid.Make().String(), Head: capturedHead, ScenarioType: scenarioType, ExecutionMode: mode,
		RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, ModelResolved: modelResolved,
		Status:     runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED, CreatedAt: now, UpdatedAt: now,
		TraceId: assembly.TraceID, IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}
	discardCustody := func() {
		_ = s.discardPendingCloudCredentialCustody(job.GetJobId(), assembly.CredentialCustodyRef)
	}
	if err := s.bindCloudCredentialCustody(ctx, job.GetJobId(), assembly); err != nil {
		cancel()
		return nil, nil, cloudCredentialCustodyError(err, "Cloud ScenarioJob credential custody could not be captured")
	}
	stored, created, persistErr := s.scenarioJobs.createOwnedAndBindCloudAssemblyChecked(
		job, cancel, localAppJobOwnerFromContext(ctx), "", assembly, payload...,
	)
	if persistErr != nil {
		cancel()
		discardCustody()
		s.logScenarioJobPersistenceFailure(
			"Cloud ScenarioJob capture persistence failed",
			"job_id", job.GetJobId(),
			"scenario_type", scenarioType.String(),
			"error", persistErr,
		)
		return nil, nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, persistErr, grpcerr.ReasonOptions{
			Message: "captured Cloud ResolvedAssembly and ScenarioJob could not be committed atomically",
		})
	}
	if !created || stored == nil {
		cancel()
		if !created {
			discardCustody()
		}
		return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return stored, s.scenarioObservationContext(jobCtx, stored.GetJobId()), nil
}
