import type { QueryClient } from '@tanstack/react-query';
import { logRendererEvent } from '@nimiplatform/kit/telemetry';
import type { ChatRealtimeUpdate } from '../../../renderer/contract.js';
import type { DesktopRendererOfflinePort } from '../../../renderer/offline-port.js';
import type { OfflineAccountScope } from '../../../infra/offline/types.js';
import { collectRecalls, type ChatUpdate } from '../../../infra/offline/chat-update.js';
import { chatQueryKeys, projectChatQueries } from './chat-query.js';
import { projectCanonicalRealmMessage } from './realm-human-chat-data.js';

export async function applyChatUpdate(
  queries: QueryClient,
  offline: DesktopRendererOfflinePort,
  owner: OfflineAccountScope & { isCurrent(): boolean },
  event: ChatRealtimeUpdate,
) {
  if (!owner.isCurrent()) return;
  const { chatId } = event;
  const recalled = new Set<string>();
  let snapshot: ChatUpdate['snapshot'];
  if ('messageId' in event) recalled.add(event.messageId);
  else {
    snapshot = { unreadCount: event.unreadCount, messages: event.messages.map(projectCanonicalRealmMessage) };
    for (const message of snapshot.messages) collectRecalls(recalled, message);
  }
  const keys = chatQueryKeys(owner, chatId);
  // Cancel the query and its account-cache write before applying the update.
  await Promise.all(Object.values(keys).map(queryKey => queries.cancelQueries({ queryKey })));
  if (!owner.isCurrent()) return;
  // Hide known recalls immediately. Publish incoming bodies only after
  // merging any recalls still known solely to this account's offline cache.
  projectChatQueries(queries, owner, chatId, recalled);
  try {
    const cached = await offline.capture().applyChatUpdate({ chatId, recalled, snapshot });
    for (const id of cached) recalled.add(id);
  } catch {
    // Keep the redactions above. Without the cache's recall IDs, leave
    // hydration of message bodies to the next successful read.
    if (owner.isCurrent()) logRendererEvent({
      level: 'warn', area: 'realm-realtime', message: 'chat:update:cache-write-failed',
    });
    if (snapshot?.messages.length) return;
  }
  if (snapshot && owner.isCurrent()) projectChatQueries(queries, owner, chatId, recalled, snapshot);
}
