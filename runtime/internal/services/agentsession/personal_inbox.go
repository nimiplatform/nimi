package agentsession

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
)

func isPersonalInbox(rec *runtimev1.WorkSessionRecord) bool {
	return rec.GetPublisherScopeKey() == personalScopeKey && rec.GetSessionKind() == "general_inbox" &&
		rec.GetOwnerBodyKind() == "brain" && rec.GetTrustTier() == "trusted"
}

func (s *Service) canReadBrainEvents(ctx context.Context, decision accountservice.LocalAppCallerDecision, row *sessionRow, personalOnly bool) bool {
	if personalOnly {
		return !row.ContentRestricted && isPersonalInbox(row.Record)
	}
	return (row.Record.GetPublisherScopeKey() != personalScopeKey || isPersonalInbox(row.Record)) && s.canRouteToSession(ctx, decision, row)
}

// The two publishers can use the same request ID in the same inbox. Give the
// committed user event a distinct, reproducible ID for exact stop and replay.
func personalTurnRef(decision accountservice.LocalAppCallerDecision, ref, requestID string) string {
	key, _ := json.Marshal([]string{ref, decision.AccountID, decision.RegisteredAppSubject, requestID})
	return "ev_" + sha256HexString(string(key))
}

func projectInboxHistory(events []*runtimev1.BrainSessionEventEnvelope) []*runtimev1.BrainSessionEventEnvelope {
	var history []*runtimev1.BrainSessionEventEnvelope
	for _, event := range events {
		if projected := projectInboxEvent(event); projected != nil {
			history = append(history, projected)
		}
	}
	return history
}

// An earlier question may be dismissed or belong to another terminal. A
// sequence watermark alone cannot describe the turns shown for handoff.
func selectedInboxHistory(events []*runtimev1.BrainSessionEventEnvelope, refs []string) []*runtimev1.BrainSessionEventEnvelope {
	var selected []*runtimev1.BrainSessionEventEnvelope
	var current string
	for _, event := range projectInboxHistory(events) {
		switch event.EventType {
		case "user_message":
			current = ""
			if len(refs) > 0 && event.EventId == refs[0] {
				current, refs = refs[0], refs[1:]
				selected = append(selected, event)
			}
		case "assistant_message":
			var message struct {
				TurnRef string `json:"turnRef"`
			}
			if current != "" && json.Unmarshal([]byte(event.PayloadJson), &message) == nil && message.TurnRef == current {
				selected = append(selected, event)
			}
		}
	}
	return selected
}

func (turn brainTurnCancelEntry) stoppedEvent() *runtimev1.BrainSessionEventEnvelope {
	raw, _ := json.Marshal(map[string]string{"requestId": turn.requestID, "turnRef": turn.turnRef})
	return &runtimev1.BrainSessionEventEnvelope{EventType: "turn_stopped", PayloadJson: string(raw)}
}

func (s *Service) stopBrainTurn(ctx context.Context, accountID string, rec *runtimev1.WorkSessionRecord, expected string, personalOnly bool) (bool, error) {
	ref := rec.WorkSessionRef
	expected = strings.TrimSpace(expected)
	if !isPersonalInbox(rec) {
		return s.cancelBrainTurnExpected(ref, expected), nil
	}
	release, err := s.lockSessionStepContext(ctx, "inbox:"+rec.AgentBinding)
	if err != nil {
		return false, err
	}
	defer release()
	s.mu.Lock()
	turn, ok := s.brainTurnCancels[ref]
	s.mu.Unlock()
	if !ok || (personalOnly && expected != turn.turnRef) || (!personalOnly && expected != "" && expected != turn.requestID) {
		return false, nil
	}
	stopped := turn.stoppedEvent()
	event, err := s.store.AppendBrainEvent(ctx, accountID, ref, stopped.EventType, stopped.PayloadJson, s.now().UTC())
	if err != nil {
		return false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	s.cancelBrainTurn(ref)
	s.notifyBrainEventSubscribers(event, 0)
	s.notifyOverviewChange(accountID, []*runtimev1.WorkSessionRecord{rec}, nil)
	return true, nil
}

func (s *Service) personalInboxReceipt(ctx context.Context, decision accountservice.LocalAppCallerDecision, receipt *runtimev1.RouteAndSubmitInputResponse, row *sessionRow, requestID string) (*runtimev1.RouteAndSubmitInputResponse, error) {
	if receipt.Deduplicated {
		current, err := s.store.GetSession(ctx, decision.AccountID, receipt.ResolvedWorkSessionRef)
		if err != nil && !errors.Is(err, errSessionNotFound) {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		row = current
	}
	if row == nil || !s.canReadBrainEvents(ctx, decision, row, true) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	turnRef := personalTurnRef(decision, receipt.ResolvedWorkSessionRef, requestID)
	return &runtimev1.RouteAndSubmitInputResponse{
		Outcome:                receipt.Outcome,
		ResolvedWorkSessionRef: receipt.ResolvedWorkSessionRef,
		SessionKind:            receipt.SessionKind,
		Deduplicated:           receipt.Deduplicated,
		WorkSessionRecord:      s.projectPersonalSession(ctx, decision, row, nil),
		TurnRef:                &turnRef,
	}, nil
}

// History and live subscriptions share the same projection. Neither forwards
// attachment paths, private error text, moved-to anchors or opaque JSON.
func projectInboxEvent(event *runtimev1.BrainSessionEventEnvelope) *runtimev1.BrainSessionEventEnvelope {
	var payload struct {
		RequestID  string `json:"requestId"`
		TurnRef    string `json:"turnRef"`
		Text       string `json:"text"`
		Delta      string `json:"delta"`
		ReasonCode string `json:"reasonCode"`
	}
	if event.MovedToWorkSessionRef != "" || json.Unmarshal([]byte(event.PayloadJson), &payload) != nil {
		return nil
	}
	fields := map[string]string{"requestId": payload.RequestID, "turnRef": payload.TurnRef}
	switch event.EventType {
	case "user_message":
		fields["turnRef"] = event.EventId
		fields["text"] = payload.Text
	case "assistant_message":
		fields["text"] = payload.Text
	case "text_delta":
		fields["delta"] = payload.Delta
	case "turn_error":
		if _, known := runtimev1.ReasonCode_value[payload.ReasonCode]; known {
			fields["reasonCode"] = payload.ReasonCode
		}
	case "turn_stopped":
	default:
		return nil
	}
	if fields["turnRef"] == "" || fields["requestId"] == "" {
		return nil
	}
	raw, _ := json.Marshal(fields)
	return &runtimev1.BrainSessionEventEnvelope{
		WorkSessionRef: event.WorkSessionRef, Seq: event.Seq, EventId: event.EventId,
		EventType: event.EventType, PayloadJson: string(raw), CreatedAt: event.CreatedAt,
	}
}
