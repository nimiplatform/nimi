package ai

import (
	"context"
	"errors"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"github.com/nimiplatform/nimi/runtime/internal/usagemetrics"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const maxRuntimeRequestTimeout = 10 * time.Minute
const localImageExecutionResourceBudget = 20 * time.Minute

// The App budget starts at RPC entry, including admission and queueing.
// Zero preserves the existing operation default. A second deadline inside
// the chosen execution host can only shorten the original one.
func localAppCallDeadline(ctx context.Context, arrived time.Time, ms int32, spec *runtimev1.TextGenerateScenarioSpec) (context.Context, context.CancelFunc, error) {
	if ms == 0 {
		return ctx, func() {}, nil
	}
	budget := time.Duration(ms) * time.Millisecond
	if ms < 0 || budget > 5*time.Minute || (budget > defaultStreamTotalTimeout && len(spec.GetTools()) == 0) {
		return nil, nil, localAppTextInputInvalid()
	}
	call, cancel := context.WithDeadline(ctx, arrived.Add(budget))
	return call, cancel, nil
}

// A tool turn can reason silently before producing its first complete
// output. Only an explicit extended App request changes that wait. The
// activity watchdog is unchanged after the first accepted event.
func (s *Service) textFirstTimeout(ctx context.Context, total time.Duration) time.Duration {
	if textbehavior.IsSessionInference(ctx) || (total > 0 && total < s.streamFirstPacketTimeout) {
		return total
	}
	if total > defaultStreamTotalTimeout {
		if caller, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok && caller.Operation == accountservice.LocalAppOperationTextTurnStream {
			return total
		}
	}
	return s.streamFirstPacketTimeout
}

func (s *Service) attachQueueWaitUnary(ctx context.Context, result scheduler.AcquireResult) {
	waitMs := s.attachQueueWait(ctx, result)
	_ = grpc.SetTrailer(ctx, usagemetrics.QueueWaitTrailer(waitMs))
}

func (s *Service) attachQueueWait(ctx context.Context, result scheduler.AcquireResult) int64 {
	waitMs := maxInt64(result.Waited.Milliseconds(), 0)
	usagemetrics.SetQueueWaitMS(ctx, waitMs)
	return waitMs
}

func (s *Service) logQueueWait(operation string, appID string, result scheduler.AcquireResult) {
	if s.logger == nil {
		return
	}
	waitMs := result.Waited.Milliseconds()
	if waitMs <= 0 {
		return
	}
	if result.Starved {
		s.logger.Warn("scheduler starvation threshold reached", "operation", operation, "app_id", appID, "queue_wait_ms", waitMs)
		return
	}
	s.logger.Debug("scheduler queue wait", "operation", operation, "app_id", appID, "queue_wait_ms", waitMs)
}

func (a *localResolvedAssembly) endpointKey() string {
	return "local:" + strings.TrimSpace(a.LoadoutID)
}

func (a *cloudResolvedAssembly) endpointKey() string {
	return "cloud:" + strings.TrimSpace(a.Connector.ConnectorID)
}

func (s *Service) acquireScenarioEndpoint(ctx context.Context, appID, endpointKey string) (func(), scheduler.AcquireResult, error) {
	admission, _ := scheduler.ExecutionAdmissionFromContext(ctx)
	return s.scheduler.AcquireForEndpoint(ctx, appID, endpointKey, admission.Priority, admission.Preempt)
}

func (s *Service) acquireAsyncScenarioJobLease(ctx context.Context, appID, endpointKey, operation string) (func(), error) {
	admission, ok := scheduler.ExecutionAdmissionFromContext(ctx)
	if !ok {
		admission.Priority = scheduler.PriorityP1Interactive
	}
	release, result, err := s.scheduler.AcquireForEndpoint(ctx, appID, endpointKey, admission.Priority, admission.Preempt)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, grpcerr.WrapWithReasonCode(
				codes.DeadlineExceeded,
				runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
				err,
				grpcerr.ReasonOptions{
					ActionHint: "retry_with_a_longer_timeout",
					Message:    "runtime scheduler wait exceeded the scenario job deadline",
				},
			)
		}
		return nil, schedulerAcquireError(err)
	}
	s.attachQueueWait(ctx, result)
	s.logQueueWait(operation, appID, result)
	return release, nil
}

// schedulerAcquireError reports why a call was not admitted to execution. The
// scheduler stops waiting only when its caller does, so a deadline that
// elapsed in the queue stays a timeout and a cancel stays a cancel; neither is
// a provider failure.
func schedulerAcquireError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return grpcerr.WrapWithReasonCode(
			codes.DeadlineExceeded,
			runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			err,
			grpcerr.ReasonOptions{
				ActionHint: "retry_with_a_longer_timeout",
				Message:    "runtime scheduler wait exceeded the request deadline",
			},
		)
	}
	if errors.Is(err, context.Canceled) {
		return grpcerr.WrapWithReasonCode(codes.Canceled, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED, err, grpcerr.ReasonOptions{})
	}
	return grpcerr.WrapWithReasonCode(
		codes.ResourceExhausted,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		err,
		grpcerr.ReasonOptions{
			ActionHint: "retry_or_reduce_concurrent_requests",
			Message:    "runtime scheduler could not admit the request",
		},
	)
}

func reasonCodeFromStreamError(err error) runtimev1.ReasonCode {
	if err == nil {
		return runtimev1.ReasonCode_AI_STREAM_BROKEN
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		return reason
	}
	st, ok := status.FromError(err)
	if !ok {
		return runtimev1.ReasonCode_AI_STREAM_BROKEN
	}
	if value, exists := runtimev1.ReasonCode_value[st.Message()]; exists {
		return runtimev1.ReasonCode(value)
	}
	switch st.Code() {
	case codes.InvalidArgument:
		return runtimev1.ReasonCode_AI_INPUT_INVALID
	case codes.NotFound:
		return runtimev1.ReasonCode_AI_MODEL_NOT_FOUND
	case codes.DeadlineExceeded:
		return runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
	case codes.Unavailable:
		return runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
	default:
		return runtimev1.ReasonCode_AI_STREAM_BROKEN
	}
}

func actionHintFromStreamError(err error) string {
	if metadata, ok := grpcerr.ExtractReasonMetadata(err); ok {
		if actionHint := strings.TrimSpace(metadata["action_hint"]); actionHint != "" {
			return actionHint
		}
	}
	return "retry_or_reopen_stream"
}

func withTimeout(ctx context.Context, timeoutMS int32, defaultTimeout time.Duration) (context.Context, context.CancelFunc, error) {
	duration, err := timeoutDuration(timeoutMS, defaultTimeout)
	if err != nil {
		return nil, nil, err
	}
	if duration <= 0 {
		requestCtx, cancel := context.WithCancel(ctx)
		return requestCtx, cancel, nil
	}
	requestCtx, cancel := context.WithTimeout(ctx, duration)
	return requestCtx, cancel, nil
}

func timeoutDuration(timeoutMS int32, defaultTimeout time.Duration) (time.Duration, error) {
	if timeoutMS == 0 {
		return clampTimeoutDuration(defaultTimeout), nil
	}
	duration := time.Duration(timeoutMS) * time.Millisecond
	if duration <= 0 || duration > maxRuntimeRequestTimeout {
		return 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	return duration, nil
}

func clampTimeoutDuration(duration time.Duration) time.Duration {
	if duration <= 0 {
		return 0
	}
	if duration > maxRuntimeRequestTimeout {
		return maxRuntimeRequestTimeout
	}
	return duration
}
