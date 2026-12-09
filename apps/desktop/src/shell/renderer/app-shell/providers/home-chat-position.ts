import { useCallback } from 'react';
import { useHomeDestination, useHomeEntryKey, useHomeNavigation } from './app-store.js';
import type { HomeChatPosition } from './home-navigation.js';

/** App-owned conversation references; Runtime remains the Conversation/data owner. */
export function useHomeChatPosition() {
  const navigation = useHomeNavigation();
  const destination = useHomeDestination();
  const entryKey = useHomeEntryKey();
  const chat = destination.chat;
  const open = useCallback((position: HomeChatPosition) => void navigation.push({ id: 'contacts', chat: position }), [navigation]);
  const refine = useCallback((position: HomeChatPosition) => {
    const current = navigation.getSnapshot().current;
    if (current.key !== entryKey || current.destination.id !== 'contacts') return;
    const explicit = current.destination.chat;
    if (explicit && (position.mode !== explicit.mode
      || explicit.targetId && !position.targetId || explicit.threadId && !position.threadId)) return;
    void navigation.replace({ id: 'contacts', chat: position });
  }, [entryKey, navigation]);
  const resolveHumanThread = useCallback((threadId: string | null) => {
    const current = navigation.getSnapshot().current;
    if (current.key !== entryKey || current.destination.chat?.mode !== 'human') return;
    if (!threadId || current.destination.chat.threadId) return;
    refine({ ...current.destination.chat, threadId: threadId ?? undefined });
  }, [entryKey, navigation, refine]);
  const clearHumanDraft = useCallback(() => {
    const current = navigation.getSnapshot().current;
    if (current.key !== entryKey || current.destination.chat?.mode !== 'human' || !current.destination.chat.draft) return;
    const { draft: _discarded, ...rest } = current.destination.chat;
    refine(rest);
  }, [entryKey, navigation, refine]);
  return { targetId: chat?.targetId ?? null, humanThreadId: chat?.threadId ?? null,
    humanDraftText: chat?.draft?.text ?? null, clearHumanDraft, open, refine, resolveHumanThread };
}
