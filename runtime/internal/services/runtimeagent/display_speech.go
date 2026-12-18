package runtimeagent

import (
	"strings"
	"time"
)

// A speech ticket is private to the exact display and primary message. Once
// invalidated, neither a late Job nor an explicit render can restore it.
type displaySpeech struct {
	id, turn, message, artifact, mediaType, voice string
}

func (r *displayRelation) canPlay() bool {
	return r.state == "active" && r.visible && r.autoplay && !r.quiet && !r.muted && len(r.waiting) == 0 && displaySessionLive(r.receiver) && time.Now().Before(r.deadline)
}

// The display and Agent locks cover both the durable transcript commit and
// this decision. Even an immediate switch after commit cannot claim its audio.
func (s *Service) captureDisplaySpeechLocked(session *publicChatAnchorState, turn, message string) *displaySpeech {
	s.displays.expire()
	for _, r := range s.displays.requests {
		if r.state != "active" || r.agent != session.AgentID || r.anchor != session.ConversationAnchorID || r.sender.AccountID != session.SubjectUserID {
			continue
		}
		r.speech = nil
		if !r.canPlay() || !s.displayWorkCurrentLocked(r) {
			return nil
		}
		profile := s.agents[r.agent].Agent.PresentationProfile
		if !profile.GetAvatarAutoplay() || profile.GetDefaultVoiceReference() == "" {
			return nil
		}
		r.speech = &displaySpeech{id: displayID("dva_"), turn: turn, message: message, voice: profile.GetDefaultVoiceReference()}
		return r.speech
	}
	return nil
}

func (s *Service) committedDisplaySpeech(anchor, turn, message string) *displaySpeech {
	s.displays.mu.Lock()
	defer s.displays.mu.Unlock()
	for _, r := range s.displays.requests {
		if r.anchor == anchor && r.speech != nil && r.speech.turn == turn && r.speech.message == message {
			return r.speech
		}
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r196
func (s *Service) displaySpeechEligible(ticket *displaySpeech, artifact string) bool {
	if ticket == nil {
		return false
	}
	d := &s.displays
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, r := range d.requests {
		if r.speech != ticket || !r.canPlay() || !s.displayWorkCurrent(r) {
			continue
		}
		s.mu.RLock()
		entry := s.agents[r.agent]
		valid := entry != nil && entry.Agent.PresentationProfile.GetAvatarAutoplay() && entry.Agent.PresentationProfile.GetDefaultVoiceReference() == ticket.voice
		s.mu.RUnlock()
		if !valid {
			return false
		}
		if artifact != "" {
			if s.runtimeArtifacts == nil {
				return false
			}
			record, ok := s.runtimeArtifacts.Get(artifact)
			if !ok || !strings.HasPrefix(record.MimeType, "audio/") {
				return false
			}
			ticket.artifact = artifact
			ticket.mediaType = record.MimeType
		}
		return true
	}
	return false
}

func (s *Service) stopDisplaySpeech(anchor, turn string) {
	d := &s.displays
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, r := range d.requests {
		if r.anchor == anchor && r.speech != nil && r.speech.turn == turn {
			r.speech = nil
		}
	}
}
