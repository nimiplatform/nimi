import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { NimiElectronLocalAppHostError, type NimiElectronLocalAppHost } from './local-app-host.js';
import type { NimiElectronIpcMainInvokeEvent } from './types.js';
import { dispatchElectronLocalAppCommand } from './local-app-commands.js';

type Sender = NonNullable<NimiElectronIpcMainInvokeEvent['sender']>;
type Entry = { readonly host: NimiElectronLocalAppHost; readonly id: string; readonly close: () => Promise<unknown>; readonly provider?: true };
type Scope = {
  readonly sender: Sender;
  readonly entries: Set<Entry>;
  readonly listeners: Array<() => void>;
  generation: number;
  closed: boolean;
};
type Opening = { readonly scope: Scope; readonly generation: number };
const register = NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationRegisterProvider'];
const unregister = NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationUnregisterProvider'];
const poll = NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPollProvider'];
const providerCommands = new Set<string>([register, unregister, poll, NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCompleteProvider']]);
const terminalCommands = new Set<string>([
  NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteCommit'],
  NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteAbort'],
  NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadClose'],
]);
const subscriptionCommands = new Set<string>([
  NIMI_STANDARD_SHELL_COMMANDS['local-app.activitySubscribe'],
  NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpenRequestsSubscribe'],
  NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSubscribe'],
  NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscribe'],
  NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeSubscribe'],
  NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeSubscribe'],
  NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkSubscribe'],
  NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'],
]);

/** Own only renderer-initiated resources. Node business services keep their own lifetime. */
export function createElectronLocalAppStreamLifecycle() {
  const scopes = new Map<Sender, Scope>();
  // Runtime reuses a targetRef for repeated registrations in one Host session.
  // Order registration and withdrawal at that boundary, including late opens
  // and cleanup after a crash. A slow poll must never delay withdrawal.
  const tails = new WeakMap<NimiElectronLocalAppHost, Promise<unknown>>();
  const providers = new WeakMap<NimiElectronLocalAppHost, Map<string, Entry>>();
  const polls = new Map<Promise<unknown>, Opening & { host: NimiElectronLocalAppHost }>();
  function ordered(host: NimiElectronLocalAppHost, action: () => Promise<unknown>) {
    const next = (tails.get(host) ?? Promise.resolve()).then(action, action);
    tails.set(host, next);
    return next.finally(() => {
      if (tails.get(host) === next) tails.delete(host);
    });
  }
  let disposed = false;
  const replaced = ({ scope, generation }: Opening) => disposed || scope.closed || scope.generation !== generation;
  const check = (opening: Opening) => {
    if (replaced(opening)) throw new NimiElectronLocalAppHostError('renderer-context-replaced', false);
  };
  const invalidate = (scope: Scope) => {
    scope.generation += 1;
    const entries = [...scope.entries];
    scope.entries.clear();
    return Promise.allSettled(
      entries.map((entry) => (entry.provider ? entry.close() : Promise.resolve().then(entry.close))),
    );
  };
  const close = (scope: Scope) => {
    scope.closed = true;
    for (const detach of scope.listeners) detach();
    scopes.delete(scope.sender);
    return invalidate(scope);
  };
  const scopeFor = (sender: Sender | undefined): Scope => {
    if (disposed || sender?.isDestroyed?.()) throw new NimiElectronLocalAppHostError('renderer-context-replaced', false);
    if (!sender?.on || !sender.removeListener) {
      throw new NimiElectronLocalAppHostError('electron-local-app-renderer-lifecycle-required', false);
    }
    let scope = scopes.get(sender);
    if (scope) return scope;
    scope = { sender, entries: new Set(), listeners: [], generation: 0, closed: false };
    const captured = scope;
    const navigation = (details: unknown) => {
      if (!details || typeof details !== 'object') return;
      const event = details as { isMainFrame?: unknown; isSameDocument?: unknown };
      if (event.isMainFrame === true && event.isSameDocument === false) void invalidate(captured);
    };
    const gone = () => { void invalidate(captured); };
    const destroyed = () => { void close(captured); };
    sender.on('did-start-navigation', navigation);
    sender.on('render-process-gone', gone);
    sender.on('destroyed', destroyed);
    scope.listeners.push(
      () => sender.removeListener?.('did-start-navigation', navigation),
      () => sender.removeListener?.('render-process-gone', gone),
      () => sender.removeListener?.('destroyed', destroyed),
    );
    scopes.set(sender, scope);
    return scope;
  };

  return {
    capture(sender: Sender | undefined, command: string, payload: unknown): Opening | undefined {
      const action = payload && typeof payload === 'object' && 'action' in payload ? payload.action : undefined;
      if (command !== NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteOpen']
        && command !== NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadOpen']
        && !providerCommands.has(command)
        && !(subscriptionCommands.has(command) && action !== 'cancel' && action !== 'next')) return undefined;
      const scope = scopeFor(sender);
      return { scope, generation: scope.generation };
    },
    async run(
      opening: Opening | undefined,
      host: NimiElectronLocalAppHost,
      command: string,
      payload: Readonly<Record<string, unknown>>,
      operation: () => Promise<unknown>,
    ): Promise<unknown> {
      if (providerCommands.has(command)) {
        if (!opening) throw new NimiElectronLocalAppHostError('electron-local-app-renderer-lifecycle-required', false);
        const { scope } = opening;
        check(opening);
        if (command === poll) {
          const pending = operation();
          polls.set(pending, { ...opening, host });
          try {
            const page = await pending;
            check(opening);
            return page;
          } finally {
            polls.delete(pending);
          }
        }
        // Malformed calls still go to the command validator.
        if (command === unregister && typeof payload.targetRef === 'string')
          return ordered(host, async () => {
            check(opening);
            const entry = [...scope.entries].find((e) => e.provider && e.host === host && e.id === payload.targetRef);
            if (!entry) throw new NimiElectronLocalAppHostError('renderer-context-replaced', false);
            const result = await operation();
            providers.get(host)?.delete(entry.id);
            scope.entries.delete(entry);
            return result;
          });
        if (command !== register) return operation();
        // Poll is scoped to the Host session. Wait for any stale poll outside
        // ordered(host) so a slow poll from another scope never delays withdrawal.
        for (;;) {
          const stale = [...polls].filter(([, p]) => p.host === host && replaced(p));
          if (!stale.length) break;
          await Promise.allSettled(stale.map(([pull]) => pull));
          check(opening);
        }
        return ordered(host, async () => {
          check(opening);
          const result = await operation();
          const target = result && typeof result === 'object' && 'target' in result ? result.target : undefined;
          const id = target && typeof target === 'object' && 'targetRef' in target ? target.targetRef : undefined;
          if (typeof id !== 'string' || !id)
            throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
          const registrations = providers.get(host) ?? new Map<string, Entry>();
          providers.set(host, registrations);
          const previous = registrations.get(id);
          if (previous) for (const owner of scopes.values()) owner.entries.delete(previous);
          const withdraw = async () => {
            if (registrations.get(id) !== entry) return;
            registrations.delete(id);
            await host.integrationUnregisterProvider({ targetRef: id });
          };
          const entry: Entry = { provider: true, host, id, close: () => ordered(host, withdraw) };
          registrations.set(id, entry);
          if (replaced(opening)) {
            await withdraw().catch(() => undefined);
            check(opening);
          }
          scope.entries.add(entry);
          return result;
        });
      }
      const write = command === NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteOpen'];
      const read = command === NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadOpen'];
      const subscription = subscriptionCommands.has(command);
      const subscriptionOpen = subscription && payload.action !== 'cancel' && payload.action !== 'next';
      if (write || read || subscriptionOpen) {
        if (!opening) throw new NimiElectronLocalAppHostError('electron-local-app-renderer-lifecycle-required', false);
        const { scope, generation } = opening;
        if (disposed || scope.closed || scope.generation !== generation) throw new NimiElectronLocalAppHostError('renderer-context-replaced', false);
        const result = await operation();
        const id = result && typeof result === 'object'
          ? subscriptionOpen && 'subscriptionId' in result ? result.subscriptionId
            : 'streamId' in result ? result.streamId : undefined : undefined;
        if (typeof id !== 'string' || !id) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
        const entry: Entry = { host, id, close: () => subscriptionOpen
          ? dispatchElectronLocalAppCommand({ host, command, sender: scope.sender, payload: { action: 'cancel', subscriptionId: id } })
          : write ? host.assetWriteAbort({ streamId: id }) : host.assetReadClose({ streamId: id }) };
        if (disposed || scope.closed || scope.generation !== generation) {
          await Promise.resolve().then(entry.close).catch(() => undefined);
          throw new NimiElectronLocalAppHostError('renderer-context-replaced', false);
        }
        scope.entries.add(entry);
        return result;
      }
      let result: unknown;
      try {
        result = await operation();
        return result;
      } finally {
        const subscriptionEnded = subscription && ((payload.action === 'cancel' && result !== undefined)
          || (result !== null && typeof result === 'object' && 'completed' in result && result.completed === true));
        if (terminalCommands.has(command) || subscriptionEnded) for (const scope of scopes.values()) for (const entry of scope.entries) {
          if (!entry.provider && entry.host === host && entry.id === (subscription ? payload.subscriptionId : payload.streamId)) scope.entries.delete(entry);
        }
      }
    },
    dispose(): void {
      disposed = true;
      for (const scope of [...scopes.values()]) void close(scope);
    },
  };
}
