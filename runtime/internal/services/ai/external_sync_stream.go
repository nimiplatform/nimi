package ai

import (
	"context"
	"errors"
	"math"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"github.com/nimiplatform/nimi/runtime/internal/usagemetrics"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const maxExternalInlineImageBytes = 20 << 20

type externalSyncResolution struct {
	accountID string
	resolved  *externalexecservice.ResolvedExecution
	executor  externalexec.TextEmbedExecutor
	capture   *externalexec.ExternalExecutionCapture
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func (s *Service) resolveExternalTextExecution(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.TextGenerateScenarioSpec,
	intent executionintent.Intent,
) (*externalSyncResolution, error) {
	if s == nil || head == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s.externalExecSvc == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if !intent.IsExternal() || intent.CapabilityContract != aicapabilities.TextGenerate {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	caller, err := scenarioAppAIConfigCaller(ctx, head)
	if err != nil {
		return nil, err
	}
	resolved, err := s.externalExecSvc.ResolveForCapabilityExecution(
		ctx,
		caller.accountNamespace,
		intent.ExternalExecutorRef,
		intent.ExternalTargetRef,
		aicapabilities.TextGenerate,
	)
	if err != nil {
		return nil, sanitizeExternalExecError(err, externalexec.ResolvedEndpoint{})
	}
	exec, ok := registry.TextEmbed(resolved.Endpoint.AdapterKind)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	supportedFeatures := resolvedSupportedFeatures(resolved)
	if err := validateExternalRequiredFeatures(intent.RequiredFeatures, supportedFeatures); err != nil {
		return nil, err
	}
	if spec.GetReasoning() != nil || spec.GetIncludeRawChunks() || len(spec.GetTools()) > 0 || spec.GetToolChoice() != runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_UNSPECIFIED || strings.TrimSpace(spec.GetToolChoiceName()) != "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if err := validateTextBehaviorTurnTranscriptShape(spec); err != nil {
		return nil, err
	}
	if err := s.checkTextInputRiskForScope(externalTextRiskScope(resolved.Endpoint.Locality), spec); err != nil {
		return nil, err
	}
	messages, err := s.buildExternalTextMessages(ctx, head, spec.GetInput(), supportedFeatures)
	if err != nil {
		return nil, err
	}
	textCapture, err := buildExternalTextCapture(resolved, spec, intent.Defaults, messages)
	if err != nil {
		return nil, err
	}
	capture := &externalexec.ExternalExecutionCapture{
		ExecutorID:         resolved.Executor.ExecutorID,
		ExecutorGeneration: resolved.Endpoint.Generation,
		ResolvedOrigin:     resolved.Endpoint.BaseURL,
		AdapterKind:        resolved.Endpoint.AdapterKind,
		Locality:           resolved.Endpoint.Locality,
		AuthKind:           resolved.Endpoint.AuthKind,
		TargetID:           intent.ExternalTargetRef,
		CapabilityContract: aicapabilities.TextGenerate,
		DriverDialect:      resolved.Endpoint.AdapterKind.DriverDialect(),
		TargetContentSHA:   resolvedTargetContentSHA(resolved),
		CapturedAt:         time.Now().UTC(),
		Text:               textCapture,
	}
	return &externalSyncResolution{
		accountID: caller.accountNamespace,
		resolved:  resolved,
		executor:  exec,
		capture:   capture,
	}, nil
}

func (s *Service) buildExternalTextMessages(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	input []*runtimev1.ChatMessage,
	supportedFeatures map[string]struct{},
) ([]externalexec.TextMessage, error) {
	messages := make([]externalexec.TextMessage, 0, len(input))
	for _, msg := range input {
		if msg == nil {
			continue
		}
		role := strings.TrimSpace(msg.GetRole())
		if role == "" {
			role = "user"
		}
		converted := externalexec.TextMessage{
			Role:    role,
			Content: msg.GetContent(),
			Name:    strings.TrimSpace(msg.GetName()),
		}
		if len(msg.GetTurnItems()) > 0 {
			if msg.GetContent() != "" || len(msg.GetParts()) != 0 {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			if role != "assistant" {
				if role == "tool" {
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				}
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			var turnBuf strings.Builder
			for _, item := range msg.GetTurnItems() {
				if item == nil {
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
				output := item.GetOutput()
				if output == nil {
					if item.GetToolResult() != nil {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
					}
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
				switch v := output.GetItem().(type) {
				case *runtimev1.TextOutputItem_Text:
					if v.Text == nil || v.Text.GetText() == "" {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
					}
					turnBuf.WriteString(v.Text.GetText())
				case *runtimev1.TextOutputItem_ReasoningSummary,
					*runtimev1.TextOutputItem_ToolCall,
					*runtimev1.TextOutputItem_ReasoningContinuity:
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				default:
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
			}
			converted.Content = turnBuf.String()
			messages = append(messages, converted)
			continue
		}
		if len(msg.GetParts()) > 0 {
			var textBuf strings.Builder
			if converted.Content != "" {
				textBuf.WriteString(converted.Content)
			}
			for _, part := range msg.GetParts() {
				if part == nil {
					continue
				}
				switch content := part.GetContent().(type) {
				case *runtimev1.ChatContentPart_Text:
					textBuf.WriteString(content.Text)
				case *runtimev1.ChatContentPart_ImageUrl,
					*runtimev1.ChatContentPart_VideoUrl,
					*runtimev1.ChatContentPart_AudioUrl:
					// V02: Consumer Apps must never inject external URLs into External Executors.
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				case *runtimev1.ChatContentPart_ArtifactRef:
					if content.ArtifactRef.GetMimeType() == "application/pdf" {
						return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
					}
					if _, ok := supportedFeatures["input.image"]; !ok {
						return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
					}
					artifactID := strings.TrimSpace(content.ArtifactRef.GetArtifactId())
					payload, _, err := s.resolveOwnedMediaArtifactBytes(ctx, head, artifactID, "image/", maxExternalInlineImageBytes)
					if err != nil {
						return nil, err
					}
					converted.Images = append(converted.Images, payload)
				default:
					return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
				}
			}
			converted.Content = textBuf.String()
		}
		messages = append(messages, converted)
	}
	return messages, nil
}

func buildExternalTextCapture(
	resolved *externalexecservice.ResolvedExecution,
	spec *runtimev1.TextGenerateScenarioSpec,
	defaults *structpb.Struct,
	messages []externalexec.TextMessage,
) (*externalexec.TextCapture, error) {
	modelName := ""
	modelDigest := ""
	if resolved != nil && resolved.Discovered != nil {
		modelName = strings.TrimSpace(resolved.Discovered.TargetID)
		if resolved.Discovered.OllamaModel != nil {
			if name := strings.TrimSpace(resolved.Discovered.OllamaModel.ModelName); name != "" {
				modelName = name
			}
			modelDigest = strings.TrimSpace(resolved.Discovered.OllamaModel.Digest)
		}
	}
	if modelName == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}

	capture := &externalexec.TextCapture{
		ModelName:    modelName,
		ModelDigest:  modelDigest,
		SystemPrompt: spec.GetSystemPrompt(),
		Messages:     messages,
	}

	// Apply AIConfig capability defaults first, then explicit request overrides.
	if defaults != nil {
		fields := defaults.GetFields()
		if v, ok := defaultFloat64(fields, "temperature"); ok {
			capture.Temperature = &v
		}
		if v, ok := defaultFloat64(fields, "top_p"); ok {
			capture.TopP = &v
		}
		if v, ok := defaultInt32(fields, "top_k"); ok {
			capture.TopK = &v
		}
		if v, ok := defaultInt32(fields, "max_tokens"); ok {
			capture.MaxTokens = &v
		}
		if v, ok := defaultFloat64(fields, "presence_penalty"); ok {
			capture.PresencePenalty = &v
		}
		if v, ok := defaultFloat64(fields, "frequency_penalty"); ok {
			capture.FrequencyPenalty = &v
		}
		if v, ok := defaultInt64(fields, "seed"); ok {
			capture.Seed = &v
		}
		if stop := defaultStringSlice(fields, "stop"); len(stop) > 0 {
			capture.Stop = stop
		}
	}

	if spec.Temperature != nil {
		v := float64(spec.GetTemperature())
		capture.Temperature = &v
	}
	if spec.TopP != nil {
		v := float64(spec.GetTopP())
		capture.TopP = &v
	}
	if spec.TopK != nil {
		v := spec.GetTopK()
		capture.TopK = &v
	}
	if spec.MaxTokens != nil {
		v := spec.GetMaxTokens()
		capture.MaxTokens = &v
	}
	if spec.PresencePenalty != nil {
		v := float64(spec.GetPresencePenalty())
		capture.PresencePenalty = &v
	}
	if spec.FrequencyPenalty != nil {
		v := float64(spec.GetFrequencyPenalty())
		capture.FrequencyPenalty = &v
	}
	if spec.Seed != nil {
		v := spec.GetSeed()
		capture.Seed = &v
	}
	if len(spec.GetStop()) > 0 {
		capture.Stop = append([]string(nil), spec.GetStop()...)
	}

	// Structured output is unavailable in this public External dialect.
	if rf := spec.GetResponseFormat(); rf != nil && rf.GetKind() != runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_TEXT && rf.GetKind() != runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_UNSPECIFIED {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}

	return capture, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func executeExternalTextGenerateScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.ExecuteScenarioRequest,
	intent executionintent.Intent,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.ExecuteScenarioResponse, error) {
	resolvedExec, err := s.resolveExternalTextExecution(ctx, req.GetHead(), req.GetSpec().GetTextGenerate(), intent)
	if err != nil {
		return nil, err
	}

	release, acquireResult, acquireErr := s.scheduler.Acquire(ctx, req.GetHead().GetAppId())
	if acquireErr != nil {
		return nil, schedulerAcquireError(acquireErr)
	}
	defer release()
	s.attachQueueWaitUnary(ctx, acquireResult)
	s.logQueueWait("execute_scenario_external_text_generate", req.GetHead().GetAppId(), acquireResult)

	requestCtx, cancel, err := withTimeout(ctx, req.GetHead().GetTimeoutMs(), defaultGenerateTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()

	// V02: verify executor is still active immediately before outbound dispatch.
	if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
		return nil, sanitizeExternalExecError(err, resolvedExec.resolved.Endpoint)
	}

	markImmediateCloudExecution(requestCtx)
	markImmediateCloudDispatchPossible(requestCtx)

	outcome, err := resolvedExec.executor.ExecuteTextSync(s.externalIOContext(requestCtx, resolvedExec.accountID, resolvedExec.capture.ExecutorID, ""), resolvedExec.resolved.Endpoint, resolvedExec.capture.Text)
	if err != nil {
		return nil, sanitizeExternalExecError(err, resolvedExec.resolved.Endpoint)
	}

	// V02: disabling executor while in flight blocks result publication.
	if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
		return nil, sanitizeExternalExecError(err, resolvedExec.resolved.Endpoint)
	}

	items := orderedItemsFromExternalTextOutcome(outcome)
	if err := s.checkTextResultRiskForScope(externalTextRiskScope(resolvedExec.capture.Locality), outcome.Text, items, req.GetSpec().GetTextGenerate().GetResponseFormat()); err != nil {
		return nil, err
	}

	finishReason := outcome.FinishReason
	if finishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		finishReason = runtimev1.FinishReason_FINISH_REASON_STOP
	}
	modelResolved := strings.TrimSpace(outcome.ModelResolved)
	if modelResolved == "" {
		modelResolved = resolvedExec.capture.Text.ModelName
	}

	return &runtimev1.ExecuteScenarioResponse{
		Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{
			TextGenerate: canonicalTextGenerateOutputFromOrdered(items),
		}},
		FinishReason:      finishReason,
		Usage:             outcome.Usage,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ModelResolved:     modelResolved,
		TraceId:           ulid.Make().String(),
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func streamExternalTextGenerateScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.StreamScenarioRequest,
	intent executionintent.Intent,
	stream grpc.ServerStreamingServer[runtimev1.StreamScenarioEvent],
) error {
	resolvedExec, err := s.resolveExternalTextExecution(ctx, req.GetHead(), req.GetSpec().GetTextGenerate(), intent)
	if err != nil {
		s.logScenarioStreamFailure("external-text-resolve", req, err)
		return err
	}

	endpointKey := "external:" + resolvedExec.capture.ExecutorID + ":" + resolvedExec.capture.TargetID
	admission, _ := scheduler.ExecutionAdmissionFromContext(ctx)
	release, acquireResult, acquireErr := s.scheduler.AcquireForEndpoint(ctx, endpointKey, admission.Priority, admission.Preempt)
	if acquireErr != nil {
		return schedulerAcquireError(acquireErr)
	}
	defer release()
	waitMs := s.attachQueueWait(ctx, acquireResult)
	stream.SetTrailer(usagemetrics.QueueWaitTrailer(waitMs))
	s.logQueueWait("stream_scenario_external_text_generate", req.GetHead().GetAppId(), acquireResult)

	totalTimeout, err := timeoutDuration(req.GetHead().GetTimeoutMs(), defaultStreamTotalTimeout)
	if err != nil {
		return err
	}

	// V02: check active status before opening outbound stream.
	if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
		return sanitizeExternalExecError(err, resolvedExec.resolved.Endpoint)
	}

	requestBaseCtx, baseCancel := context.WithTimeout(ctx, totalTimeout)
	defer baseCancel()
	requestCtx, requestCancel := context.WithCancel(requestBaseCtx)
	defer requestCancel()
	backendCtx, backendCancel := context.WithCancel(requestCtx)
	defer backendCancel()

	firstPacketTimedOut := &atomic.Bool{}
	idleTimedOut := &atomic.Bool{}
	firstPacketSeen := &atomic.Bool{}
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
			markImmediatePartialOutput(requestCtx)
			stopFirstPacketTimer()
		}
		resetIdleTimer()
	}

	traceID := ulid.Make().String()
	modelResolved := resolvedExec.capture.Text.ModelName
	deliveryFailure := &scenarioStreamDeliveryFailure{}
	var seq atomic.Uint64
	send := func(event *runtimev1.StreamScenarioEvent) error {
		event.Sequence = seq.Add(1)
		event.TraceId = traceID
		event.Timestamp = timestamppb.New(time.Now().UTC())
		if err := stream.Send(event); err != nil {
			deliveryFailure.record(err)
			return err
		}
		return nil
	}

	var usage *runtimev1.UsageStats
	failAndStop := func(cause error) error {
		if rpcctx.WasServerShutdown(requestCtx) {
			return rpcctx.ServerShutdownError()
		}
		if firstPacketTimedOut.Load() && !firstPacketSeen.Load() {
			cause = grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		} else if idleTimedOut.Load() {
			cause = grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		}
		if deliveryCause := deliveryFailure.durableCause(); deliveryCause != nil {
			cause = deliveryCause
		}
		sanitized := sanitizeExternalExecError(cause, resolvedExec.resolved.Endpoint)
		projected := s.projectImmediateExecutionError(requestCtx, sanitized)
		if deliveryFailure.transportCause() != nil || ctx.Err() != nil {
			return projected
		}
		if usage != nil {
			if err := send(&runtimev1.StreamScenarioEvent{
				EventType: runtimev1.StreamEventType_STREAM_EVENT_USAGE,
				Payload:   &runtimev1.StreamScenarioEvent_Usage{Usage: usage},
			}); err != nil {
				return err
			}
		}
		return send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_FAILED,
			Payload: &runtimev1.StreamScenarioEvent_Failed{
				Failed: &runtimev1.ScenarioStreamFailed{
					ReasonCode:   reasonCodeFromStreamError(projected),
					ActionHint:   actionHintFromStreamError(projected),
					Interruption: executionInterruptionFromError(projected),
				},
			},
		})
	}

	if err := send(&runtimev1.StreamScenarioEvent{
		EventType: runtimev1.StreamEventType_STREAM_EVENT_STARTED,
		Payload: &runtimev1.StreamScenarioEvent_Started{
			Started: &runtimev1.ScenarioStreamStarted{
				ModelResolved: modelResolved,
				RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
			},
		},
	}); err != nil {
		return err
	}

	startFirstPacketTimer()
	defer stopFirstPacketTimer()

	markImmediateCloudExecution(requestCtx)
	markImmediateCloudDispatchPossible(requestCtx)

	risk := textRiskStream{s: s, scope: externalTextRiskScope(resolvedExec.capture.Locality)}
	var (
		hasTextItem   bool
		streamEmitErr error
	)

	emit := func(delta externalexec.TextDelta) error {
		if streamEmitErr != nil {
			return streamEmitErr
		}
		// V02: block further streamed output immediately if executor was disabled or deleted.
		if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
			streamEmitErr = err
			backendCancel()
			return err
		}
		if delta.PrivateActivity {
			recordActivity()
		}
		if delta.Text != "" {
			recordActivity()
			hasTextItem = true
			ordered := textbehavior.OrderedDelta{
				ItemIndex: 0,
				Kind:      textbehavior.OrderedItemText,
				Text:      delta.Text,
			}
			if err := risk.delta(ordered); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
			if err := send(&runtimev1.StreamScenarioEvent{
				EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
				Payload: &runtimev1.StreamScenarioEvent_Delta{
					Delta: orderedTextOutputDelta(ordered),
				},
			}); err != nil {
				streamEmitErr = err
				backendCancel()
				return err
			}
		}
		return nil
	}

	outcome, execErr := resolvedExec.executor.ExecuteTextStream(s.externalIOContext(backendCtx, resolvedExec.accountID, resolvedExec.capture.ExecutorID, ""), resolvedExec.resolved.Endpoint, resolvedExec.capture.Text, emit)
	if outcome.Usage != nil {
		usage = outcome.Usage
	}
	if streamEmitErr != nil {
		return failAndStop(streamEmitErr)
	}
	if execErr != nil {
		return failAndStop(execErr)
	}

	// V02: re-check executor access right before committing completion.
	if _, err := s.externalExecSvc.CheckExecutionAccess(resolvedExec.accountID, resolvedExec.capture.ExecutorID, 0); err != nil {
		return failAndStop(err)
	}

	// Close open ordered items cleanly.
	if hasTextItem {
		closeText := textbehavior.OrderedDelta{
			ItemIndex:     0,
			ItemCompleted: true,
			Kind:          textbehavior.OrderedItemText,
		}
		if err := risk.delta(closeText); err != nil {
			return failAndStop(err)
		}
		if err := send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
			Payload: &runtimev1.StreamScenarioEvent_Delta{
				Delta: orderedTextOutputDelta(closeText),
			},
		}); err != nil {
			return failAndStop(err)
		}
	}
	if err := risk.finish(); err != nil {
		return failAndStop(err)
	}

	if usage != nil {
		if err := send(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_USAGE,
			Payload:   &runtimev1.StreamScenarioEvent_Usage{Usage: usage},
		}); err != nil {
			return err
		}
	}
	finishReason := outcome.FinishReason
	if finishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		finishReason = runtimev1.FinishReason_FINISH_REASON_STOP
	}
	return send(&runtimev1.StreamScenarioEvent{
		EventType: runtimev1.StreamEventType_STREAM_EVENT_COMPLETED,
		Payload: &runtimev1.StreamScenarioEvent_Completed{
			Completed: &runtimev1.ScenarioStreamCompleted{
				FinishReason: finishReason,
			},
		},
	})
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
func executeExternalTextEmbedScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.ExecuteScenarioRequest,
	intent executionintent.Intent,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.ExecuteScenarioResponse, error) {
	if s == nil || req == nil || req.GetHead() == nil || req.GetSpec().GetTextEmbed() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s.externalExecSvc == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	registry := s.ExternalExecutorRegistry()
	if registry == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if !intent.IsExternal() || intent.CapabilityContract != aicapabilities.TextEmbed {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	spec := req.GetSpec().GetTextEmbed()
	if spec.Dimensions != nil || spec.GetPurpose() != runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	caller, err := scenarioAppAIConfigCaller(ctx, req.GetHead())
	if err != nil {
		return nil, err
	}
	resolved, err := s.externalExecSvc.ResolveForCapabilityExecution(
		ctx,
		caller.accountNamespace,
		intent.ExternalExecutorRef,
		intent.ExternalTargetRef,
		aicapabilities.TextEmbed,
	)
	if err != nil {
		return nil, sanitizeExternalExecError(err, externalexec.ResolvedEndpoint{})
	}
	exec, ok := registry.TextEmbed(resolved.Endpoint.AdapterKind)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if err := validateExternalRequiredFeatures(intent.RequiredFeatures, resolvedSupportedFeatures(resolved)); err != nil {
		return nil, err
	}

	modelName := ""
	modelDigest := ""
	expectedDimensions := 0
	if resolved.Discovered != nil {
		modelName = strings.TrimSpace(resolved.Discovered.TargetID)
		if resolved.Discovered.OllamaModel != nil {
			if name := strings.TrimSpace(resolved.Discovered.OllamaModel.ModelName); name != "" {
				modelName = name
			}
			modelDigest = strings.TrimSpace(resolved.Discovered.OllamaModel.Digest)
			if resolved.Discovered.OllamaModel.EmbeddingDimensions != nil && *resolved.Discovered.OllamaModel.EmbeddingDimensions > 0 {
				expectedDimensions = int(*resolved.Discovered.OllamaModel.EmbeddingDimensions)
			}
		}
	}
	if modelName == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}

	embedCapture := &externalexec.EmbedCapture{
		ModelName:          modelName,
		ModelDigest:        modelDigest,
		Inputs:             append([]string(nil), spec.GetInputs()...),
		Truncate:           false, // V06: never silently truncate embedding inputs
		ExpectedDimensions: expectedDimensions,
	}
	capture := &externalexec.ExternalExecutionCapture{
		ExecutorID:         resolved.Executor.ExecutorID,
		ExecutorGeneration: resolved.Endpoint.Generation,
		ResolvedOrigin:     resolved.Endpoint.BaseURL,
		AdapterKind:        resolved.Endpoint.AdapterKind,
		Locality:           resolved.Endpoint.Locality,
		AuthKind:           resolved.Endpoint.AuthKind,
		TargetID:           intent.ExternalTargetRef,
		CapabilityContract: aicapabilities.TextEmbed,
		DriverDialect:      resolved.Endpoint.AdapterKind.DriverDialect(),
		TargetContentSHA:   resolvedTargetContentSHA(resolved),
		CapturedAt:         time.Now().UTC(),
		Embed:              embedCapture,
	}

	release, acquireResult, acquireErr := s.scheduler.Acquire(ctx, req.GetHead().GetAppId())
	if acquireErr != nil {
		return nil, schedulerAcquireError(acquireErr)
	}
	defer release()
	s.attachQueueWaitUnary(ctx, acquireResult)
	s.logQueueWait("execute_scenario_external_text_embed", req.GetHead().GetAppId(), acquireResult)

	requestCtx, cancel, err := withTimeout(ctx, req.GetHead().GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()

	// V02: verify executor is still active immediately before outbound dispatch.
	if _, err := s.externalExecSvc.CheckExecutionAccess(caller.accountNamespace, capture.ExecutorID, 0); err != nil {
		return nil, sanitizeExternalExecError(err, resolved.Endpoint)
	}

	markImmediateCloudExecution(requestCtx)
	markImmediateCloudDispatchPossible(requestCtx)

	outcome, err := exec.ExecuteEmbed(s.externalIOContext(requestCtx, caller.accountNamespace, capture.ExecutorID, ""), resolved.Endpoint, embedCapture)
	if err != nil {
		return nil, sanitizeExternalExecError(err, resolved.Endpoint)
	}

	// V02: disabling executor while in flight blocks result publication.
	if _, err := s.externalExecSvc.CheckExecutionAccess(caller.accountNamespace, capture.ExecutorID, 0); err != nil {
		return nil, sanitizeExternalExecError(err, resolved.Endpoint)
	}

	if modelDigest != "" && outcome.ModelDigest != modelDigest {
		return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_OUTPUT_INVALID, grpcerr.ReasonOptions{Message: "embedding model changed during execution"})
	}
	vectors := make([]*runtimev1.EmbeddingVector, 0, len(outcome.Vectors))
	for _, row := range outcome.Vectors {
		values := append([]float64(nil), row...)
		vectors = append(vectors, &runtimev1.EmbeddingVector{Values: values})
	}
	validateDim := expectedDimensions
	if validateDim <= 0 && len(vectors) > 0 {
		validateDim = len(vectors[0].GetValues())
	}
	if err := validateEmbeddingOutput(vectors, len(spec.GetInputs()), validateDim); err != nil {
		return nil, err
	}
	spaceID, err := externalEmbeddingSpaceID(capture, outcome.ModelDigest, vectors)
	if err != nil {
		return nil, err
	}
	modelResolved := strings.TrimSpace(outcome.ModelResolved)
	if modelResolved == "" {
		modelResolved = embedCapture.ModelName
	}

	return &runtimev1.ExecuteScenarioResponse{
		Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedOutput{
				Vectors: vectors,
				SpaceId: spaceID,
			},
		}},
		FinishReason:      runtimev1.FinishReason_FINISH_REASON_STOP,
		Usage:             outcome.Usage,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ModelResolved:     modelResolved,
		TraceId:           ulid.Make().String(),
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}, nil
}

