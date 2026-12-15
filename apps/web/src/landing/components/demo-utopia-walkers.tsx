import { type RefObject, useEffect, useRef, useState } from 'react';
import type { UtopiaHabitatId, UtopiaPoint2D, UtopiaPreviewResident } from '../content/landing-content.utopia.js';

export type HeadwearKind = UtopiaPreviewResident['defaultHeadwear'];

export type UtopiaWalkerFrame = Readonly<{
  readonly x: number;
  readonly y: number;
  readonly walking: boolean;
  readonly facing: 'left' | 'right';
}>;

type InternalWalkerState = {
  modeKey: string;
  x: number;
  y: number;
  wpIndex: number;
  pauseSec: number;
  walking: boolean;
  facing: 'left' | 'right';
};

export function resolvePlacement(
  resident: UtopiaPreviewResident,
  tuned: boolean,
  solitude: boolean,
) {
  if (solitude) return resident.solitary;
  return tuned ? resident.tuned : resident.normal;
}

export function useUtopiaWalkers(
  habitatId: UtopiaHabitatId,
  residents: readonly UtopiaPreviewResident[],
  isTuned: boolean,
  solitude = false,
  paused = false,
  options?: {
    stageRef?: RefObject<HTMLElement | null>;
    actorRefs?: RefObject<Map<string, HTMLElement>>;
    zBase?: number;
    zScale?: number;
  },
): Readonly<Record<string, UtopiaWalkerFrame>> {
  const walkersRef = useRef<Map<string, InternalWalkerState>>(new Map());
  const lastHabitatRef = useRef<UtopiaHabitatId>(habitatId);
  const stageSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const [, setTick] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== 'undefined'
      ? Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(mq.matches);
    setReducedMotion(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const stageRef = options?.stageRef;
  const actorRefs = options?.actorRefs;
  const zBase = options?.zBase ?? 4;
  const zScale = options?.zScale ?? 0.1;

  useEffect(() => {
    const stageEl = stageRef?.current;
    if (!stageEl || typeof window === 'undefined') return;
    const updateSize = () => {
      stageSizeRef.current = {
        width: stageEl.clientWidth,
        height: stageEl.clientHeight,
      };
    };
    updateSize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(stageEl);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, [stageRef, habitatId]);

  if (lastHabitatRef.current !== habitatId) {
    lastHabitatRef.current = habitatId;
    walkersRef.current.clear();
  }

  useEffect(() => {
    const resetDomActors = () => {
      const actors = actorRefs?.current;
      if (!actors) return;
      for (const el of actors.values()) {
        el.style.setProperty('--walker-dx', '0px');
        el.style.setProperty('--walker-dy', '0px');
        el.classList.remove('is-walking');
        const chibi = el.querySelector<HTMLElement>('.utopia-mini-chibi');
        if (chibi) {
          chibi.classList.remove('is-walking');
          chibi.classList.add('is-idle');
        }
      }
    };

    if (paused || reducedMotion || typeof window === 'undefined') {
      resetDomActors();
      return;
    }

    const useDomDrivers = Boolean(stageRef && actorRefs);
    let rafId = 0;
    let lastTs = performance.now();
    let uiAccum = 0;

    const step = (now: number) => {
      const dt = Math.min(0.08, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      uiAccum += dt;

      const modeKey = `${isTuned ? 'tuned' : 'normal'}:${solitude ? 'solo' : 'social'}`;
      const map = walkersRef.current;
      const actors = actorRefs?.current;
      const { width: stageW, height: stageH } = stageSizeRef.current;

      residents.forEach((resident, idx) => {
        const placement = resolvePlacement(resident, isTuned, solitude);
        const trail: readonly UtopiaPoint2D[] =
          placement.trail && placement.trail.length >= 2
            ? placement.trail
            : [{ x: placement.x, y: placement.y }];

        let st = map.get(resident.id);
        if (!st) {
          st = {
            modeKey,
            x: placement.x,
            y: placement.y,
            wpIndex: trail.length > 1 ? 1 : 0,
            pauseSec: 0.28 + idx * 0.55,
            walking: false,
            facing: idx % 2 === 0 ? 'right' : 'left',
          };
          map.set(resident.id, st);
        } else if (st.modeKey !== modeKey) {
          st.modeKey = modeKey;
          st.wpIndex = 0;
          st.pauseSec = 0;
        }

        if (trail.length <= 1) {
          const dx = placement.x - st.x;
          const dy = placement.y - st.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 0.2) {
            const move = Math.min(dist, 6.2 * dt);
            st.x += (dx / dist) * move;
            st.y += (dy / dist) * move;
            if (Math.abs(dx) > 0.04) st.facing = dx < 0 ? 'left' : 'right';
            st.walking = true;
          } else {
            st.x = placement.x;
            st.y = placement.y;
            st.walking = false;
          }
        } else if (st.pauseSec > 0) {
          st.pauseSec -= dt;
          st.walking = false;
        } else {
          const target = trail[st.wpIndex % trail.length]!;
          const dx = target.x - st.x;
          const dy = target.y - st.y;
          const dist = Math.hypot(dx, dy);
          const speed = 4.6 + idx * 0.35;

          if (dist <= 0.28) {
            st.x = target.x;
            st.y = target.y;
            const atHome = st.wpIndex % trail.length === 0;
            st.wpIndex = (st.wpIndex + 1) % trail.length;
            st.pauseSec = atHome ? 1.55 + idx * 0.35 : 0.65 + (st.wpIndex % 2) * 0.3;
            st.walking = false;
          } else {
            const move = Math.min(dist, speed * dt);
            st.x += (dx / dist) * move;
            st.y += (dy / dist) * move;
            if (Math.abs(dx) > 0.04) {
              st.facing = dx < 0 ? 'left' : 'right';
            }
            st.walking = true;
          }
        }

        if (useDomDrivers && actors) {
          const el = actors.get(resident.id);
          if (el) {
            const dxPx = stageW > 0 ? ((st.x - placement.x) / 100) * stageW : 0;
            const dyPx = stageH > 0 ? ((st.y - placement.y) / 100) * stageH : 0;
            el.style.setProperty('--walker-dx', `${dxPx.toFixed(2)}px`);
            el.style.setProperty('--walker-dy', `${dyPx.toFixed(2)}px`);
            el.style.zIndex = String(zBase + Math.round(st.y * zScale));
            el.classList.toggle('is-walking', st.walking);
            const chibi = el.querySelector<HTMLElement>('.utopia-mini-chibi');
            if (chibi) {
              chibi.classList.toggle('is-walking', st.walking);
              chibi.classList.toggle('is-idle', !st.walking);
              chibi.classList.toggle('is-facing-left', st.facing === 'left');
            }
          }
        }
      });

      if (!useDomDrivers && uiAccum >= 0.032) {
        uiAccum = 0;
        setTick((n) => (n + 1) & 0xffff);
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
      resetDomActors();
    };
  }, [habitatId, residents, isTuned, solitude, paused, reducedMotion, stageRef, actorRefs, zBase, zScale]);

  const result: Record<string, UtopiaWalkerFrame> = {};
  for (const [idx, resident] of residents.entries()) {
    const placement = resolvePlacement(resident, isTuned, solitude);
    const st = walkersRef.current.get(resident.id);
    result[resident.id] = st && !reducedMotion
      ? { x: st.x, y: st.y, walking: st.walking, facing: st.facing }
      : {
          x: placement.x,
          y: placement.y,
          walking: false,
          facing: idx % 2 === 0 ? 'right' : 'left',
        };
  }
  return result;
}

export function UtopiaMiniChibiSvg({
  cloakColor,
  headwear,
  size = 40,
  walking = false,
  facing = 'right',
}: {
  cloakColor: string;
  headwear: HeadwearKind;
  size?: number;
  walking?: boolean;
  facing?: 'left' | 'right';
}) {
  const ink = '#3E3025';
  return (
    <span
      aria-hidden="true"
      className={`utopia-mini-chibi${walking ? ' is-walking' : ' is-idle'}${facing === 'left' ? ' is-facing-left' : ''}`}
    >
      <svg
        width={size}
        height={Math.round(size * 1.1)}
        viewBox="0 0 64 70"
        fill="none"
        className="utopia-mini-chibi-svg"
      >
        <ellipse cx="32" cy="65" rx="13.5" ry="3.8" fill="rgba(48, 34, 22, 0.24)" />
        <g className="utopia-mini-chibi-flip">
          <g className="utopia-mini-body">
            {/* Stepping Stockinged Legs & Leather Boots */}
            <g className="utopia-mini-leg is-left">
              <rect x="24" y="51" width="4.4" height="8.2" rx="1.8" fill="#FFFDF7" stroke={ink} strokeWidth="2" />
              <ellipse cx="25.8" cy="60.8" rx="4.2" ry="2.8" fill="#5B4333" stroke={ink} strokeWidth="2.1" />
            </g>
            <g className="utopia-mini-leg is-right">
              <rect x="35.6" y="51" width="4.4" height="8.2" rx="1.8" fill="#FFFDF7" stroke={ink} strokeWidth="2" />
              <ellipse cx="38.2" cy="60.8" rx="4.2" ry="2.8" fill="#5B4333" stroke={ink} strokeWidth="2.1" />
            </g>

            {/* Swinging Coat Sleeves & Little Hands */}
            <g className="utopia-mini-arm is-left">
              <path
                d="M22 37 C17.5 39, 14.8 44, 14.5 48.5 C14.5 50.2, 17 50.8, 18.8 49.5 C20.4 48.2, 21.8 44, 22.8 41 Z"
                fill={cloakColor}
                stroke={ink}
                strokeWidth="2.1"
                strokeLinejoin="round"
              />
              <circle cx="16.2" cy="49.8" r="2.5" fill="#FDE8D2" stroke={ink} strokeWidth="2" />
            </g>
            <g className="utopia-mini-arm is-right">
              <path
                d="M42 37 C46.5 39, 49.2 44, 49.5 48.5 C49.5 50.2, 47 50.8, 45.2 49.5 C43.6 48.2, 42.2 44, 41.2 41 Z"
                fill={cloakColor}
                stroke={ink}
                strokeWidth="2.1"
                strokeLinejoin="round"
              />
              <circle cx="47.8" cy="49.8" r="2.5" fill="#FDE8D2" stroke={ink} strokeWidth="2" />
            </g>

            {/* Cloak body */}
            <path
              d="M18.5 53.5 C19.5 39, 24.2 35, 32 35 C39.8 35, 44.5 39, 45.5 53.5 C40.5 55.8, 23.5 55.8, 18.5 53.5 Z"
              fill={cloakColor}
              stroke={ink}
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
            {/* Scarf collar */}
            <path
              d="M23.5 36.5 Q32 41 40.5 36.5"
              stroke="#FFFDF7"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            {/* Head & warm cheeks */}
            <circle cx="32" cy="25.5" r="12.5" fill="#FDE8D2" stroke={ink} strokeWidth="2.5" />
            <path
              d="M19.8 24 C20.5 15.5, 26 12.5, 32 12.5 C38 12.5, 43.5 15.5, 44.2 24 C40 20.8, 35.8 19.6, 32 21.2 C28.2 19.6, 24 20.8, 19.8 24 Z"
              fill="#5A4436"
              stroke={ink}
              strokeWidth="2.3"
              strokeLinejoin="round"
            />
            <circle cx="27.4" cy="26.8" r="1.7" fill={ink} />
            <circle cx="37" cy="26.8" r="1.7" fill={ink} />
            <ellipse cx="24.2" cy="29.4" rx="2.3" ry="1.3" fill="#F4A393" opacity="0.74" />
            <ellipse cx="39.8" cy="29.4" rx="2.3" ry="1.3" fill="#F4A393" opacity="0.74" />
            <path d="M29.8 30.2 Q32.2 32 34.6 30.2" stroke={ink} strokeWidth="2" strokeLinecap="round" />

            {/* Headwear */}
            {headwear === 'straw-hat' && (
              <g stroke={ink} strokeWidth="2.3" strokeLinejoin="round">
                <ellipse cx="32" cy="14.5" rx="16.5" ry="4.2" fill="#F5D380" />
                <path d="M23 14 C24 8.5, 40 8.5, 41 14 Z" fill="#F5D380" />
                <path d="M23.5 13.5 Q32 15 40.5 13.5" stroke="#D96B43" strokeWidth="2.4" />
              </g>
            )}
            {headwear === 'beret' && (
              <g stroke={ink} strokeWidth="2.3" strokeLinejoin="round">
                <path d="M18.5 16.5 C19 9, 34 6.5, 44.5 13.5 C42 16.8, 25 17.5, 18.5 16.5 Z" fill="#D96B43" />
                <path d="M32 8.2 L33.5 5.5" strokeLinecap="round" />
              </g>
            )}
            {headwear === 'leaf-sprout' && (
              <g stroke={ink} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M32 12.5 Q32 7.5 31.5 5.5" />
                <path d="M31.8 7.5 C26.5 4.5, 23.5 8.5, 29.5 10.2 Z" fill="#7AC167" />
                <path d="M32.2 7.2 C37.5 4.2, 40.2 8.2, 34.2 10 Z" fill="#7AC167" />
              </g>
            )}
            {headwear === 'star-clip' && (
              <path
                d="M41 11 L42.6 14.3 L46.2 14.8 L43.6 17.3 L44.2 20.8 L41 19.1 L37.8 20.8 L38.4 17.3 L35.8 14.8 L39.4 14.3 Z"
                fill="#F9D65C"
                stroke={ink}
                strokeWidth="2"
                strokeLinejoin="round"
              />
            )}
          </g>
        </g>
      </svg>
    </span>
  );
}
