package runtimeagent

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	account "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

type displayFixture struct {
	svc                *Service
	source, receiver   context.Context
	runStopped         <-chan struct{}
	sessionInvalidated <-chan struct{}
	handle, id, anchor string
	requestID          string
	inventory          []DisplayReceiver
}

func newDisplayFixture(t *testing.T, s *Service, anchor string) *displayFixture {
	t.Helper()
	s.chatSurfaceMu.Lock()
	a := *s.chatAnchors[anchor]
	s.chatSurfaceMu.Unlock()
	sender := localAppConversationDecision(localappop.OperationAgentDisplayRequest, 0x71, a.SubjectUserID)
	sender.AppID = "nimi.desktop"
	sender.TrustClass = account.LocalAppTrustClassBuiltIn
	f := &displayFixture{svc: s, anchor: anchor, handle: mintLocalAppAgentHandle(sender, a.AgentID), source: account.ContextWithAuthorizedLocalAppDecision(context.Background(), sender)}
	for _, id := range []string{"first", "other"} {
		f.inventory = append(f.inventory, DisplayReceiver{Subject: "subject-" + id, View: &runtimev1.LocalAppDisplayReceiver{AppId: "app-" + id, DisplayName: "Same name", ReceiverRef: id, Formats: []string{"self", "vrm", "vrma", "live2d"}}})
	}
	s.SetDisplayInventory(func(_ context.Context, acct, subject string) ([]DisplayReceiver, error) {
		if acct != sender.AccountID {
			return nil, nil
		}
		if subject == "" {
			return f.inventory, nil
		}
		for _, target := range f.inventory {
			if target.Subject == subject {
				return []DisplayReceiver{target}, nil
			}
		}
		return nil, nil
	})
	return f
}

func (f *displayFixture) send(t *testing.T, action, ref, id string, quiet *bool) *runtimev1.RequestLocalAppDisplayResponse {
	t.Helper()
	out, err := f.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{AgentHandle: f.handle, ConversationAnchorId: f.anchor, Action: action, ReceiverRef: ref, RequestId: id, Quiet: quiet})
	if err != nil {
		t.Fatalf("%s: %v", action, err)
	}
	return out
}
func (f *displayFixture) receive(t *testing.T, action string) *runtimev1.ReceiveLocalAppDisplayResponse {
	t.Helper()
	out, err := f.svc.ReceiveLocalAppDisplay(f.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{Action: action, DisplayId: f.id})
	if err != nil {
		t.Fatalf("%s: %v", action, err)
	}
	return out
}
func (f *displayFixture) bindReceiver(t *testing.T, ref string) {
	t.Helper()
	target, _ := displayTarget(f.inventory, ref)
	caller := localAppConversationDecision(localappop.OperationAgentDisplayReceive, 0x56, f.svc.chatAnchors[f.anchor].SubjectUserID)
	caller.AppID = target.View.AppId
	caller.RegisteredAppSubject = target.Subject
	caller.OperationCapability = "agent.embodiment"
	caller.RunStopped = f.runStopped
	if f.sessionInvalidated != nil {
		caller.TrustClass = account.LocalAppTrustClassDevelopment
		caller.SessionInvalidated = f.sessionInvalidated
	}
	f.receiver = account.ContextWithAuthorizedLocalAppDecision(context.Background(), caller)
	f.id = ""
}
func (f *displayFixture) show(t *testing.T, ref string) *runtimev1.ReceiveLocalAppDisplayResponse {
	t.Helper()
	f.bindReceiver(t, ref)
	req := f.send(t, "prepare", ref, "", nil)
	f.requestID = req.RequestId
	if req.State != "confirmation" || f.receive(t, "poll").State != "idle" {
		t.Fatalf("disclosed before confirmation or unavailable: %v", req)
	}
	if f.send(t, "confirm", "", req.RequestId, nil).NeedsLaunch {
		t.Fatal("hot receiver launched twice")
	}
	stage := f.receive(t, "poll")
	if stage.State != "prepare" || stage.CanPlay || stage.AgentHandle == f.handle || stage.ConversationAnchorId != f.anchor {
		t.Fatalf("bad target: %v", stage)
	}
	f.id = stage.DisplayId
	if f.receive(t, "activate").CanPlay {
		t.Fatal("playing before visible")
	}
	return f.receive(t, "visible")
}
func showVoiceTestDisplay(t *testing.T, s *Service, anchor string) {
	t.Helper()
	if !newDisplayFixture(t, s, anchor).show(t, "first").CanPlay {
		t.Fatal("eligible display was silent")
	}
}

func TestDisplayScopeSelectionAndSpeechFences(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	setPublicChatTestPresentationProfile(t, svc, "agent-alpha", "desktop.app", "user-1", true)
	anchor := openPublicChatTestAnchor(t, svc, "agent-alpha", "desktop.app", "user-1")
	f := newDisplayFixture(t, svc, anchor)
	f.send(t, "default", "first", "", nil)
	if f.send(t, "override", "other", "", nil).ReceiverRef != "other" {
		t.Fatal("wrong precedence")
	}
	first := f.show(t, "first")
	if !first.CanPlay || f.send(t, "list", "", "", nil).ReceiverRef != "other" {
		t.Fatal("one-time choice changed preferences")
	}
	if _, err := svc.GetLocalAppAgentPresentationSnapshot(f.receiver, &runtimev1.GetLocalAppAgentPresentationSnapshotRequest{AgentHandle: first.AgentHandle}); err == nil {
		t.Fatal("display obtained settings")
	}
	if _, err := svc.ListLocalAppAgentReferences(f.receiver, &runtimev1.ListLocalAppAgentReferencesRequest{}); err == nil {
		t.Fatal("display obtained directory")
	}
	if _, err := svc.ReceiveLocalAppDisplay(f.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{Action: "read", Material: "voice", VoiceId: "foreign", DisplayId: first.DisplayId}); err == nil {
		t.Fatal("unrelated voice disclosed")
	}
	if data, err := svc.ReceiveLocalAppDisplay(f.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{Action: "read", Material: "body", DisplayId: first.DisplayId}); err != nil || string(data.GetData()[:4]) != "glTF" {
		t.Fatalf("body read: %v", err)
	}
	session := *svc.chatAnchors[anchor]
	old := svc.captureDisplaySpeechLocked(&session, "turn", "message")
	if !svc.displaySpeechEligible(old, "") {
		t.Fatal("no ticket at commit")
	}
	f.send(t, "quiet", "", "", proto.Bool(true))
	original := *f
	if other := f.show(t, "other"); !other.Quiet || other.CanPlay {
		t.Fatal("quiet did not follow agent")
	}
	if _, err := svc.ReceiveLocalAppDisplay(original.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{Action: "read", Material: "body", DisplayId: original.id}); err == nil {
		t.Fatal("replaced session read body")
	}
	f.send(t, "quiet", "", "", proto.Bool(false))
	if f.receive(t, "poll").CanPlay {
		t.Fatal("unknown prior stop granted playback")
	}
	original.receive(t, "release")
	if !f.receive(t, "poll").CanPlay || svc.displaySpeechEligible(old, "") {
		t.Fatal("stale speech transferred or new playback blocked")
	}
	late := svc.captureDisplaySpeechLocked(&session, "second", "message2")
	f.receive(t, "hidden")
	f.receive(t, "visible")
	if svc.displaySpeechEligible(late, "") {
		t.Fatal("hidden reply replayed")
	}
}

