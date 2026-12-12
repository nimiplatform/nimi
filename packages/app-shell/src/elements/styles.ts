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
  background: var(--_surface-panel);
  border: 1px solid var(--_border);
  color: var(--_text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.brand-mark-svg {
  width: 24px;
  height: 24px;
  display: block;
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

@keyframes nimi-dock-pulse {
  0%, 100% {
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.1), 0 0 0 0 transparent;
  }
  50% {
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.1), 0 0 0 3px var(--_status-warning-bg);
  }
}

.floating-dock {
  position: fixed;
  top: var(--_dock-top, auto);
  left: var(--_dock-left, auto);
  right: var(--_dock-right, 0px);
  bottom: var(--_dock-bottom, auto);
  z-index: var(--_z-index, 2147483000);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}

.floating-dock[data-side="left"] {
  align-items: flex-start;
}

.floating-dock[data-side="right"] {
  align-items: flex-end;
}

.floating-dock[data-snapping="true"] {
  transition: left 240ms cubic-bezier(0.22, 1, 0.36, 1),
    top 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.floating-dock[data-dragging="true"] {
  transition: none;
  user-select: none;
}

.dock-icon-btn {
  pointer-events: auto;
  position: relative;
  appearance: none;
  width: 8px;
  height: 46px;
  padding: 0;
  border-radius: 8px 0 0 8px;
  border: 1px solid var(--_border-strong);
  background: color-mix(in srgb, var(--_surface-panel) 84%, var(--_border-strong));
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  color: var(--_text-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  touch-action: none;
  box-shadow: 0 1px 6px rgba(15, 23, 42, 0.08);
  overflow: visible;
  transition: width 210ms cubic-bezier(0.22, 1, 0.36, 1),
    border-radius 210ms cubic-bezier(0.22, 1, 0.36, 1),
    border-color 180ms ease,
    background-color 180ms ease,
    box-shadow 180ms ease,
    opacity 180ms ease,
    transform 180ms ease;
}

/* Invisible inward hover/touch cushion so the subtle edge swell wakes effortlessly */
.dock-icon-btn::before {
  content: '';
  position: absolute;
  inset: -8px -2px -8px -16px;
  border-radius: 999px;
}

.floating-dock[data-side="left"] .dock-icon-btn::before {
  inset: -8px -16px -8px -2px;
}

/* Subtle vertical ridge spine shown only while tucked at the edge */
.dock-icon-btn::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 2.5px;
  height: 18px;
  border-radius: 999px;
  transform: translate(-50%, -50%);
  background: color-mix(in srgb, var(--_text-muted) 45%, transparent);
  opacity: 0.72;
  pointer-events: none;
  transition: opacity 140ms ease, background-color 160ms ease;
}

.dock-icon-btn[data-status="connected"]::after {
  background: color-mix(in srgb, var(--_status-success) 52%, var(--_text-muted));
}

.dock-icon-btn[data-status="connected"][data-has-attention="true"]::after {
  background: color-mix(in srgb, var(--_status-warning) 78%, var(--_text-muted));
  opacity: 0.9;
}

.dock-icon-btn[data-status="connecting"]::after,
.dock-icon-btn[data-status="recovering"]::after {
  background: var(--_status-warning);
  opacity: 0.9;
}

.dock-icon-btn[data-status="disconnected"]::after,
.dock-icon-btn[data-status="unavailable"]::after {
  background: var(--_status-danger);
  opacity: 0.92;
}

.floating-dock[data-side="right"]:not([data-dragging="true"]) .dock-icon-btn {
  border-radius: 8px 0 0 8px;
  border-right-width: 0;
  border-left-width: 1px;
}

.floating-dock[data-side="left"]:not([data-dragging="true"]) .dock-icon-btn {
  border-radius: 0 8px 8px 0;
  border-left-width: 0;
  border-right-width: 1px;
}

.floating-dock:not([data-dragging="true"]) .dock-icon-btn:hover,
.floating-dock:not([data-dragging="true"]) .dock-icon-btn:focus-visible,
.floating-dock:not([data-dragging="true"]) .dock-icon-btn[aria-expanded="true"],
.floating-dock[data-snapping="true"] .dock-icon-btn {
  width: 44px;
  background: var(--_surface-overlay);
  opacity: 1;
  cursor: grab;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.14);
}