func orderedItemsFromExternalTextOutcome(outcome externalexec.TextOutcome) []textbehavior.OrderedItem {
	items := make([]textbehavior.OrderedItem, 0, 2)
	if outcome.Text != "" {
		items = append(items, textbehavior.OrderedItem{
			Kind: textbehavior.OrderedItemText,
			Text: outcome.Text,
		})
	}
	return items
}

func resolvedSupportedFeatures(resolved *externalexecservice.ResolvedExecution) map[string]struct{} {
	out := make(map[string]struct{})
	if resolved == nil {
		return out
	}
	if resolved.Target != nil {
		for _, f := range resolved.Target.SupportedFeatures {
			if trimmed := strings.TrimSpace(f); trimmed != "" {
				out[trimmed] = struct{}{}
			}
		}
	}
	if resolved.Discovered != nil {
		for _, f := range resolved.Discovered.SupportedFeatures {
			if trimmed := strings.TrimSpace(f); trimmed != "" {
				out[trimmed] = struct{}{}
			}
		}
	}
	return out
}

func resolvedTargetContentSHA(resolved *externalexecservice.ResolvedExecution) string {
	if resolved == nil {
		return ""
	}
	if resolved.Target != nil && strings.TrimSpace(resolved.Target.ContentSHA256) != "" {
		return strings.TrimSpace(resolved.Target.ContentSHA256)
	}
	if resolved.Discovered != nil && strings.TrimSpace(resolved.Discovered.ContentSHA256) != "" {
		return strings.TrimSpace(resolved.Discovered.ContentSHA256)
	}
	return ""
}

