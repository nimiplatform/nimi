import { useCallback, useEffect, useRef, useState } from 'react';

export type CopyFeedbackStatus = 'idle' | 'copied' | 'error';

export function useCopyFeedback(resetDelayMs = 2000) {
  const [status, setStatus] = useState<CopyFeedbackStatus>('idle');
  const timerRef = useRef<number | null>(null);
  const attemptRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    attemptRef.current += 1;
    clearTimer();
  }, [clearTimer]);

  const copyText = useCallback(
    async (text: string, onError?: () => void) => {
      const attempt = ++attemptRef.current;
      clearTimer();
      setStatus('idle');
      let ok = false;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
          ok = true;
        } catch {
          ok = false;
        }
      } else if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
        const focused = document.activeElement;
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.top = '-9999px';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        try {
          textarea.focus();
          textarea.select();
          ok = document.execCommand('copy') === true;
        } catch {
          ok = false;
        } finally {
          textarea.remove();
          if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
        }
      }
      if (attempt !== attemptRef.current) return ok;
      if (!ok) onError?.();
      setStatus(ok ? 'copied' : 'error');
      if (typeof window !== 'undefined' && resetDelayMs > 0) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setStatus('idle');
        }, ok ? resetDelayMs : resetDelayMs * 2);
      }
      return ok;
    },
    [clearTimer, resetDelayMs],
  );

  return { copyText, status };
}

export function useCopyCommand(command: string, onError?: () => void) {
  const { copyText, status } = useCopyFeedback(2000);

  const copy = useCallback(() => copyText(command, onError), [command, copyText, onError]);

  return { copy, copyStatus: status };
}
