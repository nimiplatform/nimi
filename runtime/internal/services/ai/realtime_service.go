package ai

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/agentintent"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/realtimecore"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	aiRealtimeEventCapacity       = 128
	aiRealtimePressureAt          = 96
	aiRealtimeOpenTimeout         = 15 * time.Second
	aiRealtimeMaxTextBytes        = 32 * 1024
	aiRealtimeMaxInstructionBytes = 16 * 1024
	aiRealtimeMaxPendingInputs    = 8
	aiRealtimeMaxInputIdentities  = 64
)

// @nimi-authority: rule.nimi.runtime.ai-provider.r113
// @nimi-authority: rule.nimi.runtime.ai-provider.r114
func (s *Service) OpenRealtimeSession(ctx context.Context, req *runtimev1.OpenRealtimeSessionRequest) (*runtimev1.OpenRealtimeSessionResponse, error) {
	ctx, releaseModelAssets := localexecution.WithModelAssetUseScope(ctx)
	defer releaseModelAssets()

	inputFormat, outputFormat, turnDetection, err := validateRealtimeOpen(req)
	if err != nil {
		return nil, err
	}
	caller, err := realtimeAppCaller(ctx)
	if err != nil {
		return nil, err
	}
	ctx, err = appConfigSelectionContext(ctx, req.GetSelection(), req.GetRoutePolicy())
	if err != nil {
		return nil, err
	}
	head := &runtimev1.ScenarioRequestHead{
		AppId:       caller.appID,
		Selection:   req.GetSelection(),
		RoutePolicy: req.GetRoutePolicy(),
	}
	capturedCtx, intent, err := s.captureScenarioExecutionIntent(ctx, head, aicapabilities.RealtimeInteract)
	if err != nil {
		return nil, err
	}
	if intent.IsLocal() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	if !intent.IsCloud() || s == nil || s.remoteRealtimeHost == nil || s.connStore == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	// This immutable request belongs to this Open, never the shared Dialect.
	audioOutputEnabled := req.GetAudioOutputEnabled()
	sessionReq := &nimillm.RealtimeSessionRequest{
		InteractionMode:    normalizedRealtimeInteractionMode(req.GetInteractionMode()),
		InputAudio:         cloneRealtimeAudioFormat(inputFormat),
		AudioOutput:        &audioOutputEnabled,
		TurnDetection:      turnDetection,
		SystemInstructions: req.GetInitialInstruction(),
		SelfIntention:      agentintent.FromContext(ctx) != nil,
	}
	openStarted := time.Now()
	openedProvider, err := s.remoteRealtimeHost.OpenAccountRealtimeSession(capturedCtx, s.speechCatalog,
		caller.accountNamespace, intent.ConnectorRef, intent.CloudModelTarget, sessionReq)
	if err != nil {
		s.logRealtimeOpenFailure(capturedCtx, openStarted, "connect", err)
		return nil, realtimeDriverError(err)
	}
	providerSession, codec := openedProvider.Session, openedProvider.Codec
	resolution := openedProvider.Resolution
	capturedRecord := resolution.Record
	providerID, providerModelID, wireDialect := resolution.Target.GetProvider(), resolution.Target.GetModelId(), resolution.Target.GetWireDialect()
	inputFormat = sessionReq.InputAudio
	var contextMetadata agentintent.RealtimeContext
	if agentintent.FromContext(ctx) != nil {
		contextMetadata = agentintent.RealtimeContext{
			ModelID: providerModelID, ProviderID: providerID, ConnectorID: capturedRecord.ConnectorID,
			ContextWindowTokens: resolution.CapabilityProfile.GetContextWindowTokens(),
		}
		if row := resolution.CatalogModel; row != nil {
			if metadata, err := s.speechCatalog.ResolveRealtimeContextMetadata(providerID, row.Model.ModelID); err == nil {
				contextMetadata.CatalogRevision = metadata.CatalogVersion
				contextMetadata.ModelRevision = metadata.ModelRevision
			}
		}
	}
	openFrames, err := codec.OpenFrames(ulid.Make().String())
	if err != nil {
		_ = providerSession.Close()
		codec.Close()
		return nil, realtimeDriverError(err)
	}
	for _, frame := range openFrames {
		if err := providerSession.Send(capturedCtx, frame); err != nil {
			err = realtimeOpenWriteFailure(capturedCtx, providerSession, codec, err)
			s.logRealtimeOpenFailure(capturedCtx, openStarted, "write_open", err)
			_ = providerSession.Close()
			codec.Close()
			return nil, err
		}
	}
	if err := waitRealtimeProviderReady(capturedCtx, providerSession, codec); err != nil {
		s.logRealtimeOpenFailure(capturedCtx, openStarted, "wait_ready", err)
		codec.Close()
		return nil, err
	}
	sessionID, channelID, correlationID := ulid.Make().String(), ulid.Make().String(), ulid.Make().String()
	coreStream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
		RealtimeSessionID: sessionID, ChannelID: channelID, AdapterKind: "ai",
		Generation: 1, Capacity: aiRealtimeEventCapacity, PressureAt: aiRealtimePressureAt,
	})
	if err != nil {
		_ = providerSession.Close()
		codec.Close()
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	_ = coreStream.Transition(1, realtimecore.LifecycleReady)
	sessionCtx, cancel := context.WithCancel(context.Background())
	realtime := &realtimeSessionRecord{
		interactionMode:   sessionReq.InteractionMode,
		contextMetadata:   contextMetadata,
		selfHandler:       agentintent.FromContext(ctx),
		selfUsageObserver: agentintent.UsageFromContext(ctx),
		sessionID:         sessionID, channelID: channelID, generation: 1,
		appID: caller.appID, subjectUserID: caller.accountNamespace, correlationID: correlationID,
		inputAudio: cloneRealtimeAudioFormat(inputFormat), outputAudio: cloneRealtimeAudioFormat(outputFormat), turnDetection: turnDetection,
		stream: coreStream, driver: codec, wireDialect: wireDialect, openReq: sessionReq, provider: providerSession, ctx: sessionCtx, cancel: cancel,
		inputsByProvider: make(map[string]realtimeInputIdentity),
		terminalInputs:   make(map[string]struct{}),
		tracksByProvider: make(map[string]*realtimeOutputTrack), tracksByRuntime: make(map[string]*realtimeOutputTrack),
	}
	s.configureRealtimeAIObservation(capturedCtx, realtime, providerID, providerModelID, capturedRecord.ConnectorID)
	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok {
		realtime.ownerSessionID, realtime.ownerInvalidated = decision.SessionID, decision.SessionInvalidated
	}
	if !s.realtimeSessions.create(realtime) {
		cancel()
		_ = providerSession.Close()
		codec.Close()
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	opened := &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_Opened{Opened: &runtimev1.AiRealtimeSessionOpened{
		InteractionMode: sessionReq.InteractionMode,
		InputAudio:      cloneRealtimeAudioFormat(inputFormat), OutputAudio: cloneRealtimeAudioFormat(outputFormat), TurnDetection: turnDetection,
	}}}
	if err := s.publishRealtimeEvent(realtime, opened); err != nil {
		s.terminalizeRealtimeSession(realtime, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, realtimecore.TerminalOwnerFailed)
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	if realtime.interactionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS && realtime.aiObservation != nil {
		// Successful native Session readiness is the observation boundary. It
		// is one continuous session, not an invented sequence of response turns.
		realtime.continuousAttempt = realtime.aiObservation.Begin(realtime.aiObservationFacts)
	}
	go s.runRealtimeProvider(realtime)
	control := realtimeControl(realtime, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_UNSPECIFIED, "")
	return &runtimev1.OpenRealtimeSessionResponse{
		InteractionMode:   sessionReq.InteractionMode,
		RealtimeSessionId: sessionID, ChannelId: channelID, Generation: 1,
		NegotiatedInputAudio: cloneRealtimeAudioFormat(inputFormat), NegotiatedOutputAudio: cloneRealtimeAudioFormat(outputFormat), Control: control,
	}, nil
}

func validateRealtimeOpen(req *runtimev1.OpenRealtimeSessionRequest) (*runtimev1.AiRealtimeAudioFormat, *runtimev1.AiRealtimeAudioFormat, runtimev1.AiRealtimeTurnDetectionMode, error) {
	if req == nil || req.GetInputAudio() == nil {
		return nil, nil, 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	input := req.GetInputAudio()
	rate := input.GetSampleRateHz()
	inputFrameSupported := (input.GetFrameDurationMs() == 20 || input.GetFrameDurationMs() == 100) &&
		input.GetMaximumFrameBytes() == rate*2*input.GetFrameDurationMs()/1000
	if input.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE || (rate != 16000 && rate != 24000) ||
		input.GetChannelCount() != 1 || !inputFrameSupported {
		return nil, nil, 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
	}
	if len(req.GetInitialInstruction()) > aiRealtimeMaxInstructionBytes {
		return nil, nil, 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	turnDetection := req.GetTurnDetection()
	mode := normalizedRealtimeInteractionMode(req.GetInteractionMode())
	if mode != runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_OWNER_CONTROLLED && mode != runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		return nil, nil, 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if mode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		if turnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_UNSPECIFIED {
			return nil, nil, 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	} else if turnDetection == runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_UNSPECIFIED {
		turnDetection = runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD
	}
	if mode != runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS && turnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD &&
		turnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL {
		return nil, nil, 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
	}
	var output *runtimev1.AiRealtimeAudioFormat
	if req.GetAudioOutputEnabled() {
		output = &runtimev1.AiRealtimeAudioFormat{
			Codec:        runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
			SampleRateHz: 24000, ChannelCount: 1, FrameDurationMs: 20, MaximumFrameBytes: 960,
		}
	}
	return cloneRealtimeAudioFormat(input), output, turnDetection, nil
}

func (s *Service) logRealtimeOpenFailure(ctx context.Context, started time.Time, stage string, err error) {
	if s.logger == nil || ctx.Err() != nil || errors.Is(err, context.Canceled) {
		return
	}
	reason, _ := grpcerr.ExtractReasonCode(err)
	// The transport already records HTTP handshake rejections.
	if metadata, ok := grpcerr.ExtractReasonMetadata(err); ok && metadata["provider_http_status"] != "" {
		return
	}
	var class string
	if diag, ok := aidiagnostic.Extract(err); ok && diag.Layer == aidiagnostic.UpstreamOrEngine {
		class = "provider-rejection"
	} else {
		switch reason {
		case runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED:
			class = remoteexecution.RealtimeTransportFailureClass(err)
		default:
			return
		}
	}
	s.logger.Warn("AI Realtime provider open failed", "stage", stage, "elapsed_ms", time.Since(started).Milliseconds(),
		"reason_code", reason.String(), "failure_class", class)
}

// A peer may send a rejection and close immediately after the upgrade,
// racing the opening write. Only inspect frames already queued by this
// connection. A failed write can never establish readiness.
func realtimeOpenWriteFailure(ctx context.Context, session remoteexecution.RealtimeSession, driver nimillm.RealtimeCodec, writeErr error) error {
	if ctx.Err() != nil || errors.Is(writeErr, context.Canceled) {
		return writeErr
	}
	// The reader publishes any preceding frames before the close status.
	// Read that status first, then check for a more specific rejection.
	select {
	case cause := <-session.Errors():
		if cause != nil {
			writeErr = grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, cause, grpcerr.ReasonOptions{})
		}
	default:
	}
	frames := session.Events()
	// The readiness loop has not started, so this is the sole reader.
	for range len(frames) {
		events, err := driver.DecodeFrame(<-frames)
		if err != nil {
			continue
		}
		for _, event := range events {
			if event.Kind == nimillm.RealtimeEventError {
				return realtimeOpenRejection(event)
			}
		}
	}
	return writeErr
}

func realtimeOpenRejection(event nimillm.RealtimeCodecEvent) error {
	reason := event.FailureReason
	if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		reason = runtimev1.ReasonCode_AI_CONFIG_INVALID
	}
	diag := aidiagnostic.ExecutionDiagnostic{
		Layer:           aidiagnostic.UpstreamOrEngine,
		UpstreamMessage: "realtime provider reported failure",
	}
	if event.Diagnostic != nil {
		diag = event.Diagnostic.Normalize()
		if diag.Layer == aidiagnostic.RejectionLayerUnspecified {
			diag.Layer = aidiagnostic.UpstreamOrEngine
		}
	}
	return aidiagnostic.ToGRPCError(&aidiagnostic.Error{
		Diagnostic: diag,
		Code:       aidiagnostic.DefaultGRPCCode(diag.Layer, reason),
		ReasonCode: reason,
		ActionHint: event.FailureActionHint,
		Message:    diag.UpstreamMessage,
	})
}

func waitRealtimeProviderReady(ctx context.Context, session interface {
	Events() <-chan []byte
	Errors() <-chan error
	Close() error
}, driver nimillm.RealtimeCodec) (readyErr error) {
	defer func() {
		if readyErr != nil {
			_ = session.Close()
		}
	}()
	timer := time.NewTimer(aiRealtimeOpenTimeout)
	defer timer.Stop()
	unavailable := func(cause error) error {
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, cause, grpcerr.ReasonOptions{})
	}
	var disconnected error
	for {
		var raw []byte
		var ok bool
		if disconnected == nil {
			select {
			case <-ctx.Done():
				return rpcctx.ContextDoneError(ctx)
			case <-timer.C:
				return grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
			case cause := <-session.Errors():
				disconnected = unavailable(cause)
				continue
			case raw, ok = <-session.Events():
				if !ok {
					var cause error
					select {
					case cause = <-session.Errors():
					default:
					}
					return unavailable(cause)
				}
			}
		} else {
			// The reader queues wire frames before its terminal error. Process
			// buffered rejections even if select observed disconnection first.
			select {
			case raw, ok = <-session.Events():
			default:
			}
			if !ok {
				return disconnected
			}
		}
		events, err := driver.DecodeFrame(raw)
		if err != nil {
			return realtimeDriverError(err)
		}
		for _, event := range events {
			if event.Kind == nimillm.RealtimeEventSessionOpened {
				if disconnected == nil {
					select {
					case cause := <-session.Errors():
						disconnected = unavailable(cause)
					default:
						return nil
					}
				}
				continue
			}
			if event.Kind == nimillm.RealtimeEventError {
				return realtimeOpenRejection(event)
			}
			if event.Kind == nimillm.RealtimeEventSessionClosed {
				return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
			}
		}
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r115
func (s *Service) AppendRealtimeInput(ctx context.Context, req *runtimev1.AppendRealtimeInputRequest) (*runtimev1.AppendRealtimeInputResponse, error) {
	return s.appendRealtimeInput(ctx, req, true)
}

func (s *Service) appendRealtimeInput(ctx context.Context, req *runtimev1.AppendRealtimeInputRequest, publishOwnerContextAcceptance bool) (*runtimev1.AppendRealtimeInputResponse, error) {
	record, err := s.authorizedRealtimeRecord(ctx, req.GetRealtimeSessionId(), req.GetGeneration())
	if err != nil {
		return nil, err
	}
	if !record.operationMu.TryLock() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	defer record.operationMu.Unlock()
	if err := realtimeInputAdmission(record, req, false); err != nil {
		if s.logger != nil {
			frameSequence, frameBytes, variant := uint64(0), 0, "unknown"
			switch input := req.GetInput().(type) {
			case *runtimev1.AppendRealtimeInputRequest_AudioFrame:
				variant, frameSequence, frameBytes = "audio_frame", input.AudioFrame.GetFrameSequence(), len(input.AudioFrame.GetFrame())
			case *runtimev1.AppendRealtimeInputRequest_Text:
				variant = "text"
			case *runtimev1.AppendRealtimeInputRequest_OwnerContext:
				variant = "owner_context"
			}
			s.logger.Warn("AI Realtime input rejected", "variant", variant, "frame_sequence", frameSequence, "frame_bytes", frameBytes, "error", err)
		}
		return nil, err
	}
	wireRequest, err := continuousRealtimeInputRequest(record, req)
	if err != nil {
		return nil, err
	}
	inputEncoder, ok := record.driver.(nimillm.RealtimeSessionInputEncoder)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	effect, err := inputEncoder.EncodeRealtimeInput(ulid.Make().String(), wireRequest)
	if err != nil {
		return nil, realtimeDriverError(err)
	}
	if err := validateAndCaptureRealtimeInput(record, req); err != nil {
		return nil, err
	}
	if err := s.sendRealtimeEffect(record, effect); err != nil {
		s.terminalizeRealtimeSession(record, reasonCodeOr(err, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE), realtimecore.TerminalOwnerFailed)
		return nil, err
	}
	markContinuousContextReplied(record, req)
	accepted := &runtimev1.AiRealtimeInputAccepted{}
	publishAccepted := true
	switch input := req.GetInput().(type) {
	case *runtimev1.AppendRealtimeInputRequest_AudioFrame:
		accepted.InputTrackId = input.AudioFrame.GetInputTrackId()
		accepted.UtteranceId = input.AudioFrame.GetUtteranceId()
		accepted.FrameSequence = input.AudioFrame.GetFrameSequence()
		// Unary acknowledgement is the per-frame acceptance contract. The
		// event stream projects bounded status at 500 ms cadence instead of
		// duplicating 50 control events per second into a slower UI consumer.
		publishAccepted = accepted.FrameSequence == 1 || accepted.FrameSequence%25 == 0
	case *runtimev1.AppendRealtimeInputRequest_Text:
		accepted.RequestId = input.Text.GetRequestId()
	case *runtimev1.AppendRealtimeInputRequest_OwnerContext:
		accepted.RequestId = input.OwnerContext.GetRequestId()
		// The private Agent owner composes context while handling the final
		// transcript on this same stream. Its unary Ack is sufficient; echoing
		// every history entry here would fill the queue before it can be read.
		publishAccepted = publishOwnerContextAcceptance
	}
	if publishAccepted {
		if err := s.publishRealtimeEvent(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_InputAccepted{InputAccepted: accepted}}); err != nil {
			return nil, realtimePublishError(err)
		}
	}
	return &runtimev1.AppendRealtimeInputResponse{Ack: &runtimev1.Ack{Ok: true}, Control: realtimeControl(record, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, 0, "")}, nil
}

func validateAndCaptureRealtimeInput(record *realtimeSessionRecord, req *runtimev1.AppendRealtimeInputRequest) error {
	return realtimeInputAdmission(record, req, true)
}

func realtimeInputAdmission(record *realtimeSessionRecord, req *runtimev1.AppendRealtimeInputRequest, capture bool) error {
	if record == nil || req == nil || req.GetInput() == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	if record.closed || record.closing {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	if record.interactionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		return continuousRealtimeInputAdmissionLocked(record, req, capture)
	}
	switch input := req.GetInput().(type) {
	case *runtimev1.AppendRealtimeInputRequest_AudioFrame:
		frame := input.AudioFrame
		if frame == nil || strings.TrimSpace(frame.GetInputTrackId()) == "" || strings.TrimSpace(frame.GetUtteranceId()) == "" ||
			frame.GetFrameSequence() == 0 || len(frame.GetFrame()) == 0 || len(frame.GetFrame()) > int(record.inputAudio.GetMaximumFrameBytes()) || len(frame.GetFrame())%2 != 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if record.inputTrackID == frame.GetInputTrackId() && record.utteranceID == frame.GetUtteranceId() {
			if record.inputCommitted {
				return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
			}
			if frame.GetFrameSequence() != record.inputFrameSeq+1 {
				return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
			}
		} else {
			if record.inputFrameSeq != 0 && !record.inputCommitted {
				return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
			}
			if record.inputIdentityCount >= aiRealtimeMaxInputIdentities {
				return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			if len(record.pendingInputs) >= aiRealtimeMaxPendingInputs {
				return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			if frame.GetFrameSequence() != 1 {
				return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
			}
			if capture {
				record.inputCommitted = false
				record.inputIdentityCount++
			}
		}
		if capture {
			record.inputTrackID, record.utteranceID, record.inputFrameSeq = frame.GetInputTrackId(), frame.GetUtteranceId(), frame.GetFrameSequence()
		}
	case *runtimev1.AppendRealtimeInputRequest_Text:
		if input.Text == nil || strings.TrimSpace(input.Text.GetRequestId()) == "" || strings.TrimSpace(input.Text.GetText()) == "" || len(input.Text.GetText()) > aiRealtimeMaxTextBytes {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	case *runtimev1.AppendRealtimeInputRequest_OwnerContext:
		if input.OwnerContext.GetContextRequestId() != "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if input.OwnerContext == nil || strings.TrimSpace(input.OwnerContext.GetRequestId()) == "" || strings.TrimSpace(input.OwnerContext.GetText()) == "" ||
			len(input.OwnerContext.GetText()) > aiRealtimeMaxTextBytes || input.OwnerContext.GetKind() == runtimev1.AiRealtimeOwnerContextKind_AI_REALTIME_OWNER_CONTEXT_KIND_UNSPECIFIED {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	return nil
}

func (s *Service) SubmitRealtimeOwnerControl(ctx context.Context, req *runtimev1.SubmitRealtimeOwnerControlRequest) (*runtimev1.SubmitRealtimeOwnerControlResponse, error) {
	record, err := s.authorizedRealtimeRecord(ctx, req.GetRealtimeSessionId(), req.GetGeneration())
	if err != nil {
		return nil, err
	}
	if record.interactionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		record.mu.Lock()
		closing := record.closing || record.closed
		record.mu.Unlock()
		if closing {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
		}
		if req.GetControl() != runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_MUTE_INPUT && req.GetControl() != runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_UNMUTE_INPUT {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	if req == nil || strings.TrimSpace(req.GetRequestId()) == "" || req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_UNSPECIFIED {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if !record.operationMu.TryLock() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	defer record.operationMu.Unlock()
	var stopTrack *realtimeOutputTrack
	if req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_START_RESPONSE || req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_CONTINUE_RESPONSE {
		record.mu.Lock()
		full := len(record.requestsByResponse) >= aiRealtimeMaxInputIdentities
		record.mu.Unlock()
		if full {
			return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	}
	if req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_PAUSE_RESPONSE || req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_CANCEL_RESPONSE {
		if waiter, ok := record.driver.(nimillm.RealtimeStopWaiter); ok {
			if key := waiter.CurrentResponseKey(); key != "" {
				record.mu.Lock()
				stopTrack = record.tracksByProvider[key]
				valid := stopTrack != nil && !stopTrack.terminal && !stopTrack.interrupting && !stopTrack.requestTerminal
				record.mu.Unlock()
				if !valid {
					return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND)
				}
			}
		}
	}
	if req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_COMMIT_INPUT {
		if err := realtimeInputCommitAdmission(record, false); err != nil {
			return nil, err
		}
	}
	ctrlEncoder, ok := record.driver.(nimillm.RealtimeOwnerControlEncoder)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	effect, err := ctrlEncoder.EncodeOwnerControl(ulid.Make().String(), req)
	if err != nil {
		return nil, realtimeDriverError(err)
	}
	record.mu.Lock()
	if req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_START_RESPONSE ||
		req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_CONTINUE_RESPONSE {
		record.pendingRequestID = req.GetRequestId()
		record.selfPending = nil
		record.selfUsed = false
		record.selfWaiting = false
		record.selfUsage = nil
		if effect.ResponseKey != "" {
			if record.requestsByResponse == nil {
				record.requestsByResponse = make(map[string]string)
			}
			record.responseKeysRequired = true
			record.requestsByResponse[effect.ResponseKey] = req.GetRequestId()
			beginRealtimeAIObservationLocked(record, effect.ResponseKey, req.GetRequestId())
		}
	}
	if effect.AwaitNativeStop && stopTrack != nil {
		stopTrack.interrupting = true
	}
	record.mu.Unlock()
	if req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_COMMIT_INPUT {
		if err := beginRealtimeInputCommit(record); err != nil {
			return nil, err
		}
	}
	if err := s.sendRealtimeEffect(record, effect); err != nil {
		s.terminalizeRealtimeSession(record, reasonCodeOr(err, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE), realtimecore.TerminalOwnerFailed)
		return nil, err
	}
	if effect.AwaitNativeStop {
		track := stopTrack
		if track == nil {
			s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		if err := s.finishRealtimeNativeStop(ctx, record, track, effect.ResponseKey); err != nil {
			return nil, err
		}
	}
	return &runtimev1.SubmitRealtimeOwnerControlResponse{Ack: &runtimev1.Ack{Ok: true}, Control: realtimeControl(record, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, 0, "")}, nil
}

func (s *Service) ReadRealtimeEvents(req *runtimev1.ReadRealtimeEventsRequest, stream runtimev1.RuntimeAiRealtimeService_ReadRealtimeEventsServer) error {
	record, err := s.authorizedRealtimeRecord(stream.Context(), req.GetRealtimeSessionId(), req.GetGeneration())
	if err != nil {
		return err
	}
	reader, release, err := record.stream.ClaimReader()
	if errors.Is(err, realtimecore.ErrReaderConflict) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	if err != nil {
		return realtimePublishError(err)
	}
	defer release()
	for {
		select {
		case <-stream.Context().Done():
			return rpcctx.ContextDoneError(stream.Context())
		case event, ok := <-reader:
			if !ok {
				return nil
			}
			if event != nil {
				if err := stream.Send(event); err != nil {
					return err
				}
			}
		}
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r116
func (s *Service) InterruptRealtimeOutput(ctx context.Context, req *runtimev1.InterruptRealtimeOutputRequest) (*runtimev1.InterruptRealtimeOutputResponse, error) {
	record, err := s.authorizedRealtimeRecord(ctx, req.GetRealtimeSessionId(), req.GetGeneration())
	if err != nil {
		return nil, err
	}
	if record.interactionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if req == nil || strings.TrimSpace(req.GetOutputTrackId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if !record.operationMu.TryLock() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	defer record.operationMu.Unlock()
	record.mu.Lock()
	track := record.tracksByRuntime[req.GetOutputTrackId()]
	if record.selfWaiting {
		// A preceding tool track can end before its continuation starts.
		// Only a track from that pending request may cancel this wait.
		if track == nil || track.requestID == "" || track.requestID != record.pendingRequestID {
			record.mu.Unlock()
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND)
		}
		cancel := record.selfCancel
		record.mu.Unlock()
		if cancel != nil {
			cancel()
		}
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_ACTION_EXECUTED, realtimecore.TerminalCancelled)
		return &runtimev1.InterruptRealtimeOutputResponse{Ack: &runtimev1.Ack{Ok: true}, Control: record.terminalControl}, nil
	}
	if track == nil || track.terminal || track.interrupting || track.requestTerminal {
		record.mu.Unlock()
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND)
	}
	providerResponseID := track.providerResponseID
	record.mu.Unlock()
	effect, err := record.driver.EncodeInterrupt(ulid.Make().String(), providerResponseID)
	if err != nil {
		return nil, realtimeDriverError(err)
	}
	record.mu.Lock()
	if record.closed || track.terminal || track.interrupting || track.requestTerminal {
		record.mu.Unlock()
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND)
	}
	track.interrupting = true
	record.mu.Unlock()
	if err := s.sendRealtimeEffect(record, effect); err != nil {
		s.terminalizeRealtimeSession(record, reasonCodeOr(err, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE), realtimecore.TerminalOwnerFailed)
		return nil, err
	}
	if effect.AwaitNativeStop {
		if err := s.finishRealtimeNativeStop(ctx, record, track, effect.ResponseKey); err != nil {
			return nil, err
		}
		return &runtimev1.InterruptRealtimeOutputResponse{Ack: &runtimev1.Ack{Ok: true}, Control: realtimeControl(record, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, 0, "")}, nil
	}
	record.mu.Lock()
	if record.closed || !track.interrupting {
		record.mu.Unlock()
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	track.interrupting = false
	track.terminal, track.interrupted, track.requestTerminal = true, true, true
	publishErr := s.publishRealtimeEventLocked(record, realtimeOutputTrackEvent(track, runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_INTERRUPTED, runtimev1.ReasonCode_ACTION_EXECUTED))
	record.mu.Unlock()
	s.handleRealtimePublishError(record, publishErr)
	if publishErr != nil {
		return nil, realtimePublishError(publishErr)
	}
	return &runtimev1.InterruptRealtimeOutputResponse{Ack: &runtimev1.Ack{Ok: true}, Control: realtimeControl(record, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, 0, "")}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r116
func (s *Service) CloseRealtimeSession(ctx context.Context, req *runtimev1.CloseRealtimeSessionRequest) (*runtimev1.CloseRealtimeSessionResponse, error) {
	if response, ok := s.ReplayClosedRealtimeSession(ctx, req); ok {
		return response, nil
	}
	record, err := s.authorizedRealtimeRecord(ctx, req.GetRealtimeSessionId(), req.GetGeneration())
	if err != nil {
		// Termination may have moved the record between the first lookup and authorization.
		if response, ok := s.ReplayClosedRealtimeSession(ctx, req); ok {
			return response, nil
		}
		return nil, err
	}
	if record.interactionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		s.closeContinuousRealtimeSession(ctx, record)
	} else {
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_ACTION_EXECUTED, realtimecore.TerminalCancelled)
	}
	select {
	case <-ctx.Done():
		return nil, status.FromContextError(ctx.Err()).Err()
	case <-record.terminalDone:
	}
	record.mu.Lock()
	control := proto.Clone(record.terminalControl).(*runtimev1.RealtimeControlStatus)
	usage := cloneRealtimeSessionUsage(record.continuousUsage)
	closure := cloneRealtimeSessionClosure(record.closure)
	record.mu.Unlock()
	return &runtimev1.CloseRealtimeSessionResponse{Ack: &runtimev1.Ack{Ok: true}, Control: control, Usage: usage, Closure: closure}, nil
}

// ReplayClosedRealtimeSession is an internal owner proof for protected ingress,
// not a public RPC. Fresh admission and the original technical session still apply.
func (s *Service) ReplayClosedRealtimeSession(ctx context.Context, req *runtimev1.CloseRealtimeSessionRequest) (*runtimev1.CloseRealtimeSessionResponse, bool) {
	if s == nil || s.realtimeSessions == nil || req.GetGeneration() == 0 {
		return nil, false
	}
	terminal, ok := s.realtimeSessions.terminal(req.GetRealtimeSessionId())
	if !ok || terminal.control.GetGeneration() != req.GetGeneration() {
		return nil, false
	}
	caller, err := realtimeAppCaller(ctx)
	if err != nil || caller.appID != terminal.appID || caller.accountNamespace != terminal.subjectUserID {
		return nil, false
	}
	if !sameLiveRealtimeOwner(ctx, terminal.ownerSessionID) {
		return nil, false
	}
	return &runtimev1.CloseRealtimeSessionResponse{Ack: &runtimev1.Ack{Ok: true}, Control: terminal.control, Usage: cloneRealtimeSessionUsage(terminal.usage), Closure: cloneRealtimeSessionClosure(terminal.closure)}, true
}

func (s *Service) runRealtimeProvider(record *realtimeSessionRecord) {
	for {
		select {
		case <-record.ctx.Done():
			return
		case <-record.ownerInvalidated:
			s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AUTH_TOKEN_INVALID, realtimecore.TerminalOwnerFailed)
			return
		case err, ok := <-record.provider.Errors():
			if s.drainRealtimeProviderEvents(record) {
				return
			}
			if !ok || err == nil {
				if s.logger != nil {
					s.logger.Warn("AI Realtime provider error channel closed")
				}
				s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, realtimecore.TerminalOwnerFailed)
				return
			}
			if s.logger != nil {
				s.logger.Warn("AI Realtime provider transport failed", "failure_class", remoteexecution.RealtimeTransportFailureClass(err))
			}
			s.terminalizeRealtimeSession(record, reasonCodeOr(err, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE), realtimecore.TerminalOwnerFailed)
			return
		case raw, ok := <-record.provider.Events():
			if !ok {
				if s.logger != nil {
					s.logger.Warn("AI Realtime provider event channel closed")
				}
				s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, realtimecore.TerminalOwnerFailed)
				return
			}
			if s.processRealtimeProviderWire(record, raw) {
				return
			}
		}
	}
}

// Transport termination follows already received wire events. Consume them in
// order before classifying a disconnect, so a buffered native final receipt is
// not lost to a select race between the data and error channels.
func (s *Service) drainRealtimeProviderEvents(record *realtimeSessionRecord) bool {
	for {
		select {
		case raw, ok := <-record.provider.Events():
			if !ok {
				return false
			}
			if s.processRealtimeProviderWire(record, raw) {
				return true
			}
		default:
			return false
		}
	}
}
func realtimeFailureDiagnostic(record *realtimeSessionRecord, source *aidiagnostic.ExecutionDiagnostic, fallbackMsg string) *runtimev1.ExecutionDiagnostic {
	diag := aidiagnostic.ExecutionDiagnostic{
		Layer:           aidiagnostic.UpstreamOrEngine,
		UpstreamMessage: fallbackMsg,
	}
	if source != nil {
		if source.Layer != aidiagnostic.RejectionLayerUnspecified {
			diag.Layer = source.Layer
		}
		if d := strings.TrimSpace(source.Dialect); d != "" {
			diag.Dialect = d
		}
		if c := aidiagnostic.SanitizeUpstreamText(source.UpstreamCode, 64); c != "" {
			diag.UpstreamCode = c
		}
		if m := aidiagnostic.SanitizeUpstreamText(source.UpstreamMessage, aidiagnostic.MaxUpstreamMessageBytes); m != "" {
			diag.UpstreamMessage = m
		}
	}
	if diag.Dialect == "" && record != nil {
		diag.Dialect = strings.TrimSpace(record.wireDialect)
	}
	diag.UpstreamMessage = aidiagnostic.SanitizeUpstreamText(diag.UpstreamMessage, aidiagnostic.MaxUpstreamMessageBytes)
	return diag.ToProto()
}

func (s *Service) processRealtimeProviderWire(record *realtimeSessionRecord, raw []byte) bool {
	events, err := record.driver.DecodeFrame(raw)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("AI Realtime provider event rejected", "dialect", record.wireDialect, "error", err)
		}
		decodeDiag := &aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.WireDecode,
			Dialect:         strings.TrimSpace(record.wireDialect),
			UpstreamMessage: aidiagnostic.SanitizeUpstreamText(err.Error(), aidiagnostic.MaxUpstreamMessageBytes),
		}
		_ = s.publishRealtimeEvent(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_Failure{Failure: &runtimev1.AiRealtimeFailure{
			ReasonCode: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			Diagnostic: realtimeFailureDiagnostic(record, decodeDiag, "realtime provider frame decode failed"),
		}}})
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
		return true
	}
	for _, event := range events {
		if s.projectRealtimeProviderEvent(record, event) {
			return true
		}
	}
	return false
}

func (s *Service) projectRealtimeProviderEvent(record *realtimeSessionRecord, source nimillm.RealtimeCodecEvent) bool {
	if record.interactionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		return s.projectContinuousRealtimeEvent(record, source)
	}
	if source.ResponseKey != "" {
		record.mu.Lock()
		_, known := record.requestsByResponse[source.ResponseKey]
		valid := !record.responseKeysRequired || known || record.tracksByProvider[source.ResponseKey] != nil
		record.mu.Unlock()
		if !valid {
			s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
			return true
		}
	}
	switch source.Kind {
	case nimillm.RealtimeEventSessionOpened:
		return false
	case nimillm.RealtimeEventInputCommitted:
		if !bindRealtimeInputIdentity(record, source.ProviderItemID) {
			s.logRealtimeIdentityFailure(record, "input_committed", source.ProviderItemID, false)
			s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
			return true
		}
	case nimillm.RealtimeEventSpeechStarted, nimillm.RealtimeEventSpeechStopped:
		identity, ok := resolveRealtimeSpeechIdentity(record, source.ProviderItemID, source.Kind == nimillm.RealtimeEventSpeechStopped)
		if !ok {
			if isTerminalRealtimeInput(record, source.ProviderItemID) {
				return false
			}
			s.logRealtimeIdentityFailure(record, "speech_status", source.ProviderItemID, false)
			s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
			return true
		}
		state := runtimev1.AiRealtimeSpeechState_AI_REALTIME_SPEECH_STATE_STARTED
		if source.Kind == nimillm.RealtimeEventSpeechStopped {
			state = runtimev1.AiRealtimeSpeechState_AI_REALTIME_SPEECH_STATE_STOPPED
		}
		_ = s.publishRealtimeEvent(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_SpeechStatus{SpeechStatus: &runtimev1.AiRealtimeSpeechStatus{InputTrackId: identity.inputTrackID, UtteranceId: identity.utteranceID, State: state}}})
	case nimillm.RealtimeEventTranscriptDelta, nimillm.RealtimeEventTranscriptFinal:
		final := source.Kind == nimillm.RealtimeEventTranscriptFinal
		identity, ok := resolveRealtimeTranscriptIdentity(record, source.ProviderItemID, final)
		if !ok {
			if isTerminalRealtimeInput(record, source.ProviderItemID) {
				return false
			}
			s.logRealtimeIdentityFailure(record, "transcript", source.ProviderItemID, final)
			s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
			return true
		}
		text, ok := realtimeTranscriptText(record, source, final)
		if !ok {
			s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
			return true
		}
		_ = s.publishRealtimeEvent(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_Transcript{Transcript: &runtimev1.AiRealtimeTranscript{InputTrackId: identity.inputTrackID, UtteranceId: identity.utteranceID, Text: text, Final: final}}})
	case nimillm.RealtimeEventInputTranscriptionFailed:
		if s.logger != nil {
			code := ""
			if source.Diagnostic != nil {
				code = source.Diagnostic.UpstreamCode
			}
			s.logger.Warn("AI Realtime input transcription failed", "dialect", record.wireDialect, "provider_error_code", code)
		}
		_ = s.publishRealtimeEvent(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_Failure{Failure: &runtimev1.AiRealtimeFailure{
			ReasonCode: runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID,
			Diagnostic: realtimeFailureDiagnostic(record, source.Diagnostic, "realtime input transcription failed"),
		}}})
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID, realtimecore.TerminalOwnerFailed)
		return true
	case nimillm.RealtimeEventSelfIntention:
		if s.logger != nil {
			callID := ""
			if source.ToolCall != nil {
				callID = source.ToolCall.ID
			}
			s.logger.Info("AI Realtime self-intention proposed", "response_id", source.ResponseKey, "call_id", callID)
		}
		s.collectRealtimeSelfIntention(record, source)
	case nimillm.RealtimeEventOutputStarted:
		if s.logger != nil {
			s.logger.Info("AI Realtime response started", "response_id", source.ResponseKey)
		}
		record.mu.Lock()
		record.selfWaiting = false
		record.mu.Unlock()
		track := ensureRealtimeOutputTrack(record, source.ResponseKey)
		_ = s.publishRealtimeEvent(record, realtimeOutputTrackEvent(track, runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_ACTIVE, 0))
	case nimillm.RealtimeEventTextDelta, nimillm.RealtimeEventTextFinal:
		track := ensureRealtimeOutputTrack(record, source.ResponseKey)
		s.publishRealtimeTextOutput(record, track, source.TextDelta, source.Kind == nimillm.RealtimeEventTextFinal)
	case nimillm.RealtimeEventAudioDelta:
		track := ensureRealtimeOutputTrack(record, source.ResponseKey)
		maximum := int(record.outputAudio.GetMaximumFrameBytes())
		if maximum <= 0 {
			s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
			return true
		}
		for offset := 0; offset < len(source.AudioBytes); offset += maximum {
			end := min(len(source.AudioBytes), offset+maximum)
			if !s.publishRealtimeAudioFrame(record, track, source.AudioBytes[offset:end]) {
				break
			}
		}
	case nimillm.RealtimeEventAudioDone:
		// Audio completion is not a response terminal. response.done owns the
		// single output-track/request decision so cancellation can still win.
		_ = ensureRealtimeOutputTrack(record, source.ResponseKey)
	case nimillm.RealtimeEventTurnCompleted:
		// Count the actual Provider round once, before owner-intention usage is
		// combined with the next response for the Conversation projection.
		var track *realtimeOutputTrack
		if !source.NoOutput {
			track = ensureRealtimeOutputTrack(record, source.ResponseKey)
		}
		finishRealtimeAIObservation(record, source.ResponseKey, source.Usage, source.ResponseStatus)
		if s.logger != nil {
			s.logger.Info("AI Realtime response finished", "response_id", source.ResponseKey, "status", source.ResponseStatus, "output_types", source.OutputTypes)
		}
		if handled, terminal := s.completeRealtimeSelfIntention(record, source); handled {
			return terminal
		}
		record.mu.Lock()
		if track := record.tracksByProvider[source.ResponseKey]; track != nil && track.requestTerminal {
			record.mu.Unlock()
			return false
		}
		source.Usage = mergeRealtimeIntentionUsage(record.selfUsage, source.Usage)
		record.selfUsage = nil
		record.mu.Unlock()
		if source.NoOutput {
			record.mu.Lock()
			requestID := record.requestsByResponse[source.ResponseKey]
			if !record.responseKeysRequired {
				requestID = record.pendingRequestID
			}
			if record.pendingRequestID == requestID {
				record.pendingRequestID = ""
			}
			delete(record.requestsByResponse, source.ResponseKey)
			record.mu.Unlock()
			_ = s.publishRealtimeEvent(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_RequestTerminal{RequestTerminal: &runtimev1.AiRealtimeRequestTerminal{RequestId: requestID, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Usage: source.Usage, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}}})
			return false
		}
		s.completeRealtimeResponseDetailed(record, track, source.ResponseStatus, source.Usage, source.FailureReason, source.Diagnostic)
	case nimillm.RealtimeEventError:
		if s.logger != nil {
			code := ""
			if source.Diagnostic != nil {
				code = source.Diagnostic.UpstreamCode
			}
			s.logger.Warn("AI Realtime provider event failed", "dialect", record.wireDialect, "provider_error_code", code)
		}
		reason := source.FailureReason
		if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			reason = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
		}
		_ = s.publishRealtimeEvent(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_Failure{Failure: &runtimev1.AiRealtimeFailure{
			ReasonCode: reason,
			Diagnostic: realtimeFailureDiagnostic(record, source.Diagnostic, "realtime provider reported failure"),
		}}})
		s.terminalizeRealtimeSession(record, reason, realtimecore.TerminalOwnerFailed)
		return true
	}
	return false
}

