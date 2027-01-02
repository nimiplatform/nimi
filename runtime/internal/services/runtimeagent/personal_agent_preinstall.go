package runtimeagent

import (
	"context"
	"fmt"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/oklog/ulid/v2"
)

type personalAgentAccount interface {
	SubscribeStateChange() (<-chan struct{}, func())
	CurrentRealmSourceSession() accountservice.RealmSourceSession
	ResolveCurrentRealmWorldCharacter(context.Context, accountservice.RealmSourceSession, string, accountservice.RealmSourceMaterializationWorldEntityRefV3) (accountservice.RealmSourceMaterializationSourceRefV3, error)
	WithCurrentRealmSourceSession(context.Context, accountservice.RealmSourceSession, func() error) error
}

type personalAgentPreinstall struct {
	// Hook installation and shutdown use the source lifecycle mutex.
	stop   func()
	notify func(string)
	// The inventory lock guards this account's visible preparation.
	session accountservice.RealmSourceSession
	state   runtimev1.PersonalAgentPreparation
}

func (s *Service) notifyPersonalInventoryChanged(accountID string) {
	s.sourceCognitionLifecycleMu.Lock()
	notify := s.personalPreinstall.notify
	s.sourceCognitionLifecycleMu.Unlock()
	if notify != nil {
		notify(accountID)
	}
}

// StartPersonalAgentPreinstall is wired once at PC composition. Subscribe
// before reading the restored session so concurrent login cannot be missed.
func (s *Service) StartPersonalAgentPreinstall(accounts personalAgentAccount, notify func(string)) {
	changes, unsubscribe := accounts.SubscribeStateChange()
	stop, done := make(chan struct{}), make(chan struct{})
	s.sourceCognitionLifecycleMu.Lock()
	if s.isClosed() {
		s.sourceCognitionLifecycleMu.Unlock()
		unsubscribe()
		return
	}
	s.personalPreinstall.notify = notify
	s.personalPreinstall.stop = func() {
		close(stop)
		<-done
	}
	s.sourceCognitionLifecycleMu.Unlock()
	go func() {
		defer close(done)
		defer unsubscribe()
		var previous accountservice.RealmSourceSession
		var stopAttempt func()
		for {
			session := accounts.CurrentRealmSourceSession()
			if previous != session {
				if stopAttempt != nil {
					stopAttempt()
					stopAttempt = nil
				}
				previous = session
				if session.AccountID != "" {
					stopAttempt = s.startPersonalAgentPreparation(accounts, session)
				}
			}
			select {
			case <-changes:
			case <-stop:
				if stopAttempt != nil {
					stopAttempt()
				}
				return
			}
		}
	}()
}

func (s *Service) startPersonalAgentPreparation(accounts personalAgentAccount, session accountservice.RealmSourceSession) func() {
	ctx, cancel := context.WithCancel(context.Background())
	finished := make(chan struct{})
	if !s.startAgentSourceWork(func(root context.Context) {
		defer close(finished)
		stopCancel := context.AfterFunc(root, cancel)
		defer stopCancel()
		s.importExistingPartnerMedia(ctx, session, accounts)
		s.preparePersonalAgent(ctx, accounts, session)
	}) {
		cancel()
		return nil
	}
	return func() {
		cancel()
		<-finished
	}
}

func (s *Service) publishPersonalPreparation(session accountservice.RealmSourceSession, state runtimev1.PersonalAgentPreparation) {
	s.mu.Lock()
	s.personalPreinstall.session = session
	s.personalPreinstall.state = state
	s.mu.Unlock()
	s.notifyPersonalInventoryChanged(session.AccountID)
}

func (s *Service) eligibleForPersonalAgent(ctx context.Context, accountID string) (bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.isClosed() || s.accountTerminationFencedLocked(accountID) {
		return false, nil
	}
	for _, entry := range s.agents {
		if entry.Agent.GetOwnerUserId() == accountID && entry.Agent.GetLifecycleStatus() != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_TERMINATED {
			return false, nil
		}
	}
	var hasPreference bool
	err := s.backend.DB().QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM runtime_local_agent_meta WHERE key = ?)`, personalAgentPinKey(accountID)).Scan(&hasPreference)
	if err != nil {
		return false, fmt.Errorf("read initial personal Agent preference: %w", err)
	}
	return !hasPreference, nil
}

func (s *Service) preparePersonalAgent(ctx context.Context, accounts personalAgentAccount, session accountservice.RealmSourceSession) {
	const unavailable = runtimev1.PersonalAgentPreparation_PERSONAL_AGENT_PREPARATION_UNAVAILABLE
	eligible, err := s.eligibleForPersonalAgent(ctx, session.AccountID)
	if ctx.Err() != nil || (!eligible && err == nil) {
		return
	}
	if err != nil || session.OnlineSince == 0 || s.cognitionMemoryStore == nil || s.sourceCognitionBridge == nil {
		s.publishPersonalPreparation(session, unavailable)
		return
	}
	s.publishPersonalPreparation(session, runtimev1.PersonalAgentPreparation_PERSONAL_AGENT_PREPARATION_PREPARING)
	state := runtimev1.PersonalAgentPreparation_PERSONAL_AGENT_PREPARATION_UNSPECIFIED
	if err := s.preinstallPersonalAgent(ctx, accounts, session); err != nil && ctx.Err() == nil && session == accounts.CurrentRealmSourceSession() {
		state = unavailable
		s.logger.Warn("personal Agent preparation unavailable", "error", err)
	}
	s.publishPersonalPreparation(session, state)
}

func (s *Service) preinstallPersonalAgent(ctx context.Context, accounts personalAgentAccount, session accountservice.RealmSourceSession) error {
	ref, err := accounts.ResolveCurrentRealmWorldCharacter(ctx, session, "OASIS:nimi", accountservice.RealmSourceMaterializationWorldEntityRefV3{
		WorldID: "OASIS", EntityID: "OASIS:nimi",
	})
	if err != nil {
		return fmt.Errorf("resolve current Nimi publication: %w", err)
	}
	source, err := sourceMaterializationRefFromProtoV3(characterDiscoverySourceRef(ref))
	if err != nil {
		return fmt.Errorf("resolve Nimi source reference: %w", err)
	}
	result, err := s.materializeRealmSource(ctx, realmSourceMaterializationRequestV3{
		AccountID: session.AccountID, RequestID: "preinstall-" + ulid.Make().String(), SourceRef: source, initialPin: true,
	}, func(ctx context.Context, lease RealmSourceMaterializationAccountLease, commit func(context.Context) error) error {
		if lease.AccountID != session.AccountID || lease.Generation != session.Generation {
			return accountservice.ErrRealmSourceMaterializationAccountLease
		}
		return s.backend.WithSerializedWriter(ctx, func(writerCtx context.Context) error {
			return accounts.WithCurrentRealmSourceSession(writerCtx, session, func() error { return commit(writerCtx) })
		})
	})
	if err != nil {
		return fmt.Errorf("materialize Nimi source: %w", err)
	}
	switch result.GetReasonCode() {
	case runtimev1.RealmSourceMaterializationReasonCode_REALM_SOURCE_MATERIALIZATION_REASON_CODE_NONE,
		runtimev1.RealmSourceMaterializationReasonCode_REALM_SOURCE_MATERIALIZATION_REASON_CODE_REQUEST_CONFLICT:
		// A manual acquisition or preference can win the atomic commit.
		return nil
	default:
		return fmt.Errorf("materialize Nimi source: %s", result.GetReasonCode())
	}
}