func TestDisplayMutedAcknowledgesColdLaunchAndRecallWithoutPlayback(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	upsertPublicChatTestAgentAIConfig(t, svc, publicChatTestAudioSynthesizeBinding())
	setPublicChatTestPresentationProfile(t, svc, "agent-alpha", "desktop.app", "user-1", true)
	anchor := openPublicChatTestAnchor(t, svc, "agent-alpha", "desktop.app", "user-1")
	session := *svc.chatAnchors[anchor]
	f := newDisplayFixture(t, svc, anchor)
	id := f.send(t, "prepare", "first", "", nil).RequestId
	if !f.send(t, "confirm", "", id, nil).NeedsLaunch {
		t.Fatal("expected a cold launch")
	}
	who, _ := account.AuthorizedLocalAppDecisionFromContext(f.source)
	if _, err := svc.ResolveDisplayLaunch(f.source, who.AccountID, id); err != nil {
		t.Fatal(err)
	}
	f.bindReceiver(t, "first")
	f.id = f.receive(t, "poll").DisplayId
	if _, err := svc.ReceiveLocalAppDisplay(f.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{
		Action: "muted", DisplayId: f.id,
	}); err == nil {
		t.Fatal("preparation accepted a visibility acknowledgement")
	}
	if f.receive(t, "activate").CanPlay {
		t.Fatal("activation permitted playback")
	}
	for _, edge := range []string{"cold launch", "recall"} {
		if edge == "recall" {
			f.receive(t, "hidden")
		}
		if status := f.send(t, "status", "", id, nil); status.State != "active" || status.CanPlay {
			t.Fatalf("%s visible before acknowledgement: %v", edge, status)
		}
		if ack := f.receive(t, "muted"); ack.CanPlay || ack.Quiet || !ack.Autoplay || ack.VoiceId != "" {
			t.Fatalf("%s changed the Agent preference or admitted playback: %v", edge, ack)
		}
		for _, result := range []*runtimev1.RequestLocalAppDisplayResponse{
			f.send(t, "status", "", id, nil), f.send(t, "list", "", "", nil),
		} {
			if result.State != "visible" || result.CurrentReceiver != "first" || result.CanPlay || result.Quiet {
				t.Fatalf("%s did not confirm a silent visible target: %v", edge, result)
			}
		}
		if svc.captureDisplaySpeechLocked(&session, "silent-turn", "silent-reply") != nil || f.receive(t, "poll").CanPlay {
			t.Fatalf("%s granted automatic playback", edge)
		}
	}
	if !f.receive(t, "visible").CanPlay {
		t.Fatal("unmuting did not restore future eligibility")
	}
	old := svc.captureDisplaySpeechLocked(&session, "turn", "message")
	if old == nil || f.receive(t, "muted").CanPlay || !f.receive(t, "visible").CanPlay || svc.displaySpeechEligible(old, "") {
		t.Fatal("mute/unmute failed to invalidate prior playback")
	}
}

func TestDisplayVoiceDoesNotSubmitWithoutEligibleListener(t *testing.T) {
	for _, autoplay := range []bool{false, true} {
		svc := newRuntimeAgentServiceForPublicChatTest(t)
		upsertPublicChatTestAgentAIConfig(t, svc, publicChatTestAudioSynthesizeBinding())
		setPublicChatTestPresentationProfile(t, svc, "agent-alpha", "desktop.app", "user-1", autoplay)
		anchor := openPublicChatTestAnchor(t, svc, "agent-alpha", "desktop.app", "user-1")
		session := *svc.chatAnchors[anchor]
		calls := 0
		svc.voiceLipsync = retryVoiceSynth(func(voiceLipsyncSynthesisInput) (voiceLipsyncSynthesisOutput, error) {
			calls++
			return voiceLipsyncSynthesisOutput{}, context.Canceled
		})
		check := func() {
			ticket := svc.captureDisplaySpeechLocked(&session, "turn", "message")
			svc.publicChatRuntime().projectCommittedConversationVoice(context.Background(), session, publicChatTurnState{TurnID: "turn"}, &publicChatStructuredEnvelope{Message: publicChatStructuredMessage{MessageID: "message", Text: "Read this"}}, ticket)
			if calls != 0 || ticket != nil {
				t.Fatalf("unexpected automatic speech %#v calls %d", ticket, calls)
			}
		}
		check()
		f := newDisplayFixture(t, svc, anchor)
		f.show(t, "first")
		if !autoplay {
			check()
		}
		f.receive(t, "muted")
		check()
		f.receive(t, "visible")
		f.send(t, "quiet", "", "", proto.Bool(true))
		check()
	}
}

