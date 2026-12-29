import { logRendererEvent } from '@nimiplatform/kit/telemetry';
import type { NimiRealmRealtimeTarget } from '@nimiplatform/sdk/app';
import { classifyOfflineError } from '@nimiplatform/sdk/types';

import { getOfflineCoordinator } from '../offline/coordinator.js';
import { invalidateNotificationQueries } from '../../features/notification/notification-query.js';
import { getDesktopRealmRealtimeClient } from '../sdk/desktop-nimi-client-session.js';
import type { DesktopRendererEventPort } from '../../renderer/contract.js';


// @nimi-authority: rule.nimi.runtime.realm-realtime.r003
export function connectProductionChatRealtimeSync(input: Parameters<DesktopRendererEventPort['connectChatRealtimeSync']>[0]) {
  const offlineCoordinator = getOfflineCoordinator();
  offlineCoordinator.markRealmSocketReachability('unknown');
  const lifetime = new AbortController();
  let selectedChatId: string | null = null;
  let selected: AbortController | undefined;
  let channel: { client: ReturnType<typeof getDesktopRealmRealtimeClient>; id: string } | undefined;
  let notificationRefreshInFlight = false;

  const refreshNotifications = async () => {
    if (lifetime.signal.aborted || notificationRefreshInFlight) return;
    notificationRefreshInFlight = true;
    try { await invalidateNotificationQueries(input.queryClient); }
    finally { notificationRefreshInFlight = false; }
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') void refreshNotifications();
  };
  void refreshNotifications();
  document.addEventListener('visibilitychange', onVisibilityChange);

  const reportFailure = (stage: string, error: unknown) => {
    logRendererEvent({
      level: 'error', area: 'realm-realtime', message: 'action:connect:failed',
      details: { stage, error: error instanceof Error ? error.message : String(error || 'unavailable') },
    });
  };

  const invalidateChat = async (chatId?: string) => {
    await Promise.all([
      input.queryClient.invalidateQueries({ queryKey: ['chats'], exact: false }),
      chatId && input.queryClient.invalidateQueries({ queryKey: ['messages', chatId], exact: false }),
      chatId && input.queryClient.invalidateQueries({ queryKey: ['human-chat-detail', chatId], exact: false }),
    ]);
  };

  async function consume(
    { client, id: channelId }: NonNullable<typeof channel>,
    target: NimiRealmRealtimeTarget,
    signal: AbortSignal,
  ): Promise<void> {
    let subscriptionId: string | undefined;
    const isCurrent = () => !signal.aborted && !lifetime.signal.aborted;
    try {
      const subscription = await client.subscribe({ channelId, target });
      const cancel = () => { void subscription.cancel().catch(() => undefined); };
      signal.addEventListener('abort', cancel, { once: true });
      let finished = false;
      let replaying = target.type === 'chat';
      let barrier = 0;
      let accepted: Parameters<typeof client.ack>[0] | undefined;
      let pending: { chatId?: string } | undefined;
      let refreshing: Promise<void> | undefined;

      // One read in flight and one dirty view per subscription. Runtime has
      // already ordered the chat stream. Never acknowledge past the batch
      // that started this read, or across a reconnect or snapshot barrier.
      const refresh = async () => {
        try {
          while (pending && !finished && isCurrent()) {
            const { chatId } = pending;
            pending = undefined;
            const ack = accepted;
            const before = barrier;
            const stale = () => finished || !isCurrent() || before !== barrier;
            await invalidateChat(chatId);
            if (stale()) continue;
            if (target.type === 'inbox' && chatId) await input.onInboxRefreshed?.({ kind: 'chat', chatId });
            if (!ack) continue;
            try {
              const result = await client.ack(ack);
              if (stale()) continue;
              if (!result.ok) {
                if (classifyOfflineError(result)) continue;
                throw new Error(result.reasonCode);
              }
              if (accepted === ack) accepted = undefined;
            } catch (error) {
              if (stale()) continue;
              // No renderer reconnect or timer. A later Runtime ready or
              // accepted event can confirm this cursor or a newer one.
              if (!classifyOfflineError(error)) throw error;
            }
          }
        } catch (error) {
          if (!finished && isCurrent()) {
            finished = true;
            reportFailure(target.type, error);
            cancel();
          }
        } finally {
          refreshing = undefined;
        }
      };
      const schedule = (chatId?: string) => {
        pending = { chatId };
        refreshing ??= refresh();
      };
      try {
        if (!isCurrent()) return;
        for await (const event of subscription) {
          if (finished || !isCurrent()) return;
          subscriptionId = event.subscriptionId || subscriptionId;
          const value = event.event;
          switch (value.type) {
            case 'control':
              if (value.control.lifecycle === 'closed' || value.control.lifecycle === 'failed') return;
              if (target.type === 'chat' && (value.control.lifecycle === 'reconnecting' || value.control.lifecycle === 'degraded')) {
                replaying = true;
                barrier++;
                pending = undefined;
              }
              if (value.control.lifecycle === 'ready') {
                if (target.type === 'inbox') {
                  if (refreshing) await refreshing;
                  if (finished || !isCurrent()) return;
                  offlineCoordinator.markRealmSocketReachability('reachable');
                  await input.onInboxRefreshed?.({ kind: 'ready' });
                  if (isCurrent()) schedule();
                } else if (target.type === 'chat') {
                  replaying = false;
                  schedule(target.chatId);
                }
              }
              break;
            case 'chat': {
              const recalls: string[] = [];
              if (value.kind === 'message-recalled') recalls.push(value.payload.messageId);
              if (value.kind === 'message-created' || value.kind === 'message-edited') {
                const { message } = value.payload;
                if (message.messageType === 'recall') recalls.push(message.id);
                if (message.replyTo?.messageType === 'recall') recalls.push(message.replyTo.id);
              }
              for (const messageId of recalls) {
                // A cancelled read must not start a queued refetch before
                // the recall has reached both in-memory and offline views.
                pending = undefined;
                await input.onChatUpdate?.({ chatId: value.chatId, messageId });
                if (finished || !isCurrent()) return;
              }
              accepted = { channelId, subscriptionId: event.subscriptionId, cursor: value.cursor };
              if (!replaying) schedule(value.chatId);
              break;
            }
            case 'snapshot':
              barrier++;
              accepted = undefined;
              pending = undefined;
              await input.onChatUpdate?.(value);
              if (!replaying && isCurrent()) schedule(value.chatId);
              break;
            case 'presence':
              schedule();
              break;
            case 'inbox':
              // Apply backpressure for distinct conversations without
              // accumulating an unbounded set of notification candidates.
              if (pending && pending.chatId !== value.chatId) await refreshing;
              if (!finished && isCurrent()) schedule(value.chatId);
              break;
          }
          if (!isCurrent()) return;
        }
      } finally {
        finished = true;
        signal.removeEventListener('abort', cancel);
        await subscription.cancel().catch(() => undefined);
      }
    } catch (error) {
      if (isCurrent()) reportFailure(target.type, error);
    } finally {
      if (subscriptionId) void client.closeSubscription({ channelId, subscriptionId }).catch(() => undefined);
      // An individual Chat or Presence result does not describe the Inbox.
      // Runtime owns connection-level reconnect and scopes its terminal events.
      if (target.type === 'inbox' && isCurrent()) offlineCoordinator.markRealmSocketReachability('unreachable');
    }
  }

  const attachSelected = () => {
    selected?.abort();
    if (!selectedChatId || !channel || lifetime.signal.aborted) { selected = undefined; return; }
    selected = new AbortController();
    void consume(channel, { type: 'chat', chatId: selectedChatId }, selected.signal);
  };

  void (async () => {
    const client = getDesktopRealmRealtimeClient();
    const opened = await client.open();
    if (lifetime.signal.aborted) {
      await client.closeChannel({ channelId: opened.channelId });
      return;
    }
    channel = { client, id: opened.channelId };
    void consume(channel, { type: 'inbox' }, lifetime.signal);
    void consume(channel, { type: 'presence' }, lifetime.signal);
    attachSelected();
  })().catch(error => {
    if (lifetime.signal.aborted) return;
    offlineCoordinator.markRealmSocketReachability('unreachable');
    reportFailure('channel', error);
  });

  return {
    selectChat(chatId: string | null) {
      if (chatId === selectedChatId) return;
      selectedChatId = chatId;
      attachSelected();
    },
    dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      selected?.abort();
      if (channel) void channel.client.closeChannel({ channelId: channel.id }).catch(() => undefined);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    },
  };
}
