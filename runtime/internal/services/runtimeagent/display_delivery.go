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

func conflictsCovered(confirmed, current []string) bool {
	for _, id := range current {
		if !slices.Contains(confirmed, id) {
			return false
		}
	}
	return true
}

func (s *Service) renewActiveSessionDisplaysLocked(caller account.LocalAppCallerDecision) {
	deadline := time.Now().Add(12 * time.Second)
	for _, other := range s.displays.requests {
		if other.state == "active" && sameDisplaySession(other.receiver, caller) && s.displayWorkCurrent(other) {
			other.deadline = deadline
		}
	}
}

// resolvePendingDisplay must be called with s.displays.mu held and returns with s.displays.mu held.
// Heavy inventory and asset-validation I/O runs with s.displays.mu released.
func (s *Service) resolvePendingDisplay(ctx context.Context, caller account.LocalAppCallerDecision, audit *displayAudit) (*displayRelation, error) {
	d := &s.displays
	var candidate *displayRelation
	for _, r := range d.requests {
		if !r.matches(caller) || r.state != "pending" && !(r.state == "prepare" && sameDisplaySession(r.receiver, caller)) {
			continue
		}
		if r.state == "prepare" {
			return r, nil
		}
		candidate = r
		break
	}
	if candidate == nil {
		return nil, nil
	}
	pendingID := candidate.id
	pendingAgent := candidate.agent
	pendingWork := candidate.work
	pendingTarget := candidate.target

	d.mu.Unlock()
	targets, invErr := d.inventory(ctx, caller.AccountID, caller.RegisteredAppSubject)
	body, motion, workErr := s.validatedWork(ctx, pendingAgent, pendingWork, nil)
	d.mu.Lock()
	d.expire()

	// The polling session can disappear during inventory or asset I/O.
	// Leave the confirmed request available to a live replacement.
	if !displaySessionLive(caller) {
		return nil, localAppAgentAccessDenied()
	}
	r := d.requests[pendingID]
	if r == nil || r.state != "pending" || !r.matches(caller) || !sameWork(r.work, pendingWork) {
		return nil, nil
	}
	if invErr != nil || len(targets) != 1 || !sameDisplayProgram(pendingTarget, targets[0]) || !s.displayWorkCurrent(r) || !conflictsCovered(r.replaces, d.conflicts(caller.AccountID, r.agent, r.target.Subject)) {
		r.release()
		return nil, localAppAgentAccessDenied()
	}
	if workErr != nil {
		r.release()
		return nil, workErr
	}
	nextID := displayID("dsp_")
	audit.setOperation("display.receive.claim")
	audit.set("local_agent_ref", r.agent)
	audit.set("request_id", r.id)
	audit.set("display_id", nextID)
	if err := audit.recordBeforeEffect(); err != nil {
		return nil, err
	}
	if !displaySessionLive(caller) {
		return nil, localAppAgentAccessDenied()
	}
	r.state = "prepare"
	r.receiver = caller
	r.displayID = nextID
	r.body = body
	r.motion = motion
	return r, nil
}

func (d *displayRegistry) acknowledgeRelease(released *displayRelation) {
	released.release()
	released.stopPending = false
	for _, r := range d.requests {
		r.waiting = slices.DeleteFunc(r.waiting, func(item string) bool { return item == released.displayID })
	}
}

