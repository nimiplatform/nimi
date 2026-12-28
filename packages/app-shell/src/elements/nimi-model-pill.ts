import { detectShellLocale, getShellCopy } from '../core/i18n.js';
import { buildThemePalette } from '../core/theme.js';
import type { NimiModelPillElement, NimiShellSlotState } from '../core/types.js';
import { watchRegisteredShellHost, type NimiShellInternalHost } from './shell-registry.js';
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

/**
 * Displays the selected AI model for a declared slot (`slot-id` attribute — NEVER
 * HTML `slot`) along with its consumer source badge (`Local` / `External service` /
 * `Cloud`) and subtle verification indicator, opening the slot switcher drawer
 * on click.
 */
export class NimiModelPillCustomElement extends HTMLElement implements NimiModelPillElement {
  // CRITICAL: observe ONLY `slot-id`, NEVER `slot`!
  static readonly observedAttributes = ['slot-id'];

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

  get slotId(): string {
    return this.getAttribute('slot-id')?.trim() || 'main';
  }

  set slotId(value: string) {
    this.setAttribute('slot-id', value);
  }

  get slotState(): NimiShellSlotState | null {
    return this._shell?.getSlotState(this.slotId) ?? null;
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
  }

  attributeChangedCallback(): void {
    if (!this.isConnected) return;
    this.render();
  }

  private render(): void {
    const doc = this.ownerDocument;
    const locale = this._shell?.locale ?? detectShellLocale();
    const copy = getShellCopy(locale);
    const state = this.slotState;

    this.container.replaceChildren();

    const trigger = createEl(doc, 'button', 'pill-trigger');
    trigger.type = 'button';
    trigger.setAttribute('data-slot-id', this.slotId);
    trigger.setAttribute('data-source', state?.source ?? 'unset');

    const slotLabel = state?.label || this.slotId;
    const modelText = state?.modelName || `${slotLabel} · ${copy.noModelSelected}`;
    trigger.setAttribute('aria-label', `${slotLabel}: ${state?.modelName || copy.noModelSelected}`);

    trigger.appendChild(createEl(doc, 'span', undefined, modelText));

    if (state && state.source !== 'unset') {
      const sourceBadge = createEl(doc, 'span', 'badge', copy.sourceLabels[state.source]);
      sourceBadge.setAttribute('data-source', state.source);
      trigger.appendChild(sourceBadge);
    }

    if (state?.verificationState) {
      const verifyTag = createEl(
        doc,
        'span',
        'verify-tag',
        state.verificationState === 'verified' ? copy.verifiedLabel : copy.unverifiedLabel,
      );
      verifyTag.setAttribute('data-verify', state.verificationState);
      trigger.appendChild(verifyTag);
    }

    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.addEventListener('click', () => {
      if (!this._shell) return;
      const connected = Boolean(this._shell.scope && !this._shell.scope.signal.aborted);
      if (!connected) {
        const prompt = { action: 'models' as const, slotId: this.slotId, feature: slotLabel };
        if (state) {
          this._shell.openCenter({ section: 'models', slotId: this.slotId, prompt });
        } else {
          this._shell.openCenter({ section: 'account', prompt });
        }
        return;
      }
      this._shell.openCenter({ section: 'models', slotId: this.slotId });
    });

    this.container.appendChild(trigger);
  }
}
