/**
 * Focusable element discovery + focus management primitives (wave-b
 * fork F1 lift-the-bar).
 *
 * Provides a single canonical selector + helper for focus-trap and
 * keyboard navigation code paths so features no longer hand-roll
 * the focusable-selector regex per component.
 */

/**
 * CSS selector for elements that are programmatically focusable in
 * common interactive flows. Adapted from a11y-focus-trap conventions
 * with kit-specific tightening (excludes negative tabindex, hidden,
 * and inert subtrees).
 */
export const FOCUSABLE_ELEMENTS_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'area[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]:not([tabindex="-1"])',
  'audio[controls]:not([tabindex="-1"])',
  'video[controls]:not([tabindex="-1"])',
].join(',');

/**
 * Collect the focusable descendants of an element in DOM order,
 * skipping `aria-hidden="true"` subtrees and elements within `[inert]`
 * containers.
 */
export function collectFocusableElements(root: HTMLElement): HTMLElement[] {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_ELEMENTS_SELECTOR));
  return candidates.filter((el) => {
    if (el.hasAttribute('disabled')) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    // climb to detect inert / aria-hidden ancestors up to the root
    for (let cursor: HTMLElement | null = el; cursor && cursor !== root; cursor = cursor.parentElement) {
      if (cursor.hasAttribute('inert')) return false;
      if (cursor.getAttribute('aria-hidden') === 'true') return false;
    }
    // visibility check: width/height/zero-display is treated as unfocusable
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    return true;
  });
}

/**
 * Standard kit focus-ring class composition. Components should
 * reference this rather than re-author `focus-visible:` rules so
 * the focus-ring shape (color, offset, width) stays consistent
 * across the kit surface.
 *
 * Pairs with the design-token CSS variables `--nimi-focus-ring` /
 * `--nimi-focus-ring-offset` defined in the generated theme bundle.
 */
export const FOCUS_RING_CLASS_NAME =
  'focus-visible:outline-none focus-visible:ring-[length:var(--nimi-focus-ring-width)] focus-visible:ring-[color:var(--nimi-focus-ring-color)] focus-visible:ring-offset-[length:var(--nimi-focus-ring-offset)] focus-visible:ring-offset-[color:transparent]';

/**
 * Concentric focus styling for single form controls (`<input>`, `<textarea>`,
 * `<select>`, combobox inputs): transitions border color to the restrained
 * `--nimi-field-focus` token with a soft zero-offset halo and suppresses
 * detached browser outlines.
 */
export const FIELD_FOCUS_CLASS_NAME =
  'outline-none focus:outline-none focus-visible:outline-none focus:border-[var(--nimi-field-focus)] focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--nimi-focus-ring-color)_12%,transparent)]';

/**
 * Concentric focus-within styling for composite field shells (`TextField`,
 * `SearchField`, `TextareaField`, `SidebarSearch`).
 */
export const FIELD_FOCUS_WITHIN_CLASS_NAME =
  'focus-within:outline-none focus-within:border-[var(--nimi-field-focus)] focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--nimi-focus-ring-color)_12%,transparent)]';

/**
 * Concentric hover, keyboard-focus, and open-state styling for popup field
 * triggers (`SelectField`, combobox/date-time triggers): hover deepens the
 * neutral border to `--nimi-border-strong`, while `:focus-visible` and
 * `data-[state=open]` apply the governed field focus stroke and halo.
 */
export const FIELD_TRIGGER_FOCUS_CLASS_NAME =
  'outline-none focus:outline-none focus-visible:outline-none enabled:hover:border-[var(--nimi-border-strong)] focus-visible:border-[var(--nimi-field-focus)] focus-visible:shadow-[0_0_0_3px_color-mix(in_srgb,var(--nimi-focus-ring-color)_12%,transparent)] data-[state=open]:border-[var(--nimi-field-focus)] data-[state=open]:shadow-[0_0_0_3px_color-mix(in_srgb,var(--nimi-focus-ring-color)_12%,transparent)]';

/** Concentric focus-within styling for invalid/danger field shells. */
export const FIELD_DANGER_FOCUS_WITHIN_CLASS_NAME =
  'focus-within:border-[var(--nimi-status-danger)] focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--nimi-status-danger)_16%,transparent)]';

/**
 * Calm focus-within styling for primary writing surfaces and composer shells
 * (`ConversationComposerShell`, Home omni composer, Harness composer).
 * Because the blinking caret inside a dominant composer already signals focus,
 * the outer container deepens its neutral border and adds a 1px neutral rim
 * over `--nimi-composer-elevation-focus` (defaulting to `--nimi-elevation-base`)
 * instead of wrapping the entire card in an accent ring.
 */
export const COMPOSER_FOCUS_WITHIN_CLASS_NAME =
  'focus-within:outline-none focus-within:border-[color-mix(in_srgb,var(--nimi-text-primary)_20%,var(--nimi-border-strong))] focus-within:shadow-[0_0_0_1px_color-mix(in_srgb,var(--nimi-text-primary)_6%,transparent),var(--nimi-composer-elevation-focus,var(--nimi-elevation-base))]';
