import type { NimiShellThemePalette } from '../core/theme.js';

export const SHELL_BASE_CSS = /* css */ `
:host {
  display: contents;
  font-family: "Inter", "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  color-scheme: var(--_color-scheme, light);
}

*, *::before, *::after {
  box-sizing: border-box;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.hidden {
  display: none !important;
}

.backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--_z-index, 2147483000);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: var(--_surface-app-bg);
  background-image:
    radial-gradient(circle at 18% 12%, var(--_accent-soft-bg), transparent 46%),
    radial-gradient(circle at 84% 86%, var(--_status-info-bg), transparent 44%);
  color: var(--_text-primary);
  overflow-y: auto;
}

.backdrop-modal {
  background: var(--_scrim-modal);
  backdrop-filter: blur(10px);
}

.card {
  width: 100%;
  max-width: 448px;
  background: var(--_surface-card);
  border: 1px solid var(--_border-subtle);
  border-radius: calc(var(--_radius, 12px) + 4px);
  box-shadow: var(--_shadow-modal);
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  color: var(--_text-primary);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.brand-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.app-icon {
  width: 48px;
  height: 48px;
  border-radius: var(--_radius, 12px);
  object-fit: cover;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-panel);
  flex-shrink: 0;
}

.brand-mark {
  width: 44px;
  height: 44px;
  border-radius: var(--_radius, 12px);
  background: var(--_accent-bg);
  color: var(--_accent-text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 1.125rem;
  letter-spacing: -0.02em;
  flex-shrink: 0;
}

.title-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.eyebrow {
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--_text-muted);
}

.title {
  margin: 0;
  font-size: 1.375rem;
  line-height: 1.3;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--_text-primary);
}

.subtitle {
  margin: 0;
  font-size: 0.875rem;
  line-height: 1.55;
  color: var(--_text-secondary);
}

.steps-strip {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--_radius, 12px);
  background: var(--_surface-panel);
  border: 1px solid var(--_border-subtle);
  margin: 0;
  list-style: none;
}

.steps-strip li {
  font-size: 0.8125rem;
  line-height: 1.45;
  color: var(--_text-secondary);
  display: flex;
  align-items: center;
  gap: 8px;
}

.step-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--_accent-bg);
  flex-shrink: 0;
}

.status-banner {
  padding: 12px 14px;
  border-radius: var(--_radius, 12px);
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-panel);
  font-size: 0.875rem;
  line-height: 1.5;
  color: var(--_text-primary);
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.status-banner[data-tone="warning"] {
  background: var(--_status-warning-bg);
  border-color: var(--_status-warning);
  color: var(--_status-warning-text);
}

.status-banner[data-tone="danger"] {
  background: var(--_status-danger-bg);
  border-color: var(--_status-danger);
  color: var(--_status-danger-text);
}

.status-banner[data-tone="info"] {
  background: var(--_status-info-bg);
  border-color: var(--_status-info);
  color: var(--_status-info-text);
}

.actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.btn {
  appearance: none;
  border: 1px solid transparent;
  border-radius: var(--_radius, 12px);
  min-height: 42px;
  padding: 0 16px;
  font-family: inherit;
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.25;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-decoration: none;
  transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
}

.btn:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
}

.btn:disabled {
  opacity: 0.56;
  cursor: not-allowed;
}

.btn-primary {
  width: 100%;
  background: var(--_accent-bg);
  color: var(--_accent-text);
}

.btn-primary:hover:not(:disabled) {
  background: var(--_accent-bg-hover);
}

.btn-secondary {
  background: var(--_secondary-bg);
  border-color: var(--_secondary-border);
  color: var(--_secondary-text);
}

.btn-secondary:hover:not(:disabled) {
  border-color: var(--_border-strong);
}

.btn-ghost {
  background: transparent;
  color: var(--_text-secondary);
  min-height: 34px;
  padding: 0 10px;
}

.btn-ghost:hover:not(:disabled) {
  background: var(--_accent-soft-bg);
  color: var(--_text-primary);
}

.btn-sm {
  min-height: 32px;
  padding: 0 12px;
  font-size: 0.8125rem;
}

.btn-full {
  width: 100%;
}

.links-row {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  font-size: 0.8125rem;
}

.link {
  color: var(--_status-info-text);
  text-decoration: none;
  font-weight: 500;
}

.link:hover {
  text-decoration: underline;
}

.link:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
  border-radius: 4px;
}

.footnote {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.45;
  color: var(--_text-muted);
}

.details-box {
  border-top: 1px solid var(--_border-subtle);
  padding-top: 12px;
  font-size: 0.75rem;
  color: var(--_text-muted);
}

.details-box summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--_text-secondary);
  user-select: none;
}

.details-box summary:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
  border-radius: 4px;
}

.details-body {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.diag-pre {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  background: var(--_surface-panel);
  border: 1px solid var(--_border-subtle);
  font-family: "JetBrains Mono", "SF Mono", ui-monospace, monospace;
  font-size: 0.72rem;
  line-height: 1.45;
  color: var(--_text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}

.recovery-bar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: var(--_z-index, 2147483000);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 10px 16px;
  background: var(--_surface-overlay);
  border-bottom: 1px solid var(--_status-warning);
  box-shadow: var(--_shadow-floating);
  color: var(--_text-primary);
  font-size: 0.8125rem;
  font-weight: 500;
}

.recovery-bar-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--_status-warning);
  flex-shrink: 0;
}

.floating-dock {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: var(--_z-index, 2147483000);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.dock-pill {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-overlay);
  color: var(--_text-primary);
  font-family: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  box-shadow: var(--_shadow-floating);
}

.dock-pill:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
}

.dock-pill-primary {
  background: var(--_accent-bg);
  border-color: var(--_accent-bg);
  color: var(--_accent-text);
}

.dock-pill-primary:hover {
  background: var(--_accent-bg-hover);
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--_status-neutral);
  flex-shrink: 0;
}

.status-dot[data-status="connected"] {
  background: var(--_status-success);
}

.status-dot[data-status="connecting"],
.status-dot[data-status="recovering"] {
  background: var(--_status-warning);
}

.status-dot[data-status="disconnected"],
.status-dot[data-status="unavailable"] {
  background: var(--_status-danger);
}

.popover-panel {
  width: 312px;
  max-width: calc(100vw - 32px);
  padding: 16px;
  border-radius: var(--_radius, 12px);
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-overlay);
  box-shadow: var(--_shadow-floating);
  color: var(--_text-primary);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.popover-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--_border-subtle);
}

.popover-section:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.popover-heading {
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--_text-muted);
}

.popover-title {
  font-size: 0.9375rem;
  font-weight: 600;
  color: var(--_text-primary);
}

.popover-status-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8125rem;
  color: var(--_text-secondary);
}

.drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: calc(var(--_z-index, 2147483000) + 1);
  background: var(--_scrim-modal);
  display: flex;
  justify-content: flex-end;
}

.drawer {
  width: 100%;
  max-width: 440px;
  height: 100%;
  background: var(--_surface-card);
  border-left: 1px solid var(--_border-subtle);
  box-shadow: var(--_shadow-modal);
  display: flex;
  flex-direction: column;
  color: var(--_text-primary);
}

.drawer-header {
  padding: 20px 22px 16px;
  border-bottom: 1px solid var(--_border-subtle);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 18px 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.slot-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.slot-tab {
  appearance: none;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-panel);
  color: var(--_text-secondary);
  border-radius: 999px;
  padding: 6px 12px;
  font-family: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
}

.slot-tab[data-active="true"] {
  background: var(--_accent-bg);
  border-color: var(--_accent-bg);
  color: var(--_accent-text);
}

.search-input,
.select-input {
  width: 100%;
  min-height: 38px;
  padding: 0 12px;
  border-radius: var(--_radius, 12px);
  border: 1px solid var(--_field-border);
  background: var(--_field-bg);
  color: var(--_field-text);
  font-family: inherit;
  font-size: 0.875rem;
}

.search-input::placeholder {
  color: var(--_field-placeholder);
}

.search-input:focus-visible,
.select-input:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 1px;
}

.option-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.option-card {
  width: 100%;
  text-align: left;
  appearance: none;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-panel);
  color: var(--_text-primary);
  border-radius: var(--_radius, 12px);
  padding: 12px 14px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-family: inherit;
}

.option-card:hover:not(:disabled) {
  border-color: var(--_accent-bg);
}

.option-card[data-selected="true"] {
  border-color: var(--_accent-bg);
  background: var(--_accent-soft-bg);
}

.option-card:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
}

.option-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.option-title {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--_text-primary);
}

.option-sub {
  font-size: 0.75rem;
  color: var(--_text-secondary);
}

.badge-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 600;
  background: var(--_status-neutral-bg);
  color: var(--_text-secondary);
}

.badge[data-source="local"] {
  background: var(--_status-success-bg);
  color: var(--_status-success-text);
}

.badge[data-source="local-service"] {
  background: var(--_status-info-bg);
  color: var(--_status-info-text);
}

.badge[data-source="cloud"] {
  background: var(--_accent-soft-bg);
  color: var(--_text-primary);
}

.badge[data-verify="verified"] {
  background: var(--_status-success-bg);
  color: var(--_status-success-text);
}

.badge[data-verify="unverified"] {
  background: var(--_status-warning-bg);
  color: var(--_status-warning-text);
}

.voice-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--_border-subtle);
}

.voice-label {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--_text-primary);
}
`;