// The public partial transcript is a snapshot. Provider-native deltas stay
// private and accumulate under their already bound input identity only.
func realtimeTranscriptText(record *realtimeSessionRecord, source nimillm.RealtimeCodecEvent, final bool) (string, bool) {
	if final || !source.TranscriptTextDelta {
		return source.TextDelta, len(source.TextDelta) <= aiRealtimeMaxTextBytes
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	identity, ok := record.inputsByProvider[source.ProviderItemID]
	if !ok || len(identity.partialTranscript)+len(source.TextDelta) > aiRealtimeMaxTextBytes {
		return "", false
	}
	identity.partialTranscript += source.TextDelta
	record.inputsByProvider[source.ProviderItemID] = identity
	return identity.partialTranscript, true
}

func (s *Service) logRealtimeIdentityFailure(record *realtimeSessionRecord, eventKind, providerItemID string, final bool) {
	if s == nil || s.logger == nil || record == nil {
		return
	}
	record.mu.Lock()
	pendingInputs := len(record.pendingInputs)
	boundInputs := len(record.inputsByProvider)
	inputCommitted := record.inputCommitted
	record.mu.Unlock()
	s.logger.Warn(
		"AI Realtime provider identity rejected",
		"event_kind", eventKind,
		"provider_item_id", strings.TrimSpace(providerItemID),
		"final", final,
		"pending_inputs", pendingInputs,
		"bound_inputs", boundInputs,
		"input_committed", inputCommitted,
	)
}

func ensureRealtimeOutputTrack(record *realtimeSessionRecord, providerResponseID string) *realtimeOutputTrack {
	record.mu.Lock()
	defer record.mu.Unlock()
	providerResponseID = strings.TrimSpace(providerResponseID)
	observedProviderResponseID := providerResponseID
	if providerResponseID == "" {
		providerResponseID = "provider-response-" + ulid.Make().String()
	}
	if track := record.tracksByProvider[providerResponseID]; track != nil {
		return track
	}
	requestID := record.pendingRequestID
	if record.responseKeysRequired {
		requestID = record.requestsByResponse[providerResponseID]
	}
	track := &realtimeOutputTrack{providerResponseID: providerResponseID, outputTrackID: ulid.Make().String(), requestID: requestID}
	track.aiAttempt = beginRealtimeAIObservationLocked(record, observedProviderResponseID, requestID)
	record.tracksByProvider[providerResponseID] = track
	record.tracksByRuntime[track.outputTrackID] = track
	return track
}

func beginRealtimeInputCommit(record *realtimeSessionRecord) error {
	return realtimeInputCommitAdmission(record, true)
}

func realtimeInputCommitAdmission(record *realtimeSessionRecord, capture bool) error {
	if record == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	if record.closed {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	if record.inputTrackID == "" || record.utteranceID == "" {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	// A pending transcript still owns the previous commit. Admitting it
	// again would send a second commit for the now-empty provider buffer.
	if record.inputCommitted {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if len(record.pendingInputs) >= aiRealtimeMaxPendingInputs {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	identity := realtimeInputIdentity{inputTrackID: record.inputTrackID, utteranceID: record.utteranceID}
	for _, candidate := range record.inputsByProvider {
		if candidate.inputTrackID != record.inputTrackID || candidate.utteranceID != record.utteranceID {
			continue
		}
		if identity.providerItemID != "" && identity.providerItemID != candidate.providerItemID {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		identity = candidate
	}
	if capture {
		record.inputCommitted = true
		record.pendingInputs = append(record.pendingInputs, identity)
	}
	return nil
}

func bindRealtimeInputIdentity(record *realtimeSessionRecord, providerItemID string) bool {
	if record == nil {
		return false
	}
	providerItemID = strings.TrimSpace(providerItemID)
	if providerItemID == "" {
		return false
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	if record.inputsByProvider == nil {
		record.inputsByProvider = make(map[string]realtimeInputIdentity)
	}
	if _, terminal := record.terminalInputs[providerItemID]; terminal {
		return false
	}
	if record.closed {
		return false
	}
	if existing, ok := record.inputsByProvider[providerItemID]; ok {
		for _, pending := range record.pendingInputs {
			if pending.providerItemID == providerItemID {
				return sameRealtimeInputIdentity(existing, pending)
			}
		}
		if !record.inputCommitted && existing.inputTrackID == record.inputTrackID && existing.utteranceID == record.utteranceID && len(record.pendingInputs) < aiRealtimeMaxPendingInputs {
			record.inputCommitted = true
			record.pendingInputs = append(record.pendingInputs, existing)
			return true
		}
		return false
	}
	for index := range record.pendingInputs {
		if record.pendingInputs[index].providerItemID != "" {
			continue
		}
		record.pendingInputs[index].providerItemID = providerItemID
		record.inputsByProvider[providerItemID] = record.pendingInputs[index]
		return true
	}
	// Server VAD commits the active buffer without a preceding owner-control
	// RPC. Bind that provider-issued item directly to the one active Runtime
	// input identity; never guess among multiple pending inputs.
	if !record.inputCommitted && record.inputTrackID != "" && record.utteranceID != "" && len(record.pendingInputs) < aiRealtimeMaxPendingInputs {
		identity := realtimeInputIdentity{
			inputTrackID: record.inputTrackID, utteranceID: record.utteranceID, providerItemID: providerItemID,
		}
		record.inputCommitted = true
		record.pendingInputs = append(record.pendingInputs, identity)
		record.inputsByProvider[providerItemID] = identity
		return true
	}
	return false
}

func resolveRealtimeSpeechIdentity(record *realtimeSessionRecord, providerItemID string, stopped bool) (realtimeInputIdentity, bool) {
	if record == nil {
		return realtimeInputIdentity{}, false
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	providerItemID = strings.TrimSpace(providerItemID)
	if providerItemID != "" {
		identity, ok := ensureRealtimeInputIdentityLocked(record, providerItemID)
		if ok && stopped {
			identity.speechStopped = true
			record.inputsByProvider[providerItemID] = identity
		}
		return identity, ok
	}
	identity := realtimeInputIdentity{inputTrackID: record.inputTrackID, utteranceID: record.utteranceID}
	return identity, identity.inputTrackID != "" && identity.utteranceID != ""
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r113
func resolveRealtimeTranscriptIdentity(record *realtimeSessionRecord, providerItemID string, final bool) (realtimeInputIdentity, bool) {
	if record == nil {
		return realtimeInputIdentity{}, false
	}
	providerItemID = strings.TrimSpace(providerItemID)
	if providerItemID == "" {
		return realtimeInputIdentity{}, false
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	identity, found := record.inputsByProvider[providerItemID]
	if !found && !final {
		identity, found = ensureRealtimeInputIdentityLocked(record, providerItemID)
	}
	if !found {
		return realtimeInputIdentity{}, false
	}
	if final {
		pendingIndex := -1
		for index := range record.pendingInputs {
			if record.pendingInputs[index].providerItemID == providerItemID && sameRealtimeInputIdentity(record.pendingInputs[index], identity) {
				pendingIndex = index
				break
			}
		}
		if len(record.terminalInputs) >= aiRealtimeMaxInputIdentities {
			return realtimeInputIdentity{}, false
		}
		if pendingIndex < 0 {
			// Server VAD can deliver stopped speech and its exact final
			// transcript without a separate buffer-committed event.
			if record.turnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD ||
				!identity.speechStopped || record.inputCommitted ||
				identity.inputTrackID != record.inputTrackID || identity.utteranceID != record.utteranceID {
				return realtimeInputIdentity{}, false
			}
			record.inputCommitted = true
		} else {
			record.pendingInputs = append(record.pendingInputs[:pendingIndex], record.pendingInputs[pendingIndex+1:]...)
		}
		delete(record.inputsByProvider, providerItemID)
		if record.terminalInputs == nil {
			record.terminalInputs = make(map[string]struct{})
		}
		record.terminalInputs[providerItemID] = struct{}{}
	}
	return identity, true
}

func ensureRealtimeInputIdentityLocked(record *realtimeSessionRecord, providerItemID string) (realtimeInputIdentity, bool) {
	if record == nil || record.closed || providerItemID == "" {
		return realtimeInputIdentity{}, false
	}
	if record.inputsByProvider == nil {
		record.inputsByProvider = make(map[string]realtimeInputIdentity)
	}
	if _, terminal := record.terminalInputs[providerItemID]; terminal {
		return realtimeInputIdentity{}, false
	}
	if identity, ok := record.inputsByProvider[providerItemID]; ok {
		return identity, true
	}
	for _, identity := range record.inputsByProvider {
		if identity.inputTrackID == record.inputTrackID && identity.utteranceID == record.utteranceID {
			return realtimeInputIdentity{}, false
		}
	}
	for index := range record.pendingInputs {
		if record.pendingInputs[index].providerItemID != "" {
			continue
		}
		record.pendingInputs[index].providerItemID = providerItemID
		record.inputsByProvider[providerItemID] = record.pendingInputs[index]
		return record.pendingInputs[index], true
	}
	if record.inputCommitted || record.inputTrackID == "" || record.utteranceID == "" {
		return realtimeInputIdentity{}, false
	}
	identity := realtimeInputIdentity{
		inputTrackID: record.inputTrackID, utteranceID: record.utteranceID, providerItemID: providerItemID,
	}
	record.inputsByProvider[providerItemID] = identity
	return identity, true
}

func sameRealtimeInputIdentity(left, right realtimeInputIdentity) bool {
	return left.inputTrackID == right.inputTrackID && left.utteranceID == right.utteranceID && left.providerItemID == right.providerItemID
}

func isTerminalRealtimeInput(record *realtimeSessionRecord, providerItemID string) bool {
	if record == nil {
		return false
	}
	record.mu.Lock()
	_, terminal := record.terminalInputs[strings.TrimSpace(providerItemID)]
	record.mu.Unlock()
	return terminal
}

func realtimeOutputTrackEvent(track *realtimeOutputTrack, lifecycle runtimev1.AiRealtimeOutputTrackLifecycle, reason runtimev1.ReasonCode) *runtimev1.AiRealtimeEvent {
	return &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_OutputTrack{OutputTrack: &runtimev1.AiRealtimeOutputTrackStatus{
		RequestId: track.requestID, OutputTrackId: track.outputTrackID, Lifecycle: lifecycle, ReasonCode: reason,
	}}}
}

func (s *Service) publishRealtimeTextOutput(record *realtimeSessionRecord, track *realtimeOutputTrack, text string, final bool) bool {
	if record == nil || track == nil {
		return false
	}
	record.mu.Lock()
	if record.closed || track.terminal || track.interrupted || track.interrupting || track.requestTerminal {
		record.mu.Unlock()
		return false
	}
	err := s.publishRealtimeEventLocked(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_TextOutput{TextOutput: &runtimev1.AiRealtimeTextOutput{
		RequestId: track.requestID, OutputTrackId: track.outputTrackID, Text: text, Final: final,
	}}})
	record.mu.Unlock()
	s.handleRealtimePublishError(record, err)
	return err == nil
}

func (s *Service) publishRealtimeAudioFrame(record *realtimeSessionRecord, track *realtimeOutputTrack, frame []byte) bool {
	if record == nil || track == nil || len(frame) == 0 {
		return false
	}
	record.mu.Lock()
	if record.closed || track.terminal || track.interrupted || track.interrupting || track.requestTerminal {
		record.mu.Unlock()
		return false
	}
	track.frameSequence++
	err := s.publishRealtimeEventLocked(record, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_AudioFrame{AudioFrame: &runtimev1.AiRealtimeAudioFrameOutput{
		RequestId: track.requestID, OutputTrackId: track.outputTrackID, FrameSequence: track.frameSequence,
		Frame: append([]byte(nil), frame...), Format: cloneRealtimeAudioFormat(record.outputAudio),
	}}})
	record.mu.Unlock()
	s.handleRealtimePublishError(record, err)
	return err == nil
}

func (s *Service) completeRealtimeResponse(record *realtimeSessionRecord, track *realtimeOutputTrack, providerStatus nimillm.RealtimeResponseStatus, usage *runtimev1.UsageStats) {
	s.completeRealtimeResponseDetailed(record, track, providerStatus, usage, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, nil)
}

func (s *Service) completeRealtimeResponseDetailed(
	record *realtimeSessionRecord,
	track *realtimeOutputTrack,
	providerStatus nimillm.RealtimeResponseStatus,
	usage *runtimev1.UsageStats,
	failureReason runtimev1.ReasonCode,
	failureDiag *aidiagnostic.ExecutionDiagnostic,
) {
	if record == nil || track == nil {
		return
	}
	record.mu.Lock()
	if record.closed || track.requestTerminal || track.interrupted || track.interrupting {
		record.mu.Unlock()
		return
	}
	if record.selfUsageObserver != nil && usage != nil {
		record.selfUsageObserver(track.requestID, usage)
	}
	delete(record.requestsByResponse, track.providerResponseID)
	if record.pendingRequestID == track.requestID {
		record.pendingRequestID = ""
	}
	var publishErr error
	publish := func(event *runtimev1.AiRealtimeEvent) {
		if publishErr == nil {
			publishErr = s.publishRealtimeEventLocked(record, event)
		}
	}
	switch providerStatus {
	case nimillm.RealtimeResponseStatusCompleted:
		track.terminal = true
		track.requestTerminal = true
		publish(realtimeOutputTrackEvent(track, runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_COMPLETED, runtimev1.ReasonCode_ACTION_EXECUTED))
		publish(&runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_RequestTerminal{RequestTerminal: &runtimev1.AiRealtimeRequestTerminal{
			RequestId: track.requestID, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Usage: usage, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		}}})
	case nimillm.RealtimeResponseStatusCancelled:
		track.terminal, track.interrupted, track.requestTerminal = true, true, true
		publish(realtimeOutputTrackEvent(track, runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_INTERRUPTED, runtimev1.ReasonCode_AI_STREAM_BROKEN))
		publish(&runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_Failure{Failure: &runtimev1.AiRealtimeFailure{
			RequestId: track.requestID, OutputTrackId: track.outputTrackID, ReasonCode: runtimev1.ReasonCode_AI_STREAM_BROKEN,
			Diagnostic: realtimeFailureDiagnostic(record, &aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.Transport, Dialect: record.wireDialect}, "realtime response cancelled unexpectedly"),
		}}})
	case nimillm.RealtimeResponseStatusFailed:
		track.terminal, track.requestTerminal = true, true
		reason := failureReason
		if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			reason = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
		}
		diag := failureDiag
		if diag == nil {
			diag = &aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.UpstreamOrEngine, Dialect: record.wireDialect}
		}
		publish(realtimeOutputTrackEvent(track, runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_FAILED, reason))
		publish(&runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_Failure{Failure: &runtimev1.AiRealtimeFailure{
			RequestId: track.requestID, OutputTrackId: track.outputTrackID, ReasonCode: reason,
			Diagnostic: realtimeFailureDiagnostic(record, diag, "realtime response failed"),
		}}})
	default:
		record.mu.Unlock()
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
		return
	}
	record.mu.Unlock()
	s.handleRealtimePublishError(record, publishErr)
}

func (s *Service) publishRealtimeEvent(record *realtimeSessionRecord, event *runtimev1.AiRealtimeEvent) error {
	if record == nil || event == nil {
		return realtimecore.ErrClosed
	}
	record.mu.Lock()
	err := s.publishRealtimeEventLocked(record, event)
	record.mu.Unlock()
	s.handleRealtimePublishError(record, err)
	return err
}

func (s *Service) publishRealtimeEventLocked(record *realtimeSessionRecord, event *runtimev1.AiRealtimeEvent) error {
	if record == nil || event == nil || record.closed {
		return realtimecore.ErrClosed
	}
	record.nextSequence++
	event.Control = realtimeControlLocked(record, record.nextSequence, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, 0, "")
	_, err := record.stream.Publish(record.generation, event)
	return err
}

func (s *Service) handleRealtimePublishError(record *realtimeSessionRecord, err error) {
	if errors.Is(err, realtimecore.ErrSlowConsumer) {
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED, realtimecore.TerminalSlowConsumer)
	}
}

