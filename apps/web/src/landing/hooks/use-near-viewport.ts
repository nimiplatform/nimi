import { useEffect, useState, type RefObject } from 'react';

/** Keep interactive demos mounted after their first visit. Decorative motion can pause offscreen. */
export function useNearViewport(
  ref: RefObject<HTMLElement | null>,
  { enabled = true, once = true } = {},
) {
  const [near, setNear] = useState(false);
  const finished = once && near;
  useEffect(() => {
    const target = ref.current;
    if (!enabled || finished || !target) return;
    // Skip the sliver behind the floating site header when jumping to an anchor.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setNear(entry.isIntersecting);
    }, { rootMargin: '-64px 0px 280px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [ref, enabled, finished]);
  return near;
}
