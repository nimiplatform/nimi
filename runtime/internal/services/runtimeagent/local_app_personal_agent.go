package runtimeagent

import (
	"context"
	"database/sql"
	"errors"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
)

func hasPersonalAgentScope(decision accountservice.LocalAppCallerDecision) bool {
	return decision.OperationCapability == "agent.local" && decision.HasActivatedDomain("agent.local") &&
		decision.HasActivatedDomain(string(localappop.DomainAgentPersonal))
}

func personalAgentPinKey(accountID string) string {
	return "personal_agent_pin:" + accountID
}

// A termination fence can precede removal of the still-active Agent record.
// The caller holds the Agent lock, then checks the chat owner's fence.
func (s *Service) partnerLifecycleLocked(agent *runtimev1.LocalAgentRecord) runtimev1.AgentLifecycleStatus {
	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()
	if s.agentTerminationFencedLocked(agent.GetLocalAgentRef()) {
		return runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_TERMINATING
	}
	return agent.GetLifecycleStatus()
}

func (s *Service) populatePersonalAgentInventory(ctx context.Context, initial accountservice.LocalAppCallerDecision, inventory []accountservice.LocalAgentOwnerProjection, response *runtimev1.ListLocalAppAgentReferencesResponse) error {
	// Avatar resolution may have crossed a session or lifecycle change.
	decision, err := s.revalidateLocalAppAgentScope(ctx, localappop.IngressAgentReferenceList, initial)
	if err != nil {
		return err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if !hasPersonalAgentScope(decision) || s.accountTerminationFencedLocked(decision.AccountID) {
		return localAppAgentAccessDenied()
	}
	if s.backend == nil || s.isClosed() {
		return localAppConversationOwnerUnavailable()
	}
	var pinned string
	err = s.backend.DB().QueryRowContext(ctx, `SELECT value FROM runtime_local_agent_meta WHERE key = ?`, personalAgentPinKey(decision.AccountID)).Scan(&pinned)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		// Only an absent row means the account has never chosen a pin.
	case err != nil:
		return localAppConversationOwnerUnavailable()
	default:
		if pinned != "" {
			pinned = MintLocalAppAgentBinding(decision, pinned)
		}
		response.PinnedAgentBinding = &pinned
	}
	for i, item := range inventory {
		entry := s.agents[item.LocalAgentID]
		if entry == nil || entry.Agent.GetOwnerUserId() != decision.AccountID {
			return localAppConversationOwnerUnavailable()
		}
		status := s.partnerLifecycleLocked(entry.Agent)
		switch status {
		case runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE:
		case runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_INITIALIZING,
			runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_SUSPENDED,
			runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_TERMINATING:
			response.References[i].AgentHandle = ""
		default:
			return localAppConversationOwnerUnavailable()
		}
		response.References[i].LifecycleStatus = &status
	}
	return nil
}

// SetPersonalAgentPin stores an account preference on this host. The client
// supplies only a current session handle, or the empty string to clear it.
func (s *Service) SetPersonalAgentPin(ctx context.Context, req *runtimev1.SetPersonalAgentPinRequest) (*runtimev1.SetPersonalAgentPinResponse, error) {
	decision, ok := authorizedLocalAppAgentDecision(ctx, accountservice.LocalAppOperationPersonalAgentPin)
	if !ok || !hasPersonalAgentScope(decision) {
		return nil, localAppAgentAccessDenied()
	}
	if req == nil || len(req.ProtoReflect().GetUnknown()) != 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	var ref, binding string
	if req.AgentHandle != "" {
		resolved, _, err := s.resolveLocalAppAgent(ctx, decision.Operation, req.AgentHandle)
		if err != nil {
			return nil, err
		}
		ref = resolved.identity.LocalAgentRef
		binding = MintLocalAppAgentBinding(decision, ref)
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.accountTerminationFencedLocked(decision.AccountID) {
		return nil, localAppAgentAccessDenied()
	}
	if ref != "" {
		entry := s.agents[ref]
		if entry == nil || entry.Agent.GetOwnerUserId() != decision.AccountID || s.partnerLifecycleLocked(entry.Agent) != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE {
			return nil, localAppAgentAccessDenied()
		}
	}
	err := s.commitLocalAppOwnerMutation(ctx, localappop.IngressPersonalAgentPin, decision, func(current context.Context) error {
		scope, ok := authorizedLocalAppAgentDecision(current, decision.Operation)
		if !ok || !hasPersonalAgentScope(scope) || scope.AccountGeneration != decision.AccountGeneration {
			return localAppAgentAccessDenied()
		}
		return s.backend.WriteTx(current, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(current, `INSERT INTO runtime_local_agent_meta(key, value) VALUES (?, ?)
				ON CONFLICT(key) DO UPDATE SET value=excluded.value`, personalAgentPinKey(decision.AccountID), ref)
			if err != nil {
				return localAppConversationOwnerUnavailable()
			}
			return nil
		})
	})
	if err != nil {
		return nil, err
	}
	return &runtimev1.SetPersonalAgentPinResponse{PinnedAgentBinding: binding}, nil
}
