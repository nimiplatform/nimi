package runtimeagent

import (
	"context"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/agentintent"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestRealtimeResultReplyPreservesEarlierSpeech(t *testing.T) {
	turn := &localAppAgentRealtimeTurn{}
	streamed := ""
	for _, output := range []*runtimev1.AiRealtimeTextOutput{
		{OutputTrackId: "first", Text: "I have an idea."},
		{OutputTrackId: "first", Text: "I have an idea.", Final: true},
		{OutputTrackId: "result", Text: "I chose "},
		{OutputTrackId: "result", Text: "a sketchbook."},
		{OutputTrackId: "result", Text: "I chose a sketchbook.", Final: true},
	} {
		streamed += turn.appendText(output)
	}
	want := "I have an idea.\n\nI chose a sketchbook."
	if turn.text != want || streamed != want {
		t.Fatalf("speech replaced or repeated: saved=%q streamed=%q", turn.text, streamed)
	}
}

func TestAgentRealtimeInitialAndTurnContractsAllowOnlyThePrivateIntention(t *testing.T) {
	input := agentTurnContextTestInput(t, "personaCharacter")
	input.OutputContract = agentTurnOutputContractInput{ContractID: agentRealtimeOutputContractID, Version: agentRealtimeOutputContractV1, Instruction: agentRealtimeOutputInstruction}
	compiled, err := compileAgentTurnContext(input)
	if err != nil {
		t.Fatal(err)
	}
	last := compiled.ProviderPrompt.Messages[len(compiled.ProviderPrompt.Messages)-1]
	if last.Role != "system" || last.Content != agentRealtimeOutputInstruction {
		t.Fatal("Realtime output policy became caller context")
	}
	svc := newRuntimeAgentTestService(t)
	ref := "realtime-initial-policy"
	if _, err := materializeRealmSourceTestAgent(t, svc, context.Background(), &realmSourceTestAgentInput{Context: testRuntimeAgentIdentityContext(ref)}); err != nil {
		t.Fatal(err)
	}
	var resolved localAppAgentIdentity
	resolved.identity.LocalAgentRef = testRuntimeAgentLocalRef(ref)
	initial, err := svc.agentRealtimeInitialInstruction(context.Background(), resolved)
	if err != nil || !strings.Contains(initial, agentRealtimeOutputInstruction) {
		t.Fatalf("Open and per-turn intention contracts disagree: %v", err)
	}
}

type agentRealtimeExecutorStub struct {
	outputRequestID string
	onInterrupt     func()
	onClose         func()
	onCloseRequest  func(*runtimev1.CloseRealtimeSessionRequest)
	onControl       func(*runtimev1.SubmitRealtimeOwnerControlRequest)
	onAppend        func(*runtimev1.AppendRealtimeInputRequest) error
}

func (s agentRealtimeExecutorStub) ResetRuntimeAgentRealtimeContext(context.Context, string, string, uint64) error {
	return nil
}

func TestAgentRealtimePrivateTextFragmentsDoNotRejectIndependentReply(t *testing.T) {
	svc, session, decision, _ := prepareActiveAgentRealtimeTurnForTest(t, accountservice.LocalAppOperationAgentRealtimeInputAppend)
	raw := "<action>change</action>\n<activity_ref>not-a-native-call</activity_ref>\n<title>晨风留白小样</title>\n\n风从纸边经过。"
	var streamed strings.Builder
	for _, ch := range raw {
		streamed.WriteString(session.turn.appendText(&runtimev1.AiRealtimeTextOutput{OutputTrackId: "reply", Text: string(ch)}))
	}
	session.turn.appendText(&runtimev1.AiRealtimeTextOutput{OutputTrackId: "reply", Text: raw, Final: true})
	if got := streamed.String(); got != "风从纸边经过。" {
		t.Fatalf("private fragment leaked or prose buffered: %q", got)
	}
	if err := svc.completeAgentRealtimeTurn(context.Background(), session, nil); err != nil {
		t.Fatal(err)
	}
	_, active, last, _, err := svc.snapshotPublicChatAnchorForCaller(decision.AppID, session.conversationAnchorID)
	if err != nil || active != nil || last == nil || last.Status != publicChatTurnStatusCompleted {
		t.Fatalf("ordinary reply did not complete and release its reservation: %+v %v", last, err)
	}
	svc.chatSurfaceMu.Lock()
	defer svc.chatSurfaceMu.Unlock()
	anchor := svc.chatAnchors[session.conversationAnchorID]
	if got := anchor.CommittedTranscript[len(anchor.CommittedTranscript)-1].AssistantText; got != "风从纸边经过。" {
		t.Fatalf("independent reply was not committed: %q", got)
	}
	for _, recovery := range anchor.Recoveries {
		if recovery.SelfIntention != nil {
			t.Fatal("text was parsed as an intention effect")
		}
	}
}