func (s *Service) terminalizeRealtimeSession(record *realtimeSessionRecord, reason runtimev1.ReasonCode, terminal realtimecore.TerminalReason) {
	if record == nil {
		return
	}
	record.mu.Lock()
	if record.closed {
		record.mu.Unlock()
		return
	}
	record.closed = true
	if record.terminalDone == nil {
		record.terminalDone = make(chan struct{})
	}
	if s.logger != nil {
		if terminal == realtimecore.TerminalCancelled || terminal == realtimecore.TerminalRuntimeShutdown || terminal == realtimecore.TerminalStaleGeneration {
			s.logger.Info("AI Realtime session terminal", "reason_code", reason.String(), "terminal_reason", string(terminal))
		} else {
			s.logger.Warn("AI Realtime session terminal", "reason_code", reason.String(), "terminal_reason", string(terminal))
		}
	}
	record.nextSequence++
	sequence := record.nextSequence
	lifecycle := runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_FAILED
	terminalReason := runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_OWNER_FAILED
	if terminal == realtimecore.TerminalCancelled || terminal == realtimecore.TerminalRuntimeShutdown {
		lifecycle = runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_CLOSED
		terminalReason = runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_CANCELLED
	}
	if terminal == realtimecore.TerminalCompleted {
		lifecycle = runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_CLOSED
		terminalReason = runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_COMPLETED
	}
	if terminal == realtimecore.TerminalRuntimeShutdown {
		terminalReason = runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_RUNTIME_SHUTDOWN
	}
	if terminal == realtimecore.TerminalSlowConsumer {
		terminalReason = runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_SLOW_CONSUMER
	}
	if terminal == realtimecore.TerminalStaleGeneration {
		lifecycle = runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_CLOSED
		terminalReason = runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_STALE_GENERATION
	}
	event := &runtimev1.AiRealtimeEvent{
		Control: realtimeControlLocked(record, sequence, lifecycle, terminalReason, ""),
		Event:   &runtimev1.AiRealtimeEvent_SessionTerminal{SessionTerminal: &runtimev1.AiRealtimeSessionTerminal{ReasonCode: reason, Usage: cloneRealtimeSessionUsage(record.continuousUsage)}},
	}
	record.mu.Unlock()
	markRealtimeAIObservationUnknown(record)
	if record.cancel != nil {
		record.cancel()
	}
	released := true
	if record.provider != nil {
		released = record.provider.Close() == nil
	}
	if record.driver != nil {
		record.driver.Close()
	}
	record.mu.Lock()
	record.closure = &runtimev1.AiRealtimeSessionClosure{LocalResourcesReleased: released, ProviderSessionClosed: record.providerSessionClosed}
	event.GetSessionTerminal().Closure = cloneRealtimeSessionClosure(record.closure)
	record.mu.Unlock()
	_ = record.stream.PublishTerminal(record.generation, event, terminal)
	record.mu.Lock()
	record.terminalControl = event.Control
	s.realtimeSessions.finish(record, event.Control)
	close(record.terminalDone)
	record.mu.Unlock()
}

