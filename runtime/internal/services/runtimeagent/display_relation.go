package runtimeagent

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"slices"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	account "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// DisplayReceiver comes from the live installation or supervised development
// registration. The subject and generation fences never enter an App response.
type DisplayReceiver struct {
	Subject                                 string
	SourceGeneration, DeclarationGeneration uint64
	View                                    *runtimev1.LocalAppDisplayReceiver
}

type DisplayInventory func(context.Context, string, string) ([]DisplayReceiver, error)

type displayRegistry struct {
	mu        sync.Mutex
	inventory DisplayInventory
	requests  map[string]*displayRelation
	ready     map[string]displayReadiness
}

type displayReadiness struct {
	until      time.Time
	runStopped <-chan struct{}
}

type displayRelation struct {
	id, displayID, state                      string
	sender, receiver                          account.LocalAppCallerDecision
	agent, anchor, name                       string
	target                                    DisplayReceiver
	work                                      *runtimev1.AgentPresentationProfile
	deadline                                  time.Time
	replaces                                  []string
	waiting                                   []string
	stopPending                               bool
	requestedHere                             bool
	recallUntil                               time.Time
	launched, visible, muted, quiet, autoplay bool
	body, motion                              *validatedPresentationAsset
	speech                                    *displaySpeech
}

func (s *Service) SetDisplayInventory(inventory DisplayInventory) {
	s.displays = displayRegistry{inventory: inventory, requests: make(map[string]*displayRelation), ready: make(map[string]displayReadiness)}
}

func displayID(prefix string) string {
	var b [24]byte
	rand.Read(b[:])
	return prefix + base64.RawURLEncoding.EncodeToString(b[:])
}

func installedRunStopped(stopped <-chan struct{}) bool {
	select {
	case <-stopped:
		return true
	default:
		return false
	}
}

func displaySessionLive(d account.LocalAppCallerDecision) bool {
	select {
	case <-d.SessionInvalidated:
		return false
	case <-d.InstalledRunStopped:
		return false
	default:
		return d.ExpiresAt.IsZero() || time.Now().Before(d.ExpiresAt)
	}
}

func sameDisplaySession(a, b account.LocalAppCallerDecision) bool {
	return a.AccountID == b.AccountID && a.AccountGeneration == b.AccountGeneration && a.SessionID == b.SessionID && a.RegisteredAppSubject == b.RegisteredAppSubject && a.RuntimeBootEpoch == b.RuntimeBootEpoch
}

func (target DisplayReceiver) matchesRegistration(d account.LocalAppCallerDecision) bool {
	return target.Subject == d.RegisteredAppSubject && target.View.AppId == d.AppID &&
		target.SourceGeneration == d.SourceGeneration && target.DeclarationGeneration == d.DeclarationGeneration
}

func (r *displayRelation) matches(d account.LocalAppCallerDecision) bool {
	return r.sender.AccountID == d.AccountID && r.sender.AccountGeneration == d.AccountGeneration && r.sender.RuntimeBootEpoch == d.RuntimeBootEpoch &&
		r.target.matchesRegistration(d) && (!r.requestedHere || sameDisplaySession(r.sender, d))
}

func (r *displayRelation) release() {
	if r.state == "active" {
		r.stopPending = r.visible && !r.muted
	}
	r.state = "released"
	r.speech = nil
	r.body = nil
	r.motion = nil
	r.work = nil
	r.name, r.anchor = "", ""
	r.waiting, r.replaces = nil, nil
	r.deadline = time.Now().Add(time.Minute)
}

func (r *displayRelation) visibleState() string {
	if len(r.waiting) > 0 {
		return "visible-awaiting-release"
	}
	return "visible"
}

func (d *displayRegistry) expire() {
	now := time.Now()
	for id, r := range d.requests {
		// The process owner can confirm a stopped run after its session was
		// revoked and even after a replacement has become visible.
		if (r.state == "active" || r.stopPending) && installedRunStopped(r.receiver.InstalledRunStopped) {
			d.acknowledgeRelease(r)
		}
		switch r.state {
		case "active":
			if !displaySessionLive(r.receiver) || now.After(r.deadline) {
				r.release()
			}
		case "released", "rejected", "cancelled":
			// Losing the lease revokes access but cannot certify that the
			// device stopped. Keep the scoped receipt until acknowledgement.
			if !r.stopPending && now.After(r.deadline) {
				delete(d.requests, id)
			}
		default:
			if now.After(r.deadline) || !displaySessionLive(r.sender) || r.displayID != "" && !displaySessionLive(r.receiver) {
				delete(d.requests, id)
			}
		}
	}
	for key, ready := range d.ready {
		if now.After(ready.until) || installedRunStopped(ready.runStopped) {
			delete(d.ready, key)
		}
	}
}

