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

.center-prompt-banner {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--_status-info) 38%, transparent);
  background: var(--_status-info-bg);
  color: var(--_status-info-text);
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.5;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.center-prompt-banner svg {
  width: 16px;
  height: 16px;
  flex: none;
  margin-top: 2px;
}

.center-prompt-banner[data-tone="warning"] {
  background: var(--_status-warning-bg);
  border-color: color-mix(in srgb, var(--_status-warning) 38%, transparent);
  color: var(--_status-warning-text);
}

.center-prompt-banner[data-tone="danger"] {
  background: var(--_status-danger-bg);
  border-color: color-mix(in srgb, var(--_status-danger) 42%, transparent);
  color: var(--_status-danger-text);
}

.gate-eyebrow-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.gate-carrier-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 600;
  background: var(--_accent-soft-bg);
  color: var(--_status-info-text);
  border: 1px solid color-mix(in srgb, var(--_accent-bg) 28%, transparent);
}

.gate-tagline {
  margin: 0;
  font-size: 0.9375rem;
  line-height: 1.45;
  font-weight: 600;
  color: var(--_text-primary);
}

.gate-highlights {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--_radius, 12px);
  background: var(--_surface-panel);
  border: 1px solid var(--_border-subtle);
}

.gate-highlights-heading {
  margin: 0;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--_text-muted);
}

.gate-highlights-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gate-highlight-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.gate-highlight-item svg {
  width: 15px;
  height: 15px;
  color: var(--_status-success);
  flex: none;
  margin-top: 2px;
}

.gate-highlight-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.gate-highlight-title {
  font-size: 0.8125rem;
  font-weight: 600;
  line-height: 1.4;
  color: var(--_text-primary);
}

.gate-highlight-desc {
  font-size: 0.75rem;
  line-height: 1.45;
  color: var(--_text-secondary);
}

.gate-value-prop {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--_surface-panel);
  border: 1px solid var(--_border-subtle);
  font-size: 0.75rem;
  line-height: 1.45;
  color: var(--_text-secondary);
}

.gate-value-prop svg {
  width: 15px;
  height: 15px;
  color: var(--_accent-bg);
  flex: none;
  margin-top: 1px;
}

.card[data-layout="landing"] .app-icon {
  width: 56px;
  height: 56px;
  border-radius: calc(var(--_radius, 12px) + 2px);
}

.card[data-layout="landing"] .brand-mark {
  width: 52px;
  height: 52px;
}

.card[data-layout="landing"] .links-row {
  padding-top: 10px;
  border-top: 1px solid var(--_border-subtle);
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

.btn-danger {
  background: var(--_status-danger);
  color: #ffffff;
}

.btn-danger:hover:not(:disabled) {
  filter: brightness(0.92);
}

.btn-inline {
  width: auto;
  min-height: 36px;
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
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--_status-info-text);
  text-decoration: none;
  font-weight: 500;
}

