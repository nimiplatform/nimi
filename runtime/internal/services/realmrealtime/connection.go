package realmrealtime

import (
	"context"
	"errors"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/realtimecore"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

func (s *Service) runConnection(remote *realmConnection) {
	for {
		var failure error
		select {
		case <-remote.ctx.Done():
			return
		case event, ok := <-remote.driver.Events():
			if !ok {
				failure = remote.driver.failure()
			} else if err := s.handleRemoteEvent(remote, event); err != nil {
				s.logger.Warn("Realm realtime event rejected", "event", event.name, "error", err)
				failure = err
			}
		case failure = <-remote.driver.Errors():
		}
		if failure == nil {
			continue
		}
		remote.driver.Close()
		if remote.ctx.Err() != nil {
			return
		}
		if reason := connectionCloseReason(failure); reason == "token-expired" || reason == "unavailable" {
			failure = s.reconnect(remote, failure)
		}
		if failure != nil {
			s.failRemote(remote, connectionTerminalReason(failure))
			return
		}
	}
}

// @nimi-authority: rule.nimi.runtime.realm-realtime.r003
func (s *Service) reconnect(remote *realmConnection, failure error) error {
	s.transitionRemoteSubscriptions(remote, realtimecore.LifecycleReconnecting, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING, "reconnecting")
	if connectionCloseReason(failure) == "token-expired" {
		lease, err := s.accounts.RefreshRealmRealtimeAccount(remote.ctx, remote.lease.Generation, remote.lease.AccessToken)
		if err != nil || lease.AccountID != remote.lease.AccountID || lease.Generation != remote.lease.Generation {
			return errSocketAuth
		}
		remote.lease = lease
	}
	return retryRealmConnection(remote.ctx, func() error {
		lease, err := s.accounts.BindRealmRealtimeAccount(remote.ctx)
		if err != nil || lease.AccountID != remote.lease.AccountID || lease.Generation != remote.lease.Generation {
			return errSocketAuth
		}
		driver, err := dialSocketIO(remote.ctx, lease.RealmRealtimeURL, lease.AccessToken)
		if err != nil {
			return err
		}
		remote.driver = driver
		remote.lease = lease
		if err := s.restoreRemoteSubscriptions(remote); err != nil {
			driver.Close()
			return err
		}
		return nil
	})
}

func (s *Service) restoreRemoteSubscriptions(remote *realmConnection) error {
	for _, binding := range s.remoteSubscriptions(remote) {
		if binding.subscription.kind == realmSubscriptionPresence {
			_ = binding.subscription.stream.Transition(binding.channel.generation, realtimecore.LifecycleReady)
			if err := s.publishControl(binding.channel, binding.subscription, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, ""); err != nil {
				s.terminalizeSubscription(binding.channel, binding.subscription, terminalReasonForPublishError(err))
				continue
			}
			continue
		}
		remote.openMu.Lock()
		binding.subscription.mu.Lock()
		binding.subscription.endRecoveryLocked()
		binding.subscription.remoteOpening = true
		event := "chat:session.open"
		payload := map[string]any{"chatId": binding.subscription.chatID}
		if binding.subscription.kind == realmSubscriptionInbox {
			event, payload = "chat:inbox.open", map[string]any{}
		} else if binding.subscription.resumeToken != "" {
			payload["resumeToken"] = binding.subscription.resumeToken
		}
		binding.subscription.mu.Unlock()
		operationCtx, cancel := context.WithTimeout(remote.ctx, realmOperationTimeout)
		raw, err := remote.driver.EmitAck(operationCtx, event, payload)
		cancel()
		if err != nil {
			binding.subscription.mu.Lock()
			binding.subscription.remoteOpening = false
			binding.subscription.mu.Unlock()
			remote.openMu.Unlock()
			return err
		}
		result, err := parseOperationResult(raw)
		if err != nil || result.Status != "opened" || strings.TrimSpace(result.SessionID) == "" {
			binding.subscription.mu.Lock()
			binding.subscription.remoteOpening = false
			binding.subscription.mu.Unlock()
			remote.openMu.Unlock()
			s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalOwnerFailed)
			continue
		}
		binding.subscription.mu.Lock()
		binding.subscription.remoteSessionID = strings.TrimSpace(result.SessionID)
		binding.subscription.remoteOpening = false
		binding.subscription.mu.Unlock()
		remote.openMu.Unlock()
		if binding.subscription.kind == realmSubscriptionInbox {
			_ = binding.subscription.stream.Transition(binding.channel.generation, realtimecore.LifecycleReady)
			if err := s.publishControl(binding.channel, binding.subscription, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, "refresh-chat-list"); err != nil {
				s.terminalizeSubscription(binding.channel, binding.subscription, terminalReasonForPublishError(err))
			}
			continue
		}
		// This goroutine normally reads the shared socket. Consume the frames
		// preceding each open ACK before another chat can replay into it.
		for range len(remote.driver.Events()) {
			event, ok := <-remote.driver.Events()
			if !ok {
				return remote.driver.failure()
			}
			if err := s.handleRemoteEvent(remote, event); err != nil {
				return err
			}
		}
	}
	return nil
}

