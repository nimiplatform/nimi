import { detectShellLocale, getShellCopy } from '../core/i18n.js';
import { buildThemePalette } from '../core/theme.js';
import type {
  NimiStatusPillAlign,
  NimiStatusPillElement,
  NimiStatusPillVariant,
} from '../core/types.js';
import {
  registerStatusPill,
  unregisterStatusPill,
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
  static readonly observedAttributes = ['variant', 'align'];

  private readonly root: ShadowRoot;
  private readonly container: HTMLDivElement;
  private sheets: AdoptedSheetPair | null = null;
  private _shell: NimiShellInternalHost | null = null;
  private _unwatchShell: (() => void) | null = null;
  private _unsubscribeHost: (() => void) | null = null;
  private _popoverOpen = false;
  private _onDocumentClick: ((event: MouseEvent) => void) | null = null;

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

  get align(): NimiStatusPillAlign {
    return this.getAttribute('align')?.trim() === 'start' ? 'start' : 'end';
  }

  set align(value: NimiStatusPillAlign) {
    this.setAttribute('align', value);
  }

  get popoverOpen(): boolean {
    return this._popoverOpen;
  }

  openMenu(): void {
    if (this._popoverOpen) return;
    this._popoverOpen = true;
    this.render();
  }

  closeMenu(): void {
    if (!this._popoverOpen) return;
    this._popoverOpen = false;
    this.render();
  }

  toggleMenu(): boolean {
    this._popoverOpen = !this._popoverOpen;
    this.render();
    return this._popoverOpen;
  }

  connectedCallback(): void {
    const palette = this._shell?.themePalette ?? buildThemePalette({ tone: 'light' });
    this.sheets = attachConstructableSheets(this.root, 'pill', palette);
    registerStatusPill(this.ownerDocument, this);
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

    this._onDocumentClick = (event: MouseEvent) => {
      if (!this._popoverOpen) return;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (!path.includes(this)) {
        this.closeMenu();
      }
    };
    this.ownerDocument.addEventListener('click', this._onDocumentClick);
    this.render();
  }

  disconnectedCallback(): void {
    unregisterStatusPill(this.ownerDocument, this);
    this._unwatchShell?.();
    this._unwatchShell = null;
    this._unsubscribeHost?.();
    this._unsubscribeHost = null;
    if (this._onDocumentClick) {
      this.ownerDocument.removeEventListener('click', this._onDocumentClick);
      this._onDocumentClick = null;
    }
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
    trigger.setAttribute('aria-expanded', String(this._popoverOpen));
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

    trigger.addEventListener('click', () => {
      if (!signedIn && this._shell) {
        this._shell.triggerSignIn();
        return;
      }
      this.toggleMenu();
    });
    this.container.appendChild(trigger);

    if (this._popoverOpen && this._shell) {
      const popover = createEl(doc, 'div', 'popover');
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('data-align', this.align);

      const accountSec = createEl(doc, 'div', 'popover-section');
      const userName =
        snapshot?.identity.status === 'signed-in'
          ? snapshot.identity.user?.displayName || copy.signedInLabel
          : copy.signedInLabel;
      accountSec.appendChild(createEl(doc, 'div', 'popover-title', userName));
      if (this._shell.session?.account.kind === 'home-managed') {
        const manageBtn = createEl(doc, 'button', 'btn btn-secondary', copy.manageAccountInHome);
        manageBtn.type = 'button';
        manageBtn.addEventListener('click', () => {
          this.closeMenu();
          this._shell?.triggerOpenAccountOwner();
        });
        accountSec.appendChild(manageBtn);
      } else {
        const homeUrl = this._shell.getOfficialUrl('/account');
        if (homeUrl) {
          const link = createEl(doc, 'a', 'link', `${copy.openNimiHome} ↗`);
          link.href = homeUrl;
          link.target = '_blank';
          link.rel = 'noreferrer';
          accountSec.appendChild(link);
        }
      }
      popover.appendChild(accountSec);

      const pcSec = createEl(doc, 'div', 'popover-section');
      pcSec.appendChild(createEl(doc, 'span', 'popover-heading', copy.myPcStatusHeading));
      const sub = createEl(doc, 'div', 'popover-sub');
      const subDot = createEl(doc, 'span', 'status-dot');
      subDot.setAttribute('data-status', runtimeStatus);
      subDot.setAttribute('aria-hidden', 'true');
      sub.appendChild(subDot);
      sub.appendChild(createEl(doc, 'span', undefined, `${statusLabel} · ${pcName}`));
      pcSec.appendChild(sub);

      const manageModelsBtn = createEl(doc, 'button', 'btn btn-secondary', copy.manageModels);
      manageModelsBtn.type = 'button';
      manageModelsBtn.addEventListener('click', () => {
        this.closeMenu();
        this._shell?.openModelDrawer();
      });
      pcSec.appendChild(manageModelsBtn);

      if (this._shell.session?.account.kind === 'app-session') {
        const deviceUrl = this._shell.getOfficialUrl('/account/runtime');
        if (deviceUrl) {
          const deviceLink = createEl(doc, 'a', 'link', `${copy.viewDeviceStatus} ↗`);
          deviceLink.href = deviceUrl;
          deviceLink.target = '_blank';
          deviceLink.rel = 'noreferrer';
          pcSec.appendChild(deviceLink);
        }
      }
      popover.appendChild(pcSec);

      if (this._shell.session?.account.kind === 'app-session') {
        const actionsSec = createEl(doc, 'div', 'popover-section');
        const active =
          runtimeStatus === 'connected'
          || runtimeStatus === 'connecting'
          || runtimeStatus === 'recovering';
        if (runtimeStatus === 'recovering') {
          const retryBtn = createEl(doc, 'button', 'btn btn-primary', copy.retryNow);
          retryBtn.type = 'button';
          retryBtn.addEventListener('click', () => {
            this.closeMenu();
            this._shell?.triggerConnect();
          });
          actionsSec.appendChild(retryBtn);
        }
        const connBtn = createEl(
          doc,
          'button',
          'btn btn-secondary',
          active ? copy.disconnect : copy.connectPcCta,
        );
        connBtn.type = 'button';
        connBtn.addEventListener('click', () => {
          this.closeMenu();
          if (active) this._shell?.triggerDisconnect();
          else this._shell?.triggerConnect();
        });
        actionsSec.appendChild(connBtn);

        const signOutBtn = createEl(doc, 'button', 'btn btn-secondary', copy.signOut);
        signOutBtn.type = 'button';
        signOutBtn.addEventListener('click', () => {
          this.closeMenu();
          this._shell?.triggerSignOut();
        });
        actionsSec.appendChild(signOutBtn);
        popover.appendChild(actionsSec);
      }

      if (snapshot?.issue) {
        const details = createEl(doc, 'details', 'details-box');
        details.appendChild(createEl(doc, 'summary', undefined, copy.technicalDetails));
        details.appendChild(
          createEl(doc, 'pre', 'diag-pre', JSON.stringify(snapshot.issue, null, 2)),
        );
        popover.appendChild(details);
      }

      this.container.appendChild(popover);
    }
  }
}
