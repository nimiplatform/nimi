import React, { createContext, useContext, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  currentFocusTarget,
  NimiOverlayContainer,
  OverlayContentLayerProvider,
  useOverlayContainer,
} from './overlay-container.js';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { FOCUSABLE_ELEMENTS_SELECTOR } from '../a11y/focus.js';
import { cn } from '../design-tokens.js';
import { IconButton } from './button.js';
import {
  AnimatePresence,
  NIMI_SPRING_DEFAULT,
  motion,
  nimiOverlayBackdropMotion,
  nimiOverlayPanelMotion,
  useIsPresent,
  useNimiReducedMotion,
  type NimiOverlayMotionProps,
} from '../motion/index.js';

type DialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
};

/**
 * Presence context: Radix roots own the open state; panel parts read it
 * here so AnimatePresence can run spring exit motion before unmount
 * (P-DESIGN-027 — overlay motion is spring-based and symmetric).
 */
const DialogPresenceContext = createContext(false);

export function Dialog({ open, onOpenChange, children }: DialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPresenceContext.Provider value={open}>
        {children}
      </DialogPresenceContext.Provider>
    </DialogPrimitive.Root>
  );
}

export const DialogTrigger = DialogPrimitive.Trigger;

type DialogContentProps = {
  onClose?: () => void;
  className?: string;
  overlayClassName?: string;
  children?: ReactNode;
  style?: CSSProperties;
  'data-testid'?: string;
};

