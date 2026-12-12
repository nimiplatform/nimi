import { detectShellLocale, getShellCopy } from '../core/i18n.js';
import { buildThemePalette } from '../core/theme.js';
import type {
  NimiStatusPillElement,
  NimiStatusPillVariant,
} from '../core/types.js';
import {
  watchRegisteredShellHost,
  type NimiShellInternalHost,
} from './shell-registry.js';
import { attachConstructableSheets, type AdoptedSheetPair } from './styles.js';

function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export class NimiStatusPillCustomElement extends HTMLElement implements NimiStatusPillElement {
  static readonly observedAttributes = ['variant'];

  private readonly root: ShadowRoot;
  private readonly container: HTMLDivElement;
  private sheets: AdoptedSheetPair | null = null;
  private _shell: NimiShellInternalHost | null = null;
  private _unwatchShell: (() => void) | null = null;
  private _unsubscribeHost: (() => void) | null = null;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.container = this.ownerDocument.createElement('div');
    this.root.appendChild(this.container);
  }

  get variant(): NimiStatusPillVariant {
    const raw = this.getAttribute('variant')?.trim();
    if (raw === 'compact' || raw === 'icon') return raw;
    return 'pill';
  }

  set variant(value: NimiStatusPillVariant) {
    this.setAttribute('variant', value);
  }

  connectedCallback(): void {
    const palette = this._shell?.themePalette ?? buildThemePalette({ tone: 'light' });
    this.sheets = attachConstructableSheets(this.root, 'pill', palette);
    this._unwatchShell = watchRegisteredShellHost(this.ownerDocument, (shell) => {
      this._unsubscribeHost?.();
      this._unsubscribeHost = null;
      this._shell = shell;
      if (shell) {
        this._unsubscribeHost = shell.subscribeInternal(() => {
          this.sheets?.updateTheme(shell.themePalette);
          this.render();
        });
        this.sheets?.updateTheme(shell.themePalette);
      }
      this.render();
    });

    this.render();
  }

  disconnectedCallback(): void {
    this._unwatchShell?.();
    this._unwatchShell = null;
    this._unsubscribeHost?.();
    this._unsubscribeHost = null;
    this._shell = null;
  }

  attributeChangedCallback(): void {
    if (!this.isConnected) return;
    this.render();
  }

  private render(): void {
    const doc = this.ownerDocument;
    const locale = this._shell?.locale ?? detectShellLocale();
    const copy = getShellCopy(locale);
    const snapshot = this._shell?.snapshot;
    const signedIn = snapshot?.identity.status === 'signed-in';
    const runtimeStatus = snapshot?.runtime.status ?? 'disconnected';
    const pcName =
      this._shell?.tunnelStatus?.pcDisplayName
      || snapshot?.runtime.displayName
      || copy.defaultPcName;

    const statusLabel = !signedIn
      ? copy.statusSignedOut
      : runtimeStatus === 'connected'
        ? copy.statusConnected
        : runtimeStatus === 'connecting'
          ? copy.statusConnecting
          : runtimeStatus === 'recovering'
            ? copy.statusReconnecting
            : copy.statusDisconnected;

    this.container.replaceChildren();

    const trigger = createEl(doc, 'button', 'pill-trigger');
    trigger.type = 'button';
    trigger.setAttribute('data-variant', this.variant);
    trigger.setAttribute('data-status', signedIn ? runtimeStatus : 'signed-out');
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-label', copy.statusPillAriaLabel(statusLabel));

    const dot = createEl(doc, 'span', 'status-dot');
    dot.setAttribute('data-status', signedIn ? runtimeStatus : 'disconnected');
    dot.setAttribute('aria-hidden', 'true');
    trigger.appendChild(dot);

    if (this.variant !== 'icon') {
      const labelText =
        this.variant === 'pill' && signedIn && runtimeStatus === 'connected' && snapshot?.runtime.displayName
          ? `${statusLabel} · ${snapshot.runtime.displayName}`
          : statusLabel;
      trigger.appendChild(createEl(doc, 'span', undefined, labelText));
    }

    trigger.addEventListener('click', () => this._shell?.openCenter({ section: 'account' }));
    this.container.appendChild(trigger);
  }
}
