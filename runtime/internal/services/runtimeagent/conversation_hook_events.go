package runtimeagent

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
	"strings"
	"time"
)

// hookExecutionOutcome is the internal hook admission transition payload
// replacing the retired public protobuf message HookExecutionOutcome.
type hookExecutionOutcome struct {
	Intent     *hookIntent
	ObservedAt *timestamppb.Timestamp
	ReasonCode runtimev1.ReasonCode
	Message    string
	Reason     string
}

// hookEventAt emits a `runtime.agent.hook.*` projection event through the
// internal agentEvent stream. Per K-AGCORE-042 / hook_envelope the envelope
// requires `agent_id`; origin linkage (conversation_anchor_id /
// originating_turn_id / originating_stream_id) is carried inside the
// HookIntent when present and is never fabricated when absent. `family` is the
// first-class public seam discriminator mapping 1:1 to `runtime.agent.hook.
// {intent_proposed|pending|rejected|running|completed|failed|canceled|
// rescheduled}`. HookIntent inside the detail carries the admitted vocabulary
// (`intent_id`, `trigger_family`, `trigger_detail`, `effect`,
// `admission_state`).
func hookEventAt(agentID string, outcome *hookExecutionOutcome, observedAt time.Time) *agentEvent {
	var detail *agentHookEventDetail
	if outcome != nil {
		detail = &agentHookEventDetail{
			Family:     outcome.Intent.GetAdmissionState(),
			Intent:     cloneHookIntent(outcome.Intent),
			ObservedAt: cloneTimestamp(outcome.ObservedAt),
			ReasonCode: outcome.ReasonCode,
			Message:    strings.TrimSpace(outcome.Message),
			Reason:     strings.TrimSpace(outcome.Reason),
		}
		if detail.ObservedAt == nil {
			detail.ObservedAt = timestamppb.New(observedAt.UTC())
		}
	} else {
		detail = &agentHookEventDetail{
			ObservedAt: timestamppb.New(observedAt.UTC()),
		}
	}
	return &agentEvent{
		EventType: agentEventTypeHook,
		AgentId:   strings.TrimSpace(agentID),
		Timestamp: timestamppb.New(observedAt.UTC()),
		Detail: &agentEventHook{
			Hook: detail,
		},
	}
}
