import { useEffect, useMemo, useState } from 'react';
import { projectWorkMessages, type HomeWorkMessageSnapshot } from './model.js';

/** A pending approval can expire without a new overview event. */
export function useWorkMessages(work: HomeWorkMessageSnapshot | null) {
  const [clock, refresh] = useState(0);
  const messages = useMemo(() => work ? projectWorkMessages(work) : [], [work, clock]);
  useEffect(() => {
    let next = Infinity;
    for (const message of messages) {
      for (const item of message.attention) {
        const expires = Date.parse(item.expiresAt);
        if (expires < next) next = expires;
      }
    }
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => refresh(value => value + 1), Math.min(next - Date.now(), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [messages]);
  return messages;
}
