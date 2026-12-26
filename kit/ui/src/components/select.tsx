import {
  overlayContentLayerClassName,
  useOverlayContainer,
  useOverlayContentLayer,
} from './overlay-container.js';
import React, { forwardRef, type ReactNode } from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { FIELD_TRIGGER_FOCUS_CLASS_NAME } from '../a11y/focus.js';
import { cn, type FieldTone } from '../design-tokens.js';
import {
  motion,
  nimiOverlayPanelMotion,
  useNimiReducedMotion,
  type NimiPopoverSide,
} from '../motion/index.js';
import {
  OverlayExitCapture,
  OverlayExitGhost,
  captureOverlayExitSnapshot,
  type OverlayExitSnapshot,
} from './overlay-exit-ghost.js';

export type SelectFieldOption = {
  value: string;
  label: ReactNode;
  disabled?: boolean;
};

export type SelectFieldChangeEvent = {
  target: { value: string };
  currentTarget: { value: string };
};

export type SelectFieldProps = {
  tone?: FieldTone;
  /**
   * Options with an empty-string `value` are dropped before render: Radix
   * Select reserves `''` for clearing the selection and showing the
   * placeholder. Use a non-empty sentinel value instead. A `console.warn`
   * fires in non-production builds when such an option is supplied.
   */
  options: SelectFieldOption[];
  value?: string;
  defaultValue?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  open?: boolean;
  className?: string;
  selectClassName?: string;
  contentClassName?: string;
  /** Raises portalled options above a containing dialog without changing their popover semantics. Defaults to `'dialog'` inside Kit dialogs. */
  contentLayer?: 'popover' | 'dialog';
  onValueChange?: (value: string) => void;
  onChange?: (event: SelectFieldChangeEvent) => void;
  onOpenChange?: (open: boolean) => void;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'data-testid'?: string;
};

const CHEVRON_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const CHECK_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

function fieldToneClassName(tone: FieldTone) {
  if (tone === 'search') {
    return 'rounded-[var(--nimi-radius-full)]';
  }
  if (tone === 'quiet') {
    return 'border-transparent bg-transparent shadow-none';
  }
  if (tone === 'danger') {
    return 'nimi-field--danger border-[var(--nimi-status-danger)] enabled:hover:border-[var(--nimi-status-danger)] focus-visible:border-[var(--nimi-status-danger)] focus-visible:shadow-[0_0_0_3px_color-mix(in_srgb,var(--nimi-status-danger)_16%,transparent)] data-[state=open]:border-[var(--nimi-status-danger)] data-[state=open]:shadow-[0_0_0_3px_color-mix(in_srgb,var(--nimi-status-danger)_16%,transparent)]';
  }
  return '';
}

function createChangeEvent(value: string): SelectFieldChangeEvent {
  return {
    target: { value },
    currentTarget: { value },
  };
}

