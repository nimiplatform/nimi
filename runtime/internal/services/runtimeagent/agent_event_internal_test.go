package runtimeagent

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/durationpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestAgentEventJSONRoundTripAllDetails(t *testing.T) {
	t.Parallel()

	observedAt := timestamppb.New(time.Date(2026, 12, 6, 12, 34, 56, 789000000, time.UTC))
	cases := []struct {
		name      string
		detailKey string
		event     *agentEvent
	}{
		{
			name:      "lifecycle",
			detailKey: "lifecycle",
			event: &agentEvent{
				EventType:        agentEventTypeLifecycle,
				Sequence:         11,
				AgentId:          "local-agent:lifecycle",
				Timestamp:        observedAt,
				LocalAgentRef:    "local-agent:lifecycle",
				OwnerUserId:      "user-1",
				RuntimeSourceRef: "source-1",
				Detail: &agentEventLifecycle{Lifecycle: &agentLifecycleEventDetail{
					PreviousStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_UNSPECIFIED,
					CurrentStatus:  runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
				}},
			},
		},
		{
			name:      "hook",
			detailKey: "hook",
			event: &agentEvent{
				EventType:        agentEventTypeHook,
				Sequence:         12,
				AgentId:          "local-agent:hook",
				Timestamp:        observedAt,
				LocalAgentRef:    "local-agent:hook",
				OwnerUserId:      "user-1",
				RuntimeSourceRef: "source-2",
				Detail: &agentEventHook{Hook: &agentHookEventDetail{
					Family: hookAdmissionStatePending,
					Intent: &hookIntent{
						IntentId:             "intent-1",
						AgentId:              "local-agent:hook",
						ConversationAnchorId: "anchor-1",
						OriginatingTurnId:    "turn-1",
						OriginatingStreamId:  "stream-1",
						TriggerFamily:        hookTriggerFamilyTime,
						TriggerDetail: &hookTriggerDetail{
							Detail: &hookTriggerDetailTime{
								Time: &hookTriggerTimeDetail{Delay: durationpb.New(5 * time.Second)},
							},
						},
						Effect:         hookEffectFollowUpTurn,
						AdmissionState: hookAdmissionStatePending,
						NotBefore:      observedAt,
						Reason:         "follow up",
						PublicPurpose:  "check back in",
					},
					ObservedAt: observedAt,
					ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
					Message:    "scheduled",
				}},
			},
		},
		{
			name:      "budget",
			detailKey: "budget",
			event: &agentEvent{
				EventType:        agentEventTypeBudget,
				Sequence:         13,
				AgentId:          "local-agent:budget",
				Timestamp:        observedAt,
				LocalAgentRef:    "local-agent:budget",
				OwnerUserId:      "user-1",
				RuntimeSourceRef: "source-3",
				Detail: &agentEventBudget{Budget: &agentBudgetEventDetail{
					BudgetExhausted: true,
					RemainingTokens: 42,
					WindowStartedAt: observedAt,
				}},
			},
		},
		{
			name:      "state",
			detailKey: "state",
			event: &agentEvent{
				EventType:        agentEventTypeState,
				Sequence:         14,
				AgentId:          "local-agent:state",
				Timestamp:        observedAt,
				LocalAgentRef:    "local-agent:state",
				OwnerUserId:      "user-1",
				RuntimeSourceRef: "source-4",
				Detail: &agentEventState{State: &agentStateEventDetail{
					Family:                agentStateEventFamilyStatusTextChanged,
					CurrentStatusText:     "focused",
					PreviousStatusText:    "idle",
					HasPreviousStatusText: true,
					CurrentPosture: &agentPostureProjection{
						ActionFamily:  "converse",
						InterruptMode: "soft",
					},
				}},
			},
		},
		{
			name:      "presentation",
			detailKey: "presentation",
			event: &agentEvent{
				EventType:        agentEventTypePresentation,
				Sequence:         15,
				AgentId:          "local-agent:presentation",
				Timestamp:        observedAt,
				LocalAgentRef:    "local-agent:presentation",
				OwnerUserId:      "user-1",
				RuntimeSourceRef: "source-5",
				Detail: &agentEventPresentation{Presentation: &agentPresentationEventDetail{
					Family:               agentPresentationEventFamilyVoiceTimingReady,
					ConversationAnchorId: "anchor-1",
					TurnId:               "turn-1",
					StreamId:             "stream-1",
					MessageId:            "msg-1",
					ArtifactSequence:     7,
					ArtifactComplete:     true,
					VoiceTimingPhase:     agentVoiceTimingPhaseActive,
					DurationMs:           1250,
				}},
			},
		},
		{
			name:      "proactive",
			detailKey: "proactive",
			event: &agentEvent{
				EventType:        agentEventTypeProactive,
				Sequence:         16,
				AgentId:          "local-agent:proactive",
				Timestamp:        observedAt,
				LocalAgentRef:    "local-agent:proactive",
				OwnerUserId:      "user-1",
				RuntimeSourceRef: "source-6",
				Detail: &agentEventProactive{Proactive: &runtimev1.AgentProactiveEventDetail{
					Family:            runtimev1.AgentProactiveEventFamily_AGENT_PROACTIVE_EVENT_FAMILY_SUPPRESSED,
					SuppressionReason: runtimev1.AgentProactiveSuppressionReason_AGENT_PROACTIVE_SUPPRESSION_REASON_QUIET_HOURS_ACTIVE,
					ObservedAt:        observedAt,
				}},
			},
		},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			raw, err := marshalAgentEventJSON(tc.event)
			if err != nil {
				t.Fatalf("marshalAgentEventJSON: %v", err)
			}

			var wire map[string]json.RawMessage
			if err := json.Unmarshal(raw, &wire); err != nil {
				t.Fatalf("json.Unmarshal wire: %v", err)
			}
			for _, key := range []string{"eventType", "sequence", "agentId", "timestamp", "localAgentRef", "ownerUserId", "runtimeSourceRef", tc.detailKey} {
				if _, ok := wire[key]; !ok {
					t.Fatalf("expected canonical key %q in %s", key, string(raw))
				}
			}
			if !strings.HasPrefix(string(wire["sequence"]), `"`) {
				t.Fatalf("expected canonical uint64 sequence encoded as string, got %s", string(wire["sequence"]))
			}

			decoded := &agentEvent{AgentId: "stale-value-must-reset"}
			if err := unmarshalAgentEventJSON(raw, decoded); err != nil {
				t.Fatalf("unmarshalAgentEventJSON: %v", err)
			}
			if !agentEventsEqual(tc.event, decoded) {
				t.Fatalf("round-trip mismatch:\nwant=%#v\ngot=%#v", tc.event, decoded)
			}

			cloned := cloneAgentEvent(tc.event)
			if !agentEventsEqual(tc.event, cloned) {
				t.Fatalf("clone mismatch:\nwant=%#v\ngot=%#v", tc.event, cloned)
			}
			cloned.AgentId = "mutated"
			if agentEventsEqual(tc.event, cloned) {
				t.Fatal("mutated clone unexpectedly compared equal")
			}
		})
	}
}