func TestAgentRealtimeOrdinaryTextDoesNotRequireStructuredFormatting(t *testing.T) {
	for _, text := range []string{"2 > 1，但风不必比较。", "```text\nhello\n```", "普通一句话"} {
		if got := realtimeReplyText(text); got != text {
			t.Fatalf("%q became %q", text, got)
		}
	}
}

func TestAgentRealtimeToolMarkupStopsOnlyItsAudioAndKeepsProse(t *testing.T) {
	for _, markup := range []string{
		`<invoke name="nimi_self_intention"><parameter name="action">change</parameter></invoke>`,
		`<function=nimi_self_intention><parameter=action>change</parameter></function></tool_call>`,
	} {
		svc, session, _, _ := prepareActiveAgentRealtimeTurnForTest(t, accountservice.LocalAppOperationAgentRealtimeInputAppend)
		request := session.turn.turn.TurnID
		textEvent := func(track, text string) {
			t.Helper()
			_, err := svc.projectAgentRealtimeEvent(context.Background(), session, agentRealtimeExecutorStub{}, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_TextOutput{TextOutput: &runtimev1.AiRealtimeTextOutput{RequestId: request, OutputTrackId: track, Text: text}}})
			if err != nil {
				t.Fatal(err)
			}
		}
		audioEvent := func(track string) *runtimev1.LocalAppAgentRealtimeEvent {
			t.Helper()
			out, err := svc.projectAgentRealtimeEvent(context.Background(), session, agentRealtimeExecutorStub{}, &runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_AudioFrame{AudioFrame: &runtimev1.AiRealtimeAudioFrameOutput{RequestId: request, OutputTrackId: track, FrameSequence: 1, Frame: []byte{1, 2}}}})
			if err != nil {
				t.Fatal(err)
			}
			return out
		}
		for _, ch := range markup {
			textEvent("private-reply", string(ch))
		}
		if got := audioEvent("private-reply"); got != nil {
			t.Fatal("recognized private output still reaches speaker")
		}
		textEvent("private-reply", "\n风从纸边经过。")
		if got := audioEvent("private-reply"); got != nil {
			t.Fatal("mixed audio resumed without a speech boundary")
		}
		if session.turn.visibleText != "风从纸边经过。" {
			t.Fatalf("ordinary text lost: %q", session.turn.visibleText)
		}
		textEvent("next-response", "2 < 3，云仍自由。")
		if got := audioEvent("next-response"); got == nil {
			t.Fatal("independent ordinary response audio was suppressed")
		}
		if err := svc.completeAgentRealtimeTurn(context.Background(), session, nil); err != nil {
			t.Fatal(err)
		}
		svc.chatSurfaceMu.Lock()
		anchor := svc.chatAnchors[session.conversationAnchorID]
		got := anchor.CommittedTranscript[len(anchor.CommittedTranscript)-1].AssistantText
		changed := false
		for _, recovery := range anchor.Recoveries {
			if recovery.SelfIntention != nil {
				changed = true
			}
		}
		svc.chatSurfaceMu.Unlock()
		if got != "风从纸边经过。\n\n2 < 3，云仍自由。" {
			t.Fatalf("canonical prose: %q", got)
		}
		if changed {
			t.Fatal("markup established an intention")
		}
	}
}

func (s agentRealtimeExecutorStub) OpenRuntimeAgentRealtime(context.Context, string, *runtimev1.OpenRealtimeSessionRequest) (*runtimev1.OpenRealtimeSessionResponse, error) {
	return &runtimev1.OpenRealtimeSessionResponse{}, nil
}

func (s agentRealtimeExecutorStub) RuntimeAgentRealtimeContext(context.Context, string, string, uint64) (agentintent.RealtimeContext, error) {
	return agentRealtimeTestContext(), nil
}

func agentRealtimeTestContext() agentintent.RealtimeContext {
	return agentintent.RealtimeContext{ModelID: "test-realtime", ProviderID: "test-provider", CatalogRevision: "test-catalog", ModelRevision: "test-model", ContextWindowTokens: 32768}
}

