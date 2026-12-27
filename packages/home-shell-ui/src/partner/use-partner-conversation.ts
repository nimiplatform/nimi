import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { NimiAppRuntimeClient, NimiLocalAppAgentHandle } from '@nimiplatform/kit/core/sdk-contract';
import {
  createCanonicalConversationMediaReader, isLocalAppConversationAccessDenied, observeLocalAppConversation,
  type CanonicalConversationProjection, type LocalAppConversationObservation, type LocalAppConversationScope,
} from '@nimiplatform/kit/features/chat/headless';
import type { PartnerMediaReader } from './partner-conversation-rows.js';

type Thread = {
  scope: LocalAppConversationScope;
  projection: CanonicalConversationProjection;
  media: PartnerMediaReader;
  observer: LocalAppConversationObservation;
};

// The first send waits for the same subscription and snapshot as an existing
// partner. A reconnect only replaces the observation, never the send intent.
export function usePartnerConversation(client: NimiAppRuntimeClient | null, handle: NimiLocalAppAgentHandle | null, targetKey: string) {
  const [thread, setThread] = useState<Thread>();
  const [failure, setFailure] = useState<{ denied?: boolean; retry?: () => Promise<void> }>();
  const active = useRef<{ handle: NimiLocalAppAgentHandle; close(): void } | null>(null);
  const live = useRef<Thread | null>(null);
  const close = useCallback(() => {
    active.current?.close();
    active.current = live.current = null;
    setThread(undefined);
    setFailure(undefined);
  }, []);

  const open = useCallback(async (agentHandle: NimiLocalAppAgentHandle) => {
    close();
    if (!client) return;
    const { conversation } = client;
    let observer: LocalAppConversationObservation;
    let media: PartnerMediaReader | undefined;
    let settle: (thread?: Thread) => void;
    const ready = new Promise<Thread | undefined>(resolve => { settle = resolve; });
    const pending = {
      handle: agentHandle,
      close() { observer?.close(); media?.close(); settle(); },
    };
    active.current = pending;
    try {
      const { conversationAnchorId } = await conversation.open({ agentHandle });
      if (active.current !== pending) return;
      const scope = { agentHandle, conversationAnchorId };
      observer = observeLocalAppConversation({
        scope, conversation,
        onProjection(projection) {
          media ??= createCanonicalConversationMediaReader({
            scope, conversation, onAccessDenied: observer.invalidateAccess,
            onChange: () => setThread(prev => prev && { ...prev }),
          });
          const next = { scope, projection, observer, media };
          live.current = next;
          setThread(next);
          setFailure(undefined);
          settle(next);
        },
        onStatus(status, reason) {
          if (status !== 'error') return;
          media?.close();
          media = undefined;
          live.current = null;
          setThread(undefined);
          setFailure(isLocalAppConversationAccessDenied(reason) ? { denied: true } : { retry: observer.refresh });
          settle();
        },
      });
      return ready;
    } catch (reason) {
      if (active.current === pending) setFailure({ denied: isLocalAppConversationAccessDenied(reason) });
      return;
    }
  }, [client, close]);

  useLayoutEffect(() => close, [client, close]);
  useLayoutEffect(() => {
    if (!handle) close();
    else if (active.current?.handle !== handle) void open(handle);
  }, [handle, targetKey, open, close]);

  return { thread: client && thread?.scope.agentHandle === handle ? thread : undefined, failure, open, live };
}
