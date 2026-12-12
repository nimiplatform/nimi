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

.dock-icon-btn[data-idle-tuck="true"] {
  opacity: 0.78;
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

.dock-pill {
  pointer-events: auto;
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

.dock-pill-svg {
  width: 18px;
  height: 18px;
  display: block;
  flex-shrink: 0;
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

.dock-hub {
  pointer-events: auto;
  position: absolute;
  width: 332px;
  max-width: calc(100vw - 24px);
  max-height: min(560px, var(--_hub-max-height));
  border-radius: 16px;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-overlay);
  box-shadow: var(--_shadow-modal);
  color: var(--_text-primary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  backdrop-filter: blur(16px);
}

.dock-hub[data-side="right"] {
  right: 10px;
}

.dock-hub[data-side="left"] {
  left: 10px;
}

.dock-hub[data-open-dir="up"] {
  bottom: calc(100% + 10px);
}

.dock-hub[data-open-dir="down"] {
  top: calc(100% + 10px);
}

.hub-header {
  padding: 12px 14px;
  border-bottom: 1px solid var(--_border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.hub-identity {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.hub-brand-svg {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  display: block;
}

.hub-user-name {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--_text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hub-body {
  flex: 1;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--_border-strong) transparent;
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hub-pc-card {
  padding: 9px 12px;
  border-radius: 12px;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-panel);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hub-pc-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.hub-pc-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.hub-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hub-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.hub-slot-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hub-slot-row {
  width: 100%;
  appearance: none;
  text-align: left;
  border: 1px solid var(--_border-subtle);
  background: var(--_surface-card);
  color: var(--_text-primary);
  border-radius: 12px;
  padding: 9px 11px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-family: inherit;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.hub-slot-row:hover {
  border-color: var(--_accent-bg);
  background: var(--_surface-panel);
}

.hub-slot-row:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 2px;
}

.hub-slot-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.hub-slot-label {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--_text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hub-slot-model {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--_text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hub-slot-model[data-unset="true"] {
  color: var(--_status-warning-text);
}

.hub-slot-trailing {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.hub-chevron {
  color: var(--_text-muted);
  font-size: 0.9rem;
  line-height: 1;
}

.hub-sub-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.hub-sub-title {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--_text-primary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hub-footer {
  padding: 8px 14px 10px;
  border-top: 1px solid var(--_border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.btn-xs {
  min-height: 28px;
  padding: 0 10px;
  font-size: 0.75rem;
  border-radius: 8px;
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

.model-id-input,
.cloud-select,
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

.model-id-input::placeholder,
.search-input::placeholder {
  color: var(--_field-placeholder);
}

.model-id-input:focus-visible,
.cloud-select:focus-visible,
.search-input:focus-visible,
.select-input:focus-visible {
  outline: 2px solid var(--_accent-bg);
  outline-offset: 1px;
}

.cloud-actions {
  min-inline-size: 0;
  margin: 0;
  padding: 0;
  border: 0;
  color: var(--_text-secondary);
  font-size: 0.8125rem;
}

.cloud-actions-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.cloud-actions-row:empty,
.cloud-feedback:empty {
  display: none;
}

.cloud-name {
  flex: 1;
  min-width: 48px;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
  font-weight: 600;
}

.cloud-actions-row .btn {
  flex: 1 0 auto;
  min-height: 30px;
}

.cloud-actions-row [data-shell-action="refresh-cloud-models"]::before {
  content: '↻';
  font-size: 1rem;
}

.cloud-actions-row [data-shell-action="enter-model-id"][aria-expanded="false"]::before {
  content: '+';
  font-size: 1rem;
}

.cloud-actions form:not([hidden]) {
  display: grid;
  gap: 10px;
  padding: 12px;
  margin-top: 6px;
  border: 1px solid var(--_border-subtle);
  border-radius: var(--_radius, 12px);
  background: var(--_surface-panel);
}

.cloud-actions summary {
  cursor: pointer;
  font-weight: 500;
}

.cloud-actions .cloud-select {
  min-width: 0;
  font-size: 0.8125rem;
}

.cloud-actions details .cloud-select,
.cloud-actions .cloud-select + .cloud-actions-row,
.cloud-feedback {
  margin-top: 6px;
}

.cloud-feedback[role="alert"] {
  color: var(--_status-danger-text);
}

.option-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.current-cloud {
  display: grid;
  gap: 4px;
  padding: 8px 12px;
  border-inline-start: 3px solid var(--_accent-bg);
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
  overflow-wrap: anywhere;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--_text-primary);
}

.option-sub {
  overflow-wrap: anywhere;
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

.reasoning-control {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  gap: 5px 10px;
  align-items: center;
}

.reasoning-control .select-input {
  min-height: 32px;
  font-size: 0.8125rem;
}

.reasoning-control .option-sub {
  grid-column: 1 / -1;
  line-height: 1.45;
}

.reasoning-control [role="status"] {
  color: var(--_status-warning-text);
}

.voice-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--_border-subtle);
}

.reasoning-control label,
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

export interface DockLayoutVars {
  readonly topPx: number | null;
  readonly leftPx: number | null;
  readonly rightPx: number | null;
  readonly bottomPx: number | null;
  readonly hubMaxHeightPx?: number;
}

export function buildDockLayoutCss(layout: DockLayoutVars): string {
  const fmt = (value: number | null) => (value === null ? 'auto' : `${Math.round(value)}px`);
  return `:host {
  --_dock-top: ${fmt(layout.topPx)};
  --_dock-left: ${fmt(layout.leftPx)};
  --_dock-right: ${fmt(layout.rightPx)};
  --_dock-bottom: ${fmt(layout.bottomPx)};
  --_hub-max-height: ${fmt(layout.hubMaxHeightPx ?? 0)};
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