func (s agentRealtimeExecutorStub) AppendRuntimeAgentRealtimeInput(_ context.Context, _ string, req *runtimev1.AppendRealtimeInputRequest) (*runtimev1.AppendRealtimeInputResponse, error) {
	if s.onAppend != nil {
		if err := s.onAppend(req); err != nil {
			return nil, err
		}
	}
	return &runtimev1.AppendRealtimeInputResponse{}, nil
}

func (s agentRealtimeExecutorStub) SubmitRuntimeAgentRealtimeControl(_ context.Context, _ string, req *runtimev1.SubmitRealtimeOwnerControlRequest) (*runtimev1.SubmitRealtimeOwnerControlResponse, error) {
	if s.onControl != nil {
		s.onControl(req)
	}
	return &runtimev1.SubmitRealtimeOwnerControlResponse{}, nil
}

func (s agentRealtimeExecutorStub) RuntimeAgentRealtimeOutputRequestID(context.Context, string, string, uint64, string) (string, error) {
	return s.outputRequestID, nil
}

func (s agentRealtimeExecutorStub) InterruptRuntimeAgentRealtimeOutput(context.Context, string, *runtimev1.InterruptRealtimeOutputRequest, string) (*runtimev1.InterruptRealtimeOutputResponse, error) {
	if s.onInterrupt != nil {
		s.onInterrupt()
	}
	return &runtimev1.InterruptRealtimeOutputResponse{}, nil
}

func (s agentRealtimeExecutorStub) CloseRuntimeAgentRealtime(_ context.Context, _ string, req *runtimev1.CloseRealtimeSessionRequest) (*runtimev1.CloseRealtimeSessionResponse, error) {
	if s.onClose != nil {
		s.onClose()
	}
	if s.onCloseRequest != nil {
		s.onCloseRequest(req)
	}
	return &runtimev1.CloseRealtimeSessionResponse{}, nil
}

func (agentRealtimeExecutorStub) ClaimRuntimeAgentRealtimeEvents(context.Context, string, string, uint64) (<-chan *runtimev1.AiRealtimeEvent, func(), error) {
	return nil, func() {}, nil
}

func TestAgentRealtimeOutputInterruptRetainsReservationUntilDriverRelease(t *testing.T) {
	svc, session, decision, handle := prepareActiveAgentRealtimeTurnForTest(t, accountservice.LocalAppOperationAgentRealtimeOutputInterrupt)
	observedReleased := false
	svc.SetAgentRealtimeAIExecutor(agentRealtimeExecutorStub{outputRequestID: session.turn.turn.TurnID, onInterrupt: func() {
		_, active, _, _, err := svc.snapshotPublicChatAnchorForCaller(decision.AppID, session.conversationAnchorID)
		if err != nil {
			t.Fatalf("snapshot during interrupt: %v", err)
		}
		observedReleased = active != nil
	}})

	_, err := svc.InterruptLocalAppAgentRealtimeOutput(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision),
		&runtimev1.InterruptLocalAppAgentRealtimeOutputRequest{
			AgentHandle: handle, RealtimeSessionId: session.realtimeSessionID, Generation: session.generation,
			OutputTrackId: "output-1", InterruptAgentTurn: true,
		},
	)
	if err != nil {
		t.Fatalf("InterruptLocalAppAgentRealtimeOutput: %v", err)
	}
	if !observedReleased {
		t.Fatal("canonical reservation released before the neutral Driver completed interruption")
	}
	assertAgentRealtimeTurnReleased(t, svc, session, decision.AppID)
}

func TestAgentRealtimeStaleOutputCannotInterruptTheCurrentTurn(t *testing.T) {
	svc, session, decision, handle := prepareActiveAgentRealtimeTurnForTest(t, accountservice.LocalAppOperationAgentRealtimeOutputInterrupt)
	called := false
	svc.SetAgentRealtimeAIExecutor(agentRealtimeExecutorStub{outputRequestID: "older-turn", onInterrupt: func() { called = true }})
	_, err := svc.InterruptLocalAppAgentRealtimeOutput(accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision), &runtimev1.InterruptLocalAppAgentRealtimeOutputRequest{AgentHandle: handle, RealtimeSessionId: session.realtimeSessionID, Generation: session.generation, OutputTrackId: "older-track", InterruptAgentTurn: true})
	if err == nil || called {
		t.Fatal("stale output reached the Driver")
	}
	svc.chatSurfaceMu.Lock()
	interrupted := svc.chatTurns[session.turn.turn.TurnID].Interrupted
	svc.chatSurfaceMu.Unlock()
	if interrupted {
		t.Fatal("stale output fenced a replacement turn")
	}
}

