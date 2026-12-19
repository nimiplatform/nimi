package runtimeagent

import (
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

// Keep tool-bound carriers only while the current turn waits for tool
// results. They never cross the public Body boundary or go to disk.
type bodyReplayKey struct{ account, agent, session, app, subject string }
type bodyRoute struct {
	provider, connector, model, revision, digest string
	policy                                       runtimev1.RoutePolicy
}
type bodyCallState struct {
	name     string
	carriers []*runtimev1.ReasoningContinuityCarrier
	leading  int
}
type bodyToolRound struct {
	route   bodyRoute
	calls   map[string]bodyCallState
	touched time.Time
}

const (
	bodyReplayTTL        = time.Hour
	maxBodyReplayEntries = 512
)

func invalidBodyContinuity() error {
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID)
}

// Each invocation already holds the work session's execution slot. Only the
// verified working messages may refer to a previously issued call ID.
func (s *Service) resumeBodyTools(key bodyReplayKey, binding publicChatExecutionBinding, messages []*runtimev1.ChatMessage) (*bodyToolRound, error) {
	route := bodyRoute{binding.ProviderID, binding.ConnectorID, binding.ModelID, binding.ModelRevision, binding.RouteDigest, binding.RoutePolicy}
	next := &bodyToolRound{route: route, calls: make(map[string]bodyCallState)}
	s.mu.Lock()
	prev := s.bodyReplay[key]
	if prev != nil && time.Since(prev.touched) > bodyReplayTTL {
		delete(s.bodyReplay, key)
		prev = nil
	}
	s.mu.Unlock()
	if prev == nil {
		return next, nil
	}
	for i := len(messages) - 1; i >= 0; i-- {
		m := messages[i]
		if m.GetRole() == "user" {
			break
		}
		if m.GetRole() != "assistant" {
			continue
		}
		var items, prefix []*runtimev1.TextTurnItem
		for _, piece := range m.GetTurnItems() {
			tool := piece.GetOutput().GetToolCall()
			if state, ok := prev.calls[tool.GetId()]; ok && tool != nil {
				if state.name != tool.GetName() || route != prev.route {
					return nil, invalidBodyContinuity()
				}
				for j, c := range state.carriers {
					item := &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningContinuity{ReasoningContinuity: proto.Clone(c).(*runtimev1.ReasoningContinuityCarrier)}}}}
					if j < state.leading {
						prefix = append(prefix, item)
					} else {
						items = append(items, item)
					}
				}
				next.calls[tool.GetId()] = state
			}
			items = append(items, piece)
		}
		m.TurnItems = append(prefix, items...)
	}
	return next, nil
}

func (s *Service) finishBodyTools(key bodyReplayKey, round *bodyToolRound, pending bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.bodyReplay, key)
	if !pending || len(round.calls) == 0 || s.closed.Load() {
		return
	}
	if s.bodyReplay == nil {
		s.bodyReplay = make(map[bodyReplayKey]*bodyToolRound)
	}
	round.touched = time.Now()
	for k, old := range s.bodyReplay {
		if round.touched.Sub(old.touched) > bodyReplayTTL {
			delete(s.bodyReplay, k)
		}
	}
	for len(s.bodyReplay) >= maxBodyReplayEntries {
		var oldestKey bodyReplayKey
		var oldestTime time.Time
		first := true
		for k, old := range s.bodyReplay {
			if first || old.touched.Before(oldestTime) {
				oldestKey = k
				oldestTime = old.touched
				first = false
			}
		}
		delete(s.bodyReplay, oldestKey)
	}
	s.bodyReplay[key] = round
}

func (s *Service) clearBodyToolsForAgent(accountID, localAgentRef string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for k := range s.bodyReplay {
		if k.account == accountID && k.agent == localAgentRef {
			delete(s.bodyReplay, k)
		}
	}
}