export const PILL_BASE_CSS = /* css */ `
:host {
  display: inline-block;
  position: relative;
  font-family: "Inter", "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  color-scheme: var(--_color-scheme, light);
}

*, *::before, *::after {
  box-sizing: border-box;
}

.hidden {
  display: none !important;
}

.pill-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-panel);
  color: var(--_text-primary);
  font-family: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.pill-trigger:hover {
  border-color: var(--_border-strong);
}

.pill-trigger:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
}

.pill-trigger[data-variant="compact"] {
  min-height: 30px;
  padding: 0 10px;
  font-size: 0.75rem;
}

.pill-trigger[data-variant="icon"] {
  min-height: 32px;
  width: 32px;
  padding: 0;
  justify-content: center;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--_status-neutral);
  flex-shrink: 0;
}

.status-dot[data-status="connected"] {
  background: var(--_status-success);
}

.status-dot[data-status="connecting"],
.status-dot[data-status="recovering"] {
  background: var(--_status-warning);
}

.status-dot[data-status="disconnected"],
.status-dot[data-status="unavailable"] {
  background: var(--_status-danger);
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 600;
  background: var(--_status-neutral-bg);
  color: var(--_text-secondary);
}

.badge[data-source="local"] {
  background: var(--_status-success-bg);
  color: var(--_status-success-text);
}

.badge[data-source="local-service"] {
  background: var(--_status-info-bg);
  color: var(--_status-info-text);
}

.badge[data-source="cloud"] {
  background: var(--_accent-soft-bg);
  color: var(--_text-primary);
}

.verify-tag {
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  padding: 1px 6px;
  border-radius: 999px;
}

.verify-tag[data-verify="verified"] {
  background: var(--_status-success-bg);
  color: var(--_status-success-text);
}

.verify-tag[data-verify="unverified"] {
  background: var(--_status-warning-bg);
  color: var(--_status-warning-text);
}

.popover {
  position: absolute;
  top: calc(100% + 8px);
  z-index: var(--_z-index, 2147483000);
  width: 300px;
  max-width: calc(100vw - 24px);
  padding: 14px;
  border-radius: var(--_radius, 12px);
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-overlay);
  box-shadow: var(--_shadow-floating);
  color: var(--_text-primary);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.popover[data-align="start"] {
  left: 0;
}

.popover[data-align="end"] {
  right: 0;
}

.popover-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--_border-subtle);
}

.popover-section:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.popover-heading {
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--_text-muted);
}

.popover-title {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--_text-primary);
}

.popover-sub {
  font-size: 0.8125rem;
  color: var(--_text-secondary);
  display: flex;
  align-items: center;
  gap: 8px;
}

.btn {
  appearance: none;
  border: 1px solid transparent;
  border-radius: var(--_radius, 12px);
  min-height: 34px;
  padding: 0 12px;
  font-family: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
}

.btn:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
}

.btn-primary {
  background: var(--_accent-bg);
  color: var(--_accent-text);
}

.btn-primary:hover {
  background: var(--_accent-bg-hover);
}

.btn-secondary {
  background: var(--_secondary-bg);
  border-color: var(--_secondary-border);
  color: var(--_secondary-text);
}

.link {
  color: var(--_status-info-text);
  font-size: 0.8125rem;
  text-decoration: none;
  font-weight: 500;
}

.link:hover {
  text-decoration: underline;
}

.details-box {
  font-size: 0.75rem;
  color: var(--_text-muted);
}

.details-box summary {
  cursor: pointer;
  font-weight: 600;
}

.diag-pre {
  margin: 6px 0 0;
  padding: 8px;
  border-radius: 8px;
  background: var(--_surface-panel);
  font-family: "JetBrains Mono", "SF Mono", ui-monospace, monospace;
  font-size: 0.72rem;
  white-space: pre-wrap;
  word-break: break-word;
}
`;