func TestDisplayWaitsForActualReleaseAcrossLeaseLoss(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	setPublicChatTestPresentationProfile(t, svc, "agent-alpha", "desktop.app", "user-1", true)
	anchor := openPublicChatTestAnchor(t, svc, "agent-alpha", "desktop.app", "user-1")
	f := newDisplayFixture(t, svc, anchor)
	f.show(t, "first")
	old := *f
	stale := svc.displays.requests[old.requestID]
	stale.deadline = time.Now().Add(-time.Second)
	if f.show(t, "other").CanPlay {
		t.Fatal("lease expiry was mistaken for a device stop")
	}
	if got := f.send(t, "list", "", "", nil); got.State != "visible-awaiting-release" || got.CanPlay {
		t.Fatalf("an unconfirmed stop must be distinguishable from disabled speech: %v", got)
	}
	if got := f.send(t, "status", "", f.requestID, nil); got.State != "visible-awaiting-release" || got.CanPlay {
		t.Fatalf("unexpected handoff receipt: %v", got)
	}
	// An acknowledgement can arrive after ordinary request results expire.
	stale.deadline = time.Now().Add(-time.Second)
	old.receive(t, "release")
	if !f.receive(t, "poll").CanPlay {
		t.Fatal("a late, exact release did not enable future playback")
	}
	if got := f.send(t, "status", "", f.requestID, nil); got.State != "visible" || !got.CanPlay {
		t.Fatalf("unexpected receipt after release: %v", got)
	}
}

func TestDisplayHostExitOnlyReleasesThatLaunchPlayback(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	setPublicChatTestPresentationProfile(t, svc, "agent-alpha", "desktop.app", "user-1", true)
	anchor := openPublicChatTestAnchor(t, svc, "agent-alpha", "desktop.app", "user-1")
	session := *svc.chatAnchors[anchor]
	f := newDisplayFixture(t, svc, anchor)
	first, second := make(chan struct{}), make(chan struct{})
	f.runStopped = first
	f.show(t, "first")
	original := *f
	old := svc.captureDisplaySpeechLocked(&session, "turn-1", "message-1")
	if old == nil {
		t.Fatal("initial window was not eligible")
	}
	f.runStopped = second
	if f.show(t, "other").CanPlay {
		t.Fatal("playback granted before the first device stopped")
	}
	if svc.captureDisplaySpeechLocked(&session, "turn-2", "message-2") != nil {
		t.Fatal("the waiting window received a speech ticket")
	}
	// A third handoff can be waiting on two old devices at the same time.
	f.runStopped = nil
	f.show(t, "first")
	close(second)
	if got := f.send(t, "list", "", "", nil); got.State != "visible-awaiting-release" || got.CanPlay {
		t.Fatalf("the other run cleared the first device: %v", got)
	}
	close(first)
	if svc.displaySpeechEligible(old, "") || svc.captureDisplaySpeechLocked(&session, "turn-3", "message-3") == nil {
		t.Fatal("old speech revived or the first new reply before a poll was blocked")
	}
	if got := f.receive(t, "poll"); !got.CanPlay || got.VoiceId != "" {
		t.Fatalf("a confirmed exit must only enable future playback: %v", got)
	}
	if _, err := svc.ReceiveLocalAppDisplay(original.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{
		Action: "poll", DisplayId: original.id,
	}); err == nil {
		t.Fatal("ended launch could still poll its display")
	}
}

func TestDisplayAfterDevelopmentSessionLossWaitsForExactProcess(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	setPublicChatTestPresentationProfile(t, svc, "agent-alpha", "desktop.app", "user-1", true)
	f := newDisplayFixture(t, svc, openPublicChatTestAnchor(t, svc, "agent-alpha", "desktop.app", "user-1"))
	oldSession, oldExit := make(chan struct{}), make(chan struct{})
	f.sessionInvalidated, f.runStopped = oldSession, oldExit
	if !f.show(t, "first").CanPlay {
		t.Fatal("initial launch must be eligible before session loss")
	}
	close(oldSession)
	if got := f.send(t, "list", "", "", nil); got.CurrentReceiver != "" {
		t.Fatal("an invalidated session still owns the display")
	}
	// Stopping a dev copy can revoke its session before its Host exits.
	// This also applies when the old window has never requested any sound.
	f.sessionInvalidated, f.runStopped = make(chan struct{}), make(chan struct{})
	if f.show(t, "other").CanPlay {
		t.Fatal("session loss was treated as proof of silence")
	}
	if got := f.send(t, "list", "", "", nil); got.State != "visible-awaiting-release" {
		t.Fatalf("missing stop acknowledgement was not visible: %v", got)
	}
	close(oldExit)
	if got := f.send(t, "list", "", "", nil); got.State != "visible" || got.CurrentReceiver != "other" || !got.CanPlay {
		t.Fatalf("a verified dev Host exit did not release future playback: %v", got)
	}
	if got := f.receive(t, "poll"); !got.CanPlay || got.VoiceId != "" {
		t.Fatal("confirmed exit replayed audio or lost the new relation")
	}
}

func (f *displayFixture) anotherSession(t *testing.T) *displayFixture {
	other := *f
	other.id = ""
	caller, _ := account.AuthorizedLocalAppDecisionFromContext(f.receiver)
	caller.SessionID[0]++
	caller.SessionInvalidated = make(chan struct{})
	other.receiver = account.ContextWithAuthorizedLocalAppDecision(t.Context(), caller)
	return &other
}

