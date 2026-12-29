package realmrealtime

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/realtimecore"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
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
	s.markRemoteReconnecting(remote)
	if connectionCloseReason(failure) == "token-expired" {
		lease, err := s.accounts.RefreshRealmRealtimeAccount(remote.ctx, remote.lease.Generation, remote.lease.AccessToken)
		if err != nil || lease.AccountID != remote.lease.AccountID || lease.Generation != remote.lease.Generation {
			return errSocketAuth
		}
		s.mu.Lock()
		remote.lease = lease
		s.mu.Unlock()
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
		select {
		case s.subscribing <- struct{}{}:
			defer func() { <-s.subscribing }()
		case <-remote.ctx.Done():
			driver.Close()
			return remote.ctx.Err()
		}
		s.mu.Lock()
		if s.remote != remote {
			s.mu.Unlock()
			driver.Close()
			return errRealmConnectionClosed
		}
		remote.driver, remote.lease = driver, lease
		s.mu.Unlock()
		if err := s.restoreRemoteSubscriptions(remote); err != nil {
			driver.Close()
			// A sibling or even the opening chat can already have published
			// ready before this socket failed. Retire it before retry backoff.
			if remote.ctx.Err() == nil && connectionCloseReason(err) == "unavailable" {
				s.markRemoteReconnecting(remote)
			}
			return err
		}
		return nil
	})
}