func terminalReasonForPublishError(err error) realtimecore.TerminalReason {
	if errors.Is(err, realtimecore.ErrSlowConsumer) {
		return realtimecore.TerminalSlowConsumer
	}
	if errors.Is(err, realtimecore.ErrStaleGeneration) {
		return realtimecore.TerminalStaleGeneration
	}
	return realtimecore.TerminalOwnerFailed
}

type subscriptionBinding struct {
	channel      *realmChannel
	subscription *realmSubscription
}

func (s *Service) remoteSubscriptions(remote *realmConnection) []subscriptionBinding {
	s.mu.Lock()
	channels := make([]*realmChannel, 0, len(s.channels))
	for _, channel := range s.channels {
		if channel.accountID == remote.lease.AccountID && channel.accountGeneration == remote.lease.Generation {
			channels = append(channels, channel)
		}
	}
	s.mu.Unlock()
	bindings := make([]subscriptionBinding, 0)
	for _, channel := range channels {
		channel.mu.Lock()
		for _, subscription := range channel.subscriptions {
			bindings = append(bindings, subscriptionBinding{channel: channel, subscription: subscription})
		}
		channel.mu.Unlock()
	}
	return bindings
}

func (s *Service) transitionRemoteSubscriptions(remote *realmConnection, coreLifecycle realtimecore.Lifecycle, lifecycle runtimev1.RealtimeLifecycle, actionHint string) {
	for _, binding := range s.remoteSubscriptions(remote) {
		if coreLifecycle == realtimecore.LifecycleReconnecting {
			binding.subscription.mu.Lock()
			binding.subscription.endRecoveryLocked()
			binding.subscription.mu.Unlock()
		}
		_ = binding.subscription.stream.Transition(binding.channel.generation, coreLifecycle)
		if err := s.publishControl(binding.channel, binding.subscription, lifecycle, actionHint); err != nil {
			reason := realtimecore.TerminalOwnerFailed
			if errors.Is(err, realtimecore.ErrSlowConsumer) {
				reason = realtimecore.TerminalSlowConsumer
			}
			s.terminalizeSubscription(binding.channel, binding.subscription, reason)
		}
	}
}

func (s *Service) failRemote(remote *realmConnection, terminal runtimev1.RealtimeTerminalReason) {
	if remote == nil {
		return
	}
	s.mu.Lock()
	if s.remote == remote {
		s.remote = nil
	}
	s.mu.Unlock()
	remote.cancel()
	remote.driver.Close()
	reason := realtimecore.TerminalOwnerFailed
	if terminal == runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_CANCELLED {
		reason = realtimecore.TerminalCancelled
	}
	for _, binding := range s.remoteSubscriptions(remote) {
		s.terminalizeSubscriptionWithReason(binding.channel, binding.subscription, reason, terminal)
	}
}

func (s *Service) failAccountGeneration(remote *realmConnection) {
	if remote == nil {
		return
	}
	s.mu.Lock()
	if s.remote == remote {
		s.remote = nil
	}
	s.mu.Unlock()
	remote.cancel()
	remote.driver.Close()
	for _, binding := range s.remoteSubscriptions(remote) {
		s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalStaleGeneration)
	}
}

