// Switching between visible windows may deliver focus without a visibility change.
export function onAccountForeground(
  recheck: () => void,
  options?: { cooldownMs?: number },
): () => void {
  const cooldownMs = Math.max(0, options?.cooldownMs ?? 0);
  let frame: number | undefined;
  let lastRunAt = Number.NEGATIVE_INFINITY;
  function schedule() {
    if (document.visibilityState !== 'visible' || frame !== undefined) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (cooldownMs > 0 && now - lastRunAt < cooldownMs) return;
      lastRunAt = now;
      recheck();
    });
  }
  window.addEventListener('focus', schedule);
  document.addEventListener('visibilitychange', schedule);
  return () => {
    window.removeEventListener('focus', schedule);
    document.removeEventListener('visibilitychange', schedule);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
  };
}