func TestAgentRealtimeCloseCancelsPendingTurnAfterDriverRelease(t *testing.T) {
	svc, session, decision, handle := prepareActiveAgentRealtimeTurnForTest(t, accountservice.LocalAppOperationAgentRealtimeClose)
	closeCalled := false
	svc.SetAgentRealtimeAIExecutor(agentRealtimeExecutorStub{onClose: func() {
		closeCalled = true
		_, active, _, _, err := svc.snapshotPublicChatAnchorForCaller(decision.AppID, session.conversationAnchorID)
		if err != nil || active == nil {
			t.Fatal("close released the reservation before the Driver")
		}
	}})
	_, err := svc.CloseLocalAppAgentRealtime(accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision), &runtimev1.CloseLocalAppAgentRealtimeRequest{AgentHandle: handle, RealtimeSessionId: session.realtimeSessionID, Generation: session.generation})
	if err != nil || !closeCalled {
		t.Fatalf("explicit close: %v", err)
	}
	assertAgentRealtimeTurnReleased(t, svc, session, decision.AppID)
	if !session.closed {
		t.Fatal("closed session still accepts input")
	}
}

func TestAgentRealtimeFirstAudioFrameDoesNotCreateCanonicalTurn(t *testing.T) {
	svc, session, decision, handle := prepareAgentRealtimeSessionForTest(t, accountservice.LocalAppOperationAgentRealtimeInputAppend, false)
	appends := 0
	svc.SetAgentRealtimeAIExecutor(agentRealtimeExecutorStub{onAppend: func(*runtimev1.AppendRealtimeInputRequest) error {
		appends++
		return nil
	}})
	_, err := svc.AppendLocalAppAgentRealtimeInput(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision),
		&runtimev1.AppendLocalAppAgentRealtimeInputRequest{
			AgentHandle: handle, RealtimeSessionId: session.realtimeSessionID, Generation: session.generation,
			Input: &runtimev1.AppendLocalAppAgentRealtimeInputRequest_AudioFrame{AudioFrame: &runtimev1.LocalAppAgentRealtimeAudioFrameInput{
				InputTrackId: "input-1", UtteranceId: "utterance-1", FrameSequence: 1, Frame: []byte{0, 0},
			}},
		},
	)
	if err != nil || appends != 1 {
		t.Fatalf("first audio append count=%d err=%v", appends, err)
	}
	_, active, _, _, err := svc.snapshotPublicChatAnchorForCaller(decision.AppID, session.conversationAnchorID)
	if err != nil || active != nil || session.turn != nil {
		t.Fatalf("first audio created canonical turn: snapshot=%+v session=%+v err=%v", active, session.turn, err)
	}
	entry, _ := svc.agentByID(session.agentID)
	if entry.Life.Interaction == nil || !session.speechActive {
		t.Fatal("accepted manual microphone input did not occupy current life")
	}
	svc.removeAgentRealtimeSession(session.realtimeSessionID)
	if session.speechActive {
		t.Fatal("closed microphone retained live participation")
	}
}

func TestAgentRealtimeRejectsOverlappingUtteranceBeforeProviderMutation(t *testing.T) {
	svc, session, decision, handle := prepareActiveAgentRealtimeTurnForTest(t, accountservice.LocalAppOperationAgentRealtimeInputAppend)
	appends := 0
	svc.SetAgentRealtimeAIExecutor(agentRealtimeExecutorStub{onAppend: func(*runtimev1.AppendRealtimeInputRequest) error {
		appends++
		return nil
	}})
	_, err := svc.AppendLocalAppAgentRealtimeInput(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision),
		&runtimev1.AppendLocalAppAgentRealtimeInputRequest{
			AgentHandle: handle, RealtimeSessionId: session.realtimeSessionID, Generation: session.generation,
			Input: &runtimev1.AppendLocalAppAgentRealtimeInputRequest_AudioFrame{AudioFrame: &runtimev1.LocalAppAgentRealtimeAudioFrameInput{
				InputTrackId: "input-2", UtteranceId: "utterance-2", FrameSequence: 1, Frame: []byte{0, 0},
			}},
		},
	)
	if err == nil || appends != 0 {
		t.Fatalf("overlapping utterance reached provider: appends=%d err=%v", appends, err)
	}
}