func (s *Service) handleRemoteEvent(remote *realmConnection, event socketEvent) error {
	switch event.name {
	case "chat:session.ready":
		var ready wireChatReady
		if err := decodeStrictJSON(event.payload, &ready); err != nil || ready.HighWatermarkSeq == nil ||
			strings.TrimSpace(ready.SessionID) == "" || ready.LastAckSeq > *ready.HighWatermarkSeq {
			return errSocketProtocol
		}
		binding := s.findChatSubscription(remote, ready.SessionID, ready.ChatID)
		if binding == nil {
			return nil
		}
		binding.subscription.mu.Lock()
		binding.subscription.remoteSessionID = ready.SessionID
		binding.subscription.remoteOpening = false
		binding.subscription.resumeToken = ready.ResumeToken
		binding.subscription.highestSeen = max(binding.subscription.highestSeen, *ready.HighWatermarkSeq)
		// An open replay can finish while its gap is still being filled. Only
		// a ready after snapshot delivery may complete this recovery.
		if binding.subscription.snapshotPending {
			binding.subscription.mu.Unlock()
			return nil
		}
		binding.subscription.endRecoveryLocked()
		if binding.subscription.highestSeen > binding.subscription.lastCursor {
			binding.subscription.mu.Unlock()
			s.recoverChatSubscription(remote, *binding, "runtime-gap-detected")
			return nil
		}
		if ready.LastAckSeq > binding.subscription.lastAckCursor {
			binding.subscription.lastAckCursor = ready.LastAckSeq
		}
		binding.subscription.mu.Unlock()
		_ = binding.subscription.stream.Transition(binding.channel.generation, realtimecore.LifecycleReady)
		if err := s.publishControl(binding.channel, binding.subscription, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, ""); err != nil {
			s.terminalizeSubscription(binding.channel, binding.subscription, terminalReasonForPublishError(err))
		}
		return nil
	case "chat:event":
		var raw wireChatEvent
		if err := decodeStrictJSON(event.payload, &raw); err != nil || strings.TrimSpace(raw.SubscriptionID) == "" {
			return errSocketProtocol
		}
		binding := s.findChatSubscription(remote, raw.SubscriptionID, raw.ChatID)
		if binding == nil {
			return nil
		}
		converted, err := convertWireChatEvent(raw)
		if err != nil {
			return err
		}
		binding.subscription.mu.Lock()
		if binding.subscription.remoteSessionID == "" && binding.subscription.remoteOpening {
			binding.subscription.remoteSessionID = raw.SubscriptionID
		}
		// An event received during a snapshot read may be newer than its barrier.
		binding.subscription.highestSeen = max(binding.subscription.highestSeen, converted.GetCursor())
		if binding.subscription.snapshotPending || converted.GetCursor() <= binding.subscription.lastCursor {
			binding.subscription.mu.Unlock()
			return nil
		}
		if converted.GetCursor() != binding.subscription.lastCursor+1 {
			binding.subscription.mu.Unlock()
			s.recoverChatSubscription(remote, *binding, "runtime-gap-detected")
			return nil
		}
		projected := subscriptionEventLocked(binding.channel, binding.subscription)
		projected.Event = &runtimev1.SubscribeRealmRealtimeEventsResponse_Chat{Chat: converted}
		if _, err := binding.subscription.stream.Publish(binding.channel.generation, projected); err != nil {
			binding.subscription.mu.Unlock()
			if errors.Is(err, realtimecore.ErrSlowConsumer) {
				s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalSlowConsumer)
				return nil
			}
			return err
		}
		binding.subscription.lastCursor = converted.GetCursor()
		binding.subscription.mu.Unlock()
		return nil
	case "chat:session.sync_required":
		var syncRequired wireChatSyncRequired
		if err := decodeStrictJSON(event.payload, &syncRequired); err != nil || strings.TrimSpace(syncRequired.SessionID) == "" {
			return errSocketProtocol
		}
		binding := s.findChatSubscription(remote, syncRequired.SessionID, syncRequired.ChatID)
		if binding != nil {
			// A replay over budget can request a snapshot before the open ACK.
			binding.subscription.mu.Lock()
			binding.subscription.remoteSessionID = syncRequired.SessionID
			binding.subscription.mu.Unlock()
			s.recoverChatSubscription(remote, *binding, syncRequired.ReasonCode)
		}
		return nil
	case "status:update":
		var raw wirePresence
		if err := decodeStrictJSON(event.payload, &raw); err != nil || raw.PresenceRevision == 0 || strings.TrimSpace(raw.UserID) == "" {
			return errSocketProtocol
		}
		occurredAt, err := parseWireTime(raw.OccurredAt)
		if err != nil {
			return err
		}
		remote.presenceMu.Lock()
		if raw.PresenceRevision <= remote.presenceRevision[raw.UserID] {
			remote.presenceMu.Unlock()
			return nil
		}
		remote.presenceRevision[raw.UserID] = raw.PresenceRevision
		remote.presenceMu.Unlock()
		for _, binding := range s.remoteSubscriptions(remote) {
			if binding.subscription.kind != realmSubscriptionPresence {
				continue
			}
			projected := subscriptionEvent(binding.channel, binding.subscription)
			projected.Event = &runtimev1.SubscribeRealmRealtimeEventsResponse_Presence{Presence: &runtimev1.RealmPresenceEvent{
				UserId: raw.UserID, IsOnline: raw.IsOnline, PresenceRevision: raw.PresenceRevision, OccurredAt: occurredAt,
			}}
			if _, err := binding.subscription.stream.Publish(binding.channel.generation, projected); err != nil {
				if errors.Is(err, realtimecore.ErrSlowConsumer) {
					s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalSlowConsumer)
					continue
				}
				return err
			}
		}
		return nil
	case "chat:inbox":
		var raw wireChatInbox
		if err := decodeStrictJSON(event.payload, &raw); err != nil ||
			strings.TrimSpace(raw.SubscriptionID) == "" || strings.TrimSpace(raw.ChatID) == "" || raw.HighWatermarkSeq == 0 {
			return errSocketProtocol
		}
		occurredAt, err := parseWireTime(raw.OccurredAt)
		if err != nil {
			return err
		}
		for _, binding := range s.remoteSubscriptions(remote) {
			if binding.subscription.kind != realmSubscriptionInbox {
				continue
			}
			binding.subscription.mu.Lock()
			matches := binding.subscription.remoteSessionID == raw.SubscriptionID
			binding.subscription.mu.Unlock()
			if !matches {
				continue
			}
			projected := subscriptionEvent(binding.channel, binding.subscription)
			projected.Event = &runtimev1.SubscribeRealmRealtimeEventsResponse_Inbox{Inbox: &runtimev1.RealmChatInboxEvent{
				ChatId: raw.ChatID, HighWatermarkSeq: raw.HighWatermarkSeq, OccurredAt: occurredAt,
			}}
			if _, err := binding.subscription.stream.Publish(binding.channel.generation, projected); err != nil {
				if errors.Is(err, realtimecore.ErrSlowConsumer) {
					s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalSlowConsumer)
					return nil
				}
				return err
			}
		}
		return nil
	default:
		return errSocketProtocol
	}
}

