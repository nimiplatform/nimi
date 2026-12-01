// Switching between visible windows may deliver focus without a visibility change.
export function onAccountForeground(recheck: () => void): () => void {
  let frame: number | undefined;
  function schedule() {
    if (document.visibilityState !== 'visible' || frame !== undefined) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      if (document.visibilityState === 'visible') recheck();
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
