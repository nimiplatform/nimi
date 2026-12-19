package runtimeagent

import (
	"context"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"strings"
	"testing"
	"time"
)

func TestBodyToolContinuationAcrossModelSteps(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	in := BodyStepRuntimeInput{AccountID: "user-1", CallerAppID: "example.app", AgentBinding: testRuntimeAgentLocalRef("agent-alpha"), WorkSessionRef: "work-a",
		Purpose: runtimev1.BodyStepPurpose_BODY_STEP_PURPOSE_INFERENCE, CanonicalMessages: []*runtimev1.BodyWorkingMessage{{Role: "user", ContentJson: `"check the draft"`}}}
	carrier := &runtimev1.ReasoningContinuityCarrier{Kind: "test.opaque", Version: 1, Payload: []byte("opaque-fixture")}
	call := &runtimev1.ToolCall{Id: "c1", Name: "inspect", ArgumentsJson: "{}"}
	count := 0
	svc.SetPublicChatTurnExecutor(stubPublicChatTurnExecutor{stream: func(_ context.Context, req *PublicChatTurnExecutionRequest, emit func(*runtimev1.StreamScenarioEvent) error) error {
		count++
		send := func(d *runtimev1.ScenarioStreamDelta) error {
			return emit(&runtimev1.StreamScenarioEvent{EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA, Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: d}})
		}
		if count == 1 {
			if err := send(runtimeAgentReasoningContinuityStreamDelta(0, carrier)); err != nil {
				return err
			}
			return send(runtimeAgentToolCallStreamDelta(1, call))
		}
		items := req.Messages[1].GetTurnItems()
		if count == 3 {
			if len(items) != 2 || !proto.Equal(items[0].GetOutput().GetReasoningContinuity(), carrier) || !proto.Equal(items[1].GetOutput().GetToolCall(), call) {
				t.Fatalf("tool exchange lost carrier on step %d", count)
			}
		} else if len(items) != 1 || items[0].GetOutput().GetToolCall() == nil {
			t.Fatalf("state leaked on step %d", count)
		}
		return send(runtimeAgentTextStreamDelta("done"))
	}})
	result, err := svc.ExecuteAgentBodyStep(context.Background(), in, BodyStepRuntimeCallbacks{})
	if err != nil || len(result.IssuedToolCalls) != 1 || strings.Contains(result.AssistantText, "opaque") || result.IssuedToolCalls[0].GetArgumentsJson() != "{}" {
		t.Fatalf("first step: %v", err)
	}
	in.CanonicalMessages = append(in.CanonicalMessages, &runtimev1.BodyWorkingMessage{Role: "assistant", ContentJson: `[{"type":"toolCall","id":"c1","name":"inspect","arguments":{}}]`}, &runtimev1.BodyWorkingMessage{Role: "tool", ToolCallId: "c1", ToolName: "inspect", ContentJson: `"receipt"`})
	for _, id := range []string{"work-b", "work-a", "work-a"} {
		in.WorkSessionRef = id
		if _, err = svc.ExecuteAgentBodyStep(context.Background(), in, BodyStepRuntimeCallbacks{}); err != nil {
			t.Fatal(err)
		}
	}
	if count != 4 {
		t.Fatal("missing turn")
	}
}
func TestBodyCompactionPreservesLeadingCarrierForKeptTool(t *testing.T) {
	s := newRuntimeAgentServiceForPublicChatTest(t)
	in := BodyStepRuntimeInput{AccountID: "user-1", CallerAppID: "example.app", CallerSubject: "registration-a",
		AgentBinding: testRuntimeAgentLocalRef("agent-alpha"), WorkSessionRef: "tail",
		Purpose:           runtimev1.BodyStepPurpose_BODY_STEP_PURPOSE_INFERENCE,
		CanonicalMessages: []*runtimev1.BodyWorkingMessage{{Role: "user", ContentJson: `"check"`}}}
	carrier := &runtimev1.ReasoningContinuityCarrier{Kind: "test.opaque", Version: 1, Payload: []byte("ordered")}
	call := &runtimev1.ToolCall{Id: "first", Name: "inspect", ArgumentsJson: "{}"}
	step := 0
	s.SetPublicChatTurnExecutor(stubPublicChatTurnExecutor{stream: func(_ context.Context, req *PublicChatTurnExecutionRequest, emit func(*runtimev1.StreamScenarioEvent) error) error {
		step++
		send := func(d *runtimev1.ScenarioStreamDelta) error {
			return emit(&runtimev1.StreamScenarioEvent{EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA, Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: d}})
		}
		if step == 1 {
			if err := send(runtimeAgentReasoningContinuityStreamDelta(0, carrier)); err != nil {
				return err
			}
			if err := send(runtimeAgentTextStreamDelta("checking")); err != nil {
				return err
			}
			return send(runtimeAgentToolCallStreamDelta(2, call))
		}
		if step == 3 {
			items := req.Messages[1].GetTurnItems()
			if len(items) != 3 || !proto.Equal(items[0].GetOutput().GetReasoningContinuity(), carrier) ||
				items[1].GetOutput().GetText().GetText() != "checking" || !proto.Equal(items[2].GetOutput().GetToolCall(), call) {
				t.Fatal("carrier or original item ordering lost after compaction")
			}
		}
		return send(runtimeAgentTextStreamDelta("done"))
	}})
	execute := func() {
		if _, err := s.ExecuteAgentBodyStep(context.Background(), in, BodyStepRuntimeCallbacks{}); err != nil {
			t.Fatal(err)
		}
	}
	execute()
	in.CanonicalMessages = append(in.CanonicalMessages,
		&runtimev1.BodyWorkingMessage{Role: "assistant", ContentJson: `[{"type":"text","text":"checking"},{"type":"toolCall","id":"first","name":"inspect","arguments":{}}]`},
		&runtimev1.BodyWorkingMessage{Role: "tool", ToolCallId: "first", ToolName: "inspect", ContentJson: `"complete"`})
	in.Purpose = runtimev1.BodyStepPurpose_BODY_STEP_PURPOSE_COMPACTION
	execute()
	in.Purpose = runtimev1.BodyStepPurpose_BODY_STEP_PURPOSE_INFERENCE
	execute()
	if step != 3 {
		t.Fatalf("ran %d steps", step)
	}
}

