package runtimeagent

import (
	"context"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	account "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/proto"
)

type displayFixture struct {
	svc                *Service
	source, receiver   context.Context
	runStopped         <-chan struct{}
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
	caller.InstalledRunStopped = f.runStopped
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

func TestDisplayInstalledRunStopOnlyReleasesThatRunsPlayback(t *testing.T) {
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

func TestDisplayInstalledRunStopBeforeNextRequestRequiresColdLaunch(t *testing.T) {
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
