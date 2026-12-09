package ai

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

// @nimi-authority: rule.nimi.runtime.service-operations.r042
// @nimi-authority: rule.nimi.runtime.service-operations.r043
const maxScenarioJobReasonMetadataTokenLength = 120

type scenarioStreamDeliveryFailure struct {
	mu        sync.Mutex
	durable   error
	transport error
}

func (failure *scenarioStreamDeliveryFailure) record(err error) {
	if failure == nil || err == nil {
		return
	}
	failure.mu.Lock()
	defer failure.mu.Unlock()
	if failure.durable == nil {
		failure.durable = scenarioStreamDeliveryError(err)
		failure.transport = err
	}
}

func (failure *scenarioStreamDeliveryFailure) durableCause() error {
	if failure == nil {
		return nil
	}
	failure.mu.Lock()
	defer failure.mu.Unlock()
	return failure.durable
}

func (failure *scenarioStreamDeliveryFailure) transportCause() error {
	if failure == nil {
		return nil
	}
	failure.mu.Lock()
	defer failure.mu.Unlock()
	return failure.transport
}

func scenarioStreamDeliveryError(err error) error {
	code := status.Code(err)
	if code == codes.OK {
		code = codes.Unknown
	}
	retryable := true
	return grpcerr.WrapWithReasonCode(
		code,
		runtimev1.ReasonCode_AI_STREAM_BROKEN,
		err,
		grpcerr.ReasonOptions{
			ActionHint: "retry_or_reopen_stream",
			Retryable:  &retryable,
			Message:    "stream delivery failed",
		},
	)
}

func prepareFailedScenarioJobProjection(job *runtimev1.ScenarioJob) error {
	if job == nil {
		return fmt.Errorf("ScenarioJob is required")
	}
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED {
		return validateFailedScenarioJobProjection(job)
	}
	job.MusicGeneration = nil
	job.MusicTranscription = nil
	detail := strings.TrimSpace(job.GetReasonDetail())
	if detail == "" {
		detail = stableScenarioJobReasonDetail(job.GetReasonCode())
	}
	if detail == "" {
		detail = "scenario job failed"
	}
	job.ReasonDetail = detail
	if job.GetDiagnostic() == nil {
		job.Diagnostic = defaultScenarioJobFailureDiagnostic(job.GetReasonCode())
	}
	if job.GetInterruption().GetResubmitDisposition() == runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
		job.Diagnostic = cloneExecutionDiagnostic(job.GetDiagnostic())
		job.Diagnostic.Retryable = false
	}
	return validateFailedScenarioJobProjection(job)
}

// @nimi-authority: rule.nimi.runtime.service-operations.r059
// @nimi-authority: rule.nimi.runtime.service-operations.r072
// @nimi-authority: rule.nimi.runtime.ai-provider.r122
func runtimeRestartExecutionInterruption() *runtimev1.ExecutionInterruption {
	return &runtimev1.ExecutionInterruption{
		Cause:               runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_RUNTIME_RESTART,
		ResubmitDisposition: runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_CALLER_MAY_RESUBMIT,
	}
}

func defaultScenarioJobFailureDiagnostic(reasonCode runtimev1.ReasonCode) *runtimev1.ExecutionDiagnostic {
	return scenarioJobDiagnostic(grpcerr.WithReasonCode(codes.Internal, reasonCode), reasonCode)
}

func scenarioJobDiagnostic(err error, reasonCode runtimev1.ReasonCode) *runtimev1.ExecutionDiagnostic {
	if diag := aidiagnostic.ExtractProto(err); diag != nil {
		return diag
	}
	layer := rejectionLayerForReason(reasonCode)
	diag := aidiagnostic.ExecutionDiagnostic{
		Layer:     layer,
		Retryable: reasonRetryableDefault(reasonCode),
	}
	if metadata, ok := grpcerr.ExtractReasonMetadata(err); ok {
		if msg := strings.TrimSpace(metadata["upstream_message"]); msg != "" {
			diag.UpstreamMessage = msg
		} else if msg := strings.TrimSpace(metadata["provider_message"]); msg != "" {
			diag.UpstreamMessage = msg
		}
		if code := strings.TrimSpace(metadata["upstream_code"]); code != "" {
			diag.UpstreamCode = code
		}
		if retryable := strings.TrimSpace(metadata["retryable"]); retryable == "true" {
			diag.Retryable = true
		} else if retryable == "false" {
			diag.Retryable = false
		}
	}
	return diag.ToProto()
}