func TestDisplayRevocationDuringClaimLeavesPendingForNewSession(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	revoked := make(chan struct{})
	f.sessionInvalidated = revoked
	f.bindReceiver(t, "first")
	req := f.send(t, "prepare", "first", "", nil)
	f.send(t, "confirm", "", req.RequestId, nil)

	// Inventory and work validation run outside the display lock.
	inventory := c.svc.displays.inventory
	c.svc.displays.inventory = func(ctx context.Context, accountID, subject string) ([]DisplayReceiver, error) {
		close(revoked)
		return inventory(ctx, accountID, subject)
	}
	resp, err := c.svc.ReceiveLocalAppDisplay(f.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{Action: "poll"})
	c.svc.displays.inventory = inventory
	if err == nil || resp != nil {
		t.Fatalf("revoked receiver got %v, %v", resp, err)
	}

	next := f.anotherSession(t)
	if got := next.receive(t, "poll"); got.State != "prepare" || got.CanPlay || got.ConversationAnchorId != f.anchor {
		t.Fatalf("replacement lost the confirmed request: %v", got)
	}
}

func TestDisplayReadinessRequiresCurrentReceiver(t *testing.T) {
	for _, change := range []string{"session revoked", "registration changed", "another live session"} {
		t.Run(change, func(t *testing.T) {
			c := newEmbodimentTestComposition(t)
			f := newDisplayFixture(t, c.svc, c.anchorID)
			revoked := make(chan struct{})
			f.runStopped, f.sessionInvalidated = make(chan struct{}), revoked
			f.bindReceiver(t, "first")
			if change == "another live session" {
				f.anotherSession(t).receive(t, "poll")
			}
			f.receive(t, "poll")
			if change == "registration changed" {
				f.inventory[0].DeclarationGeneration++
			} else {
				close(revoked)
			}

			req := f.send(t, "prepare", "first", "", nil)
			wantLaunch := change != "another live session"
			if got := f.send(t, "confirm", "", req.RequestId, nil); got.NeedsLaunch != wantLaunch {
				t.Fatalf("needs launch = %v, want %v", got.NeedsLaunch, wantLaunch)
			}
		})
	}
}

func TestDisplayHostExitBeforeNextRequestRequiresColdLaunch(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	stopped := make(chan struct{})
	f.runStopped = stopped
	f.show(t, "first")
	close(stopped)
	req := f.send(t, "prepare", "first", "", nil)
	if got := f.send(t, "confirm", "", req.RequestId, nil); !got.NeedsLaunch {
		t.Fatalf("a stopped run still satisfied the hot-receive check: %v", got)
	}
}

func TestDisplayRecallOnlyRevealsTheExistingWindow(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	before := f.show(t, "first")
	f.receive(t, "hidden")
	f.send(t, "default", "other", "", nil)
	if got := f.send(t, "recall", "other", "", nil); got.State != "unavailable" {
		t.Fatal("recall selected the default rather than the active window")
	}
	for range 2 {
		got := f.send(t, "recall", "first", "", nil)
		if got.State != "recalling" || got.NeedsLaunch || got.RequestId != "" || got.CanPlay {
			t.Fatalf("recall was treated as a new display: %v", got)
		}
	}
	for range 2 {
		got := f.receive(t, "poll")
		if got.State != "recall" || got.DisplayId != before.DisplayId || got.AgentHandle != before.AgentHandle || got.CanPlay {
			t.Fatalf("recall was lost before visibility confirmation: %v", got)
		}
	}
	if f.send(t, "list", "", "", nil).State != "recalling" {
		t.Fatal("reading a signal alone cannot establish visibility")
	}
	f.receive(t, "muted")
	if got := f.receive(t, "poll"); got.State != "active" || got.CanPlay {
		t.Fatalf("recall changed local mute or replayed after confirmation: %v", got)
	}
	if got := f.send(t, "list", "", "", nil); got.State != "visible" || got.ReceiverRef != "other" || got.CurrentReceiver != "first" {
		t.Fatal("recall lost visibility or changed preferences")
	}
	f.send(t, "recall", "first", "", nil)
	f.receive(t, "hidden")
	if got := f.receive(t, "poll"); got.State != "active" || got.CanPlay {
		t.Fatal("a later hide must win over recall")
	}
	f.send(t, "recall", "first", "", nil)
	c.svc.displays.requests[f.requestID].recallUntil = time.Now().Add(-time.Second)
	if got := f.receive(t, "poll"); got.State != "active" {
		t.Fatal("a delayed poll must not reveal a window")
	}
	f.inventory[0].DeclarationGeneration++
	if f.send(t, "recall", "first", "", nil).State != "unavailable" {
		t.Fatal("an updated declaration reused another grant")
	}
	f.receive(t, "release")
	if f.send(t, "recall", "first", "", nil).State != "unavailable" {
		t.Fatal("closed window was relaunched")
	}
}

func TestDisplayHereUsesTheRequestingSessionAndLeavesPreferencesAlone(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	f.send(t, "default", "first", "", nil)
	f.inventory[1].View.AppId = f.inventory[0].View.AppId
	f.bindReceiver(t, "other")
	caller, _ := account.AuthorizedLocalAppDecisionFromContext(f.receiver)
	caller.Operation = localappop.OperationAgentDisplayRequest
	caller.OperationCapability = "agent.local"
	f.source = account.ContextWithAuthorizedLocalAppDecision(context.Background(), caller)
	f.handle = mintLocalAppAgentHandle(caller, c.svc.chatAnchors[c.anchorID].AgentID)
	if _, err := f.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{
		Action: "prepare-here", AgentHandle: f.handle, ReceiverRef: "first",
	}); err == nil {
		t.Fatal("a local display request cannot specify another target")
	}
	req := f.send(t, "prepare-here", "", "", nil)
	if req.State != "confirmation" || req.ReceiverRef != "other" || req.DefaultReceiver != "first" {
		t.Fatalf("wrong target for this app: %v", req)
	}
	if got := f.send(t, "confirm", "", req.RequestId, nil); got.NeedsLaunch || got.State != "pending" {
		t.Fatalf("the running app must not be launched a second time: %v", got)
	}
	if _, err := f.svc.ResolveDisplayLaunch(f.source, caller.AccountID, req.RequestId); err == nil {
		t.Fatal("a request for this window allowed a cold launch")
	}
	actual := f.receiver
	other, _ := account.AuthorizedLocalAppDecisionFromContext(actual)
	other.SessionID[0]++
	f.receiver = account.ContextWithAuthorizedLocalAppDecision(context.Background(), other)
	if got := f.receive(t, "poll"); got.State != "idle" || got.DisplayId != "" {
		t.Fatal("a second session received the first window's display")
	}
	f.receiver = actual
	delivery := f.receive(t, "poll")
	if delivery.State != "prepare" || delivery.AgentHandle != f.handle || delivery.CanPlay {
		t.Fatalf("incorrect preparation: %v", delivery)
	}
	f.id = delivery.DisplayId
	f.receive(t, "activate")
	f.receive(t, "visible")
	if s := f.send(t, "list", "", "", nil); s.CurrentReceiver != "other" || s.ReceiverRef != "first" || s.AgentReceiver != "" {
		t.Fatalf("local request changed preferences: %v", s)
	}
	f.inventory[1].DeclarationGeneration++
	if got := f.send(t, "prepare-here", "", "", nil); got.State != "unavailable" || got.RequestId != "" {
		t.Fatalf("changed registration must not fall through to the default: %v", got)
	}
}