export const SelectField = forwardRef<HTMLButtonElement, SelectFieldProps>(function SelectField(
  {
    tone = 'default',
    options,
    value,
    defaultValue,
    placeholder,
    disabled = false,
    required,
    name,
    open,
    className,
    selectClassName,
    contentClassName,
    contentLayer,
    onValueChange,
    onChange,
    onOpenChange,
    id,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'data-testid': dataTestId,
  },
  ref,
) {
  // Radix reserves the empty string for clearing selection and showing the placeholder.
  const container = useOverlayContainer();
  const resolvedContentLayer = useOverlayContentLayer(contentLayer);
  const safeOptions = options.filter((option) => option.value !== '');

  React.useEffect(() => {
    if (process.env.NODE_ENV !== 'production' && options.length !== safeOptions.length) {
      console.warn(
        'SelectField: options with an empty-string `value` were dropped — Radix Select reserves the empty string for clearing the selection. Use a non-empty sentinel value instead.',
      );
    }
  }, [options, safeOptions.length]);
  const controlledValueLabel = value === undefined
    ? undefined
    : safeOptions.find((option) => option.value === value)?.label;
  const [internalOpen, setInternalOpen] = React.useState(false);
  const requestedOpen = open ?? internalOpen;
  const requestedOpenRef = React.useRef(requestedOpen);
  const [resolvedSide, setResolvedSide] = React.useState<NimiPopoverSide>('bottom');
  const [contentEl, setContentEl] = React.useState<HTMLDivElement | null>(null);
  const contentElRef = React.useRef<HTMLDivElement | null>(null);
  const [exitSnapshot, setExitSnapshot] = React.useState<OverlayExitSnapshot | null>(null);
  const capturedExitRef = React.useRef(false);
  const contentRef = React.useCallback((node: HTMLDivElement | null) => {
    if (node) contentElRef.current = node;
    setContentEl(node);
  }, []);
  const reducedMotion = useNimiReducedMotion();
  React.useEffect(() => {
    if (!contentEl) return;
    const syncSide = () => {
      const attr = contentEl.getAttribute('data-side');
      if (attr === 'top' || attr === 'right' || attr === 'bottom' || attr === 'left') {
        setResolvedSide(attr);
      }
    };
    syncSide();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(syncSide);
    observer.observe(contentEl, { attributes: true, attributeFilter: ['data-side'] });
    return () => observer.disconnect();
  }, [contentEl]);
  const panelMotion = nimiOverlayPanelMotion({ kind: 'popover', side: resolvedSide, reducedMotion });
  const ghostMotion = nimiOverlayPanelMotion({
    kind: 'popover',
    side: exitSnapshot?.side ?? resolvedSide,
    reducedMotion,
  });

  requestedOpenRef.current = requestedOpen;

  const captureExitSnapshot = React.useCallback(() => {
    if (capturedExitRef.current) return;
    const snapshot = captureOverlayExitSnapshot(contentElRef.current, resolvedSide);
    if (!snapshot) return;
    capturedExitRef.current = true;
    setExitSnapshot(snapshot);
  }, [resolvedSide]);

  React.useEffect(() => {
    if (requestedOpen) {
      capturedExitRef.current = false;
      setExitSnapshot(null);
    }
  }, [requestedOpen]);

  const clearExitSnapshot = React.useCallback((id: number) => {
    setExitSnapshot((current) => (current?.id === id ? null : current));
  }, []);

  const handleValueChange = (nextValue: string) => {
    onValueChange?.(nextValue);
    onChange?.(createChangeEvent(nextValue));
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      captureExitSnapshot();
    } else {
      capturedExitRef.current = false;
      setExitSnapshot(null);
    }
    if (open === undefined) {
      setInternalOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  const triggerClass = cn(
    'flex min-h-[var(--nimi-sizing-field-md-height)] w-full items-center justify-between gap-2 rounded-[var(--nimi-radius-field)] border border-[var(--nimi-field-border)] bg-[var(--nimi-field-bg)] px-3 text-left text-[var(--nimi-field-text)] transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--nimi-motion-fast)] ease-[var(--nimi-motion-ease-standard)] active:scale-[var(--nimi-motion-pressed-scale)] disabled:cursor-not-allowed disabled:opacity-[var(--nimi-opacity-disabled)]',
    FIELD_TRIGGER_FOCUS_CLASS_NAME,
    fieldToneClassName(tone),
    className,
    selectClassName,
  );

  // Native single selection keeps keyboard focus and the picker inside the
  // host dialog without Radix's document-wide focus guards and scroll lock.
  if (container && !ref && open === undefined && !onOpenChange
    && safeOptions.every(({ label }) => typeof label === 'string' || typeof label === 'number')) {
    return (
      <select
        id={id}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-invalid={tone === 'danger' ? true : undefined}
        data-testid={dataTestId}
        name={name}
        required={required}
        disabled={disabled}
        value={value}
        defaultValue={value === undefined ? defaultValue ?? (placeholder ? '' : undefined) : undefined}
        className={triggerClass}
        onChange={(event) => handleValueChange(event.currentTarget.value)}
      >
        {(placeholder || value === '') && <option disabled value="">{placeholder}</option>}
        {safeOptions.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>
        ))}
      </select>
    );
  }

  return (
    <>
      <SelectPrimitive.Root
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        required={required}
        name={name}
        open={requestedOpen}
        onOpenChange={handleOpenChange}
        onValueChange={handleValueChange}
      >
        <SelectPrimitive.Trigger
          ref={ref}
          id={id}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-invalid={tone === 'danger' ? true : undefined}
          data-testid={dataTestId}
          className={triggerClass}
        >
          {/* Radix Value ignores className and style, so Kit's own span keeps a
              long value inside the trigger. Type size stays inherited from the
              trigger, where callers set it through selectClassName. */}
          <span className="min-w-0 flex-1 truncate">
            <SelectPrimitive.Value placeholder={placeholder}>
              {controlledValueLabel ?? null}
            </SelectPrimitive.Value>
          </span>
          <SelectPrimitive.Icon asChild>
            <span className="shrink-0 text-[var(--nimi-text-muted)]">{CHEVRON_ICON}</span>
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
        <SelectPrimitive.Portal container={container}>
          {/* Unmount Radix Select synchronously on close so DismissableLayer,
              RemoveScroll, FocusScope, and hideOthers release immediately;
              OverlayExitGhost runs the symmetric spring exit without locking
              pointer or keyboard input (P-DESIGN-027). */}
          <SelectPrimitive.Content
            ref={contentRef}
            position="popper"
            sideOffset={6}
            data-nimi-select-layer={resolvedContentLayer}
            className={overlayContentLayerClassName(resolvedContentLayer)}
          >
            <OverlayExitCapture onBeforeUnmount={() => {
              if (!requestedOpenRef.current) captureExitSnapshot();
            }} />
            <motion.div
              className={cn(
                'nimi-overlay-panel nimi-overlay-panel--popover min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-overlay)] shadow-[var(--nimi-elevation-floating)]',
                contentClassName,
              )}
              initial={panelMotion.initial}
              animate={panelMotion.animate}
              transition={panelMotion.transition}
              style={panelMotion.style}
            >
              <SelectPrimitive.Viewport className="max-h-[min(var(--radix-select-content-available-height),24rem)] overflow-y-auto overscroll-contain p-1">
                {safeOptions.map((option) => (
                  <SelectPrimitive.Item
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                    className={cn(
                      'relative flex min-h-9 cursor-pointer select-none items-center rounded-[var(--nimi-radius-sm)] py-2 pr-8 pl-3 text-[length:var(--nimi-type-body-size)] text-[var(--nimi-text-primary)] outline-none',
                      'data-[highlighted]:bg-[var(--nimi-action-ghost-hover)] data-[highlighted]:text-[var(--nimi-text-primary)]',
                      'data-[state=checked]:bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_10%,transparent)]',
                      'data-[disabled]:pointer-events-none data-[disabled]:opacity-[var(--nimi-opacity-disabled)]',
                    )}
                  >
                    <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                    <SelectPrimitive.ItemIndicator className="absolute right-3 inline-flex items-center justify-center text-[var(--nimi-action-primary-bg)]">
                      {CHECK_ICON}
                    </SelectPrimitive.ItemIndicator>
                  </SelectPrimitive.Item>
                ))}
              </SelectPrimitive.Viewport>
            </motion.div>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
      <OverlayExitGhost
        snapshot={exitSnapshot}
        panelMotion={ghostMotion}
        reducedMotion={reducedMotion}
        onComplete={clearExitSnapshot}
      />
    </>
  );
});