func rejectionLayerForReason(reason runtimev1.ReasonCode) aidiagnostic.RejectionLayer {
	switch reason {
	case runtimev1.ReasonCode_AI_CONFIG_INVALID,
		runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND,
		runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND,
		runtimev1.ReasonCode_AI_CONNECTOR_DISABLED,
		runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED,
		runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND,
		runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING,
		runtimev1.ReasonCode_AI_CONNECTOR_INVALID,
		runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
		runtimev1.ReasonCode_AI_LOCAL_SELECTION_NOT_FOUND,
		runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED,
		runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH,
		runtimev1.ReasonCode_AI_MODEL_NOT_FOUND:
		return aidiagnostic.ConfigOrRouting
	case runtimev1.ReasonCode_AI_INPUT_INVALID,
		runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
		runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT,
		runtimev1.ReasonCode_ARTIFACT_NOT_FOUND,
		runtimev1.ReasonCode_ARTIFACT_FORBIDDEN,
		runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH,
		runtimev1.ReasonCode_ARTIFACT_TOO_LARGE:
		return aidiagnostic.CustodyOrInput
	case runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED:
		return aidiagnostic.DialectSurface
	case runtimev1.ReasonCode_AI_OUTPUT_INVALID:
		return aidiagnostic.WireDecode
	case runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		runtimev1.ReasonCode_AI_STREAM_BROKEN,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN:
		return aidiagnostic.Transport
	default:
		return aidiagnostic.UpstreamOrEngine
	}
}

func reasonRetryableDefault(reason runtimev1.ReasonCode) bool {
	switch reason {
	case runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		runtimev1.ReasonCode_AI_STREAM_BROKEN,
		runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED:
		return true
	default:
		return false
	}
}

func cloneExecutionDiagnostic(diag *runtimev1.ExecutionDiagnostic) *runtimev1.ExecutionDiagnostic {
	if diag == nil {
		return nil
	}
	return proto.Clone(diag).(*runtimev1.ExecutionDiagnostic)
}

func validateFailedScenarioJobProjection(job *runtimev1.ScenarioJob) error {
	if job == nil {
		return fmt.Errorf("ScenarioJob is required")
	}
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED {
		if job.GetReasonCode() == runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED {
			return fmt.Errorf("non-failed ScenarioJob carries an interrupted reason")
		}
		if job.GetInterruption() != nil {
			return fmt.Errorf("non-failed ScenarioJob carries an execution interruption")
		}
		return nil
	}
	if job.GetReasonCode() == runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED {
		interruption := job.GetInterruption()
		if interruption == nil ||
			interruption.GetCause() != runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_RUNTIME_RESTART ||
			(interruption.GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_CALLER_MAY_RESUBMIT && interruption.GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN) {
			return fmt.Errorf("interrupted ScenarioJob has no canonical Runtime-restart disposition")
		}
		if job.GetSubmissionOutcome() == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN && interruption.GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
			return fmt.Errorf("possible dispatch cannot authorize resubmission")
		}
	} else if job.GetInterruption() != nil {
		return fmt.Errorf("non-interrupted ScenarioJob failure carries an execution interruption")
	}
	if detail := strings.TrimSpace(job.GetReasonDetail()); detail == "" || detail != job.GetReasonDetail() {
		return fmt.Errorf("failed ScenarioJob has no canonical reason detail")
	}
	if job.GetDiagnostic() == nil || job.GetDiagnostic().GetLayer() == runtimev1.RejectionLayer_REJECTION_LAYER_UNSPECIFIED {
		return fmt.Errorf("failed ScenarioJob has no canonical diagnostic")
	}
	if job.GetInterruption().GetResubmitDisposition() == runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN &&
		job.GetDiagnostic().GetRetryable() {
		return fmt.Errorf("OUTCOME_UNCERTAIN ScenarioJob failure cannot mark diagnostic retryable")
	}
	return nil
}

type requestEndKey struct{}

// requestEnd notes when the caller's request context ended.
type requestEnd struct {
	ctx context.Context
	at  atomic.Int64
}

// withRequestEnd notes when the caller's request ends, so a failure classified
// later, after a slow admission say, still tells a cancel that arrived before
// the deadline from an expiry at it.
func withRequestEnd(ctx context.Context) (context.Context, func() bool) {
	end := &requestEnd{ctx: ctx}
	stop := context.AfterFunc(ctx, func() { end.at.Store(time.Now().UnixNano()) })
	return context.WithValue(ctx, requestEndKey{}, end), stop
}

// scenarioDeadlineElapsed reports a context that ended at or after its
// deadline. grpc-go enforces a propagated grpc-timeout by also resetting the
// stream, so a request whose deadline elapsed can end as canceled; what counts
// is when the request ended, so a cancel that arrived before the deadline
// stays a cancel however late it is classified.
func scenarioDeadlineElapsed(ctx context.Context) bool {
	if ctx == nil || ctx.Err() == nil {
		return false
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return true
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		return false
	}
	endedAt := time.Now()
	if end, noted := ctx.Value(requestEndKey{}).(*requestEnd); noted {
		if end.ctx.Err() == nil {
			// The request is live; Runtime itself canceled this context.
			return false
		}
		if at := end.at.Load(); at != 0 {
			endedAt = time.Unix(0, at)
		}
	}
	return !endedAt.Before(deadline)
}