func (s *Service) restoreRemoteSubscriptions(remote *realmConnection) error {
	bindings := s.remoteSubscriptions(remote)
	// Resume inbox discovery before any lengthy per-chat replay.
	sort.SliceStable(bindings, func(i, j int) bool {
		return bindings[i].subscription.kind == realmSubscriptionInbox && bindings[j].subscription.kind != realmSubscriptionInbox
	})
	for _, binding := range bindings {
		if binding.subscription.kind == realmSubscriptionPresence {
			_ = binding.subscription.stream.Transition(binding.channel.generation, realtimecore.LifecycleReady)
			if err := s.publishControl(binding.channel, binding.subscription, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, ""); err != nil {
				s.terminalizeSubscription(binding.channel, binding.subscription, terminalReasonForPublishError(err))
				continue
			}
			continue
		}
		event, payload, active := binding.beginOpen(remote.driver)
		if !active {
			continue
		}
		operationCtx, cancel := context.WithTimeout(remote.ctx, realmOperationTimeout)
		raw, err := remote.driver.emitAck(operationCtx, event, payload, func(event socketEvent) error {
			return s.handleRemoteEvent(remote, event)
		})
		cancel()
		if err != nil {
			return err
		}
		result, err := parseOperationResult(raw)
		if err == nil && result.Status == "opened" {
			active, err = binding.finishOpen(remote.driver, result.SessionID)
		}
		if err != nil || result.Status != "opened" {
			s.rejectRemoteOperation(binding, nil, result, err)
			continue
		}
		if !active {
			continue
		}
		if binding.subscription.kind == realmSubscriptionInbox {
			_ = binding.subscription.stream.Transition(binding.channel.generation, realtimecore.LifecycleReady)
			if err := s.publishControl(binding.channel, binding.subscription, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_READY, "refresh-chat-list"); err != nil {
				s.terminalizeSubscription(binding.channel, binding.subscription, terminalReasonForPublishError(err))
			}
			continue
		}
		// ACKs use a separate channel. Finish any replay frames already queued
		// when the ACK won the select before opening another chat.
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

func (s *Service) rejectRemoteOperation(binding subscriptionBinding, expected *chatRecovery, result wireOperationResult, parseErr error) {
	terminal := runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_PROTOCOL_FAILURE
	hint := "reopen-subscription"
	if parseErr == nil && result.Status == "error" {
		_, _, terminal = realmOperationFailure(result)
		if action := strings.TrimSpace(result.ActionHint); action != "" {
			hint = action
		}
	}
	s.terminalizeSubscriptionWithReason(binding, expected, realtimecore.TerminalOwnerFailed, terminal, hint)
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

func (b subscriptionBinding) beginOpen(driver *socketIOClient) (string, map[string]any, bool) {
	sub := b.subscription
	b.channel.mu.Lock()
	defer b.channel.mu.Unlock()
	if b.channel.subscriptions[sub.id] != sub {
		return "", nil, false
	}
	sub.mu.Lock()
	defer sub.mu.Unlock()
	sub.retireRemoteSessionLocked()
	sub.driver = driver
	sub.remoteOpening = true
	if sub.kind == realmSubscriptionInbox {
		return "chat:inbox.open", map[string]any{}, true
	}
	payload := map[string]any{"chatId": sub.chatID}
	if sub.resumeToken != "" {
		payload["resumeToken"] = sub.resumeToken
	}
	return "chat:session.open", payload, true
}

func (b subscriptionBinding) finishOpen(driver *socketIOClient, id string) (bool, error) {
	if id == "" || strings.TrimSpace(id) != id {
		return false, errSocketProtocol
	}
	sub := b.subscription
	b.channel.mu.Lock()
	if b.channel.subscriptions[sub.id] != sub {
		b.channel.mu.Unlock()
		// The local close could not know the ID before this acknowledgement.
		sub.closeSession(driver, id)
		return false, nil
	}
	sub.mu.Lock()
	defer sub.mu.Unlock()
	defer b.channel.mu.Unlock()
	if sub.driver != driver {
		return false, nil
	}
	sub.remoteOpening = false
	if sub.remoteSessionID != "" && sub.remoteSessionID != id {
		return false, errSocketProtocol
	}
	sub.remoteSessionID = id
	return true, nil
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

func (s *Service) markRemoteReconnecting(remote *realmConnection) {
	for _, binding := range s.remoteSubscriptions(remote) {
		binding.subscription.mu.Lock()
		binding.subscription.retireRemoteSessionLocked()
		binding.subscription.mu.Unlock()
		if binding.subscription.stream.Snapshot().Lifecycle == realtimecore.LifecycleReconnecting {
			continue
		}
		_ = binding.subscription.stream.Transition(binding.channel.generation, realtimecore.LifecycleReconnecting)
		if err := s.publishControl(binding.channel, binding.subscription, runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_RECONNECTING, "reconnecting"); err != nil {
			s.terminalizeSubscription(binding.channel, binding.subscription, terminalReasonForPublishError(err))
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
		s.terminalizeSubscriptionWithReason(binding, nil, reason, terminal, "reopen-subscription")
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
		binding.subscription.lastAckCursor = ready.LastAckSeq
		binding.subscription.ackTarget = &chatAckTarget{driver: remote.driver, sessionID: ready.SessionID}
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
			if errors.Is(err, realtimecore.ErrClosed) {
				return nil
			}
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
				if errors.Is(err, realtimecore.ErrClosed) {
					continue
				}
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
				if errors.Is(err, realtimecore.ErrClosed) {
					continue
				}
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

// Retain the resume token and local delivery progress across sockets, but
// never reuse the old socket's session ID or admit an ACK before ready.
func (subscription *realmSubscription) retireRemoteSessionLocked() {
	subscription.endRecoveryLocked()
	subscription.driver = nil
	subscription.remoteSessionID = ""
	subscription.remoteOpening = false
	subscription.ackTarget = nil
}

type chatRecovery struct {
	driver    *socketIOClient
	sessionID string
	cancel    context.CancelFunc
}

func (subscription *realmSubscription) currentRecoveryLocked(expected *chatRecovery) bool {
	return subscription.recovery == expected && subscription.driver == expected.driver &&
		subscription.remoteSessionID == expected.sessionID && !expected.driver.isClosed()
}

// The server's ready event can precede its sync_applied acknowledgement.
// Release this recovery immediately so a subsequent gap can start a new one.
func (subscription *realmSubscription) endRecoveryLocked() {
	if subscription.recovery != nil {
		subscription.recovery.cancel()
		subscription.recovery = nil
		subscription.snapshotPending = false
	}
}

func (s *Service) recoverChatSubscription(remote *realmConnection, binding subscriptionBinding, reason string) {
	if binding.subscription.kind != realmSubscriptionChat {
		return
	}
	binding.subscription.mu.Lock()
	if binding.subscription.recovery != nil || binding.subscription.remoteSessionID == "" {
		binding.subscription.mu.Unlock()
		return
	}
	operationCtx, cancel := context.WithTimeout(remote.ctx, 20*time.Second)
	recovery := &chatRecovery{driver: remote.driver, sessionID: binding.subscription.remoteSessionID, cancel: cancel}
	binding.subscription.driver = remote.driver
	binding.subscription.recovery = recovery
	binding.subscription.snapshotPending = true
	binding.subscription.ackTarget = nil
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
	go s.applyChatSnapshot(operationCtx, recovery, remote.lease, binding, reason)
}

func snapshotTerminalReason(err error) runtimev1.RealtimeTerminalReason {
	switch status.Code(err) {
	case codes.Unauthenticated:
		return runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_UNAUTHENTICATED
	case codes.PermissionDenied:
		return runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_PERMISSION_DENIED
	case codes.NotFound:
		return runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_NOT_FOUND
	default:
		return connectionTerminalReason(err)
	}
}

func (s *Service) applyChatSnapshot(operationCtx context.Context, recovery *chatRecovery, lease accountservice.RealmRealtimeAccountLease, binding subscriptionBinding, reason string) {
	defer recovery.cancel()
	snapshot, err := s.fetchChatSnapshot(operationCtx, lease, binding.subscription.chatID)
	binding.subscription.mu.Lock()
	if operationCtx.Err() == context.Canceled || !binding.subscription.currentRecoveryLocked(recovery) {
		binding.subscription.mu.Unlock()
		return
	}
	if err == nil && snapshot.GetThroughCursor() < binding.subscription.lastCursor {
		err = errSocketProtocol
	}
	if err != nil {
		binding.subscription.mu.Unlock()
		s.logger.Warn("Realm Chat snapshot recovery failed", "reason", reason, "error", err)
		s.terminalizeSubscriptionWithReason(binding, recovery, realtimecore.TerminalOwnerFailed, snapshotTerminalReason(err), "reopen-subscription")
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
	binding.subscription.snapshotPending = false
	binding.subscription.mu.Unlock()
	raw, err := recovery.driver.EmitAck(operationCtx, "chat:session.sync_applied", map[string]any{
		"chatId": binding.subscription.chatID, "sessionId": recovery.sessionID, "throughSeq": snapshot.GetThroughCursor(),
	})
	if operationCtx.Err() == context.Canceled {
		return
	}
	if err != nil {
		s.terminalizeSubscriptionWithReason(binding, recovery, realtimecore.TerminalOwnerFailed, connectionTerminalReason(err), "reopen-subscription")
		return
	}
	result, err := parseOperationResult(raw)
	if err != nil || result.Status != "ok" {
		// A superseded snapshot (CHAT_SYNC_STALE) cannot confirm this barrier.
		// Preserve the owner's recovery hint without starting another sync loop.
		s.rejectRemoteOperation(binding, recovery, result, err)
	}
}