// An account and App can have independent concurrent desktop and browser sessions.
func sameLiveRealtimeOwner(ctx context.Context, owner accountservice.LocalAppSessionID) bool {
	var sessionID accountservice.LocalAppSessionID
	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok {
		sessionID = decision.SessionID
		select {
		case <-decision.SessionInvalidated:
			return false
		default:
		}
	}
	return sessionID == owner
}

func (s *Service) authorizedRealtimeRecord(ctx context.Context, sessionID string, generation uint64) (*realtimeSessionRecord, error) {
	if s == nil || s.realtimeSessions == nil || strings.TrimSpace(sessionID) == "" || generation == 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	record, ok := s.realtimeSessions.get(sessionID)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND)
	}
	caller, err := realtimeAppCaller(ctx)
	if err != nil || caller.appID != record.appID || caller.accountNamespace != record.subjectUserID || !sameLiveRealtimeOwner(ctx, record.ownerSessionID) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	if generation != record.generation {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	return record, nil
}

func realtimeAppCaller(ctx context.Context) (appAIConfigCaller, error) {
	if caller, err := authenticatedAppAIConfigCaller(ctx); err == nil {
		return caller, nil
	}
	identity := authn.IdentityFromContext(ctx)
	appID := incomingAppID(ctx)
	if identity == nil {
		return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
	}
	caller, ok := exactAppAIConfigCaller(strings.TrimSpace(identity.SubjectUserID), appID)
	if !ok {
		return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
	}
	return caller, nil
}