func TestAgentRealtimeOwnerContextFailureFencesNeutralSession(t *testing.T) {
	svc, session, decision, _ := prepareActiveAgentRealtimeTurnForTest(t, accountservice.LocalAppOperationAgentRealtimeInputAppend)
	appendCount, closeCount := 0, 0
	executor := agentRealtimeExecutorStub{
		onAppend: func(*runtimev1.AppendRealtimeInputRequest) error {
			appendCount++
			if appendCount == 2 {
				return status.Error(codes.Unavailable, "owner context transport failed")
			}
			return nil
		},
		onClose: func() { closeCount++ },
	}
	ownerCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
	if err := svc.composeAgentRealtimeTurnContext(ownerCtx, session, "hello", executor); err == nil {
		t.Fatal("partial owner-context failure was accepted")
	}
	if appendCount != 2 || closeCount != 1 || !session.closed {
		t.Fatalf("contaminated session not fenced: appends=%d closes=%d closed=%v", appendCount, closeCount, session.closed)
	}
	_, active, last, _, err := svc.snapshotPublicChatAnchorForCaller(decision.AppID, session.conversationAnchorID)
	if err != nil || active != nil || last == nil || last.Status != publicChatTurnStatusFailed {
		t.Fatalf("owner-context failure did not converge turn: active=%+v last=%+v err=%v", active, last, err)
	}
}

func TestAgentRealtimeUsesPlainTextOwnerOutputContract(t *testing.T) {
	for _, omit := range []bool{false, true} {
		name := "normal"
		if omit {
			name = "omit-supplemental"
		}
		t.Run(name, func(t *testing.T) {
			svc, session, decision, _ := prepareActiveAgentRealtimeTurnForTest(t, accountservice.LocalAppOperationAgentRealtimeInputAppend)
			// The active turn carries the selection captured before Realtime started.
			session.turn.session.ConversationContext = publicChatConversationContextSelection{Revision: 2, OmitSupplementalContext: omit}
			var contexts []string
			executor := agentRealtimeExecutorStub{onAppend: func(req *runtimev1.AppendRealtimeInputRequest) error {
				if owner := req.GetOwnerContext(); owner != nil {
					contexts = append(contexts, owner.GetText())
				}
				return nil
			}}
			ownerCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
			if err := svc.composeAgentRealtimeTurnContext(ownerCtx, session, "hello", executor); err != nil {
				t.Fatalf("compose Realtime owner context: %v", err)
			}
			joined := strings.Join(contexts, "\n")
			if !strings.Contains(joined, agentRealtimeOutputInstruction) || strings.Contains(joined, "Runtime APML contract") {
				t.Fatalf("Realtime output contract is inconsistent: %q", joined)
			}
		})
	}
}

func TestAgentRealtimeCaptureStopCommitsInputWithoutClosingSession(t *testing.T) {
	svc, session, decision, handle := prepareAgentRealtimeSessionForTest(t, accountservice.LocalAppOperationAgentRealtimeInputAppend, false)
	session.inputTrackID = "input-track-1"
	session.utteranceID = "utterance-1"
	session.inputFrameSequence = 7
	var control runtimev1.AiRealtimeOwnerControlKind
	svc.SetAgentRealtimeAIExecutor(agentRealtimeExecutorStub{onControl: func(req *runtimev1.SubmitRealtimeOwnerControlRequest) {
		control = req.GetControl()
	}})

	_, err := svc.AppendLocalAppAgentRealtimeInput(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision),
		&runtimev1.AppendLocalAppAgentRealtimeInputRequest{
			AgentHandle: handle, RealtimeSessionId: session.realtimeSessionID, Generation: session.generation,
			Input: &runtimev1.AppendLocalAppAgentRealtimeInputRequest_CaptureStopped{
				CaptureStopped: &runtimev1.LocalAppAgentRealtimeCaptureStopped{
					InputTrackId: "input-track-1", UtteranceId: "utterance-1",
				},
			},
		},
	)
	if err != nil {
		t.Fatalf("AppendLocalAppAgentRealtimeInput(capture stopped): %v", err)
	}
	if control != runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_COMMIT_INPUT {
		t.Fatalf("capture stop control = %s", control)
	}
	if !session.inputCommitted || session.closed {
		t.Fatalf("capture stop session state = committed:%v closed:%v", session.inputCommitted, session.closed)
	}
}

