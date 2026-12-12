import { useOverlayContainer } from './overlay-container.js';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { FOCUS_RING_CLASS_NAME } from '../a11y/focus.js';
import { cn } from '../design-tokens.js';
import {
  AnimatePresence,
  motion,
  nimiOverlayPanelMotion,
  useNimiReducedMotion,
} from '../motion/index.js';

const HasTooltipProviderContext = createContext(false);

export function TooltipProvider({
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Provider>) {
  return (
    <HasTooltipProviderContext.Provider value={true}>
      <TooltipPrimitive.Provider {...props}>{children}</TooltipPrimitive.Provider>
    </HasTooltipProviderContext.Provider>
  );
}

/**
 * `null` = unmanaged (TooltipContent used outside the kit Tooltip root):
 * render instantly with no motion rather than breaking presence.
 */
const TooltipPresenceContext = createContext<boolean | null>(null);

const TOOLTIP_CONTENT_Z_CLASS = 'z-[max(var(--nimi-z-tooltip),calc(var(--nimi-z-dialog)+1))]';

const BUBBLE_CLASSES =
  'nimi-tooltip-layer nimi-tooltip-bubble pointer-events-none rounded-[var(--nimi-radius-md)] bg-[var(--nimi-surface-overlay)] border border-[var(--nimi-border-subtle)] px-2.5 py-1.5 text-[length:var(--nimi-type-caption-size)] leading-[var(--nimi-type-caption-line-height)] font-medium text-[var(--nimi-text-primary)] shadow-[var(--nimi-elevation-floating)]';

export type TooltipPlacement = 'top' | 'right' | 'bottom' | 'left';

/**
 * Upper bound on how long a closed tooltip may stay mounted while its exit
 * animation runs. The admitted popover spring settles in ~0.7s and the
 * reduced-motion fade in 0.2s; anything still mounted past this is stuck.
 */
export const TOOLTIP_EXIT_WATCHDOG_MS = 1200;

/**
 * AnimatePresence only unmounts an exiting child once every registered motion
 * child reports its exit animation complete. That handshake can be lost, and
 * the bubble then stays in the DOM fully opaque with no running animation
 * (observed on the desktop nav rail after the pointer left the trigger).
 * Bound the exit instead: if the bubble is still mounted this long after the
 * tooltip closed, remount the presence boundary so the stale child is dropped.
 */
function usePresenceExitWatchdog(open: boolean): {
  presenceKey: number;
  trackBubble: () => () => void;
} {
  const [presenceKey, setPresenceKey] = useState(0);
  const bubbleMountedRef = useRef(false);
  const trackBubble = useCallback(() => {
    bubbleMountedRef.current = true;
    return () => {
      bubbleMountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (open) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      if (bubbleMountedRef.current) {
        setPresenceKey((key) => key + 1);
      }
    }, TOOLTIP_EXIT_WATCHDOG_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  return { presenceKey, trackBubble };
}

function MotionTooltipBubble({
  side,
  className,
  children,
  onPresence,
}: {
  side: TooltipPlacement;
  className?: string;
  children?: ReactNode;
  /** Mount tracker for the exit watchdog; returns its own cleanup. */
  onPresence?: () => () => void;
}) {
  const reducedMotion = useNimiReducedMotion();
  const [resolvedSide, setResolvedSide] = useState<TooltipPlacement>(side);
  const bubbleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setResolvedSide(side);
  }, [side]);
  useEffect(() => {
    const contentNode = bubbleRef.current?.parentElement;
    if (!contentNode) return;
    const syncSide = () => {
      const attr = contentNode.getAttribute('data-side');
      if (attr === 'top' || attr === 'right' || attr === 'bottom' || attr === 'left') {
        setResolvedSide(attr);
      }
    };
    syncSide();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(syncSide);
    observer.observe(contentNode, { attributes: true, attributeFilter: ['data-side'] });
    return () => observer.disconnect();
  }, []);
  const panelMotion = nimiOverlayPanelMotion({ kind: 'popover', side: resolvedSide, reducedMotion });
  useEffect(() => onPresence?.(), [onPresence]);
  return (
    <motion.div
      ref={bubbleRef}
      className={cn(BUBBLE_CLASSES, className)}
      {...panelMotion}
      style={panelMotion.style}
    >
      {children}
    </motion.div>
  );
}

type TooltipTriggerElementProps = {
  className?: string;
  style?: CSSProperties;
  tabIndex?: number;
  href?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
};

function tooltipTriggerChild(children: ReactNode, className?: string) {
  if (React.isValidElement<TooltipTriggerElementProps>(children) && children.type !== React.Fragment) {
    if (children.props.disabled === true) {
      // The wrapper span replaces the disabled child as the hover/focus
      // surface, so it carries the child's cursor intent.
      return (
        <span
          tabIndex={0}
          role="button"
          aria-disabled="true"
          aria-label={children.props['aria-label']}
          aria-labelledby={children.props['aria-labelledby']}
          className={cn('inline-flex items-center justify-center', FOCUS_RING_CLASS_NAME, className)}
          style={{ cursor: children.props.style?.cursor }}
        >
          {React.cloneElement(children, {
            className: cn('pointer-events-none', children.props.className),
            tabIndex: -1,
          })}
        </span>
      );
    }
    const nativeType = typeof children.type === 'string' ? children.type : null;
    const nativeInteractive = nativeType === 'button'
      || nativeType === 'input'
      || nativeType === 'select'
      || nativeType === 'textarea'
      || (nativeType === 'a' && Boolean(children.props.href));
    const addKeyboardFocus = Boolean(nativeType) && !nativeInteractive && children.props.tabIndex === undefined;
    return React.cloneElement(children, {
      className: cn(
        addKeyboardFocus && FOCUS_RING_CLASS_NAME,
        children.props.className,
        className,
      ),
      tabIndex: addKeyboardFocus ? 0 : children.props.tabIndex,
    });
  }
  return (
    <span tabIndex={0} className={cn('inline-flex items-center justify-center', FOCUS_RING_CLASS_NAME, className)}>
      {children}
    </span>
  );
}

type TooltipProps = {
  children: ReactNode;
  content: ReactNode;
  placement?: TooltipPlacement;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  contentClassName?: string;
};

function hasTooltipContent(content: ReactNode): boolean {
  if (content === null || content === undefined || typeof content === 'boolean') {
    return false;
  }
  if (typeof content === 'string') {
    return content.trim().length > 0;
  }
  return true;
}

export function Tooltip({
  children,
  content,
  placement = 'bottom',
  open,
  defaultOpen,
  onOpenChange,
  className,
  contentClassName,
}: TooltipProps) {
  const container = useOverlayContainer();
  const hasProvider = useContext(HasTooltipProviderContext);
  const [internalOpen, setInternalOpen] = useState(defaultOpen ?? false);
  const contentVisible = hasTooltipContent(content);
  const actualOpen = contentVisible && (open ?? internalOpen);
  const { presenceKey, trackBubble } = usePresenceExitWatchdog(actualOpen);
  // Keep a single trigger mounted when its hint becomes available or disappears.
  if (!contentVisible && (!React.isValidElement(children) || children.type === React.Fragment)) {
    return <>{children}</>;
  }

  const root = (
    <TooltipPrimitive.Root
      // Always controlled. The exiting bubble keeps Radix's Content mounted
      // (forceMount) and with it Radix's document-level "tooltip.open"
      // listener, which closes this tooltip the instant it reopens. In
      // controlled mode that self-close arrives synchronously while the
      // `open` prop is still false, so Radix drops it as a no-op.
      open={actualOpen}
      // Label bubbles are non-interactive: close on trigger leave instead of
      // Radix's hoverable-content grace area, which can wedge open when the
      // pointer comes to rest inside the grace polygon or document
      // pointermove stops reaching the window (embedded app surfaces).
      disableHoverableContent
      onOpenChange={(next) => {
        if (!contentVisible) {
          setInternalOpen(false);
          return;
        }
        setInternalOpen(next);
        onOpenChange?.(next);
      }}
    >
      <TooltipPresenceContext.Provider value={actualOpen}>
        <TooltipPrimitive.Trigger asChild>
          {contentVisible ? tooltipTriggerChild(children, className) : children}
        </TooltipPrimitive.Trigger>
        <AnimatePresence key={presenceKey}>
          {actualOpen ? (
            <TooltipPrimitive.Portal container={container} forceMount>
              {/* Outer Content owns popper positioning; inner bubble owns
                  visual chrome + spring (P-DESIGN-027). */}
              <TooltipPrimitive.Content forceMount side={placement} sideOffset={8} className={TOOLTIP_CONTENT_Z_CLASS}>
                <MotionTooltipBubble side={placement} className={contentClassName} onPresence={trackBubble}>
                  {content}
                </MotionTooltipBubble>
              </TooltipPrimitive.Content>
            </TooltipPrimitive.Portal>
          ) : null}
        </AnimatePresence>
      </TooltipPresenceContext.Provider>
    </TooltipPrimitive.Root>
  );
  return hasProvider ? root : <TooltipPrimitive.Provider>{root}</TooltipPrimitive.Provider>;
}

export function TooltipTrigger({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <TooltipPrimitive.Trigger asChild>
      {tooltipTriggerChild(children, className)}
    </TooltipPrimitive.Trigger>
  );
}

export function TooltipContent({ children, className, side = 'bottom', sideOffset = 8, ...rest }: { children: ReactNode; className?: string; side?: TooltipPlacement; sideOffset?: number }) {
  const container = useOverlayContainer();
  const managedOpen = useContext(TooltipPresenceContext);
  const { presenceKey, trackBubble } = usePresenceExitWatchdog(managedOpen === true);
  if (managedOpen === null) {
    // Unmanaged usage: render instantly (no dead classes, no motion).
    return (
      <TooltipPrimitive.Portal container={container}>
        <TooltipPrimitive.Content side={side} sideOffset={sideOffset} className={TOOLTIP_CONTENT_Z_CLASS} {...rest}>
          <div className={cn(BUBBLE_CLASSES, className)}>{children}</div>
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    );
  }
  return (
    <AnimatePresence key={presenceKey}>
      {managedOpen ? (
        <TooltipPrimitive.Portal container={container} forceMount>
          <TooltipPrimitive.Content forceMount side={side} sideOffset={sideOffset} className={TOOLTIP_CONTENT_Z_CLASS} {...rest}>
            <MotionTooltipBubble side={side} className={className} onPresence={trackBubble}>
              {children}
            </MotionTooltipBubble>
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      ) : null}
    </AnimatePresence>
  );
}