// activateDisplay must be called with s.displays.mu held and returns with s.displays.mu held.
// Necessary activation verification runs with s.displays.mu released, then re-checks state atomically.
func (s *Service) activateDisplay(ctx context.Context, caller account.LocalAppCallerDecision, r *displayRelation, audit *displayAudit) (*displayRelation, error) {
	d := &s.displays
	rID := r.id
	displayID := r.displayID
	sender := r.sender
	target := r.target
	agent := r.agent
	work := r.work

	d.mu.Unlock()
	targets, invErr := d.inventory(ctx, sender.AccountID, target.Subject)
	_, _, workErr := s.validatedWork(ctx, agent, work, nil)
	d.mu.Lock()
	d.expire()

	current := d.lookup(caller, displayID)
	if current == nil || current.id != rID || current.state != "prepare" || !sameWork(current.work, work) {
		return nil, localAppAgentAccessDenied()
	}
	if invErr != nil || len(targets) != 1 || !sameDisplayProgram(current.target, targets[0]) || !conflictsCovered(current.replaces, d.conflicts(current.sender.AccountID, current.agent, current.target.Subject)) || !displaySessionLive(current.sender) || !displaySessionLive(current.receiver) {
		current.release()
		return nil, localAppAgentAccessDenied()
	}
	if workErr != nil {
		current.release()
		return nil, workErr
	}
	s.mu.RLock()
	entry := s.agents[current.agent]
	valid := entry != nil && !entry.presentation.damageCurrent && entry.Agent.GetLifecycleStatus() == runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE && sameWork(current.work, entry.Agent.PresentationProfile) && current.work.GetWorkRevision() == entry.Agent.PresentationProfile.GetWorkRevision()
	autoplay := false
	if valid {
		autoplay = entry.Agent.PresentationProfile.GetAvatarAutoplay()
	}
	s.mu.RUnlock()
	if !valid {
		current.release()
		return nil, localAppAgentAccessDenied()
	}
	audit.set("local_agent_ref", current.agent)
	audit.set("display_id", current.displayID)
	audit.set("replaces_count", len(current.replaces))
	if err := audit.recordBeforeEffect(); err != nil {
		current.release()
		return nil, err
	}
	for _, id := range current.replaces {
		if old := d.requests[id]; old != nil && old.state == "active" {
			old.release()
		}
	}
	// A lease can also end before this handoff, e.g. when replacing a
	// work. Wait for the exact affected devices, never unrelated partners.
	for _, old := range d.requests {
		if old.stopPending && old.sender.AccountID == current.sender.AccountID &&
			(old.agent == current.agent || old.target.Subject == current.target.Subject) {
			current.waiting = append(current.waiting, old.displayID)
		}
	}
	current.state = "active"
	current.autoplay = autoplay
	return current, nil
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r195
func (s *Service) ReceiveLocalAppDisplay(ctx context.Context, req *runtimev1.ReceiveLocalAppDisplayRequest) (_ *runtimev1.ReceiveLocalAppDisplayResponse, err error) {
	audit := s.beginDisplayAudit(ctx, "display.receive")
	defer func() { audit.finish(err) }()
	if req != nil {
		action := boundedDisplayAction(req.Action)
		audit.setOperation("display.receive." + action)
		audit.set("action", action)
		if req.DisplayId != "" {
			audit.set("display_id", req.DisplayId)
		}
	}
	caller, ok := authorizedLocalAppAgentDecision(ctx, localappop.OperationAgentDisplayReceive)
	if ok {
		audit.bind(caller)
	}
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
		d.ready[caller.SessionID] = displayReadiness{
			until: time.Now().Add(3 * time.Second), receiver: caller,
		}
		pending, err := s.resolvePendingDisplay(ctx, caller, audit)
		if err != nil {
			return nil, err
		}
		if pending != nil {
			// Keep the same receiver session's existing active display lease alive
			// while preparing its replacement so large asset downloads cannot starve it.
			s.renewActiveSessionDisplaysLocked(caller)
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
	audit.set("local_agent_ref", r.agent)
	audit.set("display_id", r.displayID)
	if req.Action == "release" {
		if err = audit.recordBeforeEffect(); err != nil {
			return nil, err
		}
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
			activated, err := s.activateDisplay(ctx, caller, r, audit)
			if err != nil {
				return nil, err
			}
			r = activated
		case "reject":
			if err = audit.recordBeforeEffect(); err != nil {
				return nil, err
			}
			r.release()
			r.state = "rejected"
			return &runtimev1.ReceiveLocalAppDisplayResponse{State: "released", DisplayId: r.displayID}, nil
		case "read", "poll":
			s.renewActiveSessionDisplaysLocked(caller)
		default:
			return nil, localAppAgentAccessDenied()
		}
	} else {
		switch req.Action {
		case "hidden":
			if err = audit.recordBeforeEffect(); err != nil {
				return nil, err
			}
			r.visible = false
			r.speech = nil
		case "muted":
			if err = audit.recordBeforeEffect(); err != nil {
				return nil, err
			}
			r.visible = true
			r.muted = true
			r.speech = nil
		case "visible":
			if err = audit.recordBeforeEffect(); err != nil {
				return nil, err
			}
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
			// Artifact and transcript reads can block. A switch, mute or
			// revocation during that wait must win before disclosure.
			ticket := r.speech
			agent, anchor, artifactID := r.agent, r.anchor, ticket.artifact
			d.mu.Unlock()
			artifact, err := s.readConversationArtifact(agent, anchor, artifactID)
			d.mu.Lock()
			d.expire()
			if s.isClosed() || !displaySessionLive(caller) || d.lookup(caller, req.DisplayId) != r ||
				!r.canPlay() || r.speech != ticket || ticket.artifact != artifactID || r.agent != agent || r.anchor != anchor {
				return nil, localAppAgentAccessDenied()
			}
			s.mu.RLock()
			current := s.displayWorkCurrentLocked(r)
			if current {
				profile := s.agents[agent].Agent.PresentationProfile
				current = profile.GetAvatarAutoplay() && profile.GetDefaultVoiceReference() == ticket.voice
			}
			s.mu.RUnlock()
			if !current {
				return nil, localAppAgentAccessDenied()
			}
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
		chunk := content[req.Offset:min(int(req.Offset)+presentationAssetStreamChunkBytes, len(content))]
		audit.set("material", req.Material)
		audit.set("offset", int64(req.Offset))
		audit.set("chunk_bytes", int64(len(chunk)))
		if req.VoiceId != "" {
			audit.set("voice_id", req.VoiceId)
		}
		if err = audit.recordBeforeEffect(); err != nil {
			return nil, err
		}
		out.Total = uint32(len(content))
		out.Data = chunk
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