func TestBodyToolContinuationCannotCrossRoutesOrCaller(t *testing.T) {
	s := &Service{}
	key := bodyReplayKey{"a", "agent", "work", "app-a", "one"}
	binding := publicChatExecutionBinding{ProviderID: "provider", ConnectorID: "a", ModelID: "one"}
	round, _ := s.resumeBodyTools(key, binding, nil)
	round.calls["id"] = bodyCallState{name: "inspect", carriers: []*runtimev1.ReasoningContinuityCarrier{{Kind: "fixture", Version: 1, Payload: []byte{1}}}}
	s.finishBodyTools(key, round, true)
	messages := []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: parseAssistantBodyTurnItems(`[{"type":"toolCall","id":"id","name":"inspect","arguments":{}}]`)}}
	other := key
	other.subject = "two"
	if _, err := s.resumeBodyTools(other, binding, messages); err != nil || len(messages[0].TurnItems) != 1 {
		t.Fatal("second registration of same app saw the first registration's carrier")
	}
	other = key
	other.app = "app-b"
	if _, err := s.resumeBodyTools(other, binding, messages); err != nil || len(messages[0].TurnItems) != 1 {
		t.Fatal("foreign caller saw state")
	}
	binding.ConnectorID = "b"
	if _, err := s.resumeBodyTools(key, binding, messages); err == nil {
		t.Fatal("changed route must not receive opaque carriers")
	}
}

func TestBodyToolReplayEvictsExpiredOnLookupAndClearsOnAgentTermination(t *testing.T) {
	s := &Service{}
	key := bodyReplayKey{"acc-1", "agent-1", "work-1", "app-a", "subj-1"}
	otherAgent := bodyReplayKey{"acc-1", "agent-2", "work-1", "app-a", "subj-1"}
	binding := publicChatExecutionBinding{ProviderID: "provider", ConnectorID: "c1", ModelID: "m1"}

	round, err := s.resumeBodyTools(key, binding, nil)
	if err != nil {
		t.Fatal(err)
	}
	round.calls["call-1"] = bodyCallState{name: "inspect", carriers: []*runtimev1.ReasoningContinuityCarrier{{Kind: "fixture", Version: 1, Payload: []byte{1}}}}
	s.finishBodyTools(key, round, true)

	// Mark entry expired (> 1h) without running finishBodyTools on any other session.
	s.mu.Lock()
	s.bodyReplay[key].touched = time.Now().Add(-2 * time.Hour)
	s.mu.Unlock()

	messages := []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: parseAssistantBodyTurnItems(`[{"type":"toolCall","id":"call-1","name":"inspect","arguments":{}}]`)}}
	next, err := s.resumeBodyTools(key, binding, messages)
	if err != nil {
		t.Fatalf("expired entry must be deterministically evicted on lookup, got %v", err)
	}
	if len(next.calls) != 0 || len(messages[0].TurnItems) != 1 {
		t.Fatalf("expired carrier was unexpectedly replayed: calls=%d items=%d", len(next.calls), len(messages[0].TurnItems))
	}
	s.mu.RLock()
	_, stillPresent := s.bodyReplay[key]
	s.mu.RUnlock()
	if stillPresent {
		t.Fatal("expired entry remained in s.bodyReplay after resumeBodyTools")
	}

	// Verify agent termination clears only the terminated agent's entries.
	s.finishBodyTools(key, round, true)
	otherRound := &bodyToolRound{route: round.route, calls: map[string]bodyCallState{"call-2": {name: "inspect"}}}
	s.finishBodyTools(otherAgent, otherRound, true)
	s.notifyAgentTerminated(context.Background(), "acc-1", "agent-1")

	s.mu.RLock()
	_, terminatedExists := s.bodyReplay[key]
	_, survivingExists := s.bodyReplay[otherAgent]
	s.mu.RUnlock()
	if terminatedExists || !survivingExists {
		t.Fatalf("terminatedExists=%v survivingExists=%v, want false/true", terminatedExists, survivingExists)
	}
}