func validateExternalRequiredFeatures(required []string, supported map[string]struct{}) error {
	for _, feature := range required {
		trimmed := strings.TrimSpace(feature)
		if trimmed == "" {
			continue
		}
		if _, ok := supported[trimmed]; !ok {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	return nil
}

type externalSafeDetailError interface {
	SafePublicDetail() string
}

type externalSanitizedDetailError struct {
	detail string
}

func (e *externalSanitizedDetailError) Error() string            { return e.detail }
func (e *externalSanitizedDetailError) SafePublicDetail() string { return e.detail }

func extractSafeExternalDetail(err error, ep externalexec.ResolvedEndpoint) string {
	if err == nil {
		return ""
	}
	var safeErr externalSafeDetailError
	if !errors.As(err, &safeErr) || safeErr == nil {
		return ""
	}
	detail := strings.TrimSpace(safeErr.SafePublicDetail())
	if detail == "" || containsExternalSecretOrOrigin(detail, ep) {
		return ""
	}
	if len(detail) > 512 {
		detail = strings.TrimSpace(detail[:512])
	}
	return detail
}

// sanitizeExternalExecError maps external adapter errors into safe gRPC reason
// errors that NEVER disclose BaseURL, raw IP addresses, or Bearer tokens.
func sanitizeExternalExecError(err error, ep externalexec.ResolvedEndpoint) error {
	if err == nil {
		return nil
	}
	code := status.Code(err)
	reason, hasReason := grpcerr.ExtractReasonCode(err)
	if !hasReason || reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		switch {
		case errors.Is(err, context.DeadlineExceeded):
			code = codes.DeadlineExceeded
			reason = runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
		case errors.Is(err, context.Canceled):
			code = codes.Canceled
			reason = runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED
		default:
			if code == codes.OK || code == codes.Unknown {
				code = codes.Unavailable
			}
			reason = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		}
	}
	if code == codes.OK || code == codes.Unknown {
		code = codes.Unavailable
	}
	actionHint := ""
	if meta, ok := grpcerr.ExtractReasonMetadata(err); ok {
		candidate := strings.TrimSpace(meta["action_hint"])
		if candidate != "" && !containsExternalSecretOrOrigin(candidate, ep) {
			actionHint = candidate
		}
	}
	msg := safeExternalErrorMessage(reason)
	if safeDetail := extractSafeExternalDetail(err, ep); safeDetail != "" {
		return grpcerr.WrapWithReasonCode(code, reason, &externalSanitizedDetailError{detail: safeDetail}, grpcerr.ReasonOptions{
			Message:    safeDetail,
			ActionHint: actionHint,
		})
	}
	return grpcerr.WithReasonCodeOptions(code, reason, grpcerr.ReasonOptions{
		Message:    msg,
		ActionHint: actionHint,
	})
}

func containsExternalSecretOrOrigin(text string, ep externalexec.ResolvedEndpoint) bool {
	if text == "" {
		return false
	}
	lower := strings.ToLower(text)
	if strings.Contains(lower, "http://") || strings.Contains(lower, "https://") ||
		strings.Contains(lower, "ws://") || strings.Contains(lower, "wss://") ||
		strings.Contains(lower, "bearer ") {
		return true
	}
	if tok := strings.TrimSpace(ep.BearerToken); tok != "" && strings.Contains(text, tok) {
		return true
	}
	if base := strings.TrimSpace(ep.BaseURL); base != "" {
		if strings.Contains(lower, strings.ToLower(base)) {
			return true
		}
		if parsed, err := url.Parse(base); err == nil {
			if host := strings.ToLower(strings.TrimSpace(parsed.Host)); host != "" && strings.Contains(lower, host) {
				return true
			}
			if hostname := strings.ToLower(strings.TrimSpace(parsed.Hostname())); hostname != "" && strings.Contains(lower, hostname) {
				return true
			}
		}
	}
	return false
}

func safeExternalErrorMessage(reason runtimev1.ReasonCode) string {
	switch reason {
	case runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
		return "external executor request timed out"
	case runtimev1.ReasonCode_AI_CONNECTOR_DISABLED:
		return "external executor is disabled"
	case runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND:
		return "external executor is unavailable"
	case runtimev1.ReasonCode_AI_MODEL_NOT_FOUND:
		return "external target is unavailable"
	case runtimev1.ReasonCode_AI_MODEL_NOT_READY:
		return "external target is not ready"
	case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED:
		return "external executor authentication failed"
	case runtimev1.ReasonCode_AI_OUTPUT_INVALID:
		return "external executor returned invalid output"
	case runtimev1.ReasonCode_AI_INPUT_INVALID:
		return "external execution input is invalid"
	case runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED:
		return "external target does not support the requested option"
	case runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED:
		return "external execution was interrupted"
	default:
		return "external executor request failed"
	}
}

func defaultFloat64(fields map[string]*structpb.Value, key string) (float64, bool) {
	v, ok := fields[key]
	if !ok || v == nil {
		return 0, false
	}
	num, ok := v.GetKind().(*structpb.Value_NumberValue)
	if !ok || math.IsNaN(num.NumberValue) || math.IsInf(num.NumberValue, 0) {
		return 0, false
	}
	return num.NumberValue, true
}

func defaultInt32(fields map[string]*structpb.Value, key string) (int32, bool) {
	n, ok := defaultFloat64(fields, key)
	if !ok || math.Trunc(n) != n || n < math.MinInt32 || n > math.MaxInt32 {
		return 0, false
	}
	return int32(n), true
}

func defaultInt64(fields map[string]*structpb.Value, key string) (int64, bool) {
	n, ok := defaultFloat64(fields, key)
	if !ok || math.Trunc(n) != n || n < math.MinInt64 || n > math.MaxInt64 {
		return 0, false
	}
	return int64(n), true
}

func defaultStringSlice(fields map[string]*structpb.Value, key string) []string {
	v, ok := fields[key]
	if !ok || v == nil {
		return nil
	}
	list := v.GetListValue()
	if list == nil {
		return nil
	}
	out := make([]string, 0, len(list.GetValues()))
	for _, item := range list.GetValues() {
		if sv, ok := item.GetKind().(*structpb.Value_StringValue); ok {
			out = append(out, sv.StringValue)
		}
	}
	return out
}