export function buildThemeVarsCss(palette: NimiShellThemePalette): string {
  return `:host {
  --_color-scheme: ${palette.tone};
  --_accent-bg: ${palette.accentBg};
  --_accent-bg-hover: ${palette.accentBgHover};
  --_accent-text: ${palette.accentText};
  --_accent-soft-bg: ${palette.accentSoftBg};
  --_radius: ${palette.radius};
  --_z-index: ${palette.zIndex};
  --_surface-app-bg: ${palette.surfaceAppBg};
  --_surface-panel: ${palette.surfacePanel};
  --_surface-card: ${palette.surfaceCard};
  --_surface-overlay: ${palette.surfaceOverlay};
  --_surface-elevated: ${palette.surfaceElevated};
  --_text-primary: ${palette.textPrimary};
  --_text-secondary: ${palette.textSecondary};
  --_text-muted: ${palette.textMuted};
  --_border-subtle: ${palette.borderSubtle};
  --_border-strong: ${palette.borderStrong};
  --_secondary-bg: ${palette.secondaryBg};
  --_secondary-border: ${palette.secondaryBorder};
  --_secondary-text: ${palette.secondaryText};
  --_scrim-modal: ${palette.scrimModal};
  --_shadow-floating: ${palette.shadowFloating};
  --_shadow-modal: ${palette.shadowModal};
  --_status-success: ${palette.statusSuccess};
  --_status-success-text: ${palette.statusSuccessText};
  --_status-success-bg: ${palette.statusSuccessBg};
  --_status-warning: ${palette.statusWarning};
  --_status-warning-text: ${palette.statusWarningText};
  --_status-warning-bg: ${palette.statusWarningBg};
  --_status-danger: ${palette.statusDanger};
  --_status-danger-text: ${palette.statusDangerText};
  --_status-danger-bg: ${palette.statusDangerBg};
  --_status-info: ${palette.statusInfo};
  --_status-info-text: ${palette.statusInfoText};
  --_status-info-bg: ${palette.statusInfoBg};
  --_status-neutral: ${palette.statusNeutral};
  --_status-neutral-bg: ${palette.statusNeutralBg};
  --_field-bg: ${palette.fieldBg};
  --_field-border: ${palette.fieldBorder};
  --_field-text: ${palette.fieldText};
  --_field-placeholder: ${palette.fieldPlaceholder};
}`;
}