func (d *displayRegistry) conflicts(accountID, agent, subject string) []string {
	var ids []string
	for _, r := range d.requests {
		if r.state == "active" && r.sender.AccountID == accountID && (r.agent == agent || r.target.Subject == subject) {
			ids = append(ids, r.id)
		}
	}
	slices.Sort(ids)
	return ids
}

func (s *Service) preferences(ctx context.Context, accountID, agent string) (def, override string, quiet bool, err error) {
	rows, err := s.backend.DB().QueryContext(ctx, "SELECT local_agent_ref,receiver_ref,quiet FROM runtime_display_preference WHERE account_id=? AND local_agent_ref IN ('',?)", accountID, agent)
	if err != nil {
		return "", "", false, err
	}
	defer rows.Close()
	for rows.Next() {
		var a, ref string
		var q bool
		if err = rows.Scan(&a, &ref, &q); err != nil {
			return "", "", false, err
		}
		if a == "" {
			def = ref
		} else {
			override = ref
			quiet = q
		}
	}
	return def, override, quiet, rows.Err()
}

func (s *Service) changeDisplayPreference(ctx context.Context, caller account.LocalAppCallerDecision, agent string, req *runtimev1.RequestLocalAppDisplayRequest) error {
	if req.Action == "default" {
		agent = ""
	}
	return s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		if !displaySessionLive(caller) {
			return localAppAgentAccessDenied()
		}
		if req.Action == "quiet" {
			_, err := tx.ExecContext(ctx, "INSERT INTO runtime_display_preference(account_id,local_agent_ref,quiet) VALUES (?,?,?) ON CONFLICT(account_id,local_agent_ref) DO UPDATE SET quiet=excluded.quiet", caller.AccountID, agent, req.GetQuiet())
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO runtime_display_preference(account_id,local_agent_ref,receiver_ref) VALUES (?,?,?) ON CONFLICT(account_id,local_agent_ref) DO UPDATE SET receiver_ref=excluded.receiver_ref", caller.AccountID, agent, req.ReceiverRef)
		return err
	})
}

func displayFormat(p *runtimev1.AgentPresentationProfile) string {
	if p.GetAvatarAssetRef() == "" {
		return "self"
	}
	f, _ := agentPresentationFormatLabel(p.GetContentFormat())
	return f
}

func displayTarget(list []DisplayReceiver, ref string) (DisplayReceiver, bool) {
	for _, receiver := range list {
		if receiver.View.ReceiverRef == ref {
			return receiver, true
		}
	}
	return DisplayReceiver{}, false
}

func sameDisplayProgram(a, b DisplayReceiver) bool {
	return a.Subject == b.Subject && a.SourceGeneration == b.SourceGeneration && a.DeclarationGeneration == b.DeclarationGeneration &&
		a.View.ReceiverRef == b.View.ReceiverRef && a.View.AppId == b.View.AppId && a.View.Interactive == b.View.Interactive && slices.Equal(a.View.Formats, b.View.Formats)
}

func (s *Service) displayWorkCurrent(r *displayRelation) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.displayWorkCurrentLocked(r)
}