func incomingAppID(ctx context.Context) string {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return ""
	}
	values := md.Get(metadataAppIDKey)
	if len(values) != 1 {
		return ""
	}
	return strings.TrimSpace(values[0])
}

func realtimeControl(record *realtimeSessionRecord, lifecycle runtimev1.RealtimeLifecycle, terminal runtimev1.RealtimeTerminalReason, hint string) *runtimev1.RealtimeControlStatus {
	if record == nil {
		return nil
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	return realtimeControlLocked(record, record.nextSequence, lifecycle, terminal, hint)
}

func realtimeControlLocked(record *realtimeSessionRecord, sequence uint64, lifecycle runtimev1.RealtimeLifecycle, terminal runtimev1.RealtimeTerminalReason, hint string) *runtimev1.RealtimeControlStatus {
	snapshot := record.stream.Snapshot()
	pressure := runtimev1.RealtimeBackpressureState_REALTIME_BACKPRESSURE_STATE_NORMAL
	if snapshot.Backpressure == realtimecore.BackpressurePressured {
		pressure = runtimev1.RealtimeBackpressureState_REALTIME_BACKPRESSURE_STATE_PRESSURED
	} else if snapshot.Backpressure == realtimecore.BackpressureBlocked {
		pressure = runtimev1.RealtimeBackpressureState_REALTIME_BACKPRESSURE_STATE_BLOCKED
	}
	return &runtimev1.RealtimeControlStatus{
		RealtimeSessionId: record.sessionID, ChannelId: record.channelID,
		AdapterKind: runtimev1.RealtimeAdapterKind_REALTIME_ADAPTER_KIND_AI,
		Lifecycle:   lifecycle, Generation: record.generation, Sequence: sequence, CorrelationId: record.correlationID,
		Backpressure: pressure, BufferedItems: uint32(snapshot.BufferedItems), BufferCapacity: aiRealtimeEventCapacity,
		TerminalReason: terminal, ActionHint: hint, OccurredAt: timestamppb.New(time.Now().UTC()),
	}
}

func cloneRealtimeAudioFormat(value *runtimev1.AiRealtimeAudioFormat) *runtimev1.AiRealtimeAudioFormat {
	if value == nil {
		return nil
	}
	cloned, _ := proto.Clone(value).(*runtimev1.AiRealtimeAudioFormat)
	return cloned
}

func realtimeDriverError(err error) error {
	if err == nil {
		return nil
	}
	if diagErr, ok := aidiagnostic.FromError(err); ok {
		return aidiagnostic.ToGRPCError(diagErr)
	}
	if _, typed := grpcerr.ExtractReasonCode(err); typed {
		return err
	}
	var formatError *nimillm.RealtimeInputFormatError
	if errors.As(err, &formatError) && (formatError.ExpectedSampleRateHz == 16000 || formatError.ExpectedSampleRateHz == 24000) {
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED, err, grpcerr.ReasonOptions{Message: formatError.Error()})
	}
	return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
}