export interface AdoptedSheetPair {
  readonly baseSheet: CSSStyleSheet;
  readonly themeSheet: CSSStyleSheet;
  updateTheme(palette: NimiShellThemePalette): void;
}

const sharedBaseSheets = new Map<string, CSSStyleSheet>();

function createConstructableSheet(cssText: string): CSSStyleSheet {
  const sheet = new CSSStyleSheet();
  if (typeof sheet.replaceSync === 'function') {
    sheet.replaceSync(cssText);
  }
  return sheet;
}

function getSharedBaseSheet(key: 'shell' | 'pill', cssText: string): CSSStyleSheet {
  const existing = sharedBaseSheets.get(key);
  if (existing) return existing;
  const created = createConstructableSheet(cssText);
  sharedBaseSheets.set(key, created);
  return created;
}

/**
 * Adopts constructable stylesheets into a ShadowRoot without EVER creating
 * `<style>` tags or inline `style=""` attributes.
 */
export function attachConstructableSheets(
  shadowRoot: ShadowRoot,
  kind: 'shell' | 'pill',
  initialPalette: NimiShellThemePalette,
): AdoptedSheetPair {
  const baseSheet = getSharedBaseSheet(kind, kind === 'shell' ? SHELL_BASE_CSS : PILL_BASE_CSS);
  const themeSheet = createConstructableSheet(buildThemeVarsCss(initialPalette));
  if ('adoptedStyleSheets' in shadowRoot) {
    shadowRoot.adoptedStyleSheets = [baseSheet, themeSheet];
  } else {
    Object.defineProperty(shadowRoot, 'adoptedStyleSheets', {
      configurable: true,
      writable: true,
      value: [baseSheet, themeSheet],
    });
  }
  return {
    baseSheet,
    themeSheet,
    updateTheme(palette: NimiShellThemePalette) {
      if (typeof themeSheet.replaceSync === 'function') {
        themeSheet.replaceSync(buildThemeVarsCss(palette));
      }
      if ('adoptedStyleSheets' in shadowRoot) {
        shadowRoot.adoptedStyleSheets = [baseSheet, themeSheet];
      }
    },
  };
}