func TestDisplayLatePrepareKeepsNewChoice(t *testing.T) {
	for _, state := range []string{"confirmation", "pending", "separate session"} {
		t.Run(state, func(t *testing.T) {
			c := newEmbodimentTestComposition(t)
			f := newDisplayFixture(t, c.svc, c.anchorID)
			entered, resume := make(chan struct{}), make(chan struct{})
			unblock := sync.OnceFunc(func() { close(resume) })
			defer unblock()
			inventory := c.svc.displays.inventory
			var first atomic.Bool
			c.svc.displays.inventory = func(ctx context.Context, accountID, subject string) ([]DisplayReceiver, error) {
				if !first.Swap(true) {
					close(entered)
					<-resume
				}
				return inventory(ctx, accountID, subject)
			}
			done := make(chan struct{})
			var old *runtimev1.RequestLocalAppDisplayResponse
			var err error
			go func() {
				defer close(done)
				old, err = c.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{
					Action: "prepare", AgentHandle: f.handle, ConversationAnchorId: f.anchor, ReceiverRef: "first",
				})
			}()
			select {
			case <-entered:
			case <-time.After(3 * time.Second):
				t.Fatal("first prepare did not reach inventory")
			}
			second := *f
			if state == "separate session" {
				caller, _ := account.AuthorizedLocalAppDecisionFromContext(f.source)
				caller.SessionID[0]++
				second.source = account.ContextWithAuthorizedLocalAppDecision(t.Context(), caller)
				second.handle = mintLocalAppAgentHandle(caller, c.svc.chatAnchors[f.anchor].AgentID)
			}
			newer := second.send(t, "prepare", "other", "", nil)
			if newer.State != "confirmation" {
				t.Fatalf("second choice missing: %v", newer)
			}
			if state == "pending" {
				second.send(t, "confirm", "", newer.RequestId, nil)
			}
			unblock()
			<-done
			if err != nil {
				t.Fatal(err)
			}
			// Kit can only cancel a dismissed choice when its request ID arrives.
			if old.State == "confirmation" {
				f.send(t, "cancel", "", old.RequestId, nil)
			}
			if state != "pending" {
				second.send(t, "confirm", "", newer.RequestId, nil)
			}
			f.bindReceiver(t, "first")
			if got := f.receive(t, "poll"); got.State != "idle" {
				t.Fatalf("dismissed receiver was selected: %v", got)
			}
			f.bindReceiver(t, "other")
			if got := f.receive(t, "poll"); got.State != "prepare" || got.ConversationAnchorId != c.anchorID {
				t.Fatalf("second choice was lost: %v", got)
			}
			if state == "separate session" {
				if old.State != "confirmation" || old.RequestId == "" {
					t.Fatalf("an unrelated session displaced the original request: %v", old)
				}
			} else if old.State != "cancelled" || old.RequestId != "" {
				t.Fatalf("late response allowed stale confirmation: %v", old)
			}
		})
	}
}

func TestDisplayRevocationWhilePreparingDeniesConfirmation(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	caller, _ := account.AuthorizedLocalAppDecisionFromContext(f.source)
	revoked := make(chan struct{})
	caller.SessionInvalidated = revoked
	source := account.ContextWithAuthorizedLocalAppDecision(t.Context(), caller)
	inventory := c.svc.displays.inventory
	c.svc.displays.inventory = func(ctx context.Context, accountID, subject string) ([]DisplayReceiver, error) {
		close(revoked)
		return inventory(ctx, accountID, subject)
	}
	resp, err := c.svc.RequestLocalAppDisplay(source, &runtimev1.RequestLocalAppDisplayRequest{
		Action: "prepare", AgentHandle: f.handle, ReceiverRef: "first",
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); resp != nil || !ok || reason != runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED {
		t.Fatalf("revoked sender received %v, %v", resp, err)
	}
}

func TestDisplayColdLaunchOnlyOnceAndStaleConfirmation(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	req := f.send(t, "prepare", "first", "", nil)
	if req.State != "confirmation" {
		t.Fatal(req.State)
	}
	f.inventory[0].DeclarationGeneration++
	if _, err := f.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{Action: "confirm", AgentHandle: f.handle, RequestId: req.RequestId}); err == nil {
		t.Fatal("stale program accepted")
	}
	req = f.send(t, "prepare", "first", "", nil)
	if !f.send(t, "confirm", "", req.RequestId, nil).NeedsLaunch {
		t.Fatal("no launch")
	}
	who, _ := account.AuthorizedLocalAppDecisionFromContext(f.source)
	if _, err := f.svc.ResolveDisplayLaunch(f.source, "foreign", req.RequestId); err == nil {
		t.Fatal("cross account")
	}
	if subject, err := f.svc.ResolveDisplayLaunch(f.source, who.AccountID, req.RequestId); err != nil || !strings.HasSuffix(subject, "first") {
		t.Fatal(err)
	}
	if _, err := f.svc.ResolveDisplayLaunch(f.source, who.AccountID, req.RequestId); err == nil {
		t.Fatal("launch replayed")
	}
}