func (s *Service) finishLocalTextScenarioJobFailure(ctx context.Context, jobID string, err error) {
	s.finishLocalTextScenarioJobFailureWithUsage(ctx, jobID, err, nil)
}

func (s *Service) finishLocalTextScenarioJobFailureWithUsage(ctx context.Context, jobID string, err error, usage *runtimev1.UsageStats) {
	if existing, ok := s.scenarioJobs.get(jobID); ok && isTerminalScenarioJobStatus(existing.GetStatus()) {
		return
	}
	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok {
		reason = runtimev1.ReasonCode_AI_LOCAL_EXECUTION_INFERENCE_FAILED
	}
	jobStatus := runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED
	eventType := runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_FAILED
	switch {
	case s.isRuntimeRestartShutdown(ctx):
		reason = runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED
	case scenarioDeadlineElapsed(ctx) || errors.Is(err, context.DeadlineExceeded) || reason == runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
		jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT
		eventType = runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_TIMEOUT
		reason = runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	case errors.Is(err, context.Canceled) || status.Code(err) == codes.Canceled || reason == runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED:
		jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED
		eventType = runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_CANCELED
	}
	_, _, _ = s.transitionScenarioJob(jobID, jobStatus, eventType, func(job *runtimev1.ScenarioJob) {
		if usage != nil {
			job.Usage = proto.Clone(usage).(*runtimev1.UsageStats)
		}
		job.ReasonCode = reason
		job.Interruption = nil
		if reason == runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED {
			job.ReasonDetail = interruptedCapturedAssemblyDetail(job)
			job.Diagnostic = defaultScenarioJobFailureDiagnostic(reason)
			job.Interruption = runtimeRestartExecutionInterruption()
		} else {
			job.ReasonDetail = sanitizeScenarioJobReasonDetail(err, reason)
			if jobStatus == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
				job.Diagnostic = nil
			} else {
				job.Diagnostic = scenarioJobDiagnostic(err, reason)
			}
		}
	})
}

func (s *Service) finishCloudScenarioJobFailure(ctx context.Context, jobID string, err error) {
	s.finishCloudScenarioJobFailureWithUsage(ctx, jobID, err, nil)
}

func (s *Service) finishCloudScenarioJobFailureWithUsage(ctx context.Context, jobID string, err error, usage *runtimev1.UsageStats) {
	if existing, ok := s.scenarioJobs.get(jobID); ok && isTerminalScenarioJobStatus(existing.GetStatus()) {
		return
	}
	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok {
		reason = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
	}
	jobStatus := runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED
	eventType := runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_FAILED
	switch {
	case s.isRuntimeRestartShutdown(ctx):
		reason = runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED
	case scenarioDeadlineElapsed(ctx) || errors.Is(err, context.DeadlineExceeded) || reason == runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
		jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT
		eventType = runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_TIMEOUT
		reason = runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	case reason != runtimev1.ReasonCode_AI_STREAM_BROKEN &&
		(errors.Is(ctx.Err(), context.Canceled) || errors.Is(err, context.Canceled) || status.Code(err) == codes.Canceled):
		jobStatus = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED
		eventType = runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_CANCELED
		reason = runtimev1.ReasonCode_ACTION_EXECUTED
	}
	dispatched := s.scenarioJobs.dispatchMayHaveOccurred(jobID) || immediateCloudDispatchPossible(ctx)
	_, _, _ = s.transitionScenarioJob(jobID, jobStatus, eventType, func(job *runtimev1.ScenarioJob) {
		if usage != nil {
			job.Usage = proto.Clone(usage).(*runtimev1.UsageStats)
		}
		job.ReasonCode = reason
		job.Interruption = nil
		if reason == runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED {
			job.ReasonDetail = interruptedCapturedAssemblyDetail(job)
			job.Diagnostic = defaultScenarioJobFailureDiagnostic(reason)
			interruption := runtimeRestartExecutionInterruption()
			if dispatched {
				interruption.ResubmitDisposition = runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN
				job.Diagnostic.Retryable = false
			}
			job.Interruption = interruption
		} else {
			job.ReasonDetail = sanitizeScenarioJobReasonDetail(err, reason)
			if jobStatus == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
				job.Diagnostic = nil
			} else {
				job.Diagnostic = scenarioJobDiagnostic(err, reason)
			}
		}
	})
}