func TestAgentEventUnmarshalFailClosed(t *testing.T) {
	t.Parallel()

	// Nil getters must never panic.
	var nilEvent *agentEvent
	if nilEvent.GetEventType() != agentEventTypeUnspecified ||
		nilEvent.GetSequence() != 0 ||
		nilEvent.GetAgentId() != "" ||
		nilEvent.GetTimestamp() != nil ||
		nilEvent.GetLocalAgentRef() != "" ||
		nilEvent.GetOwnerUserId() != "" ||
		nilEvent.GetRuntimeSourceRef() != "" ||
		nilEvent.GetDetail() != nil ||
		nilEvent.GetLifecycle() != nil ||
		nilEvent.GetHook() != nil ||
		nilEvent.GetBudget() != nil ||
		nilEvent.GetState() != nil ||
		nilEvent.GetPresentation() != nil ||
		nilEvent.GetProactive() != nil {
		t.Fatal("nil agentEvent getters returned non-zero values")
	}

	sample := &agentEvent{EventType: agentEventTypeState, Sequence: 1}
	if !agentEventsEqual(nil, nil) || agentEventsEqual(nil, sample) || agentEventsEqual(sample, nil) {
		t.Fatal("nil equality mismatch")
	}

	// Fail closed on non-canonical or malformed inputs (no snake_case aliases,
	// no numeric enum fallback, no numeric uint64 fallback).
	invalidPayloads := []string{
		`null`,
		`[]`,
		`{"unknownField":true}`,
		`{"event_type":"AGENT_EVENT_TYPE_STATE"}`,
		`{"agent_id":"a1"}`,
		`{"local_agent_ref":"ref1"}`,
		`{"owner_user_id":"u1"}`,
		`{"runtime_source_ref":"src1"}`,
		`{"eventType":4}`,
		`{"sequence":99}`,
		`{"eventType":"UNKNOWN_ENUM"}`,
		`{"eventType":"AGENT_EVENT_TYPE_STATE","eventType":"AGENT_EVENT_TYPE_STATE"}`,
		`{"state":{},"budget":{}}`,
		`{"sequence":"-1"}`,
		`{}{}`,
	}
	for _, payload := range invalidPayloads {
		var target agentEvent
		if err := unmarshalAgentEventJSON([]byte(payload), &target); err == nil {
			t.Fatalf("expected error for invalid payload %s, got %#v", payload, target)
		}
	}
	if err := unmarshalAgentEventJSON([]byte(`{}`), nil); err == nil {
		t.Fatal("expected error for nil unmarshal target")
	}
}
