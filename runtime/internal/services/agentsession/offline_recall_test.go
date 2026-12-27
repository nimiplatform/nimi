package agentsession

import (
	"context"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"strings"
	"testing"
)

func TestStage3OfflineTop2RecallAuthorizationBudgetAndTaintGate(t *testing.T) {
	svc := newStage2Service(t, Options{})
	routeCtx := testCallerCtx("nimi.desktop", "subj-home", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)

	// Create 3 trusted sessions + 1 untrusted external channel session.
	var refs []string
	for i := 0; i < 3; i++ {
		r, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
			AgentHandle:   "agent-work",
			RequestId:     "req-recall-" + string(rune('a'+i)),
			Text:          "工程交付项目 " + string(rune('A'+i)),
			WorkspaceRoot: `D:\work\proj-` + string(rune('a'+i)),
			EntrySurface:  "home",
		})
		if err != nil {
			t.Fatalf("create session %d: %v", i, err)
		}
		refs = append(refs, r.GetResolvedWorkSessionRef())
	}
	ext, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:   "agent-work",
		RequestId:     "req-recall-ext",
		Text:          "外部渠道消息",
		EntrySurface:  "channel:wechat:group-1",
		TrustTierHint: "external_channel",
	})
	if err != nil {
		t.Fatalf("create external session: %v", err)
	}

	pointers := []OfflineRecallPointer{
		{WorkSessionRef: ext.GetResolvedWorkSessionRef(), Score: 0.99}, // tainted -> must be excluded!
		{WorkSessionRef: refs[0], Score: 0.95},
		{WorkSessionRef: refs[1], Score: 0.90},
		{WorkSessionRef: refs[2], Score: 0.85}, // 3rd trusted -> excluded by Top-2 cap!
	}

	// Authorized session-manage reader: gets ONLY Top-2 trusted sessions, <= 1.5 KiB, and Harness is completely offline!
	desktopDecision := accountservice.LocalAppCallerDecision{
		AccountID:        "acct-1",
		AppID:            "nimi.desktop",
		ActivatedDomains: DomainAgentSessionManage,
	}
	turn := BrainTurnExecutionInput{CallerDecision: desktopDecision, Session: &runtimev1.WorkSessionRecord{AgentBinding: "agent-work"}}
	frame, included, err := svc.BuildOfflineSessionRecallInjection(context.Background(), turn, pointers)
	if err != nil {
		t.Fatalf("BuildOfflineSessionRecallInjection desktop: %v", err)
	}
	if len(included) != 2 || included[0] != refs[0] || included[1] != refs[1] {
		t.Fatalf("expected Top-2 trusted refs [%s, %s], got %v", refs[0], refs[1], included)
	}
	if len(frame) == 0 || len(frame) > maxOfflineRecallBytes || !strings.Contains(frame, "<recalled_session_receipts_data>") {
		t.Fatalf("unexpected recall frame (len=%d): %q", len(frame), frame)
	}

	// Unauthorized third-party reader: MUST get empty frame (0 leaked titles!).
	otherDecision := accountservice.LocalAppCallerDecision{
		AccountID: "acct-1",
		AppID:     "com.untrusted.reader",
	}
	turn.CallerDecision = otherDecision
	otherFrame, otherIncluded, err := svc.BuildOfflineSessionRecallInjection(context.Background(), turn, pointers)
	if err != nil {
		t.Fatalf("BuildOfflineSessionRecallInjection unauthorized: %v", err)
	}
	if otherFrame != "" || len(otherIncluded) != 0 {
		t.Fatalf("unauthorized reader MUST receive 0 leaked pointers, got frame=%q included=%v", otherFrame, otherIncluded)
	}
}