function DialogPresenceLayer({
  overlayClassName,
  className,
  backdropMotion,
  panelMotion,
  style,
  resolvedDataTestId,
  handleOpenAutoFocus,
  handleCloseAutoFocus,
  onClose,
  children,
}: {
  overlayClassName?: string;
  className?: string;
  backdropMotion: NimiOverlayMotionProps;
  panelMotion: NimiOverlayMotionProps;
  style?: CSSProperties;
  resolvedDataTestId?: string;
  handleOpenAutoFocus: () => void;
  handleCloseAutoFocus: (event: Event) => void;
  onClose?: () => void;
  children?: ReactNode;
}) {
  const container = useOverlayContainer();
  const isPresent = useIsPresent();
  const exitingPointerStyle: CSSProperties | undefined = isPresent ? undefined : { pointerEvents: 'none' };

  return (
    <DialogPrimitive.Portal container={container} forceMount>
      <DialogPrimitive.Overlay asChild forceMount style={exitingPointerStyle}>
        <motion.div
          className={cn(
            'nimi-overlay-backdrop nimi-overlay-backdrop--dialog fixed inset-0 z-[var(--nimi-z-dialog)] bg-[var(--nimi-overlay-backdrop)]',
            !isPresent && 'pointer-events-none',
            overlayClassName,
          )}
          {...backdropMotion}
          style={{ ...backdropMotion.style, pointerEvents: isPresent ? 'auto' : 'none' }}
        />
      </DialogPrimitive.Overlay>
      <DialogPrimitive.Content asChild forceMount
        aria-hidden={!isPresent || undefined}
        onOpenAutoFocus={handleOpenAutoFocus}
        onCloseAutoFocus={handleCloseAutoFocus}
        onEscapeKeyDown={() => onClose?.()}
        style={exitingPointerStyle}
      >
        <motion.div
          data-testid={resolvedDataTestId}
          className={cn(
            'nimi-overlay-panel nimi-overlay-panel--dialog fixed top-1/2 left-1/2 z-[var(--nimi-z-dialog)] -translate-x-1/2 -translate-y-1/2 flex max-h-[calc(100dvh-2rem)] w-full max-w-[min(28rem,calc(100vw-2rem))] flex-col rounded-[var(--nimi-radius-lg)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-overlay)] shadow-[var(--nimi-elevation-modal)]',
            !isPresent && 'pointer-events-none',
            className,
          )}
          {...panelMotion}
          style={{ ...panelMotion.style, ...style, ...(isPresent ? undefined : { pointerEvents: 'none' }) }}
        >
          <OverlayContentLayerProvider value="dialog">
            {children}
          </OverlayContentLayerProvider>
        </motion.div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogContent({
  onClose,
  className,
  overlayClassName,
  children,
  style,
  'data-testid': resolvedDataTestId,
}: DialogContentProps) {
  const open = useContext(DialogPresenceContext);
  const reducedMotion = useNimiReducedMotion();
  const panelMotion = nimiOverlayPanelMotion({ kind: 'dialog', reducedMotion });
  const backdropMotion = nimiOverlayBackdropMotion({ reducedMotion });
  const focusReturnTargetRef = React.useRef<HTMLElement | null>(null);

  // Same focus contract as OverlayShell: the previously focused element is
  // captured on open and restored on close, while Radix performs its default
  // initial focus (first focusable child, else the content container).
  const handleOpenAutoFocus = () => {
    const activeElement = currentFocusTarget();
    focusReturnTargetRef.current = activeElement instanceof HTMLElement ? activeElement : null;
  };

  const handleCloseAutoFocus = (event: Event) => {
    const focusReturnTarget = focusReturnTargetRef.current;
    focusReturnTargetRef.current = null;
    if (!focusReturnTarget?.isConnected || focusReturnTarget.matches(':disabled')) return;
    event.preventDefault();
    focusReturnTarget.focus({ preventScroll: true });
  };

  return (
    <AnimatePresence>
      {open ? (
        <DialogPresenceLayer
          overlayClassName={overlayClassName}
          className={className}
          backdropMotion={backdropMotion}
          panelMotion={panelMotion}
          style={style}
          resolvedDataTestId={resolvedDataTestId}
          handleOpenAutoFocus={handleOpenAutoFocus}
          handleCloseAutoFocus={handleCloseAutoFocus}
          onClose={onClose}
        >
          {children}
        </DialogPresenceLayer>
      ) : null}
    </AnimatePresence>
  );
}

export function DialogHeader({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <div className={cn('nimi-overlay-title shrink-0 px-6 pt-6 pb-2 text-[length:var(--nimi-type-section-title-size)] font-[var(--nimi-type-section-title-weight)] leading-[var(--nimi-type-section-title-line-height)]', className)}>
      {children}
    </div>
  );
}

export function DialogBody({ className, children }: { className?: string; children?: ReactNode }) {
  return <div className={cn('nimi-overlay-content min-h-0 flex-1 overflow-y-auto px-6 py-2', className)}>{children}</div>;
}

export function DialogFooter({ className, children }: { className?: string; children?: ReactNode }) {
  return <div className={cn('nimi-overlay-footer shrink-0 px-6 pt-2 pb-6', className)}>{children}</div>;
}

export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;
export const DialogClose = DialogPrimitive.Close;

// ---------------------------------------------------------------------------
// OverlayShell — canonical app-facing overlay shell for dialog/drawer surfaces.
// ---------------------------------------------------------------------------

type OverlayShellKind = 'dialog' | 'drawer' | 'popover';

export type OverlayShellCanonicalSize = 'sm' | 'md' | 'lg' | 'xl' | 'full';

export type OverlayShellSize = OverlayShellCanonicalSize;

export const OVERLAY_SHELL_SIZE_WIDTH: Record<OverlayShellSize, string> = {
  sm: '480px',
  md: '720px',
  lg: '960px',
  xl: '1120px',
  full: 'calc(100vw - 32px)',
};

const OVERLAY_SHELL_SIZE_CLASS: Record<OverlayShellCanonicalSize, string> = {
  sm: 'nimi-overlay-panel--size-s',
  md: 'nimi-overlay-panel--size-m',
  lg: 'nimi-overlay-panel--size-l',
  xl: 'nimi-overlay-panel--size-xl',
  full: 'nimi-overlay-panel--size-full',
};

const OVERLAY_SHELL_MAX_WIDTH = 'calc(100vw - 32px)';

type OverlayShellProps = {
  open: boolean;
  kind?: OverlayShellKind;
  /** Edge axis for `kind="drawer"`. Defaults to `'right'`. */
  side?: 'left' | 'right';
  size?: OverlayShellSize;
  onClose?: () => void;
  closeOnBackdrop?: boolean;
  /** Accessible label for the header close button. Defaults to `'Close'` when `onClose` is provided on a titled overlay; pass `''` or `showCloseButton={false}` to suppress. */
  closeLabel?: string;
  /** Explicitly show or hide the header close button when `onClose` is provided. */
  showCloseButton?: boolean;
  /** Resolve the logical trigger at dismissal when navigation can replace the original control. */
  getReturnFocusTarget?: () => HTMLElement | null;
  title?: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  sidebar?: ReactNode;
  sidebarClassName?: string;
  className?: string;
  panelClassName?: string;
  panelStyle?: CSSProperties;
  contentClassName?: string;
  children?: ReactNode;
  'data-testid'?: string;
};

// Inside another modal, the browser must own modality for the inner overlay
// too. Keep descendant portals inside it, away from the inert parent surface.
function EmbeddedOverlay({ children, onClose, titleId, descriptionId }: {
  children: ReactNode;
  onClose?: () => void;
  titleId?: string;
  descriptionId?: string;
}) {
  const [dialog, setDialog] = React.useState<HTMLDialogElement | null>(null);
  React.useLayoutEffect(() => {
    if (!dialog) return;
    const trigger = currentFocusTarget();
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus({ preventScroll: true });
    };
  }, [dialog]);
  return (
    <dialog
      ref={setDialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-transparent p-0 text-inherit backdrop:bg-transparent"
      onCancel={(event) => { event.preventDefault(); onClose?.(); }}
    >
      {dialog && <NimiOverlayContainer value={dialog}>{children}</NimiOverlayContainer>}
    </dialog>
  );
}

function OverlayShellPresenceLayer({
  titleId,
  descriptionId,
  drawerBackdropPositionClass,
  backdropKindClass,
  className,
  backdropMotion,
  description,
  handleCloseAutoFocus,
  closeOnBackdrop,
  onClose,
  resolvedDataTestId,
  defaultWidthClass,
  panelKindClass,
  drawerClasses,
  sizeClass,
  panelClassName,
  panelMotion,
  mergedPanelStyle,
  panelInner,
}: {
  titleId?: string;
  descriptionId?: string;
  drawerBackdropPositionClass: string;
  backdropKindClass: string;
  className?: string;
  backdropMotion: NimiOverlayMotionProps;
  description?: ReactNode;
  handleCloseAutoFocus: (event: Event) => void;
  closeOnBackdrop: boolean;
  onClose?: () => void;
  resolvedDataTestId?: string;
  defaultWidthClass: string;
  panelKindClass: string;
  drawerClasses: string;
  sizeClass: string;
  panelClassName?: string;
  panelMotion: NimiOverlayMotionProps;
  mergedPanelStyle?: CSSProperties;
  panelInner: ReactNode;
}) {
  const container = useOverlayContainer();
  const isPresent = useIsPresent();
  const exitingPointerStyle: CSSProperties | undefined = isPresent ? undefined : { pointerEvents: 'none' };

  const handleOpenAutoFocus = (event: Event) => {
    const candidate = event.currentTarget ?? event.target;
    if (!(candidate instanceof HTMLElement)) return;
    const active = currentFocusTarget();
    if (active instanceof HTMLElement && active !== candidate && candidate.contains(active)) {
      event.preventDefault();
      return;
    }
    for (const section of candidate.querySelectorAll<HTMLElement>('.nimi-overlay-content, .nimi-overlay-footer')) {
      for (const control of section.querySelectorAll<HTMLElement>(FOCUSABLE_ELEMENTS_SELECTOR)) {
        if (control.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
        control.focus({ preventScroll: true });
        if (currentFocusTarget() === control) {
          event.preventDefault();
          return;
        }
      }
    }
  };

  const backdrop = (
    <motion.div
      onClick={container && closeOnBackdrop && isPresent ? onClose : undefined}
      className={cn(
        'nimi-overlay-backdrop fixed z-[var(--nimi-z-dialog)] bg-[var(--nimi-overlay-backdrop)]',
        !isPresent && 'pointer-events-none',
        drawerBackdropPositionClass,
        backdropKindClass,
        className,
      )}
      {...backdropMotion}
      style={{ ...backdropMotion.style, pointerEvents: isPresent ? 'auto' : 'none' }}
    />
  );
  const panel = (
    <motion.div
      data-testid={resolvedDataTestId}
      className={cn(
        'nimi-overlay-panel fixed top-1/2 left-1/2 z-[var(--nimi-z-dialog)] -translate-x-1/2 -translate-y-1/2 flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-[var(--nimi-radius-lg)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-overlay)] shadow-[var(--nimi-elevation-modal)]',
        !isPresent && 'pointer-events-none',
        defaultWidthClass,
        panelKindClass,
        drawerClasses,
        sizeClass,
        panelClassName,
      )}
      {...panelMotion}
      style={{
        ...panelMotion.style,
        ...mergedPanelStyle,
        ...(isPresent ? undefined : { pointerEvents: 'none' }),
      }}
    >
      <OverlayContentLayerProvider value="dialog">
        {panelInner}
      </OverlayContentLayerProvider>
    </motion.div>
  );
  if (container) {
    return createPortal(
      <EmbeddedOverlay titleId={titleId} descriptionId={descriptionId} onClose={isPresent ? onClose : undefined}>
        {backdrop}
        {panel}
      </EmbeddedOverlay>,
      container,
    );
  }

  return (
    <DialogPrimitive.Portal forceMount>
      <DialogPrimitive.Overlay asChild forceMount style={exitingPointerStyle}>
        {backdrop}
      </DialogPrimitive.Overlay>
      <DialogPrimitive.Content asChild forceMount
        aria-modal={isPresent ? 'true' : undefined}
        aria-hidden={!isPresent}
        {...(description ? {} : { 'aria-describedby': undefined })}
        onOpenAutoFocus={handleOpenAutoFocus}
        onCloseAutoFocus={handleCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (!isPresent) return;
          event.preventDefault();
          onClose?.();
        }}
        onPointerDownOutside={closeOnBackdrop ? undefined : (e) => e.preventDefault()}
        onInteractOutside={closeOnBackdrop ? undefined : (e) => e.preventDefault()}
        style={exitingPointerStyle}
      >
        {panel}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-design-013a
// @nimi-authority: rule.nimi.platform.ui-design-system.p-design-013b
export function OverlayShell({
  open,
  kind = 'dialog',
  side = 'right',
  size,
  onClose,
  closeOnBackdrop = true,
  closeLabel,
  showCloseButton,
  getReturnFocusTarget,
  title,
  description,
  footer,
  sidebar,
  sidebarClassName,
  className,
  panelClassName,
  panelStyle,
  contentClassName,
  children,
  'data-testid': resolvedDataTestId,
}: OverlayShellProps) {
  // Capture before descendants commit: a child's autoFocus runs before
  // Radix's onOpenAutoFocus and would otherwise replace the external trigger.
  const [focusReturn, setFocusReturn] = React.useState(() => ({
    open, target: open ? currentFocusTarget() : null,
  }));
  if (focusReturn.open !== open) {
    setFocusReturn({ open, target: open ? currentFocusTarget() : focusReturn.target });
  }
  const [presenceMounted, setPresenceMounted] = React.useState(open);
  const openRef = React.useRef(open);
  openRef.current = open;
  const closePendingRef = React.useRef(false);
  const reducedMotion = useNimiReducedMotion();
  const panelMotion = nimiOverlayPanelMotion({
    kind: kind === 'drawer' ? 'drawer' : kind === 'popover' ? 'popover' : 'dialog',
    side: kind === 'drawer' ? side : 'bottom',
    reducedMotion,
  });
  const backdropMotion = nimiOverlayBackdropMotion({ reducedMotion });

  React.useEffect(() => {
    if (open) {
      closePendingRef.current = false;
      setPresenceMounted(true);
      return;
    }
    if (!presenceMounted) return;
    // A background Electron renderer may defer Motion's exit callback after
    // the panel has visually finished. Keep the spring, then release its DOM.
    const delayMs = reducedMotion ? 250 : NIMI_SPRING_DEFAULT.responseSeconds * 1000 + 200;
    const timer = window.setTimeout(() => setPresenceMounted(false), delayMs);
    return () => window.clearTimeout(timer);
  }, [open, presenceMounted, reducedMotion]);

  const finishExit = () => {
    if (!openRef.current) setPresenceMounted(false);
  };

  const requestClose = () => {
    if (!onClose || closePendingRef.current) return;
    closePendingRef.current = true;
    queueMicrotask(() => {
      closePendingRef.current = false;
    });
    onClose();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) requestClose();
  };

  const handleCloseAutoFocus = (event: Event) => {
    // A successful action may have moved focus to its destination while the
    // old overlay exits. Neither our restoration nor Radix's fallback may
    // take that focus back, even when the old trigger is still mounted.
    event.preventDefault();
    const activeElement = currentFocusTarget();
    const closingScope = event.target instanceof HTMLElement ? event.target : null;
    if (activeElement && activeElement !== document.body && activeElement !== document.documentElement
      && !closingScope?.contains(activeElement)) return;
    const target = getReturnFocusTarget?.() ?? focusReturn.target;
    if (target?.isConnected && !target.matches(':disabled')) target.focus({ preventScroll: true });
  };

  const backdropKindClass = kind === 'drawer'
    ? 'nimi-overlay-backdrop--drawer'
    : kind === 'popover'
      ? 'nimi-overlay-backdrop--popover'
      : 'nimi-overlay-backdrop--dialog';
  const panelKindClass = kind === 'drawer'
    ? 'nimi-overlay-panel--drawer'
    : kind === 'popover'
      ? 'nimi-overlay-panel--popover'
      : 'nimi-overlay-panel--dialog';

  const drawerBackdropPositionClass = kind === 'drawer'
    ? 'top-[var(--nimi-titlebar-area-height,env(titlebar-area-height,0px))] right-0 bottom-0 left-0'
    : 'inset-0';

  const drawerClasses = kind === 'drawer'
    ? (side === 'left'
      ? 'top-[var(--nimi-titlebar-area-height,env(titlebar-area-height,0px))] left-0 bottom-0 right-auto h-[calc(100dvh-var(--nimi-titlebar-area-height,env(titlebar-area-height,0px)))] max-h-[calc(100dvh-var(--nimi-titlebar-area-height,env(titlebar-area-height,0px)))] translate-x-0 translate-y-0 max-w-sm rounded-r-[var(--nimi-radius-lg)] rounded-l-none'
      : 'top-[var(--nimi-titlebar-area-height,env(titlebar-area-height,0px))] right-0 bottom-0 left-auto h-[calc(100dvh-var(--nimi-titlebar-area-height,env(titlebar-area-height,0px)))] max-h-[calc(100dvh-var(--nimi-titlebar-area-height,env(titlebar-area-height,0px)))] translate-x-0 translate-y-0 max-w-sm rounded-l-[var(--nimi-radius-lg)] rounded-r-none')
    : '';

  const hasSize = size !== undefined;
  const sizeClass = hasSize ? OVERLAY_SHELL_SIZE_CLASS[size] : '';
  const defaultWidthClass = hasSize ? '' : 'max-w-[min(28rem,calc(100vw-2rem))]';

  const mergedPanelStyle: CSSProperties | undefined = hasSize
    ? { width: OVERLAY_SHELL_SIZE_WIDTH[size], maxWidth: OVERLAY_SHELL_MAX_WIDTH, ...panelStyle }
    : panelStyle;

  const hasSidebar = sidebar !== undefined;

  const hasHeader = Boolean(title || description);
  const resolvedCloseLabel = closeLabel ?? 'Close';
  const hasCloseButton = Boolean(
    onClose
    && showCloseButton !== false
    && resolvedCloseLabel.length > 0
    && (hasHeader || showCloseButton === true || closeLabel !== undefined),
  );
  const embeddedTitleId = React.useId();
  const embeddedDescriptionId = React.useId();
  const embedded = useOverlayContainer();
  const titleHeading = title ? (
    <DialogPrimitive.Title asChild>
      <div {...(embedded ? { id: embeddedTitleId } : {})} className="text-[length:var(--nimi-type-section-title-size)] font-[var(--nimi-type-section-title-weight)] leading-[var(--nimi-type-section-title-line-height)] tracking-[var(--nimi-type-section-title-letter-spacing)] text-[var(--nimi-text-primary)]">{title}</div>
    </DialogPrimitive.Title>
  ) : null;
  const titleDescription = description ? (
    <DialogPrimitive.Description asChild>
      <div {...(embedded ? { id: embeddedDescriptionId } : {})} className="mt-1 text-[length:var(--nimi-type-body-sm-size)] font-normal leading-[var(--nimi-type-body-sm-line-height)] text-[var(--nimi-text-secondary)]">{description}</div>
    </DialogPrimitive.Description>
  ) : null;
  const titleNode = title || description || hasCloseButton ? (
    hasCloseButton ? (
      <div className="nimi-overlay-title flex shrink-0 items-start justify-between gap-3 px-6 pt-6 pb-2">
        <div className="min-w-0 flex-1">
          {titleHeading}
          {titleDescription}
        </div>
        <IconButton
          tone="ghost"
          size="sm"
          aria-label={resolvedCloseLabel}
          data-testid="nimi-overlay-close"
          className="-mt-1 -mr-1 shrink-0"
          onClick={requestClose}
          icon={<X size={16} aria-hidden="true" />}
        />
      </div>
    ) : (
      <div className="nimi-overlay-title shrink-0 px-6 pt-6 pb-2">
        {titleHeading}
        {titleDescription}
      </div>
    )
  ) : null;
  const contentNode = (
    <div className={cn('nimi-overlay-content min-h-0 flex-1 overflow-y-auto px-6 py-2', contentClassName)}>{children}</div>
  );
  const footerNode = footer ? <div className="nimi-overlay-footer shrink-0 px-6 pt-2 pb-6">{footer}</div> : null;

  const panelInner = hasSidebar ? (
    <div className="flex min-h-0 flex-1 flex-row">
      <aside
        className={cn(
          'nimi-overlay-sidebar flex-none w-[200px] border-r border-[var(--nimi-border-subtle)] p-5',
          sidebarClassName,
        )}
      >
        {sidebar}
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {titleNode}
        {contentNode}
        {footerNode}
      </div>
    </div>
  ) : (
    <>
      {titleNode}
      {contentNode}
      {footerNode}
    </>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {presenceMounted || open ? <AnimatePresence onExitComplete={finishExit}>
        {open ? (
          <OverlayShellPresenceLayer
            titleId={title ? embeddedTitleId : undefined}
            descriptionId={description ? embeddedDescriptionId : undefined}
            drawerBackdropPositionClass={drawerBackdropPositionClass}
            backdropKindClass={backdropKindClass}
            className={className}
            backdropMotion={backdropMotion}
            description={description}
            handleCloseAutoFocus={handleCloseAutoFocus}
            closeOnBackdrop={closeOnBackdrop}
            onClose={onClose ? requestClose : undefined}
            resolvedDataTestId={resolvedDataTestId}
            defaultWidthClass={defaultWidthClass}
            panelKindClass={panelKindClass}
            drawerClasses={drawerClasses}
            sizeClass={sizeClass}
            panelClassName={panelClassName}
            panelMotion={panelMotion}
            mergedPanelStyle={mergedPanelStyle}
            panelInner={panelInner}
          />
        ) : null}
      </AnimatePresence> : null}
    </Dialog>
  );
}