func TestDisplayOwnerAuditRecordsPreferencesMutationsReadsAndRefusals(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	listOps := func() []*runtimev1.AuditEventRecord {
		t.Helper()
		resp, err := c.svc.auditStore.ListEvents(&runtimev1.ListAuditEventsRequest{Domain: displayAuditDomain, PageSize: 200})
		if err != nil {
			t.Fatalf("ListEvents: %v", err)
		}
		return resp.GetEvents()
	}
	countOp := func(op string, reason runtimev1.ReasonCode) int {
		n := 0
		for _, ev := range listOps() {
			if ev.GetOperation() == op && ev.GetReasonCode() == reason {
				n++
			}
		}
		return n
	}

	// 1. Transactional preference writes emit durable SQLite audit rows.
	f.send(t, "default", "first", "", nil)
	f.send(t, "override", "other", "", nil)
	quiet := true
	f.send(t, "quiet", "", "", &quiet)
	if countOp("display.preference.default", runtimev1.ReasonCode_ACTION_EXECUTED) != 1 ||
		countOp("display.preference.override", runtimev1.ReasonCode_ACTION_EXECUTED) != 1 ||
		countOp("display.preference.quiet", runtimev1.ReasonCode_ACTION_EXECUTED) != 1 {
		t.Fatalf("expected preference audit events, got %+v", listOps())
	}

	// 2. When auditStore is unavailable, preference write fails closed and rolls back SQLite row.
	savedStore := c.svc.auditStore
	c.svc.SetAuditStore(nil)
	if _, err := f.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{
		AgentHandle: f.handle, ConversationAnchorId: f.anchor, Action: "default", ReceiverRef: "other",
	}); err == nil {
		t.Fatal("expected preference write to fail closed without auditStore")
	}
	c.svc.SetAuditStore(savedStore)
	if listed := f.send(t, "list", "", "", nil); listed.GetDefaultReceiver() != "first" {
		t.Fatalf("rolled-back preference leaked into DB: got %q, want first", listed.GetDefaultReceiver())
	}

	// 3. Steady-state list/status/poll do NOT bloat durable SQLite audit on success.
	beforeReads := len(listOps())
	f.bindReceiver(t, "first")
	_ = f.send(t, "list", "", "", nil)
	_ = f.receive(t, "poll")
	if afterReads := len(listOps()); afterReads != beforeReads {
		t.Fatalf("steady-state list/poll wrote %d unexpected durable audit rows", afterReads-beforeReads)
	}

	// 4. Display authorization lifecycle (prepare, confirm, claim, activate, visible) and private material read are audited.
	// Commit a real VRM body first so display.receive.read succeeds on real bytes and emits ACTION_EXECUTED audit.
	vrmBody := testPresentationVRMMaterial()
	alpha := c.svc.chatAnchors[c.anchorID].AgentID
	var currentRev uint64
	if entry, err := c.svc.agentByID(alpha); err == nil && entry != nil {
		currentRev = entry.Agent.GetPresentationProfile().GetRevision()
	}
	recoveryCommit(t, c.svc, alpha, currentRev, &runtimev1.AgentPresentationProfilePatch{
		ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum(),
	}, vrmBody)

	quietOff := false
	f.send(t, "quiet", "", "", &quietOff)
	req := f.send(t, "prepare", "first", "", nil)
	_ = f.send(t, "status", "", req.RequestId, nil) // read-only status stays unaudited
	_ = f.send(t, "confirm", "", req.RequestId, nil)
	claimed := f.receive(t, "poll")
	f.id = claimed.DisplayId
	f.receive(t, "activate")
	f.receive(t, "visible")
	readResp, readErr := f.svc.ReceiveLocalAppDisplay(f.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{
		Action: "read", DisplayId: f.id, Material: "body", Offset: 0,
	})
	if readErr != nil || len(readResp.GetData()) == 0 {
		t.Fatalf("expected successful private body material read, got resp=%+v err=%v", readResp, readErr)
	}
	for _, op := range []string{
		"display.request.prepare",
		"display.request.confirm",
		"display.receive.claim",
		"display.receive.activate",
		"display.receive.visible",
		"display.receive.read",
	} {
		if countOp(op, runtimev1.ReasonCode_ACTION_EXECUTED) < 1 {
			t.Fatalf("missing durable audit row for %s", op)
		}
	}
	if countOp("display.request.status", runtimev1.ReasonCode_ACTION_EXECUTED) != 0 {
		t.Fatal("read-only display status unexpectedly wrote durable audit")
	}

	// 5. Unauthorized request and invalid handle refusal record caller-attributed refusal audit rows.
	if _, err := f.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{
		AgentHandle: "invalid-handle", Action: "prepare", ReceiverRef: "first",
	}); err == nil {
		t.Fatal("expected invalid handle prepare to fail")
	}
	foundHandleRefusal := false
	for _, ev := range listOps() {
		if ev.GetOperation() == "display.request.prepare" && ev.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED &&
			ev.GetAppId() == "nimi.desktop" && ev.GetSubjectUserId() != "" {
			foundHandleRefusal = true
		}
	}
	if !foundHandleRefusal {
		t.Fatal("missing caller-attributed refusal audit row for invalid agent handle")
	}
	if _, err := f.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{
		AgentHandle: f.handle, Action: "confirm", RequestId: "dpr_nonexistent",
	}); err == nil {
		t.Fatal("expected unknown confirm to fail")
	}
	foundConfirmRefusal := false
	for _, ev := range listOps() {
		if ev.GetOperation() == "display.request.confirm" && ev.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED {
			foundConfirmRefusal = true
		}
	}
	if !foundConfirmRefusal {
		t.Fatal("missing refusal audit row for denied display.request.confirm")
	}
}

