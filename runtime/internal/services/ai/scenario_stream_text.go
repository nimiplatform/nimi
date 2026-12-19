package ai

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"github.com/nimiplatform/nimi/runtime/internal/usagemetrics"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func streamTextGenerateScenario(s *Service, req *runtimev1.StreamScenarioRequest, stream grpc.ServerStreamingServer[runtimev1.StreamScenarioEvent]) (streamErr error) {
	scenarioStartedAt := time.Now()
	spec := req.GetSpec().GetTextGenerate()
	if spec == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}

	if len(spec.GetInput()) == 0 && strings.TrimSpace(spec.GetSystemPrompt()) == "" {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	localCtx, localText, err := s.captureLocalTextRoutingIntent(stream.Context(), req.GetHead())
	if err != nil {
		s.logScenarioStreamFailure("text-route", req, err)
		return err
	}
	if localText {
		return streamLocalTextGenerateScenario(localCtx, s, req, stream)
	}
	if intent, ok := executionintent.FromContext(localCtx); ok && intent.IsExternal() {
		return streamExternalTextGenerateScenario(localCtx, s, req, intent, stream)
	}
	stream = &executionIntentScenarioStream{ServerStreamingServer: stream, ctx: localCtx}
	prepareStartedAt := time.Now()
	effective, err := s.captureCloudTextEffectiveInputs(localCtx, req.GetHead(), req, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM)
	if err != nil {
		s.logScenarioStreamFailure("cloud-effective-inputs", req, err)
		return err
	}
	defer effective.release()
	session, err := s.beginImmediateCloudExecution(
		localCtx, req.GetHead(), runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, effective.resolvedAssembly,
	)
	if err != nil {
		return err
	}
	var usage *runtimev1.UsageStats
	deliveryFailure := &scenarioStreamDeliveryFailure{}
	defer func() { session.finish(usage) }()
	requestedModelID := effective.modelResolved()
	modelResolved := effective.modelResolved()
	routeDecision := runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD
	s.observeLatency("runtime.ai.stream.prepare_request_ms", prepareStartedAt,
		"caller_app_id", req.GetHead().GetAppId(),
		"scenario_type", req.GetScenarioType().String(),
		"requested_model_id", requestedModelID,
	)

	schedulerStartedAt := time.Now()
	endpointKey := "cloud:default"
	if effective != nil && strings.TrimSpace(effective.modelResolved()) != "" {
		connector := strings.TrimSpace(effective.connector.ConnectorID)
		if connector != "" {
			endpointKey = "cloud:" + connector + ":" + strings.TrimSpace(effective.modelResolved())
		} else {
			endpointKey = "cloud:" + strings.TrimSpace(effective.modelResolved())
		}
	}
	admission, _ := scheduler.ExecutionAdmissionFromContext(session.ctx)
	timing := cloudTextTiming{start: scenarioStartedAt, phase: "queue"}
	defer func() { timing.report(s, session, "stream", streamErr) }()
	release, acquireResult, acquireErr := s.scheduler.AcquireForEndpoint(session.ctx, endpointKey, admission.Priority, admission.Preempt)
	s.observeLatency("runtime.ai.scheduler_acquire_ms", schedulerStartedAt,
		"caller_app_id", req.GetHead().GetAppId(),
		"scenario_type", req.GetScenarioType().String(),
		"requested_model_id", requestedModelID,
	)
	if acquireErr != nil {
		timing.queueWait = time.Since(schedulerStartedAt)
		return schedulerAcquireError(acquireErr)
	}
	timing.queueWait = acquireResult.Waited
	defer release()
	waitMs := s.attachQueueWait(session.ctx, acquireResult)
	stream.SetTrailer(usagemetrics.QueueWaitTrailer(waitMs))
	s.logQueueWait("stream_scenario_text_generate", req.GetHead().GetAppId(), acquireResult)
	timing.phase = "opening"
	totalTimeout, err := timeoutDuration(req.GetHead().GetTimeoutMs(), defaultStreamTotalTimeout)
	if err != nil {
		return err
	}
	if s.isRuntimeStopping() {
		return runtimeJobStopping()
	}
	effective.connector = session.connector
	requestBaseCtx, baseCancel := context.WithTimeout(session.ctx, totalTimeout)
	defer baseCancel()
	requestCtx, requestCancel := context.WithCancel(requestBaseCtx)
	defer requestCancel()
	backendCtx, backendCancel := context.WithCancel(requestCtx)
	defer backendCancel()
	var contentErr error
	risk := textRiskStream{s: s}
	firstPacketTimedOut := &atomic.Bool{}
	idleTimedOut := &atomic.Bool{}
	firstPacketSeen := &atomic.Bool{}
	firstTimeout := s.textFirstTimeout(requestCtx, totalTimeout)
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
			markImmediatePartialOutput(requestCtx)
			stopFirstPacketTimer()
		}
		resetIdleTimer()
	}

	routeStartedAt := time.Now()
	s.observeLatency("runtime.ai.route_resolve_ms", routeStartedAt,
		"caller_app_id", req.GetHead().GetAppId(),
		"scenario_type", req.GetScenarioType().String(),
		"requested_model_id", requestedModelID,
		"resolved_model_id", modelResolved,
		"route_decision", routeDecision.String(),
	)

	traceID := session.traceID
	var seq atomic.Uint64
	send := func(event *runtimev1.StreamScenarioEvent) error {
		event.Sequence = seq.Add(1)
		event.TraceId = traceID
		event.Timestamp = timestamppb.New(time.Now().UTC())
		if err := stream.Send(event); err != nil {
			timing.phase = "delivery"
			deliveryFailure.record(err)
			return err
		}
		return nil
	}
	failAndStop := func(cause error) error {
		if rpcctx.WasServerShutdown(requestCtx) {
			return rpcctx.ServerShutdownError()
		}
		if firstPacketTimedOut.Load() && !firstPacketSeen.Load() {
			timing.stoppedBy = "first_packet"
			cause = grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		} else if idleTimedOut.Load() {
			timing.stoppedBy = "idle"
			cause = grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		} else if requestBaseCtx.Err() == context.DeadlineExceeded {
			timing.stoppedBy = "deadline"
		}
		timing.terminalErr = cause
		if deliveryCause := deliveryFailure.durableCause(); deliveryCause != nil {
			cause = deliveryCause
		}
		projected := s.projectImmediateExecutionError(requestCtx, cause)
		if deliveryFailure.transportCause() != nil {
			return projected
		}
		if localCtx.Err() != nil {
			return projected
		}
		if s.logger != nil {
			logArgs := []any{
				"scenario_type", req.GetScenarioType().String(),
				"model_resolved", modelResolved,
				"trace_id", traceID,
				"error", projected,
			}
			if metadata, ok := grpcerr.ExtractReasonMetadata(projected); ok {
				if actionHint := strings.TrimSpace(metadata["action_hint"]); actionHint != "" {
					logArgs = append(logArgs, "action_hint", actionHint)
				}
			}
			s.logger.Warn("scenario stream failed", logArgs...)
		}
		if usage != nil {
			if err := send(&runtimev1.StreamScenarioEvent{EventType: runtimev1.StreamEventType_STREAM_EVENT_USAGE, Payload: &runtimev1.StreamScenarioEvent_Usage{Usage: usage}}); err != nil {
				return err
			}
		}
		reason := reasonCodeFromStreamError(projected)
		return send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_FAILED,
			Payload: &runtimev1.StreamScenarioEvent_Failed{
				Failed: &runtimev1.ScenarioStreamFailed{
					ReasonCode:   reason,
					ActionHint:   actionHintFromStreamError(projected),
					Interruption: executionInterruptionFromError(projected),
					Diagnostic:   scenarioJobDiagnostic(projected, reason),
				},
			},
		})
	}

	if err := send(&runtimev1.StreamScenarioEvent{
		EventType: runtimev1.StreamEventType_STREAM_EVENT_STARTED,
		Payload: &runtimev1.StreamScenarioEvent_Started{
			Started: &runtimev1.ScenarioStreamStarted{
				ModelResolved: modelResolved,
				RouteDecision: routeDecision,
			},
		},
	}); err != nil {
		return err
	}
	streamStartedAt := time.Now()
	s.observeCounter("runtime_ai_stream_started_total", 1,
		"caller_app_id", req.GetHead().GetAppId(),
		"scenario_type", req.GetScenarioType().String(),
		"requested_model_id", requestedModelID,
		"resolved_model_id", modelResolved,
		"route_decision", routeDecision.String(),
	)
	startFirstPacketTimer()
	defer stopFirstPacketTimer()

	var finishReason runtimev1.FinishReason
	streamSimulated := false
	firstProviderCallbackAt := time.Time{}
	firstDeltaSent := atomic.Bool{}
	recordFirstProviderCallback := func() {
		if firstProviderCallbackAt.IsZero() {
			firstProviderCallbackAt = time.Now()
			s.observeCounter("runtime_ai_stream_first_provider_callback_total", 1,
				"caller_app_id", req.GetHead().GetAppId(),
				"scenario_type", req.GetScenarioType().String(),
				"requested_model_id", requestedModelID,
				"resolved_model_id", modelResolved,
				"route_decision", routeDecision.String(),
				"stream_simulated", streamSimulated,
			)
			s.observeLatency("runtime.ai.stream.started_to_provider_first_callback_ms", streamStartedAt,
				"caller_app_id", req.GetHead().GetAppId(),
				"scenario_type", req.GetScenarioType().String(),
				"requested_model_id", requestedModelID,
				"resolved_model_id", modelResolved,
				"route_decision", routeDecision.String(),
				"stream_simulated", streamSimulated,
			)
		}
	}
	recordFirstDeltaSent := func() {
		if firstDeltaSent.CompareAndSwap(false, true) {
			s.observeCounter("runtime_ai_stream_first_delta_sent_total", 1,
				"caller_app_id", req.GetHead().GetAppId(),
				"scenario_type", req.GetScenarioType().String(),
				"requested_model_id", requestedModelID,
				"resolved_model_id", modelResolved,
				"route_decision", routeDecision.String(),
				"stream_simulated", streamSimulated,
			)
			if !firstProviderCallbackAt.IsZero() {
				s.observeLatency("runtime.ai.stream.provider_first_callback_to_first_delta_send_ms", firstProviderCallbackAt,
					"caller_app_id", req.GetHead().GetAppId(),
					"scenario_type", req.GetScenarioType().String(),
					"requested_model_id", requestedModelID,
					"resolved_model_id", modelResolved,
					"route_decision", routeDecision.String(),
					"stream_simulated", streamSimulated,
				)
				s.observeLatency("runtime.ai.stream.chunk_buffer_wait_ms", firstProviderCallbackAt,
					"caller_app_id", req.GetHead().GetAppId(),
					"scenario_type", req.GetScenarioType().String(),
					"requested_model_id", requestedModelID,
					"resolved_model_id", modelResolved,
					"route_decision", routeDecision.String(),
					"stream_simulated", streamSimulated,
				)
			}
		}
	}

	var chunkBuf strings.Builder
	var chunkIndex uint32
	var textItemOpen bool
	var openTextItemIndex uint32
	flushDelta := func(completeOpen bool) error {
		if chunkBuf.Len() == 0 {
			if completeOpen && textItemOpen {
				textItemOpen = false
				if err := send(&runtimev1.StreamScenarioEvent{
					EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
					Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, ItemIndex: openTextItemIndex, ItemCompleted: true})},
				}); err != nil {
					return err
				}
			}
			return nil
		}
		part := chunkBuf.String()
		chunkBuf.Reset()
		itemCompleted := completeOpen && textItemOpen && chunkIndex == openTextItemIndex
		if itemCompleted {
			textItemOpen = false
		}
		if err := send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
			Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, ItemIndex: chunkIndex, Text: part, ItemCompleted: itemCompleted})},
		}); err != nil {
			return err
		}
		recordFirstDeltaSent()
		if completeOpen && textItemOpen {
			textItemOpen = false
			if err := send(&runtimev1.StreamScenarioEvent{
				EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
				Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, ItemIndex: openTextItemIndex, ItemCompleted: true})},
			}); err != nil {
				return err
			}
		}
		return nil
	}
	backendCtx = nimillm.WithStreamSimulationFlag(backendCtx, &streamSimulated)
	parentActivityObserver := textbehavior.ToolCallActivityObserverFromContext(requestCtx)
	backendCtx = textbehavior.WithToolCallActivityObserver(backendCtx, func(activity textbehavior.ToolCallActivity) error {
		recordFirstProviderCallback()
		recordActivity()
		if parentActivityObserver != nil {
			return parentActivityObserver(activity)
		}
		return nil
	})
	result, streamErr := s.streamCapturedCloudText(timing.dispatch(backendCtx), effective, func(delta textbehavior.OrderedDelta) error {
		recordFirstProviderCallback()
		recordActivity()
		if contentErr != nil {
			return contentErr
		}
		if err := risk.delta(delta); err != nil {
			contentErr = err
			backendCancel()
			return err
		}
		if delta.Kind == textbehavior.OrderedItemText && !delta.ItemCompleted {
			if chunkBuf.Len() > 0 && chunkIndex != delta.ItemIndex {
				if err := flushDelta(false); err != nil {
					return err
				}
			}
			textItemOpen = true
			openTextItemIndex = delta.ItemIndex
			chunkIndex = delta.ItemIndex
			chunkBuf.WriteString(delta.Text)
			if chunkBuf.Len() >= minStreamChunkBytes {
				return flushDelta(false)
			}
			return nil
		}
		if err := flushDelta(false); err != nil {
			return err
		}
		if delta.Kind == textbehavior.OrderedItemText && delta.ItemCompleted {
			textItemOpen = false
		}
		if err := send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
			Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(delta)},
		}); err != nil {
			return err
		}
		recordFirstDeltaSent()
		return nil
	})
	usage = result.Usage
	if contentErr != nil && requestCtx.Err() == nil {
		timing.phase = "output"
		streamErr = contentErr
	} else if requestCtx.Err() != nil {
		if requestCtx.Err() == context.DeadlineExceeded {
			streamErr = grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		} else {
			streamErr = grpcerr.WithReasonCode(codes.Canceled, runtimev1.ReasonCode_ACTION_EXECUTED)
		}
	}
	if streamErr != nil {
		return failAndStop(streamErr)
	}
	if err := s.checkTextResultRisk(result.Text, result.Items, effective.request.GetResponseFormat()); err != nil {
		return failAndStop(err)
	}
	timing.phase = "output"
	if err := risk.finish(); err != nil {
		return failAndStop(err)
	}
	usage, finishReason = result.Usage, result.FinishReason
	if err := flushDelta(true); err != nil {
		return err
	}
	if streamSimulated {
		s.recordStreamSimulation(
			req.GetHead().GetAppId(),
			req.GetHead().GetSubjectUserId(),
			requestedModelID,
			modelResolved,
		)
	}
	s.observeLatency("runtime.ai.stream.total_ms", scenarioStartedAt,
		"caller_app_id", req.GetHead().GetAppId(),
		"scenario_type", req.GetScenarioType().String(),
		"requested_model_id", requestedModelID,
		"resolved_model_id", modelResolved,
		"route_decision", routeDecision.String(),
		"stream_simulated", streamSimulated,
		"finish_reason", finishReason.String(),
	)
	return send(&runtimev1.StreamScenarioEvent{
		EventType: runtimev1.StreamEventType_STREAM_EVENT_COMPLETED,
		Payload: &runtimev1.StreamScenarioEvent_Completed{
			Completed: &runtimev1.ScenarioStreamCompleted{
				FinishReason:    finishReason,
				Usage:           usage,
				StreamSimulated: streamSimulated,
			},
		},
	})
}
