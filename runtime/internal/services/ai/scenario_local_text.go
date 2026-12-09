package ai

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/riskcontrol"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"github.com/nimiplatform/nimi/runtime/internal/usagemetrics"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func executeLocalTextGenerateScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.ExecuteScenarioRequest,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.ExecuteScenarioResponse, error) {
	effective, err := s.captureLocalTextEffectiveInputs(ctx, req.GetHead(), req.GetSpec().GetTextGenerate(), false)
	if err != nil {
		return nil, err
	}
	defer effective.release()

	session, err := s.beginImmediateLocalExecution(
		ctx, req.GetHead(), runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, effective.resolvedAssembly,
	)
	if err != nil {
		return nil, err
	}
	var finalUsage *runtimev1.UsageStats
	defer func() { session.finish(finalUsage) }()

	localEndpointKey := "local:" + strings.TrimSpace(effective.modelResolved())
	admission, _ := scheduler.ExecutionAdmissionFromContext(session.ctx)
	release, acquireResult, err := s.scheduler.AcquireForEndpoint(session.ctx, localEndpointKey, admission.Priority, admission.Preempt)
	if err != nil {
		return nil, schedulerAcquireError(err)
	}
	defer release()
	s.attachQueueWaitUnary(session.ctx, acquireResult)
	if s.isRuntimeStopping() {
		return nil, runtimeJobStopping()
	}
	requestCtx, cancel, err := withTimeout(session.ctx, req.GetHead().GetTimeoutMs(), defaultGenerateTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()

	result, err := s.executeCapturedLocalText(requestCtx, effective, nil)
	usage := result.MeasuredUsage()
	finalUsage = usage
	if err == nil {
		err = s.checkTextResultRiskForScope(riskcontrol.ScopeLocal, result.Text, result.Items, effective.request.GetResponseFormat())
	}
	if err != nil {
		return nil, err
	}
	textOutput := canonicalTextGenerateOutput(result.Text, nil)
	if len(result.Items) > 0 {
		textOutput = canonicalTextGenerateOutputFromOrdered(result.Items)
	}
	return &runtimev1.ExecuteScenarioResponse{
		Output: &runtimev1.ScenarioOutput{
			Output: &runtimev1.ScenarioOutput_TextGenerate{
				TextGenerate: textOutput,
			},
		},
		FinishReason:           result.FinishReason,
		Usage:                  localTextResponseUsage(ctx, result, usage),
		RouteDecision:          runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
		ModelResolved:          effective.modelResolved(),
		TraceId:                session.traceID,
		IgnoredExtensions:      cloneIgnoredScenarioExtensions(ignored),
		EffectiveInputIdentity: effective.effectiveInputIdentity,
	}, nil
}

func streamLocalTextGenerateScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.StreamScenarioRequest,
	stream grpc.ServerStreamingServer[runtimev1.StreamScenarioEvent],
) (streamErr error) {
	effective, err := s.captureLocalTextEffectiveInputs(ctx, req.GetHead(), req.GetSpec().GetTextGenerate(), true)
	if err != nil {
		s.logScenarioStreamFailure("local-effective-inputs", req, err)
		return err
	}
	defer effective.release()

	session, err := s.beginImmediateLocalExecution(
		ctx, req.GetHead(), runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, effective.resolvedAssembly,
	)
	if err != nil {
		s.logScenarioStreamFailure("local-job-capture", req, err)
		return err
	}
	var observedUsage *runtimev1.UsageStats
	defer func() { session.finish(observedUsage) }()
	var deliveryFailureMu sync.Mutex
	var deliveryFailure error
	var deliveryTransportError error
	recordDeliveryFailure := func(err error) {
		if err == nil {
			return
		}
		deliveryFailureMu.Lock()
		defer deliveryFailureMu.Unlock()
		if deliveryFailure == nil {
			deliveryFailure = scenarioStreamDeliveryError(err)
			deliveryTransportError = err
		}
	}
	currentDeliveryFailure := func() error {
		deliveryFailureMu.Lock()
		defer deliveryFailureMu.Unlock()
		return deliveryFailure
	}
	currentDeliveryTransportError := func() error {
		deliveryFailureMu.Lock()
		defer deliveryFailureMu.Unlock()
		return deliveryTransportError
	}

	localEndpointKey := "local:" + strings.TrimSpace(effective.modelResolved())
	admission, _ := scheduler.ExecutionAdmissionFromContext(session.ctx)
	release, acquireResult, err := s.scheduler.AcquireForEndpoint(session.ctx, localEndpointKey, admission.Priority, admission.Preempt)
	if err != nil {
		return schedulerAcquireError(err)
	}
	defer release()
	waitMs := s.attachQueueWait(session.ctx, acquireResult)
	stream.SetTrailer(usagemetrics.QueueWaitTrailer(waitMs))
	if s.isRuntimeStopping() {
		return runtimeJobStopping()
	}
	totalTimeout, err := timeoutDuration(req.GetHead().GetTimeoutMs(), defaultStreamTotalTimeout)
	if err != nil {
		return err
	}
	requestBaseCtx, baseCancel := context.WithTimeout(session.ctx, totalTimeout)
	defer baseCancel()
	requestCtx, requestCancel := context.WithCancel(requestBaseCtx)
	defer requestCancel()
	// Backend-only cancellation must not change the caller/Job stop fact.
	backendCtx, backendCancel := context.WithCancel(requestCtx)
	defer backendCancel()
	var contentErr error
	risk := textRiskStream{s: s, scope: riskcontrol.ScopeLocal}
	firstPacketTimedOut := &atomic.Bool{}
	idleTimedOut := &atomic.Bool{}
	firstPacketSeen := &atomic.Bool{}
	// @nimi-authority: rule.nimi.runtime.ai-provider.r089
	// Loading is bounded by the absolute request cap. The provider's first-packet
	// budget starts when the captured local model is actually ready to infer.
	firstTimeout := s.streamFirstPacketTimeout
	if textbehavior.IsSessionInference(requestCtx) || (totalTimeout > 0 && totalTimeout < firstTimeout) {
		firstTimeout = totalTimeout
	}
	var firstPacketTimer *time.Timer
	var firstPacketTimerMu sync.Mutex
	startFirstPacketTimer := func() {
		if firstTimeout <= 0 {
			return
		}
		firstPacketTimerMu.Lock()
		defer firstPacketTimerMu.Unlock()
		if firstPacketTimer != nil || firstPacketSeen.Load() {
			return
		}
		firstPacketTimer = time.AfterFunc(firstTimeout, func() {
			if firstPacketSeen.Load() {
				return
			}
			firstPacketTimedOut.Store(true)
			requestCancel()
		})
	}
	stopFirstPacketTimer := func() {
		firstPacketTimerMu.Lock()
		defer firstPacketTimerMu.Unlock()
		if firstPacketTimer != nil {
			firstPacketTimer.Stop()
		}
	}
	idleTimeout := s.streamIdleTimeout
	if textbehavior.IsSessionInference(requestCtx) || (totalTimeout > 0 && totalTimeout < idleTimeout) {
		idleTimeout = totalTimeout
	}
	var idleTimer *time.Timer
	var idleTimerMu sync.Mutex
	resetIdleTimer := func() {
		if idleTimeout <= 0 || idleTimedOut.Load() {
			return
		}
		idleTimerMu.Lock()
		defer idleTimerMu.Unlock()
		if idleTimer == nil {
			idleTimer = time.AfterFunc(idleTimeout, func() {
				idleTimedOut.Store(true)
				requestCancel()
			})
			return
		}
		idleTimer.Reset(idleTimeout)
	}
	if idleTimeout > 0 {
		defer func() {
			idleTimerMu.Lock()
			defer idleTimerMu.Unlock()
			if idleTimer != nil {
				idleTimer.Stop()
			}
		}()
	}
	recordActivity := func() {
		if firstPacketSeen.CompareAndSwap(false, true) {
			stopFirstPacketTimer()
		}
		resetIdleTimer()
	}

	traceID := session.traceID
	var sequence atomic.Uint64
	send := func(event *runtimev1.StreamScenarioEvent) error {
		event.Sequence = sequence.Add(1)
		event.TraceId = traceID
		event.Timestamp = timestamppb.New(time.Now().UTC())
		if err := stream.Send(event); err != nil {
			recordDeliveryFailure(err)
			return err
		}
		return nil
	}
	if err := send(&runtimev1.StreamScenarioEvent{
		EventType: runtimev1.StreamEventType_STREAM_EVENT_STARTED,
		Payload: &runtimev1.StreamScenarioEvent_Started{
			Started: &runtimev1.ScenarioStreamStarted{
				ModelResolved:          effective.modelResolved(),
				RouteDecision:          runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
				EffectiveInputIdentity: effective.effectiveInputIdentity,
			},
		},
	}); err != nil {
		return err
	}
	defer stopFirstPacketTimer()

	var textBuffer strings.Builder
	textItemOpened := false
	flushText := func() error {
		if textBuffer.Len() == 0 {
			return nil
		}
		text := textBuffer.String()
		textBuffer.Reset()
		textItemOpened = true
		return send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
			Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: textOutputDelta(0, text, false)},
		})
	}
	onDelta := func(delta localexecution.TextDelta) error {
		if delta.Ordered != nil {
			if delta.Text != "" {
				return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
			}
			recordActivity()
			if textBuffer.Len() != 0 || textItemOpened {
				return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
			}
			if contentErr != nil {
				return contentErr
			}
			if err := risk.delta(*delta.Ordered); err != nil {
				contentErr = err
				backendCancel()
				return err
			}
			return send(&runtimev1.StreamScenarioEvent{
				EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
				Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(*delta.Ordered)},
			})
		}
		if delta.Text != "" {
			recordActivity()
		}
		if contentErr != nil {
			return contentErr
		}
		if err := risk.delta(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, Text: delta.Text}); err != nil {
			contentErr = err
			backendCancel()
			return err
		}
		if delta.Text != "" {
			textBuffer.WriteString(delta.Text)
			if textBuffer.Len() >= minStreamChunkBytes {
				if err := flushText(); err != nil {
					return err
				}
			}
		}
		// Raw engine reasoning remains private. No current local adapter declares
		// a provider-neutral summary or opaque continuity mapping.
		return nil
	}
	if s.localTextHost.load() == nil {
		err = localTextExecutionError(&localexecution.ExecutionError{
			Kind: localexecution.FailureLoad,
			Err:  context.Canceled,
		})
	} else {
		parentActivityObserver := textbehavior.ToolCallActivityObserverFromContext(requestCtx)
		streamCtx := textbehavior.WithToolCallActivityObserver(backendCtx, func(activity textbehavior.ToolCallActivity) error {
			recordActivity()
			if parentActivityObserver != nil {
				return parentActivityObserver(activity)
			}
			return nil
		})
		var result localexecution.TextResult
		result, err = s.localTextHost.load().StreamText(streamCtx, effective.plan, onDelta, func(progress localexecution.TextExecutionProgress) {
			if progress == localexecution.TextExecutionProgressReady || progress == localexecution.TextExecutionProgressReused {
				startFirstPacketTimer()
			}
		})
		if err == nil {
			observedUsage = result.MeasuredUsage()
		}
		if contentErr != nil && requestCtx.Err() == nil {
			err = contentErr
		} else if requestCtx.Err() != nil {
			kind := localexecution.FailureCanceled
			if requestCtx.Err() == context.DeadlineExceeded {
				kind = localexecution.FailureTimeout
			}
			err = &localexecution.ExecutionError{Kind: kind, Err: requestCtx.Err()}
		}
		if err == nil {
			err = s.checkTextResultRiskForScope(riskcontrol.ScopeLocal, result.Text, result.Items, effective.request.GetResponseFormat())
			if err == nil {
				err = risk.finish()
			}
			contentErr = err
		}
		if err == nil {
			if flushErr := flushText(); flushErr != nil {
				return flushErr
			}
			if len(result.Items) == 0 && !textItemOpened && result.Text != "" {
				if sendErr := send(&runtimev1.StreamScenarioEvent{
					EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
					Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: textOutputDelta(0, result.Text, true)},
				}); sendErr != nil {
					return sendErr
				}
				textItemOpened = true
			} else if len(result.Items) == 0 && textItemOpened {
				if sendErr := send(&runtimev1.StreamScenarioEvent{
					EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
					Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: textOutputDelta(0, "", true)},
				}); sendErr != nil {
					return sendErr
				}
			}
			if result.FinishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
				result.FinishReason = runtimev1.FinishReason_FINISH_REASON_STOP
			}
			return send(&runtimev1.StreamScenarioEvent{
				EventType: runtimev1.StreamEventType_STREAM_EVENT_COMPLETED,
				Payload: &runtimev1.StreamScenarioEvent_Completed{Completed: &runtimev1.ScenarioStreamCompleted{
					FinishReason: result.FinishReason,
					Usage:        localTextResponseUsage(ctx, result, observedUsage),
				}},
			})
		}
		if deliveryErr := currentDeliveryFailure(); deliveryErr != nil {
			err = deliveryErr
		} else if contentErr == nil || requestCtx.Err() != nil {
			err = localTextExecutionError(err)
		}
	}
	if requestCtx.Err() != nil && ctx.Err() != nil {
		return err
	}
	if firstPacketTimedOut.Load() || idleTimedOut.Load() || requestCtx.Err() == context.DeadlineExceeded {
		err = grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
	}
	if transportErr := currentDeliveryTransportError(); transportErr != nil {
		return transportErr
	}
	reason := reasonCodeFromStreamError(err)
	return send(&runtimev1.StreamScenarioEvent{
		EventType: runtimev1.StreamEventType_STREAM_EVENT_FAILED,
		Payload: &runtimev1.StreamScenarioEvent_Failed{Failed: &runtimev1.ScenarioStreamFailed{
			ReasonCode: reason,
			ActionHint: actionHintFromStreamError(err),
			Diagnostic: scenarioJobDiagnostic(err, reason),
		}},
	})
}

// The protected App response exposes aggregate counters. Runtime can still
// retain compute-only usage in the Scenario job.
// @nimi-authority: rule.nimi.runtime.ai-provider.local-app-text-behaviors
func localTextResponseUsage(ctx context.Context, result localexecution.TextResult, usage *runtimev1.UsageStats) *runtimev1.UsageStats {
	if _, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp && result.TokenUsage == nil {
		return nil
	}
	return usage
}