func TestAgentRealtimeEmptyFinalTranscriptFailsTypedWithoutCreatingCanonicalTurn(t *testing.T) {
	svc, session, decision, _ := prepareAgentRealtimeSessionForTest(t, accountservice.LocalAppOperationAgentRealtimeEventsSubscribe, false)
	session.inputTrackID = "input-track-1"
	session.utteranceID = "utterance-1"
	session.inputFrameSequence = 4
	session.inputCommitted = true
	closeCount := 0
	projected, err := svc.projectAgentRealtimeEvent(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision),
		session,
		agentRealtimeExecutorStub{onClose: func() { closeCount++ }},
		&runtimev1.AiRealtimeEvent{Event: &runtimev1.AiRealtimeEvent_Transcript{Transcript: &runtimev1.AiRealtimeTranscript{
			InputTrackId: "input-track-1", UtteranceId: "utterance-1", Final: true,
		}}},
	)
	if err != nil {
		t.Fatalf("project empty final transcript: %v", err)
	}
	if projected.GetTerminal().GetReasonCode() != runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID {
		t.Fatalf("empty transcript terminal = %+v", projected.GetTerminal())
	}
	if closeCount != 1 || !session.closed {
		t.Fatalf("empty transcript did not close neutral session: closes=%d closed=%v", closeCount, session.closed)
	}
	_, active, _, _, snapshotErr := svc.snapshotPublicChatAnchorForCaller(decision.AppID, session.conversationAnchorID)
	if snapshotErr != nil || active != nil {
		t.Fatalf("empty transcript created canonical turn: active=%+v err=%v", active, snapshotErr)
	}
}

func prepareActiveAgentRealtimeTurnForTest(
	t *testing.T,
	operation accountservice.LocalAppOperation,
) (*Service, *localAppAgentRealtimeSession, accountservice.LocalAppCallerDecision, string) {
	return prepareAgentRealtimeSessionForTest(t, operation, true)
}

func prepareAgentRealtimeSessionForTest(
	t *testing.T,
	operation accountservice.LocalAppOperation,
	withActiveTurn bool,
) (*Service, *localAppAgentRealtimeSession, accountservice.LocalAppCallerDecision, string) {
	t.Helper()
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	decision := localAppConversationDecision(operation, 0x61, "user-1")
	agentID := testRuntimeAgentLocalRef("agent-alpha")
	handle := mintLocalAppAgentHandle(decision, agentID)
	anchorID := openPublicChatTestAnchor(t, svc, "agent-alpha", decision.AppID, decision.AccountID)
	session := &localAppAgentRealtimeSession{
		binding:           realtimeContextBinding(agentRealtimeTestContext(), DefaultAgentUnknownContextWindowBudgetTokens),
		realtimeSessionID: "realtime-session-1", channelID: "channel-1", generation: 1,
		accountID: decision.AccountID, appID: decision.AppID, registeredAppSubject: decision.RegisteredAppSubject,
		agentID: agentID, agentHandle: handle, conversationAnchorID: anchorID,
	}
	if withActiveTurn {
		ownerCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
		resolved, ownerCtx, err := svc.resolveLocalAppAgent(ownerCtx, operation, handle)
		if err != nil {
			t.Fatalf("resolve Agent Realtime test owner: %v", err)
		}
		if _, err := svc.ensureAgentRealtimeTurn(ownerCtx, session, resolved, "agent-realtime-request-1", "hello"); err != nil {
			t.Fatalf("reserve Agent Realtime turn: %v", err)
		}
	}
	svc.agentRealtimeMu.Lock()
	svc.agentRealtimeSessions[session.realtimeSessionID] = session
	svc.agentRealtimeMu.Unlock()
	return svc, session, decision, handle
}

func assertAgentRealtimeTurnReleased(t *testing.T, svc *Service, session *localAppAgentRealtimeSession, callerAppID string) {
	t.Helper()
	_, active, last, _, err := svc.snapshotPublicChatAnchorForCaller(callerAppID, session.conversationAnchorID)
	if err != nil {
		t.Fatalf("snapshot after Agent Realtime terminal: %v", err)
	}
	if active != nil {
		t.Fatalf("canonical Agent turn remains active: %+v", active)
	}
	if last == nil || last.Status != publicChatTurnStatusInterrupted {
		t.Fatalf("last canonical Agent turn = %+v, want interrupted", last)
	}
}
