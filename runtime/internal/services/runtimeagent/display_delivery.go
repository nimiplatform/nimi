package runtimeagent

import (
	"context"
	"slices"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	account "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

func (d *displayRegistry) lookup(caller account.LocalAppCallerDecision, id string) *displayRelation {
	if id == "" {
		return nil
	}
	for _, r := range d.requests {
		if r.displayID == id && r.matches(caller) && sameDisplaySession(r.receiver, caller) {
			return r
		}
	}
	return nil
}

func (s *Service) resolvePendingDisplay(ctx context.Context, caller account.LocalAppCallerDecision) (*displayRelation, error) {
	d := &s.displays
	for _, r := range d.requests {
		if !r.matches(caller) || r.state != "pending" && !(r.state == "prepare" && sameDisplaySession(r.receiver, caller)) {
			continue
		}
		if r.state == "prepare" {
			return r, nil
		}
		targets, err := d.inventory(ctx, caller.AccountID, caller.RegisteredAppSubject)
		if err != nil || len(targets) != 1 || !sameDisplayProgram(r.target, targets[0]) || !s.displayWorkCurrent(r) || !slices.Equal(r.replaces, d.conflicts(caller.AccountID, r.agent, r.target.Subject)) {
			r.release()
			return nil, localAppAgentAccessDenied()
		}
		body, motion, err := s.validatedWork(ctx, r.agent, r.work, nil)
		if err != nil {
			r.release()
			return nil, err
		}
		r.state = "prepare"
		r.receiver = caller
		r.displayID = displayID("dsp_")
		r.body = body
		r.motion = motion
		return r, nil
	}
	return nil, nil
}

func (d *displayRegistry) acknowledgeRelease(released *displayRelation) {
	released.release()
	released.stopPending = false
	for _, r := range d.requests {
		r.waiting = slices.DeleteFunc(r.waiting, func(item string) bool { return item == released.displayID })
	}
}

func (s *Service) activateDisplay(ctx context.Context, r *displayRelation) error {
	d := &s.displays
	targets, err := d.inventory(ctx, r.sender.AccountID, r.target.Subject)
	if err != nil || len(targets) != 1 || !sameDisplayProgram(r.target, targets[0]) || !slices.Equal(r.replaces, d.conflicts(r.sender.AccountID, r.agent, r.target.Subject)) || !displaySessionLive(r.sender) || !displaySessionLive(r.receiver) {
		return localAppAgentAccessDenied()
	}
	if _, _, err := s.validatedWork(ctx, r.agent, r.work, nil); err != nil {
		return err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	entry := s.agents[r.agent]
	if entry == nil || entry.presentation.damageCurrent || entry.Agent.GetLifecycleStatus() != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE || !sameWork(r.work, entry.Agent.PresentationProfile) || r.work.GetWorkRevision() != entry.Agent.PresentationProfile.GetWorkRevision() {
		return localAppAgentAccessDenied()
	}
	for _, id := range r.replaces {
		d.requests[id].release()
	}
	// A lease can also end before this handoff, e.g. when replacing a
	// work. Wait for the exact affected devices, never unrelated partners.
	for _, old := range d.requests {
		if old.stopPending && old.sender.AccountID == r.sender.AccountID &&
			(old.agent == r.agent || old.target.Subject == r.target.Subject) {
			r.waiting = append(r.waiting, old.displayID)
		}
	}
	r.state = "active"
	r.autoplay = entry.Agent.PresentationProfile.GetAvatarAutoplay()
	return nil
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r195
func (s *Service) ReceiveLocalAppDisplay(ctx context.Context, req *runtimev1.ReceiveLocalAppDisplayRequest) (*runtimev1.ReceiveLocalAppDisplayResponse, error) {
	caller, ok := authorizedLocalAppAgentDecision(ctx, localappop.OperationAgentDisplayReceive)
	d := &s.displays
	if !ok || req == nil || d.inventory == nil || s.isClosed() || caller.OperationCapability != "agent.embodiment" || caller.TrustClass == account.LocalAppTrustClassRemote || !displaySessionLive(caller) {
		return nil, localAppAgentAccessDenied()
	}
	if req.Action != "read" && (req.Material != "" || req.Offset != 0 || req.VoiceId != "") {
		return nil, invalidAgentPresentationProfile()
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.expire()
	r := d.lookup(caller, req.DisplayId)
	if req.Action == "poll" {
		d.ready[caller.AccountID+"\x00"+caller.RegisteredAppSubject] = displayReadiness{
			until: time.Now().Add(3 * time.Second), runStopped: caller.InstalledRunStopped,
		}
		pending, err := s.resolvePendingDisplay(ctx, caller)
		if err != nil {
			return nil, err
		}
		if pending != nil {
			r = pending
		}
		if r == nil {
			if req.DisplayId != "" {
				return &runtimev1.ReceiveLocalAppDisplayResponse{State: "released", DisplayId: req.DisplayId}, nil
			}
			return &runtimev1.ReceiveLocalAppDisplayResponse{State: "idle"}, nil
		}
	}
	if r == nil {
		return nil, localAppAgentAccessDenied()
	}
	if req.Action == "release" {
		d.acknowledgeRelease(r)
		return &runtimev1.ReceiveLocalAppDisplayResponse{State: "released", DisplayId: r.displayID}, nil
	}
	if r.state != "active" && r.state != "prepare" || !s.displayWorkCurrent(r) {
		r.release()
		if req.Action != "poll" {
			return nil, localAppAgentAccessDenied()
		}
		return &runtimev1.ReceiveLocalAppDisplayResponse{State: "released", DisplayId: r.displayID}, nil
	}
	r.receiver = caller
	if r.state == "prepare" {
		switch req.Action {
		case "activate":
			if err := s.activateDisplay(ctx, r); err != nil {
				r.release()
				return nil, err
			}
		case "reject":
			r.release()
			r.state = "rejected"
			return &runtimev1.ReceiveLocalAppDisplayResponse{State: "released", DisplayId: r.displayID}, nil
		case "read", "poll":
		default:
			return nil, localAppAgentAccessDenied()
		}
	} else {
		switch req.Action {
		case "hidden":
			r.visible = false
			r.speech = nil
		case "muted":
			r.visible = true
			r.muted = true
			r.speech = nil
		case "visible":
			r.visible = true
			r.muted = false
		case "poll", "read":
		default:
			return nil, localAppAgentAccessDenied()
		}
		if req.Action == "hidden" || req.Action == "muted" || req.Action == "visible" {
			r.recallUntil = time.Time{}
		}
	}
	if r.state == "active" {
		r.deadline = time.Now().Add(12 * time.Second)
		s.mu.RLock()
		if entry := s.agents[r.agent]; entry != nil {
			r.autoplay = entry.Agent.PresentationProfile.GetAvatarAutoplay()
		}
		s.mu.RUnlock()
		if !r.canPlay() {
			r.speech = nil
		}
	}
	out := &runtimev1.ReceiveLocalAppDisplayResponse{State: r.state, DisplayId: r.displayID, AgentHandle: mintLocalAppAgentHandle(caller, r.agent), ConversationAnchorId: r.anchor, DisplayName: r.name, Format: displayFormat(r.work), HasMotion: r.motion != nil, Revision: r.work.GetWorkRevision(), Quiet: r.quiet, Autoplay: r.autoplay, CanPlay: r.canPlay()}
	if req.Action == "poll" && r.state == "active" && time.Now().Before(r.recallUntil) {
		out.State = "recall"
	}
	if r.canPlay() && r.speech != nil && r.speech.artifact != "" {
		out.VoiceId = r.speech.id
		out.VoiceTurnRef = r.speech.turn
		out.VoiceMediaType = r.speech.mediaType
	}
	if req.Action == "read" {
		var content []byte
		switch req.Material {
		case "body":
			if r.body != nil {
				content = r.body.content
			}
		case "motion":
			if r.motion != nil {
				content = r.motion.content
			}
		case "voice":
			if req.VoiceId == "" || req.VoiceId != out.VoiceId {
				return nil, localAppAgentAccessDenied()
			}
			artifact, err := s.readConversationArtifact(r.agent, r.anchor, r.speech.artifact)
			if err != nil {
				return nil, err
			}
			content = artifact.Bytes
		default:
			return nil, invalidAgentPresentationProfile()
		}
		if int(req.Offset) >= len(content) {
			return nil, localAppAgentAccessDenied()
		}
		out.Total = uint32(len(content))
		out.Data = content[req.Offset:min(int(req.Offset)+presentationAssetStreamChunkBytes, len(content))]
	} else if req.Action == "poll" && r.state == "active" {
		scope := localAppEmbodimentScope{localAgentRef: r.agent, conversationAnchorID: r.anchor}
		state, err := newRuntimeAgentEmbodimentSemanticOwner(s).SnapshotLocalAppEmbodiment(ctx, scope)
		if err != nil {
			return nil, localAppEmbodimentRPCError(err)
		}
		out.Snapshot, err = localAppEmbodimentSnapshotToProto(state)
		if err != nil {
			return nil, localAppEmbodimentRPCError(err)
		}
	}
	if !displaySessionLive(caller) || !s.displayWorkCurrent(r) {
		return nil, localAppAgentAccessDenied()
	}
	return out, nil
}