.link .center-icon {
  width: 13px;
  height: 13px;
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
  --center-enter-x: 24px;
  --settle: 220ms cubic-bezier(0.22, 1, 0.36, 1);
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
}
.center[open]::backdrop {
  animation: nimi-center-backdrop 160ms ease-out both;
}
.center[open] { display: flex; justify-content: flex-end; }
.center[data-side="left"] { --center-enter-x: -24px; justify-content: flex-start; }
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
  border-radius: var(--_radius, 12px) 0 0 var(--_radius, 12px);
  border-left: 1px solid var(--_border-subtle);
  transition: width var(--settle);
  outline: none;
  -webkit-app-region: no-drag;
}
.center[open]:not([data-locked="true"]) .center-panel {
  animation: nimi-center-enter 180ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.center[data-side="left"] .center-panel {
  border-radius: 0 var(--_radius, 12px) var(--_radius, 12px) 0;
  border-left: 0;
  border-right: 1px solid var(--_border-subtle);
}
@keyframes nimi-center-enter {
  from { opacity: 0; transform: translateX(var(--center-enter-x)); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes nimi-center-backdrop {
  from { opacity: 0; }
  to { opacity: 1; }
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
.summary-action, .slot-tab, .cloud-actions-row button,
.center-home-btn, .center-tab, .center-conn-btn, .center-conn-action,
.center-access-btn, .center-signout-btn, .center-mobile-return,
.overview-slot-row, .overview-partner-card {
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
.center-grip, .center-close, .cloud-actions-row button, .center-home-btn {
  display: inline-grid;
  place-items: center;
}
.center-grip[hidden], .center-header[hidden], .center-footer[hidden] { display: none; }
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
  padding: max(0px, env(safe-area-inset-top), env(titlebar-area-height, 0px)) 10px 0 12px;
  border-bottom: 1px solid var(--_border-subtle);
  border-radius: inherit;
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  background: var(--_surface-card);
  position: relative;
  z-index: 15;
}
.center-row, .center-connection, .center-account, .center-summary, .center-nav,
.account-action, .partner-row, .model-line, .summary-label, .model-search,
.center-header-row, .center-head-center, .center-head-tools, .center-tabs,
.center-tab, .center-conn-btn, .center-conn-meta-row, .center-conn-action,
.center-footer, .center-footer-left, .center-footer-right, .center-user-chip,
.center-access-btn, .center-access-links, .overview-app-head, .overview-section-head,
.overview-slot-row, .overview-partner-card, .overview-ambient-row, .posture-pill {
  display: flex;
  align-items: center;
  gap: 8px;
}
.center-header-row {
  height: 48px;
  justify-content: space-between;
  flex-wrap: nowrap;
  white-space: nowrap;
}
.center-home-btn {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  text-decoration: none;
}
.center-home-btn:hover { background: var(--_accent-soft-bg); }
.center-home-btn .center-logo { width: 22px; height: 22px; }
.center-head-center {
  flex: 1;
  min-width: 0;
  align-self: stretch;
  justify-content: center;
}
.center-head-title {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--_text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
}
.center-head-partner {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}
.center-head-partner-avatar {
  position: relative;
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  overflow: hidden;
  background: var(--_accent-soft-bg);
  color: var(--_status-info-text);
  border: 1px solid var(--_border-subtle);
  font-size: 0.75rem;
  font-weight: 700;
}
.center-head-partner-avatar img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.center-tabs {
  flex: 1;
  min-width: 0;
  align-self: stretch;
  justify-content: safe center;
  gap: 2px;
  overflow-x: auto;
  scrollbar-width: none;
  overscroll-behavior: contain;
}
.center-tab {
  position: relative;
  flex: none;
  height: 100%;
  padding: 0 10px;
  gap: 5px;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--_text-secondary);
  white-space: nowrap;
}
.center-tab svg { width: 15px; height: 15px; }
.center-tab:hover, .center-tab[aria-selected="true"] { color: var(--_text-primary); }
.center-tab[aria-selected="true"] { font-weight: 600; }
.center-tab[aria-selected="true"]::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 6px;
  right: 6px;
  height: 2px;
  border-radius: 2px;
  background: var(--_accent-bg);
}
.center-tab-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--_status-danger);
  color: #ffffff;
  font-size: 0.6875rem;
  font-weight: 700;
  line-height: 1;
}
.center-head-tools { gap: 6px; flex: none; }
.center-head-divider {
  width: 1px;
  height: 18px;
  background: var(--_border-subtle);
  flex: none;
}
.center-conn-wrap { position: relative; flex: none; }
.center-conn-btn {
  height: 32px;
  border-radius: 8px;
  padding: 0 8px;
  gap: 6px;
  color: var(--_text-secondary);
}
.center-conn-btn[data-healthy="true"] {
  width: 32px;
  padding: 0;
  justify-content: center;
}
.center-conn-btn[data-healthy="true"]:hover,
.center-conn-btn[data-healthy="true"][aria-expanded="true"] {
  background: var(--_accent-soft-bg);
  color: var(--_text-primary);
}
.center-conn-btn[data-healthy="false"] {
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--_status-warning-bg);
  color: var(--_status-warning-text);
  border: 1px solid color-mix(in srgb, var(--_status-warning) 36%, transparent);
  font-size: 0.75rem;
  font-weight: 600;
}
.center-conn-icon-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.center-conn-icon-wrap svg { width: 17px; height: 17px; }
.center-conn-dot {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--_status-success);
  border: 1.5px solid var(--_surface-card);
}
.center-conn-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 25;
  width: min(268px, calc(100vw - 48px));
  padding: 6px;
  border-radius: var(--_radius, 12px);
  background: var(--_surface-elevated);
  border: 1px solid var(--_border-subtle);
  box-shadow: var(--_shadow-floating);
  white-space: normal;
}
.center-conn-meta {
  display: grid;
  gap: 4px;
  padding: 8px 10px 10px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--_border-subtle);
}
.center-conn-meta-row { justify-content: space-between; }
.center-conn-meta strong { font-size: 0.875rem; font-weight: 600; color: var(--_text-primary); }
.center-conn-meta small { font-size: 0.75rem; line-height: 1.45; color: var(--_text-muted); }
.center-conn-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--_status-success-text);
}
.center-conn-status[data-healthy="false"] { color: var(--_status-warning-text); }
.center-conn-action {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--_text-primary);
  text-decoration: none;
  justify-content: flex-start;
  text-align: start;
}
.center-conn-action:hover:not(:disabled) { background: var(--_accent-soft-bg); }
.center-conn-action:disabled { opacity: 0.55; cursor: default; }
.center-conn-action svg { width: 15px; height: 15px; color: var(--_text-secondary); }
.center-conn-action .icon-external { margin-inline-start: auto; width: 14px; height: 14px; color: var(--_text-muted); }
.center-conn-action[data-tone="danger"],
.center-conn-action[data-tone="danger"] svg { color: var(--_status-danger-text); }
.center-conn-action[data-tone="danger"]:hover:not(:disabled) { background: var(--_status-danger-bg); }
.center-close {
  border-radius: 8px;
  width: 32px;
  height: 32px;
  flex: none;
  color: var(--_text-secondary);
}
.center-close:hover { background: var(--_accent-soft-bg); color: var(--_text-primary); }
.center-row { justify-content: space-between; min-height: 36px; }
.center-logo { flex: none; width: 26px; height: 26px; }
.center-content {
  min-height: 0;
  padding: 16px 18px 20px;
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
}
.center-footer {
  flex: none;
  position: relative;
  z-index: 14;
  justify-content: space-between;
  min-height: 52px;
  padding: 9px 16px max(9px, env(safe-area-inset-bottom));
  border-top: 1px solid var(--_border-subtle);
  background: var(--_surface-card);
  border-radius: inherit;
  border-top-left-radius: 0;
  border-top-right-radius: 0;
  flex-wrap: wrap;
}
.center-footer-left { gap: 10px; min-width: 0; }
.center-footer-right { gap: 10px; margin-inline-start: auto; }
.center-user-chip { gap: 8px; font-size: 0.8125rem; color: var(--_text-primary); min-width: 0; }
.center-user-chip strong {
  font-weight: 600;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.center-user-initial {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--_accent-soft-bg);
  color: var(--_status-info-text);
  font-size: 0.75rem;
  font-weight: 700;
}
.center-account-role { font-size: 0.75rem; color: var(--_text-muted); }
.center-signout-btn {
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--_text-muted);
  padding: 5px 8px;
  border-radius: 6px;
}
.center-signout-btn:hover:not(:disabled) {
  color: var(--_status-danger-text);
  background: var(--_status-danger-bg);
}
.center-mobile-return {
  display: none;
  align-items: center;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--_status-info-text);
  gap: 4px;
  min-height: 32px;
  white-space: nowrap;
}
.center-mobile-return svg { width: 14px; height: 14px; }
.center-access-wrap { position: relative; }
.center-access-btn {
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-panel);
  color: var(--_text-secondary);
  font-size: 0.75rem;
  font-weight: 500;
  gap: 4px;
}
.center-access-btn svg { width: 13px; height: 13px; color: var(--_status-success); }
.center-access-btn:hover, .center-access-btn[aria-expanded="true"] {
  background: var(--_accent-soft-bg);
  color: var(--_text-primary);
}
.center-access-popover {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 25;
  width: min(336px, calc(100vw - 40px));
  padding: 14px;
  border-radius: var(--_radius, 12px);
  background: var(--_surface-elevated);
  border: 1px solid var(--_border-subtle);
  box-shadow: var(--_shadow-modal);
  display: grid;
  gap: 10px;
}
.center-access-head {
  display: grid;
  gap: 2px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--_border-subtle);
}
.center-access-head strong { font-size: 0.8125rem; color: var(--_text-primary); }
.center-access-head small { font-size: 0.75rem; color: var(--_text-muted); }
.center-access-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.center-access-list li { display: flex; align-items: flex-start; gap: 8px; }
.center-access-list svg { width: 15px; height: 15px; color: var(--_status-success); margin-top: 2px; flex: none; }
.center-access-list strong { display: block; font-size: 0.8125rem; color: var(--_text-primary); }
.center-access-list small { display: block; font-size: 0.75rem; line-height: 1.45; color: var(--_text-muted); }
.center-access-pledge {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--_surface-panel);
  border: 1px solid var(--_border-subtle);
  font-size: 0.75rem;
  line-height: 1.45;
  color: var(--_text-secondary);
}
.center-access-pledge svg { width: 14px; height: 14px; color: var(--_accent-bg); margin-top: 2px; flex: none; }
.center-access-links {
  justify-content: space-between;
  padding-top: 6px;
  border-top: 1px solid var(--_border-subtle);
  font-size: 0.75rem;
}
.center-access-links .summary-action,
.center-access-links a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--_status-info-text);
  font-weight: 600;
  text-decoration: none;
}
.center-access-links svg { width: 13px; height: 13px; }