func (s *Service) findChatSubscription(remote *realmConnection, remoteSessionID string, chatID string) *subscriptionBinding {
	remoteSessionID = strings.TrimSpace(remoteSessionID)
	chatID = strings.TrimSpace(chatID)
	var fallback *subscriptionBinding
	for _, binding := range s.remoteSubscriptions(remote) {
		if binding.subscription.kind != realmSubscriptionChat || binding.subscription.chatID != chatID {
			continue
		}
		binding.subscription.mu.Lock()
		currentRemoteSessionID := binding.subscription.remoteSessionID
		remoteOpening := binding.subscription.remoteOpening
		binding.subscription.mu.Unlock()
		if currentRemoteSessionID == remoteSessionID && remoteSessionID != "" {
			copy := binding
			return &copy
		}
		if currentRemoteSessionID == "" && remoteOpening {
			if fallback != nil {
				return nil
			}
			copy := binding
			fallback = &copy
		}
	}
	return fallback
}

// The server's ready event can precede its sync_applied acknowledgement.
// Release this recovery immediately so a subsequent gap can start a new one.
func (subscription *realmSubscription) endRecoveryLocked() {
	if subscription.cancelRecovery != nil {
		subscription.cancelRecovery()
		subscription.cancelRecovery = nil
		subscription.snapshotPending = false
	}
}