func TestDisplayAuditDistinguishesDeadlineFromCancellation(t *testing.T) {
	for _, tc := range []struct {
		cause error
		want  codes.Code
	}{
		{context.Canceled, codes.Canceled},
		{context.DeadlineExceeded, codes.DeadlineExceeded},
	} {
		t.Run(tc.want.String(), func(t *testing.T) {
			c := newEmbodimentTestComposition(t)
			f := newDisplayFixture(t, c.svc, c.anchorID)
			c.svc.SetDisplayInventory(func(context.Context, string, string) ([]DisplayReceiver, error) {
				return nil, fmt.Errorf("list registrations: %w", tc.cause)
			})
			_, err := c.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{AgentHandle: f.handle, Action: "list"})
			if !errors.Is(err, tc.cause) {
				t.Fatalf("display list error = %v, want %v", err, tc.cause)
			}
			events, err := c.svc.auditStore.ListEvents(&runtimev1.ListAuditEventsRequest{Domain: displayAuditDomain})
			if err != nil {
				t.Fatal(err)
			}
			for _, event := range events.GetEvents() {
				if event.GetOperation() == "display.request.list" {
					if got := event.GetPayload().GetFields()["grpc_code"].GetStringValue(); got != tc.want.String() {
						t.Fatalf("display list audit grpc_code = %q, want %s", got, tc.want)
					}
					return
				}
			}
			t.Fatal("missing display list failure audit")
		})
	}
}

func TestDisplayConcurrentActivateDoesNotReleaseWinner(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	f.bindReceiver(t, "first")
	req := f.send(t, "prepare", "first", "", nil)
	f.send(t, "confirm", "", req.RequestId, nil)
	stage := f.receive(t, "poll")
	if stage.State != "prepare" {
		t.Fatalf("expected prepare stage, got %+v", stage)
	}
	f.id = stage.DisplayId

	// Synchronize both concurrent activate calls inside the lock-free inventory check.
	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	baseInventory := f.inventory
	c.svc.displays.mu.Lock()
	c.svc.displays.inventory = func(_ context.Context, _ string, subject string) ([]DisplayReceiver, error) {
		if subject != "" {
			entered <- struct{}{}
			<-release
			for _, target := range baseInventory {
				if target.Subject == subject {
					return []DisplayReceiver{target}, nil
				}
			}
			return nil, nil
		}
		return baseInventory, nil
	}
	c.svc.displays.mu.Unlock()

	type outcome struct {
		resp *runtimev1.ReceiveLocalAppDisplayResponse
		err  error
	}
	results := make([]outcome, 2)
	var wg sync.WaitGroup
	for i := range 2 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			resp, err := f.svc.ReceiveLocalAppDisplay(f.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{
				Action: "activate", DisplayId: f.id,
			})
			results[idx] = outcome{resp: resp, err: err}
		}(i)
	}
	for range 2 {
		select {
		case <-entered:
		case <-time.After(3 * time.Second):
			close(release)
			t.Fatal("concurrent activate calls did not both enter lock-free verification")
		}
	}
	close(release)
	wg.Wait()

	var successes, denied int
	for _, r := range results {
		if r.err == nil && r.resp.GetState() == "active" {
			successes++
		} else if reason, ok := grpcerr.ExtractReasonCode(r.err); ok && reason == runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED {
			denied++
		} else {
			t.Fatalf("unexpected concurrent activate outcome: resp=%+v err=%v", r.resp, r.err)
		}
	}
	if successes != 1 || denied != 1 {
		t.Fatalf("expected 1 active winner and 1 denied loser, got successes=%d denied=%d", successes, denied)
	}
	// Winner must still be active (never released by late loser) and able to transition to visible.
	statusResp := f.send(t, "status", "", req.RequestId, nil)
	if statusResp.GetState() != "active" {
		t.Fatalf("winner was released after late concurrent activate: status=%q", statusResp.GetState())
	}
	if vis := f.receive(t, "visible"); vis.GetState() != "active" {
		t.Fatalf("active winner failed to become visible: %+v", vis)
	}
	if afterVis := f.send(t, "status", "", req.RequestId, nil); afterVis.GetState() != "visible" {
		t.Fatalf("active winner status after visible = %q, want visible", afterVis.GetState())
	}
}

func TestDisplayFirstConfirmAuditFailureRollsBackNewAnchor(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	// Create a fresh agent with zero conversation anchors.
	freshAgent := testRuntimeAgentLocalRef("agent-fresh-audit")
	if _, err := materializeRealmSourceTestAgent(t, c.svc, context.Background(), &realmSourceTestAgentInput{
		Context: testRuntimeAgentIdentityContext("agent-fresh-audit"),
	}); err != nil {
		t.Fatal(err)
	}
	f := newDisplayFixture(t, c.svc, c.anchorID)
	sender, _ := account.AuthorizedLocalAppDecisionFromContext(f.source)
	freshHandle := mintLocalAppAgentHandle(sender, freshAgent)

	prepareResp, err := f.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{
		AgentHandle: freshHandle, Action: "prepare", ReceiverRef: "first",
	})
	if err != nil || prepareResp.GetState() != "confirmation" {
		t.Fatalf("prepare fresh agent failed: resp=%+v err=%v", prepareResp, err)
	}

	// Inject a DB fault that fails ONLY the display.request.confirm audit row insert.
	if _, err := c.svc.backend.DB().Exec(`CREATE TRIGGER fail_display_confirm_audit BEFORE INSERT ON runtime_audit_event WHEN NEW.operation = 'display.request.confirm' BEGIN SELECT RAISE(ABORT, 'injected_confirm_audit_failure'); END;`); err != nil {
		t.Fatalf("create audit fault trigger: %v", err)
	}
	defer func() {
		_, _ = c.svc.backend.DB().Exec(`DROP TRIGGER IF EXISTS fail_display_confirm_audit`)
	}()

	_, confirmErr := f.svc.RequestLocalAppDisplay(f.source, &runtimev1.RequestLocalAppDisplayRequest{
		AgentHandle: freshHandle, Action: "confirm", RequestId: prepareResp.GetRequestId(),
	})
	if reason, ok := grpcerr.ExtractReasonCode(confirmErr); !ok || reason != runtimev1.ReasonCode_AUDIT_RECORD_UNAVAILABLE {
		t.Fatalf("confirm with failing audit = %v, want AUDIT_RECORD_UNAVAILABLE", confirmErr)
	}

	// Zero conversation anchors may have been persisted or cached for freshAgent.
	var persistedAnchors int
	if err := c.svc.backend.DB().QueryRow(`SELECT COUNT(*) FROM runtime_conversation_anchor WHERE local_agent_ref = ?`, freshAgent).Scan(&persistedAnchors); err != nil {
		t.Fatalf("count persisted anchors: %v", err)
	}
	if persistedAnchors != 0 {
		t.Fatalf("failed confirm audit leaked %d persisted conversation anchor(s)", persistedAnchors)
	}
	c.svc.chatSurfaceMu.Lock()
	cached := resolveLocalAgentConversationAnchorLocked(c.svc.chatAnchors, sender.AccountID, freshAgent)
	c.svc.chatSurfaceMu.Unlock()
	if cached != nil {
		t.Fatalf("failed confirm audit leaked in-memory conversation anchor %q", cached.ConversationAnchorID)
	}
}

