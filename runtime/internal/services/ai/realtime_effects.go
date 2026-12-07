package ai

import (
	"context"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/realtimecore"
	"google.golang.org/grpc/codes"
)

func (s *Service) sendRealtimeEffect(record *realtimeSessionRecord, effect nimillm.RealtimeCodecEffect) error {
	for _, wire := range effect.OutboundFrames {
		if err := record.provider.Send(record.ctx, wire); err != nil {
			return err
		}
	}
	if effect.AwaitNativeStop && s.logger != nil {
		s.logger.Info("AI Realtime native cancel sent", "realtime_session_id", record.sessionID, "response_key", effect.ResponseKey, "wires_sent", len(effect.OutboundFrames))
	}
	if effect.BindInputKey != "" && !bindRealtimeInputIdentity(record, effect.BindInputKey) {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	for _, event := range effect.Events {
		if s.projectRealtimeProviderEvent(record, event) {
			return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-gemini-native
// @nimi-authority: rule.nimi.runtime.ai-provider.r116
func (s *Service) finishRealtimeNativeStop(ctx context.Context, record *realtimeSessionRecord, track *realtimeOutputTrack, key string) error {
	waitCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	stopWaiter, ok := record.driver.(nimillm.RealtimeStopWaiter)
	if !ok {
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	result, err := stopWaiter.WaitNativeStop(waitCtx, key)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("AI Realtime native stop unconfirmed", "realtime_session_id", record.sessionID, "error", err)
		}
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, realtimecore.TerminalOwnerFailed)
		return realtimeDriverError(err)
	}
	if s.logger != nil {
		s.logger.Info("AI Realtime native stop observed", "realtime_session_id", record.sessionID, "status", result.Status, "control_observation", result.Observation)
	}
	if result.Status == nimillm.RealtimeResponseStatusCompleted || result.Status == nimillm.RealtimeResponseStatusCancelled {
		finishRealtimeAIObservation(record, key, result.Usage, result.Status)
	}
	record.mu.Lock()
	if record.closed {
		record.mu.Unlock()
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	result.Usage = mergeRealtimeIntentionUsage(record.selfUsage, result.Usage)
	record.selfUsage = nil
	if record.selfUsageObserver != nil && result.Usage != nil {
		record.selfUsageObserver(track.requestID, result.Usage)
	}
	track.interrupting = false
	if result.Status == nimillm.RealtimeResponseStatusCompleted {
		record.mu.Unlock()
		s.completeRealtimeResponse(record, track, result.Status, result.Usage)
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND)
	}
	if result.Status != nimillm.RealtimeResponseStatusCancelled {
		record.mu.Unlock()
		s.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_OUTPUT_INVALID, realtimecore.TerminalOwnerFailed)
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	track.terminal, track.interrupted, track.requestTerminal = true, true, true
	delete(record.requestsByResponse, key)
	if record.pendingRequestID == track.requestID {
		record.pendingRequestID = ""
	}
	err = s.publishRealtimeEventLocked(record, realtimeOutputTrackEvent(track, runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_INTERRUPTED, runtimev1.ReasonCode_ACTION_EXECUTED))
	record.mu.Unlock()
	s.handleRealtimePublishError(record, err)
	return err
}
