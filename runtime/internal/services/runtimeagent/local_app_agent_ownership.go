package runtimeagent

import (
	"context"
	"fmt"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

// OwnsActiveLocalAgent supplies the live ownership check required whenever an
// app presents an opaque Agent handle.
func (s *Service) OwnsActiveLocalAgent(_ context.Context, accountID string, localAgentID string) (bool, error) {
	if s == nil || accountID == "" || accountID != strings.TrimSpace(accountID) || localAgentID == "" || localAgentID != strings.TrimSpace(localAgentID) {
		return false, nil
	}
	s.mu.RLock()
	fenced := s.accountTerminationFencedLocked(accountID)
	s.mu.RUnlock()
	if fenced {
		return false, nil
	}
	entry, err := s.agentByID(localAgentID)
	if err != nil {
		return false, nil
	}
	return entry.Agent != nil && strings.TrimSpace(entry.Agent.GetOwnerUserId()) == accountID &&
		entry.Agent.GetLifecycleStatus() == runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE, nil
}

// ListOwnedActiveLocalAgents supplies the canonical current membership of the
// granted account scope. Account service turns these owner projections into
// app-bound opaque handles only after the durable grant is revalidated.
func (s *Service) ListOwnedActiveLocalAgents(ctx context.Context, accountID string) ([]accountservice.LocalAgentOwnerProjection, error) {
	return s.listOwnedLocalAgents(ctx, accountID, false)
}

func (s *Service) listOwnedLocalAgents(ctx context.Context, accountID string, includeInactive bool) ([]accountservice.LocalAgentOwnerProjection, error) {
	if s == nil || accountID == "" || accountID != strings.TrimSpace(accountID) {
		return nil, fmt.Errorf("invalid Agent account scope")
	}
	s.mu.RLock()
	if s.accountTerminationFencedLocked(accountID) {
		s.mu.RUnlock()
		return []accountservice.LocalAgentOwnerProjection{}, nil
	}
	agents := make([]accountservice.LocalAgentOwnerProjection, 0, len(s.agents))

	for _, entry := range s.agents {
		item, err := ownedLocalAgentProjection(entry, accountID, includeInactive)
		if err != nil {
			s.mu.RUnlock()
			return nil, err
		}
		if item.LocalAgentID != "" {
			agents = append(agents, item)
		}
	}
	s.mu.RUnlock()
	for i := range agents {
		agents[i].AvatarURL = s.partnerAvatar(ctx, agents[i].LocalAgentID)
	}
	sort.Slice(agents, func(i, j int) bool {
		if agents[i].DisplayName == agents[j].DisplayName {
			return agents[i].LocalAgentID < agents[j].LocalAgentID
		}
		return agents[i].DisplayName < agents[j].DisplayName
	})
	return agents, nil
}

func ownedLocalAgentProjection(entry *agentEntry, accountID string, includeInactive bool) (accountservice.LocalAgentOwnerProjection, error) {
	var item accountservice.LocalAgentOwnerProjection
	if entry == nil || entry.Agent == nil || strings.TrimSpace(entry.Agent.GetOwnerUserId()) != accountID ||
		entry.Agent.GetLifecycleStatus() == runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_TERMINATED ||
		(!includeInactive && entry.Agent.GetLifecycleStatus() != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE) {
		return item, nil
	}
	item.LocalAgentID = entry.Agent.GetLocalAgentRef()
	item.DisplayName = entry.Agent.GetDisplayName()
	if item.LocalAgentID == "" || item.LocalAgentID != strings.TrimSpace(item.LocalAgentID) || item.DisplayName == "" || item.DisplayName != strings.TrimSpace(item.DisplayName) {
		return item, fmt.Errorf("Agent account projection is incomplete")
	}
	return item, nil
}

func localAppAgentCurrentSourceHash(agent *runtimev1.LocalAgentRecord) string {
	if agent == nil {
		return ""
	}
	status := agent.GetSourceContextStatus()
	if status == nil || !status.GetReady() {
		return ""
	}
	sourceRef := status.GetSourceRef()
	if sourceRef == nil {
		return ""
	}
	var sourceHash string
	switch {
	case sourceRef.GetWorldCharacter() != nil:
		sourceHash = strings.TrimSpace(sourceRef.GetWorldCharacter().GetSourceHash())
	case sourceRef.GetPersonaCharacter() != nil:
		sourceHash = strings.TrimSpace(sourceRef.GetPersonaCharacter().GetSourceHash())
	}
	if !isLowerSHA256V3(sourceHash) {
		return ""
	}
	return sourceHash
}

func accountRealmSourceRef(
	sourceRef sourceMaterializationCharacterSourceRefV3,
) accountservice.RealmSourceMaterializationSourceRefV3 {
	projected := accountservice.RealmSourceMaterializationSourceRefV3{
		Kind:           sourceRef.Kind,
		ID:             sourceRef.ID,
		WorldID:        sourceRef.WorldID,
		OwnerAccountID: sourceRef.OwnerAccountID,
		SourceHash:     sourceRef.SourceHash,
	}
	if sourceRef.WorldEntityRef != nil {
		projected.WorldEntityRef = &accountservice.RealmSourceMaterializationWorldEntityRefV3{
			WorldID:  sourceRef.WorldEntityRef.WorldID,
			EntityID: sourceRef.WorldEntityRef.EntityID,
		}
	}
	return projected
}