/* Task-first Overview */
.center-overview {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 100%;
}
.overview-app-head { gap: 12px; }
.overview-app-icon {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--_accent-soft-bg);
  color: var(--_accent-bg);
  display: inline-grid;
  place-items: center;
  flex: none;
  object-fit: cover;
  border: 1px solid var(--_border-subtle);
}
.overview-app-meta { flex: 1; min-width: 0; display: grid; gap: 2px; }
.overview-app-meta small { font-size: 0.75rem; color: var(--_text-muted); }
.overview-app-meta h2 {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  color: var(--_text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.overview-section-head { justify-content: space-between; gap: 8px; }
.overview-section-head h3 {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--_text-primary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.overview-count { font-size: 0.75rem; font-weight: 500; color: var(--_text-muted); }
.overview-blocked-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: var(--_radius, 12px);
  background: var(--_surface-card);
  border: 1px solid var(--_border-subtle);
}
.overview-blocked-card .status-banner { margin: 0; }
.overview-slot-list {
  background: var(--_surface-card);
  border: 1px solid var(--_border-subtle);
  border-radius: var(--_radius, 12px);
  overflow: hidden;
}
.overview-slot-search {
  display: block;
}
.overview-slot-empty {
  margin: 0;
  padding: 16px 14px;
  font-size: 0.8125rem;
  color: var(--_text-muted);
  text-align: center;
}
.overview-slot-row {
  width: 100%;
  min-height: 60px;
  padding: 11px 14px;
  justify-content: space-between;
  gap: 10px;
  text-align: start;
}
.overview-slot-row + .overview-slot-row { border-top: 1px solid var(--_border-subtle); }
.overview-slot-row:hover { background: var(--_accent-soft-bg); }
.overview-slot-info { flex: 1; min-width: 0; display: grid; gap: 3px; }
.overview-slot-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--_text-primary);
}
.overview-slot-sub {
  font-size: 0.75rem;
  color: var(--_text-secondary);
  overflow-wrap: anywhere;
}
.overview-slot-row .icon-chevron { width: 15px; height: 15px; color: var(--_text-muted); flex: none; }
.overview-partner-card {
  width: 100%;
  min-height: 58px;
  padding: 12px 14px;
  border-radius: var(--_radius, 12px);
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-card);
  gap: 12px;
  text-align: start;
}
.overview-partner-card:hover { background: var(--_accent-soft-bg); }
.overview-partner-card .icon-chevron { margin-inline-start: auto; width: 15px; height: 15px; color: var(--_text-muted); }
.overview-ambient-anchor { margin-top: auto; padding-top: 8px; }
.overview-ambient {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-card);
  display: grid;
  gap: 4px;
}
.overview-ambient-row { gap: 7px; font-size: 0.75rem; font-weight: 600; color: var(--_text-primary); }
.overview-ambient small { font-size: 0.75rem; color: var(--_text-muted); line-height: 1.45; }