func TestDisplaySameReceiverPrepareRenewsActiveLeaseAndAllowsEarlyOldRelease(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)

	// 1. Activate initial display on "first"
	initial := f.show(t, "first")
	oldDisplayID := initial.DisplayId
	var oldRel *displayRelation
	c.svc.displays.mu.Lock()
	for _, rel := range c.svc.displays.requests {
		if rel.displayID == oldDisplayID {
			oldRel = rel
			rel.deadline = time.Now().Add(2 * time.Second)
		}
	}
	c.svc.displays.mu.Unlock()
	if oldRel == nil {
		t.Fatal("missing active old display relation")
	}
	beforeRenew := oldRel.deadline

	// 2. Prepare and confirm replacement on the SAME receiver ("first")
	req := f.send(t, "prepare", "first", "", nil)
	if req.State != "confirmation" {
		t.Fatalf("prepare state = %q, want confirmation", req.State)
	}
	f.send(t, "confirm", "", req.RequestId, nil)

	// 3. Receiver polls with oldDisplayID -> receives new "prepare" AND renews old active lease
	f.id = oldDisplayID
	stage := f.receive(t, "poll")
	if stage.State != "prepare" || stage.DisplayId == oldDisplayID {
		t.Fatalf("unexpected prepare stage: %+v", stage)
	}
	c.svc.displays.mu.Lock()
	renewedDeadline := oldRel.deadline
	c.svc.displays.mu.Unlock()
	if !renewedDeadline.After(beforeRenew.Add(5 * time.Second)) {
		t.Fatalf("same-receiver prepare poll did not renew active lease: before=%v after=%v", beforeRenew, renewedDeadline)
	}

	// 4. Even if old display exits early before new display activates, activation succeeds cleanly (subset conflicts + nil-safe release).
	c.svc.displays.mu.Lock()
	delete(c.svc.displays.requests, oldRel.id)
	c.svc.displays.mu.Unlock()

	f.id = stage.DisplayId
	activated := f.receive(t, "activate")
	if activated.State != "active" {
		t.Fatalf("activate after early old-display release = %q, want active", activated.State)
	}
}

func TestDisplayPrepareDefaultPrecedenceMatchesR194(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)

	// Store default="other", then show one-time on "first" so CurrentReceiver="first".
	f.send(t, "default", "other", "", nil)
	f.show(t, "first")

	listed := f.send(t, "list", "", "", nil)
	if listed.CurrentReceiver != "first" || listed.ReceiverRef != "other" {
		t.Fatalf("list receivers mismatch: current=%q receiver=%q", listed.CurrentReceiver, listed.ReceiverRef)
	}

	// prepare with empty ReceiverRef must follow r194: explicit > AgentReceiver > DefaultReceiver (NOT CurrentReceiver).
	prepared := f.send(t, "prepare", "", "", nil)
	if prepared.State != "confirmation" || prepared.ReceiverRef != "other" {
		t.Fatalf("prepare without explicit receiver = (%q, %q), want (confirmation, other)", prepared.State, prepared.ReceiverRef)
	}
}

func TestDisplayCancelPendingAtomicallyWithdrawsOnlyPending(t *testing.T) {
	c := newEmbodimentTestComposition(t)
	f := newDisplayFixture(t, c.svc, c.anchorID)
	f.bindReceiver(t, "first")

	// 1. Unclaimed pending request is atomically withdrawn by cancel-pending.
	req1 := f.send(t, "prepare", "first", "", nil)
	f.send(t, "confirm", "", req1.RequestId, nil)
	withdrawn := f.send(t, "cancel-pending", "", req1.RequestId, nil)
	if withdrawn.State != "cancelled" || withdrawn.RequestId != req1.RequestId {
		t.Fatalf("cancel-pending on pending = %+v, want cancelled", withdrawn)
	}
	if poll := f.receive(t, "poll"); poll.State != "idle" {
		t.Fatalf("receiver poll after cancel-pending = %+v, want idle", poll)
	}

	// 2. Once the receiver polls and claims into prepare, cancel-pending MUST NOT
	// cancel or release the claimed handoff; it returns live state="prepare" atomically.
	req2 := f.send(t, "prepare", "first", "", nil)
	f.send(t, "confirm", "", req2.RequestId, nil)
	claimed := f.receive(t, "poll")
	if claimed.State != "prepare" {
		t.Fatalf("expected prepare after poll, got %+v", claimed)
	}
	f.id = claimed.DisplayId
	afterClaim := f.send(t, "cancel-pending", "", req2.RequestId, nil)
	if afterClaim.State != "prepare" || afterClaim.RequestId != req2.RequestId {
		t.Fatalf("cancel-pending on claimed prepare = %+v, want prepare", afterClaim)
	}
	// Receiver can still poll and activate cleanly without seeing released.
	if activated := f.receive(t, "activate"); activated.State != "active" {
		t.Fatalf("activate after cancel-pending on prepare = %+v, want active", activated)
	}
}