.floating-dock[data-side="right"]:not([data-dragging="true"]) .dock-icon-btn:hover,
.floating-dock[data-side="right"]:not([data-dragging="true"]) .dock-icon-btn:focus-visible,
.floating-dock[data-side="right"]:not([data-dragging="true"]) .dock-icon-btn[aria-expanded="true"],
.floating-dock[data-side="right"][data-snapping="true"] .dock-icon-btn {
  padding-left: 4px;
  border-radius: 999px 0 0 999px;
}

.floating-dock[data-side="left"]:not([data-dragging="true"]) .dock-icon-btn:hover,
.floating-dock[data-side="left"]:not([data-dragging="true"]) .dock-icon-btn:focus-visible,
.floating-dock[data-side="left"]:not([data-dragging="true"]) .dock-icon-btn[aria-expanded="true"],
.floating-dock[data-side="left"][data-snapping="true"] .dock-icon-btn {
  padding-right: 4px;
  border-radius: 0 999px 999px 0;
}

.dock-icon-btn:hover::after,
.dock-icon-btn:focus-visible::after,
.dock-icon-btn[aria-expanded="true"]::after,
.floating-dock[data-dragging="true"] .dock-icon-btn::after,
.floating-dock[data-snapping="true"] .dock-icon-btn::after {
  opacity: 0;
}

.dock-icon-btn:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: -2px;
  opacity: 1;
}

.dock-icon-btn[data-status="connected"] {
  border-color: color-mix(in srgb, var(--_border-strong) 88%, var(--_status-success));
}

.dock-icon-btn[data-status="connected"]:hover,
.dock-icon-btn[data-status="connected"]:focus-visible,
.dock-icon-btn[data-status="connected"][aria-expanded="true"],
.floating-dock[data-dragging="true"] .dock-icon-btn[data-status="connected"] {
  border-color: color-mix(in srgb, var(--_status-success) 42%, var(--_border-subtle));
}

.dock-icon-btn[data-status="connecting"],
.dock-icon-btn[data-status="recovering"] {
  border-color: color-mix(in srgb, var(--_status-warning) 56%, var(--_border-subtle));
  animation: nimi-dock-pulse 1.8s ease-in-out infinite;
}

.dock-icon-btn[data-status="disconnected"],
.dock-icon-btn[data-status="unavailable"] {
  border-color: color-mix(in srgb, var(--_status-danger) 64%, var(--_border-subtle));
}

.floating-dock[data-dragging="true"] .dock-icon-btn {
  width: 42px;
  height: 42px;
  padding: 0;
  border-radius: 999px;
  border-left-width: 1px;
  border-right-width: 1px;
  background: var(--_surface-overlay);
  cursor: grabbing;
  transform: scale(1.04);
  opacity: 1;
  box-shadow: var(--_shadow-modal);
}

.dock-nimi-svg {
  width: 22px;
  height: 22px;
  display: block;
  flex-shrink: 0;
  pointer-events: none;
  opacity: 0;
  transform: translateX(10px) scale(0.65);
  transition: opacity 110ms ease, transform 190ms cubic-bezier(0.22, 1, 0.36, 1);
}

.floating-dock[data-side="left"] .dock-nimi-svg {
  transform: translateX(-10px) scale(0.65);
}