/* Tri-state Posture Pills (compact 22px capsules) */
.posture-pill {
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
  flex: none;
  background: var(--_status-neutral-bg);
  color: var(--_text-secondary);
}
.posture-pill::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}
.posture-pill[data-posture="ready"] {
  background: var(--_status-success-bg);
  color: var(--_status-success-text);
}
.posture-pill[data-posture="unset"] {
  background: var(--_status-warning-bg);
  color: var(--_status-warning-text);
}
.posture-pill[data-posture="blocked"] {
  background: var(--_status-danger-bg);
  color: var(--_status-danger-text);
}

/* In-drawer Confirmation Sheet */
.center-confirm-scrim {
  position: absolute;
  inset: 0;
  z-index: 35;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  background: var(--_scrim-modal);
}
.center-confirm-sheet {
  width: min(392px, 100%);
  padding: 20px;
  border-radius: var(--_radius, 12px);
  background: var(--_surface-card);
  border: 1px solid var(--_border-subtle);
  box-shadow: var(--_shadow-modal);
  display: grid;
  gap: 10px;
}
.center-confirm-sheet h2 { margin: 0; font-size: 1rem; font-weight: 600; color: var(--_text-primary); }
.center-confirm-sheet p { margin: 0; font-size: 0.8125rem; line-height: 1.55; color: var(--_text-secondary); }
.center-confirm-warning { color: var(--_status-warning-text); }
.center-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}