func (s *Service) recoverChatSubscription(remote *realmConnection, binding subscriptionBinding, reason string) {
	if binding.subscription.kind != realmSubscriptionChat {
		return
	}
	binding.subscription.mu.Lock()
	if binding.subscription.cancelRecovery != nil || binding.subscription.remoteSessionID == "" {
		binding.subscription.mu.Unlock()
		return
	}
	operationCtx, cancel := context.WithTimeout(remote.ctx, 20*time.Second)
	binding.subscription.cancelRecovery = cancel
	binding.subscription.snapshotPending = true
	binding.subscription.mu.Unlock()
	_ = binding.subscription.stream.Transition(binding.channel.generation, realtimecore.LifecycleDegraded)
	if err := s.publishControl(binding.channel, binding.subscription, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_DEGRADED, "authoritative-snapshot"); err != nil {
		reason := realtimecore.TerminalOwnerFailed
		if errors.Is(err, realtimecore.ErrSlowConsumer) {
			reason = realtimecore.TerminalSlowConsumer
		}
		s.terminalizeSubscription(binding.channel, binding.subscription, reason)
		return
	}
	// Register the gap on the socket reader before accepting the next frame.
	// The worker keeps the same driver and account lease across a reconnect.
	go s.applyChatSnapshot(operationCtx, cancel, remote.driver, remote.lease, binding, reason)
}

func (s *Service) applyChatSnapshot(operationCtx context.Context, cancel context.CancelFunc, driver *socketIOClient, lease accountservice.RealmRealtimeAccountLease, binding subscriptionBinding, reason string) {
	defer cancel()
	snapshot, err := s.fetchChatSnapshot(operationCtx, lease, binding.subscription.chatID)
	binding.subscription.mu.Lock()
	if operationCtx.Err() == context.Canceled {
		binding.subscription.mu.Unlock()
		return
	}
	if err != nil || snapshot.GetThroughCursor() < binding.subscription.lastCursor {
		binding.subscription.mu.Unlock()
		s.logger.Warn("Realm Chat snapshot recovery failed", "reason", reason, "error", err)
		s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalOwnerFailed)
		return
	}
	projected := subscriptionEventLocked(binding.channel, binding.subscription)
	projected.Event = &runtimev1.SubscribeRealmRealtimeEventsResponse_Snapshot{Snapshot: snapshot}
	if _, err := binding.subscription.stream.Publish(binding.channel.generation, projected); err != nil {
		binding.subscription.mu.Unlock()
		if errors.Is(err, realtimecore.ErrSlowConsumer) {
			s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalSlowConsumer)
		} else {
			s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalOwnerFailed)
		}
		return
	}
	binding.subscription.lastCursor = snapshot.GetThroughCursor()
	binding.subscription.lastAckCursor = snapshot.GetThroughCursor()
	binding.subscription.snapshotPending = false
	remoteSessionID := binding.subscription.remoteSessionID
	binding.subscription.mu.Unlock()
	raw, err := driver.EmitAck(operationCtx, "chat:session.sync_applied", map[string]any{
		"chatId": binding.subscription.chatID, "sessionId": remoteSessionID, "throughSeq": snapshot.GetThroughCursor(),
	})
	if operationCtx.Err() == context.Canceled {
		return
	}
	if err != nil {
		s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalOwnerFailed)
		return
	}
	result, err := parseOperationResult(raw)
	if err != nil || result.Status != "ok" {
		s.terminalizeSubscription(binding.channel, binding.subscription, realtimecore.TerminalOwnerFailed)
	}
}