func realtimePublishError(err error) error {
	if errors.Is(err, realtimecore.ErrSlowConsumer) {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	if errors.Is(err, realtimecore.ErrStaleGeneration) || errors.Is(err, realtimecore.ErrClosed) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
}

func reasonCodeOr(err error, fallback runtimev1.ReasonCode) runtimev1.ReasonCode {
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		return reason
	}
	return fallback
}

func (s *Service) ShutdownRealtime() {
	if s == nil || s.realtimeSessions == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s.closeVisualSessions(ctx)
	for _, record := range s.realtimeSessions.all() {
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED, realtimecore.TerminalRuntimeShutdown)
	}
	if s.videoSessions != nil {
		for _, record := range s.videoSessions.all() {
			_ = s.terminateVideoSession(record, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED, realtimecore.TerminalRuntimeShutdown)
			s.videoSessions.remove(record.id)
		}
	}
}

// Start every provider close before waiting so one slow session cannot consume
// another session's opportunity to send its hangup.
func (s *Service) closeVisualSessions(ctx context.Context) {
	var closes sync.WaitGroup
	s.visualSessions.Range(func(key, value any) bool {
		s.visualSessions.Delete(key)
		closes.Go(func() { _, _ = value.(*visualSessionRecord).control.Close(ctx) })
		return true
	})
	done := make(chan struct{})
	go func() { closes.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}