/* Top-floating Toast inside Panel (never collides with footer or popovers) */
.center-toast {
  position: absolute;
  top: 56px;
  left: 16px;
  right: 16px;
  z-index: 22;
  pointer-events: none;
  display: flex;
  justify-content: center;
}
.center-toast-pill {
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--_status-success-bg);
  color: var(--_status-success-text);
  border: 1px solid color-mix(in srgb, var(--_status-success) 32%, transparent);
  box-shadow: var(--_shadow-floating);
  font-size: 0.8125rem;
  font-weight: 500;
}

.cloud-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--_status-warning-bg);
  color: var(--_status-warning-text);
  border: 1px solid color-mix(in srgb, var(--_status-warning) 30%, transparent);
  font-size: 0.75rem;
  line-height: 1.5;
}
.cloud-notice svg { width: 15px; height: 15px; flex: none; margin-top: 1px; }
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
  width: min(480px, calc(100vw - 32px));
  border: none;
  border-radius: calc(var(--_radius) + 4px);
  max-height: calc(100dvh - 36px);
}
.center[data-locked="true"] .center-content { padding: 0; border-radius: inherit; }
.center[data-locked="true"] .card { padding: 26px; }
@media (prefers-reduced-motion: reduce) {
  .center-panel, .center::backdrop, .floating-dock, .dock-icon-btn, .dock-nimi-svg, .dock-corner-badge {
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
.slot-picker-bar {
  display: grid;
  gap: 6px;
}
.slot-picker-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--_text-muted);
}
.slot-select {
  width: 100%;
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
.summary-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  color: var(--_status-info-text);
  font-size: 12px;
  font-weight: 600;
  padding: 3px 0;
}
.summary-action svg { width: 14px; height: 14px; flex: none; }
.summary-action:hover:not(:disabled) { text-decoration: underline; }
.model-line { gap: 8px; flex-wrap: wrap; }
.model-line .summary-action { margin-inline-start: auto; min-height: 32px; }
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
.cloud-actions button:disabled, .summary-action:disabled { cursor: default; opacity: .55; }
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
  .model-summary .select-input, .model-line .summary-action, .partner-row .btn, .option-card { min-height: 44px; }
}
@media (max-width: 639px) {
  .center-grip { display: none; }
  .center-mobile-return { display: inline-flex; }
  .center-account-role { display: none; }
  .slot-tabs { gap: 10px; }
  .slot-tab { flex: 1 0 84px; text-align: center; text-wrap: balance; }
  .center:not([data-locked="true"]) .center-panel {
    width: 100vw;
    max-width: 100vw;
    border-radius: 0;
    border: 0;
    padding-inline: env(safe-area-inset-left) env(safe-area-inset-right);
  }
  .center[data-locked="true"] {
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  }
  .center-content { padding-inline: 14px; }
}
@media (max-width: 480px) {
  .center-header { padding: 0 8px; }
  .center-header-row { gap: 4px; }
  .center-home-btn { width: 28px; height: 28px; }
  .center-tabs { gap: 2px; }
  .center-tab { padding: 0 6px; font-size: 0.75rem; gap: 4px; }
  .center-tab .center-icon { display: none; }
  .center-head-tools { gap: 4px; }
  .center-close { width: 36px; height: 36px; }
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