.dock-icon-btn:hover .dock-nimi-svg,
.dock-icon-btn:focus-visible .dock-nimi-svg,
.dock-icon-btn[aria-expanded="true"] .dock-nimi-svg,
.floating-dock[data-dragging="true"] .dock-nimi-svg,
.floating-dock[data-snapping="true"] .dock-nimi-svg {
  opacity: 1;
  transform: translateX(0) scale(1);
}

.dock-corner-badge {
  position: absolute;
  top: -4px;
  left: -3px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  font-size: 0.625rem;
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1.5px solid var(--_surface-card);
  pointer-events: none;
  opacity: 0;
  transform: scale(0.72);
  transition: opacity 150ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.dock-icon-btn:hover .dock-corner-badge,
.dock-icon-btn:focus-visible .dock-corner-badge,
.dock-icon-btn[aria-expanded="true"] .dock-corner-badge,
.floating-dock[data-dragging="true"] .dock-corner-badge,
.floating-dock[data-snapping="true"] .dock-corner-badge {
  opacity: 1;
  transform: scale(1);
}

.floating-dock[data-side="left"] .dock-corner-badge {
  left: auto;
  right: -3px;
}

.dock-corner-badge[data-tone="warning"] {
  background: var(--_status-warning);
  color: #ffffff;
}

.dock-corner-badge[data-tone="danger"] {
  background: var(--_status-danger);
  color: #ffffff;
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

.floating-dock:has([aria-expanded="true"]) { visibility: hidden; }
.center {
  --center-width: 480px;
  --center-slide: calc(100% + 32px);
  --settle: 400ms linear(0, .153 7%, .397 15%, .727 30%, .905 47%, .975 67%, 1);
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100dvh;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--_text-primary);
  border: 0;
  font: inherit;
  text-align: start;
  overflow: hidden;
  overscroll-behavior: contain;
}
.center::backdrop {
  background: var(--_scrim-modal);
  transition: opacity 160ms ease;
}
.center[open] { display: flex; justify-content: flex-end; }
.center[data-side="left"] { --center-slide: calc(-100% - 32px); justify-content: flex-start; }
.center[data-wide="true"] { --center-width: 720px; }
.center-panel {
  width: var(--center-width);
  max-width: calc(100vw - 32px);
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  background: var(--_surface-panel);
  color: var(--_text-primary);
  box-shadow: var(--_shadow-modal);
  border-radius: 16px 0 0 16px;
  transition: width var(--settle), translate var(--settle);
  outline: none;
  -webkit-app-region: no-drag;
}
.center[data-side="left"] .center-panel { border-radius: 0 16px 16px 0; }
@starting-style {
  .center[open]:not([data-locked="true"]) .center-panel { translate: var(--center-slide) 0; }
  .center[open]::backdrop { opacity: 0; }
}
.center-icon {
  width: 18px;
  height: 18px;
  flex: none;
  display: block;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.65;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.center button { font-family: inherit; }
.center-grip, .center-close, .center-section, .center-account, .account-action,
.seed-action, .slot-tab, .cloud-actions-row button {
  appearance: none;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  padding: 0;
}
.center :is(button,a,summary):focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
}
.center-grip, .center-close, .cloud-actions-row button {
  display: inline-grid;
  place-items: center;
}
.center-grip[hidden], .center-header[hidden] { display: none; }
.center-grip {
  position: absolute;
  right: calc(100% - 1px);
  top: clamp(48px, var(--_dock-top), calc(100dvh - 92px));
  width: 28px;
  height: 52px;
  background: var(--_surface-panel);
  color: var(--_text-secondary);
  border-radius: 14px 0 0 14px;
  box-shadow: -5px 1px 10px -4px rgb(0 0 0 / .16);
}
.center-grip svg { width: 14px; height: 14px; stroke-width: 2.2; }
.center[data-side="left"] .center-grip {
  right: auto;
  left: calc(100% - 1px);
  border-radius: 0 14px 14px 0;
  box-shadow: 5px 1px 10px -4px rgb(0 0 0 / .16);
}
.center[data-side="left"] .center-grip svg { transform: rotate(180deg); }
.center-grip:hover { color: var(--_accent-bg); }
.center-header {
  flex: none;
  padding: max(11px, env(safe-area-inset-top), env(titlebar-area-height, 0px)) 16px 10px;
  border-bottom: 1px solid var(--_border-subtle);
  border-radius: inherit;
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  background: var(--_surface-card);
}
.center-row, .center-connection, .center-account, .center-summary, .center-nav,
.account-action, .partner-row, .model-line, .summary-label, .model-search {
  display: flex;
  align-items: center;
  gap: 10px;
}
.center-row { justify-content: space-between; min-height: 36px; }
.center-summary, .center-account {
  min-width: 0;
  padding: 2px 6px;
  margin-left: -5px;
  border-radius: 9px;
  text-align: left;
}
.center-logo { flex: none; width: 30px; height: 30px; }
.center-user {
  min-width: 0;
  display: grid;
  font-size: 14px;
  line-height: 1.3;
  gap: 1px;
}
.center-user strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.center-connection { gap: 6px; font-size: 12px; color: var(--_text-secondary); overflow-wrap: anywhere; }
.center-account .icon-chevron { width: 14px; height: 14px; color: var(--_text-muted); }
.account-expand { transform: rotate(90deg); }
.account-back { transform: rotate(-90deg); }
.center-close {
  border-radius: 50%;
  width: 32px;
  height: 32px;
  flex: none;
  color: var(--_text-secondary);
}
.center-account:hover, .center-close:hover { background: var(--_surface-app-bg); }
.center-nav {
  margin-top: 9px;
  padding: 3px;
  gap: 3px;
  border-radius: 11px;
  background: var(--_surface-app-bg);
  box-shadow: inset 0 0 0 1px var(--_border-subtle);
}
.center-section {
  flex: 1 1 0;
  border-radius: 8px;
  min-height: 31px;
  font-size: 13px;
  font-weight: 600;
  color: var(--_text-secondary);
  padding: 4px 6px;
}
.center-section:hover { color: var(--_text-primary); }
.center-section[aria-pressed="true"] {
  background: var(--_surface-elevated);
  color: var(--_text-primary);
  box-shadow: 0 1px 3px rgb(12 30 58 / .14), 0 0 0 1px var(--_border-subtle);
}
.center-content {
  min-height: 0;
  padding: 14px 16px max(20px, env(safe-area-inset-bottom));
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
  border-radius: inherit;
  border-top-left-radius: 0;
  border-top-right-radius: 0;
}
.center-content, .slot-tabs {
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--_text-secondary) 24%, var(--_surface-panel)) transparent;
}
.center-content .card { max-width: none; padding: 18px; box-shadow: none; }
.center-models, .center-agents, .account-settings { display: flex; flex-direction: column; gap: 12px; }
.account-actions, .partner-row, .model-summary, .option-list {
  background: var(--_surface-card);
  border: 1px solid var(--_border-subtle);
  border-radius: var(--_radius);
}
.account-action {
  width: 100%;
  min-height: 50px;
  padding: 10px 14px;
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  text-align: start;
}
.account-action:not(:first-child) { border-top: 1px solid var(--_border-subtle); }
.account-action:first-child { border-start-start-radius: inherit; border-start-end-radius: inherit; }
.account-action:last-child { border-end-start-radius: inherit; border-end-end-radius: inherit; }
.account-action:hover { background: var(--_accent-soft-bg); }
.account-action svg:first-child { color: var(--_text-secondary); }
.account-action svg:last-child { color: var(--_text-muted); margin-left: auto; width: 15px; }
.account-sign-out, .account-sign-out svg:first-child { color: var(--_status-danger-text); }
.center-subtitle { font-size: 15px; font-weight: 600; margin: 0; }
.partner-row {
  padding: 12px 14px;
  gap: 12px;
  font-size: 14px;
}
.partner-avatar {
  display: grid;
  flex: none;
  place-items: center;
  position: relative;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--_accent-soft-bg);
  color: var(--_status-info-text);
  font-weight: 600;
}
.partner-avatar img {
  position: absolute;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: inherit;
}
.partner-name { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
.partner-row .btn { flex: none; gap: 6px; border-radius: 8px; }
.partner-row .icon-external { width: 14px; height: 14px; }
.partner-row[aria-current] { border-color: var(--_accent-bg); }
.partner-note { color: var(--_text-muted); font-size: 13px; margin: 0 2px; line-height: 1.55; }
.center[data-locked="true"] {
  justify-content: center;
  align-items: center;
  background: var(--_surface-app-bg);
  background-image: radial-gradient(ellipse at 12% 0%, var(--_accent-soft-bg), transparent 57%);
}
.center[data-locked="true"] .center-panel {
  width: min(448px, 100%);
  border: none;
  border-radius: calc(var(--_radius) + 4px);
  max-height: calc(100dvh - 36px);
}
.center[data-locked="true"] .center-content { padding: 0; border-radius: inherit; }
.center[data-locked="true"] .card { padding: 26px; }
@media (prefers-reduced-motion: reduce) {
  .center-panel, .floating-dock, .dock-icon-btn, .dock-nimi-svg, .dock-corner-badge {
    transition: none !important;
    animation: none !important;
  }
}

.slot-tabs {
  display: flex;
  gap: 18px;
  overflow-x: auto;
  margin: -6px 0 0;
  border-bottom: 1px solid var(--_border-subtle);
}
.slot-tab {
  flex: none;
  max-width: 100%;
  overflow-wrap: anywhere;
  text-align: start;
  min-height: 35px;
  padding: 4px 1px 8px;
  border-bottom: 2px solid transparent;
  font-size: 13px;
  font-weight: 500;
  color: var(--_text-secondary);
}
.center .slot-tab:focus-visible { outline-offset: -2px; border-radius: 4px; }
.slot-tab:hover { color: var(--_text-primary); }
.slot-tab[data-active="true"] {
  color: var(--_text-primary);
  border-color: var(--_accent-bg);
  font-weight: 600;
}
.model-summary {
  padding: 10px 13px;
  min-width: 0;
}
.model-summary-header { display: grid; gap: 4px; }
.summary-label {
  justify-content: space-between;
  min-height: 20px;
  color: var(--_text-muted);
  font-size: 12px;
  font-weight: 500;
}
.seed-action {
  color: var(--_status-info-text);
  font-size: 12px;
  font-weight: 600;
  padding: 3px 0;
}
.seed-action:hover:not(:disabled) { text-decoration: underline; }
.model-line { gap: 8px; flex-wrap: wrap; }
.model-current {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 15px;
  font-weight: 600;
}
.model-tools {
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0,1fr) auto;
  gap: 0;
  border: 0;
  padding: 0;
  margin: 0;
  font-size: 13px;
  color: var(--_text-secondary);
}
.model-search { position: relative; min-width: 0; }
.model-search svg {
  position: absolute;
  left: 10px;
  width: 16px;
  height: 16px;
  color: var(--_text-muted);
  pointer-events: none;
}
.model-id-input, .cloud-select, .search-input, .select-input {
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid var(--_field-border);
  background: var(--_field-bg);
  color: var(--_field-text);
  font-family: inherit;
  font-size: 13px;
}
.search-input { padding-left: 34px; }
.model-id-input::placeholder, .search-input::placeholder { color: var(--_field-placeholder); }
.model-id-input:focus-visible, .cloud-select:focus-visible, .search-input:focus-visible, .select-input:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 1px;
}
.cloud-actions { display: contents; }
.cloud-actions-row { display: flex; gap: 6px; margin-left: 8px; }
.cloud-actions-row button {
  width: 36px;
  height: 36px;
  background: var(--_surface-card);
  border-radius: 9px;
  border: 1px solid var(--_border-subtle);
}
.cloud-actions-row button:hover, .cloud-actions-row button[aria-expanded="true"] {
  background: var(--_accent-soft-bg);
  color: var(--_status-info-text);
}
.cloud-actions button:disabled, .seed-action:disabled { cursor: default; opacity: .55; }
.cloud-actions form:not([hidden]), .refresh-choices:not([hidden]) {
  grid-column: 1/-1;
  display: grid;
  gap: 10px;
  min-width: 0;
  margin-top: 8px;
  padding: 12px;
  background: var(--_surface-card);
  border: 1px solid var(--_border-subtle);
  border-radius: var(--_radius);
}
.refresh-choices:not([hidden]) { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.refresh-choices span { margin-right: auto; }
.refresh-choices button { min-width: 0; overflow-wrap: anywhere; }
.cloud-name { display: flex; align-items: center; gap: 12px; font-weight: 500; }
.cloud-name select { flex: 1; }
.cloud-actions summary { cursor: pointer; }
.cloud-actions details .cloud-select { margin-top: 6px; }
.cloud-actions .btn { border-radius: 8px; }
.cloud-feedback:not(:empty) { grid-column: 1/-1; margin-top: 8px; }
.cloud-feedback[role="alert"] { color: var(--_status-danger-text); }

.option-list { display: grid; min-width: 0; }
.option-list > .subtitle, .option-list > details { padding: 10px 13px; font-size: 12px; }
.option-card {
  position: relative;
  width: 100%;
  min-width: 0;
  text-align: start;
  appearance: none;
  border: none;
  background: transparent;
  color: var(--_text-primary);
  padding: 11px 13px;
  cursor: pointer;
  display: grid;
  gap: 4px;
}
.option-card + .option-card, .option-list details + .option-card { border-top: 1px solid var(--_border-subtle); }
.option-card:first-child { border-radius: var(--_radius) var(--_radius) 0 0; }
.option-card:last-child { border-end-start-radius: var(--_radius); border-end-end-radius: var(--_radius); }
.option-card:hover:not(:disabled) { background: var(--_surface-app-bg); }
.option-card:disabled { cursor: default; opacity: .7; }
.option-card[data-selected="true"], .option-card[data-selected="true"]:hover { background: var(--_accent-soft-bg); }
.option-card .icon-check { width: 16px; height: 16px; color: var(--_status-info-text); stroke-width: 2.3; }
.center .option-card:focus-visible { outline-offset: -2px; }
.option-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.option-title {
  overflow-wrap: anywhere;
  min-width: 0;
  font-size: 14px;
  line-height: 1.35;
  font-weight: 600;
  color: var(--_text-primary);
}
.option-sub {
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.4;
  color: var(--_text-secondary);
}
.badge-row {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  flex-wrap: wrap;
  flex: none;
  max-width: 54%;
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

.reasoning-control, .voice-section {
  display: grid;
  grid-template-columns: minmax(0,1fr) minmax(0,1.2fr);
  gap: 5px 10px;
  align-items: center;
  padding-top: 8px;
  margin-top: 8px;
  border-top: 1px solid var(--_border-subtle);
}
.model-summary .select-input { height: 32px; }
.reasoning-control .option-sub { grid-column: 1 / -1; }
.reasoning-control [role="status"] { color: var(--_status-warning-text); }
.reasoning-control label, .voice-label { font-size: 13px; font-weight: 500; }

/* Coarse pointers need larger targets, even in wide windows. */
@media (max-width: 639px), (pointer: coarse) {
  .floating-dock:not([data-dragging="true"]) {
    margin-inline: max(16px, env(safe-area-inset-left)) max(16px, env(safe-area-inset-right));
    top: clamp(calc(env(safe-area-inset-top) + 12px), var(--_dock-top), calc(100dvh - env(safe-area-inset-bottom) - 64px));
  }
  .floating-dock[data-side]:not([data-dragging="true"]) .dock-icon-btn {
    border-radius: 50%;
    border-width: 1px;
    width: 46px;
    opacity: 1;
    padding: 0;
    background: var(--_surface-card);
    box-shadow: var(--_shadow-floating);
  }
  .floating-dock[data-side] .dock-nimi-svg, .floating-dock .dock-corner-badge { opacity: 1; transform: none; }
  .dock-icon-btn::after, .dock-icon-btn::before { display: none; }
  .center-grip { width: clamp(32px, 100vw - var(--center-width), 44px); }
  .center-close, .cloud-actions-row button { width: 44px; height: 44px; }
  .center-section, .center-account, .slot-tab, .model-tools input, .model-tools select,
  .model-summary .select-input, .partner-row .btn, .option-card { min-height: 44px; }
}
@media (max-width: 639px) {
  .center-grip { display: none; }
  .slot-tabs { gap: 10px; }
  .slot-tab { flex: 1 0 84px; text-align: center; text-wrap: balance; }
  .center:not([data-locked="true"]) .center-panel {
    width: 100vw;
    max-width: 100vw;
    border-radius: 0;
    padding-inline: env(safe-area-inset-left) env(safe-area-inset-right);
  }
  .center[data-locked="true"] {
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  }
  .center-content { padding-inline: 14px; }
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

export interface DockLayoutVars {
  readonly topPx: number | null;
  readonly leftPx: number | null;
  readonly rightPx: number | null;
  readonly bottomPx: number | null;
}

export function buildDockLayoutCss(layout: DockLayoutVars): string {
  const fmt = (value: number | null) => (value === null ? 'auto' : `${Math.round(value)}px`);
  return `:host {
  --_dock-top: ${fmt(layout.topPx)};
  --_dock-left: ${fmt(layout.leftPx)};
  --_dock-right: ${fmt(layout.rightPx)};
  --_dock-bottom: ${fmt(layout.bottomPx)};
}`;
}

export interface AdoptedSheetPair {
  readonly baseSheet: CSSStyleSheet;
  readonly themeSheet: CSSStyleSheet;
  readonly layoutSheet: CSSStyleSheet;
  updateTheme(palette: NimiShellThemePalette): void;
  updateDockLayout(layout: DockLayoutVars): void;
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
  initialLayout?: DockLayoutVars,
): AdoptedSheetPair {
  const baseSheet = getSharedBaseSheet(kind, kind === 'shell' ? SHELL_BASE_CSS : PILL_BASE_CSS);
  const themeSheet = createConstructableSheet(buildThemeVarsCss(initialPalette));
  const layoutSheet = createConstructableSheet(
    buildDockLayoutCss(initialLayout ?? { topPx: null, leftPx: null, rightPx: 0, bottomPx: 16 }),
  );
  const sheets = kind === 'shell' ? [baseSheet, themeSheet, layoutSheet] : [baseSheet, themeSheet];
  if ('adoptedStyleSheets' in shadowRoot) {
    shadowRoot.adoptedStyleSheets = sheets;
  } else {
    Object.defineProperty(shadowRoot, 'adoptedStyleSheets', {
      configurable: true,
      writable: true,
      value: sheets,
    });
  }
  return {
    baseSheet,
    themeSheet,
    layoutSheet,
    updateTheme(palette: NimiShellThemePalette) {
      if (typeof themeSheet.replaceSync === 'function') {
        themeSheet.replaceSync(buildThemeVarsCss(palette));
      }
      if ('adoptedStyleSheets' in shadowRoot) {
        shadowRoot.adoptedStyleSheets = sheets;
      }
    },
    updateDockLayout(layout: DockLayoutVars) {
      if (typeof layoutSheet.replaceSync === 'function') {
        layoutSheet.replaceSync(buildDockLayoutCss(layout));
      }
    },
  };
}
