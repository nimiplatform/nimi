import type { NimiShellThemePalette } from '../core/theme.js';
import type {
  NimiAppSessionSnapshot,
  NimiShellElement,
  NimiShellLocale,
  NimiShellSlotState,
  NimiStatusPillElement,
} from '../core/types.js';

export interface NimiShellInternalHost extends NimiShellElement {
  readonly themePalette: NimiShellThemePalette;
  subscribeInternal(listener: () => void): () => void;
  getOfficialUrl(path: string): string | undefined;
  triggerSignIn(): void;
  triggerSignOut(): void;
  triggerConnect(): void;
  triggerDisconnect(): void;
  triggerOpenAccountOwner(): void;
  triggerCheckAgain(): void;
  copyDiagnostics(text: string): Promise<boolean>;
  readonly hasExternalStatusPill: boolean;
  setExternalStatusPillCount(count: number): void;
}

interface DocumentRegistryState {
  shell: NimiShellInternalHost | null;
  statusPills: Set<NimiStatusPillElement>;
  shellWaiters: Set<(shell: NimiShellInternalHost | null) => void>;
}

const registryByDocument = new WeakMap<Document, DocumentRegistryState>();

function getState(doc: Document): DocumentRegistryState {
  let state = registryByDocument.get(doc);
  if (!state) {
    state = {
      shell: null,
      statusPills: new Set(),
      shellWaiters: new Set(),
    };
    registryByDocument.set(doc, state);
  }
  return state;
}

export function registerShellHost(doc: Document, shell: NimiShellInternalHost): void {
  const state = getState(doc);
  state.shell = shell;
  shell.setExternalStatusPillCount(state.statusPills.size);
  for (const listener of state.shellWaiters) {
    listener(shell);
  }
}

export function unregisterShellHost(doc: Document, shell: NimiShellInternalHost): void {
  const state = getState(doc);
  if (state.shell === shell) {
    state.shell = null;
    for (const listener of state.shellWaiters) {
      listener(null);
    }
  }
}

export function getRegisteredShellHost(doc: Document): NimiShellInternalHost | null {
  return getState(doc).shell;
}

export function watchRegisteredShellHost(
  doc: Document,
  listener: (shell: NimiShellInternalHost | null) => void,
): () => void {
  const state = getState(doc);
  state.shellWaiters.add(listener);
  listener(state.shell);
  return () => {
    state.shellWaiters.delete(listener);
  };
}

export function registerStatusPill(doc: Document, pill: NimiStatusPillElement): void {
  const state = getState(doc);
  state.statusPills.add(pill);
  state.shell?.setExternalStatusPillCount(state.statusPills.size);
}

export function unregisterStatusPill(doc: Document, pill: NimiStatusPillElement): void {
  const state = getState(doc);
  state.statusPills.delete(pill);
  state.shell?.setExternalStatusPillCount(state.statusPills.size);
}

export type ShellViewSnapshot = {
  readonly snapshot: NimiAppSessionSnapshot;
  readonly locale: NimiShellLocale;
  readonly slots: readonly NimiShellSlotState[];
};