func (s *Service) displayWorkCurrentLocked(r *displayRelation) bool {
	e := s.agents[r.agent]
	return e != nil && !e.presentation.damageCurrent && e.Agent.GetOwnerUserId() == r.sender.AccountID && !s.accountTerminationFencedLocked(r.sender.AccountID) &&
		e.Agent.GetLifecycleStatus() == runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE && sameWork(r.work, e.Agent.PresentationProfile) && r.work.GetWorkRevision() == e.Agent.PresentationProfile.GetWorkRevision()
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r194
func (s *Service) RequestLocalAppDisplay(ctx context.Context, req *runtimev1.RequestLocalAppDisplayRequest) (*runtimev1.RequestLocalAppDisplayResponse, error) {
	d := &s.displays
	if req == nil || d.inventory == nil || s.isClosed() {
		return nil, localAppAgentAccessDenied()
	}
	resolved, _, err := s.resolveLocalAppAgent(ctx, localappop.OperationAgentDisplayRequest, req.AgentHandle)
	if err != nil {
		return nil, err
	}
	caller, agent := resolved.decision, resolved.identity.LocalAgentRef
	if !displaySessionLive(caller) || caller.TrustClass == account.LocalAppTrustClassRemote {
		return nil, localAppAgentAccessDenied()
	}
	if req.ConversationAnchorId != "" {
		if err = s.validateLocalAppConversationResource(resolved, req.ConversationAnchorId); err != nil {
			return nil, err
		}
	}
	if (req.Quiet != nil) != (req.Action == "quiet") ||
		(req.RequestId != "") != (req.Action == "confirm" || req.Action == "status" || req.Action == "cancel") ||
		(req.Action == "recall" && req.ReceiverRef == "") ||
		(req.ReceiverRef != "" && req.Action != "default" && req.Action != "override" && req.Action != "prepare" && req.Action != "recall") {
		return nil, invalidAgentPresentationProfile()
	}
	here := req.Action == "prepare-here"
	var receivers []DisplayReceiver
	if req.Action != "status" && req.Action != "cancel" && req.Action != "quiet" {
		subject := ""
		if here {
			subject = caller.RegisteredAppSubject
			if subject == "" {
				return nil, localAppAgentAccessDenied()
			}
		}
		receivers, err = d.inventory(ctx, caller.AccountID, subject)
		if err != nil {
			return nil, err
		}
	}
	out := &runtimev1.RequestLocalAppDisplayResponse{State: "idle", Format: displayFormat(resolved.entry.PresentationProfile), HasMotion: resolved.entry.PresentationProfile.GetMotionAssetRef() != ""}
	for _, r := range receivers {
		out.Receivers = append(out.Receivers, r.View)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.expire()
	if req.Action == "default" || req.Action == "override" || req.Action == "quiet" {
		if req.Action != "quiet" && (caller.AppID != "nimi.desktop" || caller.TrustClass != account.LocalAppTrustClassBuiltIn) {
			return nil, localAppAgentAccessDenied()
		}
		if _, ok := displayTarget(receivers, req.ReceiverRef); !ok && req.ReceiverRef != "" {
			return nil, localAppAgentAccessDenied()
		}
		if err = s.changeDisplayPreference(ctx, caller, agent, req); err != nil {
			return nil, err
		}
		if req.Action == "quiet" {
			for _, r := range d.requests {
				if r.agent == agent && r.sender.AccountID == caller.AccountID {
					r.quiet = req.GetQuiet()
					if r.quiet {
						r.speech = nil
					}
				}
			}
		}
	}
	out.DefaultReceiver, out.AgentReceiver, out.Quiet, err = s.preferences(ctx, caller.AccountID, agent)
	if err != nil {
		return nil, err
	}
	for _, r := range d.requests {
		if r.state == "active" && r.agent == agent && r.sender.AccountID == caller.AccountID && s.displayWorkCurrent(r) {
			out.CurrentReceiver = r.target.View.ReceiverRef
			out.CanPlay = r.canPlay()
			if req.Action == "recall" && req.ReceiverRef == out.CurrentReceiver {
				target, ok := displayTarget(receivers, req.ReceiverRef)
				if !ok || !sameDisplayProgram(r.target, target) || caller.AccountGeneration != r.receiver.AccountGeneration ||
					caller.RuntimeBootEpoch != r.receiver.RuntimeBootEpoch || req.ConversationAnchorId != "" && req.ConversationAnchorId != r.anchor {
					break
				}
				// Only the existing receiver can reveal its window. No activation,
				// work transfer, playback change or cold launch occurs here.
				r.recallUntil = time.Now().Add(6 * time.Second)
				out.ReceiverRef, out.State = out.CurrentReceiver, "recalling"
				return out, nil
			}
			if req.Action == "list" && time.Now().Before(r.recallUntil) {
				out.State = "recalling"
			} else if req.Action == "list" && r.visible {
				out.State = r.visibleState()
			}
		}
	}
	out.ReceiverRef = firstNonEmpty(req.ReceiverRef, out.AgentReceiver, out.DefaultReceiver)
	switch req.Action {
	case "list", "default", "override", "quiet":
		return out, nil
	case "recall":
		out.State = "unavailable"
		return out, nil
	case "prepare", "prepare-here":
		if here {
			if len(receivers) != 1 || !receivers[0].matchesRegistration(caller) {
				out.ReceiverRef, out.State = "", "unavailable"
				return out, nil
			}
			out.ReceiverRef = receivers[0].View.ReceiverRef
		} else {
			out.ReceiverRef = firstNonEmpty(req.ReceiverRef, out.CurrentReceiver, out.AgentReceiver, out.DefaultReceiver)
		}
		target, ok := displayTarget(receivers, out.ReceiverRef)
		if !ok {
			out.State = "unavailable"
			return out, nil
		}
		if s.isDisplayWorkDamaged(agent) {
			out.State = "invalid-work"
			return out, nil
		}
		if !slices.Contains(target.View.Formats, out.Format) || out.HasMotion && !slices.Contains(target.View.Formats, "vrma") {
			out.State = "unsupported"
			return out, nil
		}
		if _, _, err = s.validatedWork(ctx, agent, resolved.entry.PresentationProfile, nil); err != nil {
			out.State = "invalid-work"
			return out, nil
		}
		replaces := d.conflicts(caller.AccountID, agent, target.Subject)
		for _, id := range replaces {
			if d.requests[id].agent != agent {
				out.ReplacesOther = true
			}
		}
		for id, r := range d.requests {
			if r.state == "confirmation" && sameDisplaySession(caller, r.sender) && r.agent == agent {
				delete(d.requests, id)
			}
		}
		id := displayID("dpr_")
		d.requests[id] = &displayRelation{id: id, state: "confirmation", sender: caller, agent: agent, anchor: req.ConversationAnchorId, name: resolved.entry.DisplayName, target: target, requestedHere: here, work: selectedWork(resolved.entry.PresentationProfile), deadline: time.Now().Add(time.Minute), replaces: replaces, quiet: out.Quiet}
		out.State = "confirmation"
		out.RequestId = id
		return out, nil
	case "cancel", "status", "confirm":
		r := d.requests[req.RequestId]
		if r == nil || r.agent != agent || !sameDisplaySession(caller, r.sender) {
			return nil, localAppAgentAccessDenied()
		}
		if req.Action == "cancel" {
			if r.state == "active" {
				return nil, status.Error(codes.FailedPrecondition, "display already active")
			}
			r.release()
			r.state = "cancelled"
		}
		if req.Action == "confirm" {
			target, ok := displayTarget(receivers, r.target.View.ReceiverRef)
			if !ok || r.state != "confirmation" || !sameDisplayProgram(r.target, target) || !s.displayWorkCurrent(r) || !slices.Equal(r.replaces, d.conflicts(caller.AccountID, agent, target.Subject)) {
				return nil, localAppAgentAccessDenied()
			}
			if r.anchor == "" {
				anchor, openErr := s.ensureAgentConversation(resolved.identity, caller.AppID, caller.RegisteredAppSubject, nil)
				if openErr != nil {
					return nil, openErr
				}
				r.anchor = anchor.GetSnapshot().GetAnchor().GetConversationAnchorId()
			}
			for id, other := range d.requests {
				if id != r.id && other.sender.AccountID == caller.AccountID && (other.agent == agent || other.target.Subject == target.Subject) && (other.state == "pending" || other.state == "prepare" || other.state == "confirmation") {
					delete(d.requests, id)
				}
			}
			r.state = "pending"
			r.deadline = time.Now().Add(45 * time.Second)
			_, ready := d.ready[caller.AccountID+"\x00"+target.Subject]
			out.NeedsLaunch = !r.requestedHere && !ready
		}
		out.RequestId = r.id
		out.ReceiverRef = r.target.View.ReceiverRef
		out.State = r.state
		out.CanPlay = r.canPlay()
		if r.state == "active" && r.visible {
			out.State = r.visibleState()
		}
		return out, nil
	default:
		return nil, invalidAgentPresentationProfile()
	}
}

// ResolveDisplayLaunch claims an exact pending cold launch once. Only the
// verified Desktop launch resolver receives the private registration subject.
func (s *Service) ResolveDisplayLaunch(ctx context.Context, accountID, id string) (string, error) {
	d := &s.displays
	d.mu.Lock()
	defer d.mu.Unlock()
	d.expire()
	r := d.requests[id]
	if r == nil || r.sender.AccountID != accountID || r.state != "pending" || r.requestedHere || r.launched || !s.displayWorkCurrent(r) {
		return "", localAppAgentAccessDenied()
	}
	list, err := d.inventory(ctx, accountID, r.target.Subject)
	if err != nil || len(list) != 1 || !sameDisplayProgram(r.target, list[0]) {
		return "", localAppAgentAccessDenied()
	}
	r.launched = true
	return r.target.Subject, nil
}
