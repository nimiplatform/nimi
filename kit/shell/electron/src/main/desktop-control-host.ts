import { validateNimiExecutionDiagnostic, type NimiExecutionDiagnostic } from '@nimiplatform/kit/core/sdk-contract';
import { isIntegrationOwnerReasonMetadata } from './integration-owner-errors.js';
import { resolveNimiElectronProtectedLocalBindingPackage } from './local-app-host.js';
import { loadNimiElectronProtectedLocalPackage } from './protected-local-binding-loader.js';
import type { RuntimeGrpcBridgeStream, RuntimeGrpcBridgeStreamHandlers } from './types.js';
import { isNimiElectronBundledAppMethod, type NimiElectronBundledAppId } from './bundled-app-profiles.generated.js';
import {
  isNimiElectronDesktopAccountProductMethod,
  isNimiElectronDesktopMachineProductMethod,
} from './first-party-protected-runtime-profiles.generated.js';

export type DesktopAssetWriteStream = {
  push(frame: Uint8Array): Promise<void>;
  commit(): Promise<Uint8Array>;
  abort(): Promise<void>;
};

type NativeAssetWriter = Omit<DesktopAssetWriteStream, 'commit'> & {
  commit(): Promise<NativeBytesOutcome>;
};

type NativeBytesOutcome =
  | { readonly status: 'ok'; readonly value: unknown }
  | {
      readonly status: 'error';
      readonly reasonCode: unknown;
      readonly retryable: unknown;
      readonly reasonMetadata?: unknown;
      readonly diagnostic?: unknown;
    };

type NativeJsonOutcome =
  | { readonly status: 'ok'; readonly value: unknown }
  | {
      readonly status: 'error';
      readonly reasonCode: unknown;
      readonly retryable: unknown;
      readonly reasonMetadata?: unknown;
      readonly diagnostic?: unknown;
    };

type NativeStreamNextOutcome = {
  readonly status: 'ok' | 'error';
  readonly value?: unknown;
  readonly completed?: unknown;
  readonly reasonCode?: unknown;
  readonly retryable?: unknown;
  readonly reasonMetadata?: unknown;
  readonly diagnostic?: unknown;
};

type NimiElectronDesktopControlUnaryInput = {
  readonly methodId: string;
  readonly requestBytes: Uint8Array;
  readonly timeoutMs?: number;
  readonly requestId?: string;
  readonly signal?: AbortSignal;
};

type NativeFirstPartyProductUnaryInput = {
  readonly methodId: string;
  readonly requestBytes: Uint8Array;
  readonly timeoutMs?: number;
  readonly requestId: string;
};

type NimiElectronDesktopControlClientStreamInput = {
  readonly methodId: string;
  readonly requestFrames: readonly Uint8Array[];
  readonly timeoutMs?: number;
};

export type NimiElectronDesktopControlBinding = {
  readonly desktopAssetWriteOpen: (appId: string, metadata: Uint8Array, artifact?: boolean) => Promise<NativeAssetWriter>;
  readonly desktopImportSelectedModelFile?: (path: string) => Promise<NativeBytesOutcome>;
  readonly desktopMachineProductUnary: (input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
    readonly requestId: string;
  }) => Promise<NativeBytesOutcome>;
  readonly desktopAccountProductUnary: (input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
    readonly requestId: string;
  }) => Promise<NativeBytesOutcome>;
  readonly desktopFirstPartyProductUnaryCancel: (input: {
    readonly requestId: string;
  }) => Promise<NativeJsonOutcome>;
  readonly desktopFirstPartyProductUnaryRelease: (input: {
    readonly requestId: string;
  }) => Promise<NativeJsonOutcome>;
  readonly desktopAccountProductClientStream: (input: {
    readonly methodId: string;
    readonly requestFrames: readonly Uint8Array[];
    readonly timeoutMs?: number;
  }) => Promise<NativeBytesOutcome>;
  readonly desktopMachineProductStreamOpen: (input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }) => Promise<NativeJsonOutcome>;
  readonly desktopAccountProductStreamOpen: (input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }) => Promise<NativeJsonOutcome>;
  readonly desktopFirstPartyProductStreamNext: (input: { readonly streamId: string }) => Promise<NativeStreamNextOutcome>;
  readonly desktopFirstPartyProductStreamClose: (input: { readonly streamId: string }) => Promise<NativeJsonOutcome>;
  readonly desktopBundledAppUnary: (input: {
    readonly appId: NimiElectronBundledAppId;
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
    readonly requestId: string;
  }) => Promise<NativeBytesOutcome>;
  readonly desktopBundledAppClientStream: (input: {
    readonly appId: NimiElectronBundledAppId;
    readonly methodId: string;
    readonly requestFrames: readonly Uint8Array[];
    readonly timeoutMs?: number;
  }) => Promise<NativeBytesOutcome>;
  readonly desktopBundledAppStreamOpen: (input: {
    readonly appId: NimiElectronBundledAppId;
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }) => Promise<NativeJsonOutcome>;
  readonly desktopBundledAppStreamNext: (input: { readonly streamId: string }) => Promise<NativeStreamNextOutcome>;
  readonly desktopBundledAppStreamClose: (input: { readonly streamId: string }) => Promise<NativeJsonOutcome>;
};

/** Main-process-only lifetime of the actual protected native stream. */
export type NimiElectronDesktopControlStream = RuntimeGrpcBridgeStream & {
  /** Native Open settled and its receiver reached EOF or acknowledged Close.
   * Rejection means closure was not confirmed and must block scope rebind. */
  readonly closed: Promise<void>;
};

export type NimiElectronDesktopControlHost = {
  readonly openAssetWriter: (appId: string, metadata: Uint8Array, artifact?: boolean) => Promise<DesktopAssetWriteStream>;
  readonly importSelectedModelFile: (path: string) => Promise<void>;
  readonly machineProductUnary: (input: NimiElectronDesktopControlUnaryInput) => Promise<Uint8Array>;
  readonly accountProductUnary: (input: NimiElectronDesktopControlUnaryInput) => Promise<Uint8Array>;
  readonly machineProductServerStream: (input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }) => NimiElectronDesktopControlStream;
  readonly accountProductServerStream: (input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }) => NimiElectronDesktopControlStream;
  readonly accountProductClientStream: (
    input: NimiElectronDesktopControlClientStreamInput,
  ) => Promise<Uint8Array>;
  readonly bundledAppUnary: (input: NimiElectronDesktopControlUnaryInput & { readonly appId: NimiElectronBundledAppId }) => Promise<Uint8Array>;
  readonly bundledAppServerStream: (input: {
    readonly appId: NimiElectronBundledAppId;
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }) => NimiElectronDesktopControlStream;
  readonly bundledAppClientStream: (
    input: NimiElectronDesktopControlClientStreamInput & { readonly appId: NimiElectronBundledAppId },
  ) => Promise<Uint8Array>;
};

export class NimiElectronDesktopControlHostError extends Error {
  readonly reasonCode: string;
  readonly retryable: boolean;
  readonly reasonMetadata: Readonly<Record<string, string>>;
  readonly diagnostic?: NimiExecutionDiagnostic;

  constructor(
    reasonCode: string,
    retryable: boolean,
    reasonMetadata: Readonly<Record<string, string>> = {},
    diagnostic?: NimiExecutionDiagnostic,
  ) {
    super(reasonCode);
    this.name = 'NimiElectronDesktopControlHostError';
    this.reasonCode = reasonCode;
    this.retryable = retryable;
    this.reasonMetadata = Object.freeze({ ...reasonMetadata });
    this.diagnostic = diagnostic;
  }
}

class ElectronDesktopControlHost implements NimiElectronDesktopControlHost {
  constructor(private readonly binding: NimiElectronDesktopControlBinding) {}

  async importSelectedModelFile(path: string): Promise<void> {
    const importFile = this.binding.desktopImportSelectedModelFile;
    if (typeof importFile !== 'function') {
      throw new NimiElectronDesktopControlHostError('protected-carrier-required', false);
    }
    await this.invokeNative(() => importFile(path));
  }

  async machineProductUnary(input: NimiElectronDesktopControlUnaryInput): Promise<Uint8Array> {
    if (!isNimiElectronDesktopMachineProductMethod(input.methodId, 'unary')) throw untrusted();
    return this.invokeFirstPartyUnary('machine', input, (nativeInput) => this.binding.desktopMachineProductUnary(nativeInput));
  }

  async accountProductUnary(input: NimiElectronDesktopControlUnaryInput): Promise<Uint8Array> {
    if (!isNimiElectronDesktopAccountProductMethod(input.methodId, 'unary')) throw untrusted();
    return this.invokeFirstPartyUnary('account', input, (nativeInput) => this.binding.desktopAccountProductUnary(nativeInput));
  }

  machineProductServerStream(input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }): NimiElectronDesktopControlStream {
    if (!isNimiElectronDesktopMachineProductMethod(input.methodId, 'server_stream')) throw untrusted();
    return new ElectronFirstPartyProductStream(this.binding, input, 'machine');
  }

  accountProductServerStream(input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }): NimiElectronDesktopControlStream {
    if (!isNimiElectronDesktopAccountProductMethod(input.methodId, 'server_stream')) throw untrusted();
    return new ElectronFirstPartyProductStream(this.binding, input, 'account');
  }

  async openAssetWriter(appId: string, metadata: Uint8Array, artifact?: boolean): Promise<DesktopAssetWriteStream> {
    const writer = await this.binding.desktopAssetWriteOpen(appId, metadata, artifact);
    const commit = () => this.invokeNative(() => writer.commit());
    return {
      async push(frame) {
        try {
          await writer.push(frame);
        } catch (error) {
          if (error instanceof Error && error.message === 'stream-closed') await commit();
          throw error;
        }
      },
      commit,
      abort: () => writer.abort(),
    };
  }

  async accountProductClientStream(
    input: NimiElectronDesktopControlClientStreamInput,
  ): Promise<Uint8Array> {
    validateClientStreamInput(input);
    if (!isNimiElectronDesktopAccountProductMethod(input.methodId, 'client_stream')) throw untrusted();
    return this.invokeNative(() => this.binding.desktopAccountProductClientStream(input));
  }

  async bundledAppUnary(input: NimiElectronDesktopControlUnaryInput & { readonly appId: NimiElectronBundledAppId }): Promise<Uint8Array> {
    if (!isNimiElectronBundledAppMethod(input.appId, input.methodId, 'unary')) throw untrusted();
    return this.invokeFirstPartyUnary('bundled-app', input, (nativeInput) => this.binding.desktopBundledAppUnary({ ...nativeInput, appId: input.appId }));
  }

  bundledAppServerStream(input: {
    readonly appId: NimiElectronBundledAppId;
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }): NimiElectronDesktopControlStream {
    if (!isNimiElectronBundledAppMethod(input.appId, input.methodId, 'server_stream')) throw untrusted();
    return new ElectronBundledAvatarStream(this.binding, input);
  }

  async bundledAppClientStream(
    input: NimiElectronDesktopControlClientStreamInput & { readonly appId: NimiElectronBundledAppId },
  ): Promise<Uint8Array> {
    validateClientStreamInput(input);
    if (!isNimiElectronBundledAppMethod(input.appId, input.methodId, 'client_stream')) throw untrusted();
    return this.invokeNative(() => this.binding.desktopBundledAppClientStream(input));
  }

  private async invokeNative(invoke: () => Promise<NativeBytesOutcome>): Promise<Uint8Array> {
    let outcome: NativeBytesOutcome;
    try {
      outcome = await invoke();
    } catch {
      throw untrusted();
    }
    if (outcome?.status === 'error') {
      throw nativeError(outcome);
    }
    if (outcome?.status !== 'ok' || !isUint8Array(outcome.value)) {
      throw untrusted();
    }
    return Uint8Array.from(outcome.value);
  }

  private async invokeFirstPartyUnary(
    owner: 'machine' | 'account' | 'bundled-app',
    input: NimiElectronDesktopControlUnaryInput,
    invoke: (nativeInput: NativeFirstPartyProductUnaryInput) => Promise<NativeBytesOutcome>,
  ): Promise<Uint8Array> {
    const requestId = createFirstPartyUnaryInternalRequestId(owner, input.requestId);
    if (input.signal?.aborted) {
      throw new NimiElectronDesktopControlHostError('runtime-request-canceled', false);
    }
    let cancellationCompletion: Promise<void> | undefined;
    const abort = () => {
      cancellationCompletion ??= this.binding.desktopFirstPartyProductUnaryCancel({ requestId })
        .then(() => undefined, () => undefined);
    };
    input.signal?.addEventListener('abort', abort, { once: true });
    try {
      return await this.invokeNative(() => invoke({
        methodId: input.methodId,
        requestBytes: input.requestBytes,
        timeoutMs: input.timeoutMs,
        requestId,
      }));
    } finally {
      input.signal?.removeEventListener('abort', abort);
      await cancellationCompletion;
      await this.binding.desktopFirstPartyProductUnaryRelease({ requestId }).catch(() => undefined);
    }
  }
}

class LazyElectronDesktopControlHost implements NimiElectronDesktopControlHost {
  private host: NimiElectronDesktopControlHost | undefined;

  importSelectedModelFile(path: string): Promise<void> {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.importSelectedModelFile(path);
  }

  machineProductUnary(input: NimiElectronDesktopControlUnaryInput): Promise<Uint8Array> {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.machineProductUnary(input);
  }

  accountProductUnary(input: NimiElectronDesktopControlUnaryInput): Promise<Uint8Array> {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.accountProductUnary(input);
  }

  machineProductServerStream(input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }): NimiElectronDesktopControlStream {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.machineProductServerStream(input);
  }

  accountProductServerStream(input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }): NimiElectronDesktopControlStream {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.accountProductServerStream(input);
  }

  openAssetWriter(appId: string, metadata: Uint8Array, artifact?: boolean): Promise<DesktopAssetWriteStream> {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.openAssetWriter(appId, metadata, artifact);
  }

  accountProductClientStream(input: NimiElectronDesktopControlClientStreamInput): Promise<Uint8Array> {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.accountProductClientStream(input);
  }

  bundledAppUnary(input: NimiElectronDesktopControlUnaryInput & { readonly appId: NimiElectronBundledAppId }): Promise<Uint8Array> {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.bundledAppUnary(input);
  }

  bundledAppServerStream(input: {
    readonly appId: NimiElectronBundledAppId;
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }): NimiElectronDesktopControlStream {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.bundledAppServerStream(input);
  }

  bundledAppClientStream(input: NimiElectronDesktopControlClientStreamInput & { readonly appId: NimiElectronBundledAppId }): Promise<Uint8Array> {
    this.host ??= new ElectronDesktopControlHost(loadPlatformBinding());
    return this.host.bundledAppClientStream(input);
  }
}

// The closed promise is evidence from native Open/Close, independent of a
// renderer decoder waking its own pending next after cancellation.
class ElectronProtectedProductStream implements NimiElectronDesktopControlStream {
  private cancelled = false;
  private started = false;
  private finished = false;
  private streamId = '';
  private closing: Promise<void> | undefined;
  private resolveClosed!: () => void;
  private rejectClosed!: (error: unknown) => void;
  readonly closed: Promise<void>;

  constructor(
    private readonly nativeOpen: () => Promise<NativeJsonOutcome>,
    private readonly nativeNext: (streamId: string) => Promise<NativeStreamNextOutcome>,
    private readonly nativeClose: (streamId: string) => Promise<NativeJsonOutcome>,
  ) {
    this.closed = new Promise<void>((resolve, reject) => { this.resolveClosed = resolve; this.rejectClosed = reject; });
    // Ordinary stream users need not observe this Host-private barrier; keep
    // rejection available to the formal owner without an unhandled rejection.
    void this.closed.catch(() => undefined);
  }

  start(handlers: RuntimeGrpcBridgeStreamHandlers): void {
    if (this.started) throw untrusted();
    this.started = true;
    if (this.cancelled) { this.confirmClosed(); return; }
    void this.pump(handlers).catch(error => this.failClosed(error));
  }

  cancel(): void {
    this.cancelled = true;
    if (this.finished) return;
    if (!this.started) { this.confirmClosed(); return; }
    if (this.streamId) void this.closeNative().catch(() => undefined);
  }

  private confirmClosed(): void { this.finished = true; this.resolveClosed(); }
  private failClosed(error: unknown): void { this.finished = true; this.rejectClosed(error); }
  private closeNative(): Promise<void> {
    this.closing ??= (async () => {
      const outcome = await this.nativeClose(this.streamId);
      if (outcome.status === 'error') throw nativeError(outcome);
      const value = outcome.value;
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).length !== 1 || typeof (value as { closed?: unknown }).closed !== 'boolean') throw untrusted();
      this.confirmClosed();
    })().catch(error => { this.failClosed(error); throw error; });
    return this.closing;
  }

  private async pump(handlers: RuntimeGrpcBridgeStreamHandlers): Promise<void> {
    let opened: NativeJsonOutcome;
    try { opened = await this.nativeOpen(); }
    catch (error) {
      this.failClosed(error);
      if (!this.cancelled) handlers.onError(error);
      return;
    }
    if (opened.status === 'error') {
      // Native returns this only after its Open has failed without an owned receiver.
      this.confirmClosed();
      if (!this.cancelled) handlers.onError(nativeError(opened));
      return;
    }
    try { this.streamId = readStreamId(opened.value); }
    catch (error) { this.failClosed(error); if (!this.cancelled) handlers.onError(error); return; }
    if (this.cancelled) { await this.closeNative(); return; }
    try {
      while (!this.cancelled) {
        const next = await this.nativeNext(this.streamId);
        if (this.cancelled) return;
        if (next.status === 'error') throw nativeError(next);
        if (next.completed === true) {
          this.confirmClosed();
          handlers.onEnd();
          return;
        }
        if (!isUint8Array(next.value)) throw untrusted();
        handlers.onData(Uint8Array.from(next.value));
      }
    } catch (error) {
      if (!this.cancelled) handlers.onError(error);
    } finally {
      if (!this.finished) await this.closeNative();
    }
  }
}

class ElectronFirstPartyProductStream extends ElectronProtectedProductStream {
  constructor(binding: NimiElectronDesktopControlBinding, input: { readonly methodId: string; readonly requestBytes: Uint8Array; readonly timeoutMs?: number }, profile: 'machine' | 'account') {
    super(
      () => profile === 'machine' ? binding.desktopMachineProductStreamOpen(input) : binding.desktopAccountProductStreamOpen(input),
      streamId => binding.desktopFirstPartyProductStreamNext({ streamId }),
      streamId => binding.desktopFirstPartyProductStreamClose({ streamId }),
    );
  }
}

class ElectronBundledAvatarStream extends ElectronProtectedProductStream {
  constructor(binding: NimiElectronDesktopControlBinding, input: { readonly appId: NimiElectronBundledAppId; readonly methodId: string; readonly requestBytes: Uint8Array; readonly timeoutMs?: number }) {
    super(
      () => binding.desktopBundledAppStreamOpen(input),
      streamId => binding.desktopBundledAppStreamNext({ streamId }),
      streamId => binding.desktopBundledAppStreamClose({ streamId }),
    );
  }
}

export function createNimiElectronDesktopControlHost(): NimiElectronDesktopControlHost {
  return new LazyElectronDesktopControlHost();
}

/** @internal Focused contract-test seam; not re-exported from the public main entrypoint. */
export function createNimiElectronDesktopControlHostForBinding(
  binding: NimiElectronDesktopControlBinding,
): NimiElectronDesktopControlHost {
  return new ElectronDesktopControlHost(validateBinding(binding));
}

export function isElectronDesktopMachineProductMethod(methodId: string, kind: 'unary' | 'server_stream'): boolean {
  return isNimiElectronDesktopMachineProductMethod(methodId, kind);
}

export function isElectronDesktopAccountProductMethod(methodId: string, kind: 'unary' | 'server_stream'): boolean {
  return isNimiElectronDesktopAccountProductMethod(methodId, kind);
}

function loadPlatformBinding(): NimiElectronDesktopControlBinding {
  try {
    const packageName = resolveNimiElectronProtectedLocalBindingPackage(process.platform, process.arch);
    return validateBinding(loadNimiElectronProtectedLocalPackage(packageName));
  } catch (error) {
    if (error instanceof NimiElectronDesktopControlHostError) throw error;
    throw new NimiElectronDesktopControlHostError('protected-carrier-required', false);
  }
}

function validateBinding(value: unknown): NimiElectronDesktopControlBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || typeof (value as Record<string, unknown>).desktopMachineProductUnary !== 'function'
    || typeof (value as Record<string, unknown>).desktopAccountProductUnary !== 'function'
    || typeof (value as Record<string, unknown>).desktopAssetWriteOpen !== 'function'
    || typeof (value as Record<string, unknown>).desktopAccountProductClientStream !== 'function'
    || typeof (value as Record<string, unknown>).desktopFirstPartyProductUnaryCancel !== 'function'
    || typeof (value as Record<string, unknown>).desktopFirstPartyProductUnaryRelease !== 'function'
    || typeof (value as Record<string, unknown>).desktopMachineProductStreamOpen !== 'function'
    || typeof (value as Record<string, unknown>).desktopAccountProductStreamOpen !== 'function'
    || typeof (value as Record<string, unknown>).desktopFirstPartyProductStreamNext !== 'function'
    || typeof (value as Record<string, unknown>).desktopFirstPartyProductStreamClose !== 'function'
    || typeof (value as Record<string, unknown>).desktopBundledAppUnary !== 'function'
    || typeof (value as Record<string, unknown>).desktopBundledAppClientStream !== 'function'
    || typeof (value as Record<string, unknown>).desktopBundledAppStreamOpen !== 'function'
    || typeof (value as Record<string, unknown>).desktopBundledAppStreamNext !== 'function'
    || typeof (value as Record<string, unknown>).desktopBundledAppStreamClose !== 'function') {
    throw untrusted();
  }
  return value as NimiElectronDesktopControlBinding;
}

function validateClientStreamInput(input: NimiElectronDesktopControlClientStreamInput): void {
  const presentation = input.methodId === '/nimi.runtime.v1.RuntimeAgentService/CommitLocalAppAgentPresentation';
  if (!Array.isArray(input.requestFrames) || input.requestFrames.length < (presentation ? 1 : 2)
    || input.requestFrames.length > (presentation ? 96 : 65)
    || input.requestFrames.some((frame) => !(frame instanceof Uint8Array) || frame.byteLength === 0 || frame.byteLength > 1024 * 1024 + 1024)) {
    throw untrusted();
  }
  const size = input.requestFrames.reduce((total, frame) => total + frame.byteLength, 0);
  if (!Number.isSafeInteger(size) || size > (presentation ? 82 : 65) * 1024 * 1024) throw untrusted();
}

function nativeError(value: {
  readonly reasonCode?: unknown;
  readonly retryable?: unknown;
  readonly reasonMetadata?: unknown;
  readonly diagnostic?: unknown;
}): NimiElectronDesktopControlHostError {
  if (typeof value.reasonCode !== 'string' || !isBoundedReasonCode(value.reasonCode)
    || typeof value.retryable !== 'boolean') throw untrusted();
  return new NimiElectronDesktopControlHostError(
    value.reasonCode,
    value.retryable,
    boundedReasonMetadata(value.reasonMetadata, value.reasonCode),
    validateNativeExecutionDiagnostic(value.diagnostic),
  );
}

function validateNativeExecutionDiagnostic(value: unknown): NimiExecutionDiagnostic | undefined {
  if (value === undefined) return undefined;
  return validateNimiExecutionDiagnostic(value, () => {
    throw untrusted();
  });
}


// @nimi-authority: rule.nimi.desktop.bridge-ipc.r016
function boundedReasonMetadata(value: unknown, reasonCode: string): Readonly<Record<string, string>> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw untrusted();
  // @nimi-authority: rule.nimi.runtime.ai-provider.content-refusal-presentation
  const contentRefusal = reasonCode === 'AI_CONTENT_FILTER_BLOCKED' || reasonCode === 'ai-content-filter-blocked';
  const metadata: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'retry_after_seconds') {
      if (reasonCode !== 'AI_PROVIDER_RATE_LIMITED' || typeof entry !== 'string'
        || !/^[1-9]\d{0,4}$/u.test(entry) || Number(entry) > 86400) throw untrusted();
      metadata[key] = entry;
      continue;
    }
    if (key === 'input_format') {
      if (reasonCode !== 'AI_CONNECTOR_INVALID' || entry !== 'mubert-customer-pair-v1') throw untrusted();
      metadata[key] = entry;
      continue;
    }
    if (contentRefusal || ['rule_id', 'failure_stage', 'content_part'].includes(key)) {
      const allowed = key === 'rule_id' ? ['pem-private-key', 'github-classic-pat']
        : key === 'failure_stage' ? ['input', 'output']
          : key === 'content_part' ? ['system', 'message', 'message_part', 'history', 'tool_name', 'tool_arguments', 'tool_result', 'tool_definition', 'tool_schema', 'text_options', 'response_schema', 'text', 'text_item'] : [];
      if (!contentRefusal || typeof entry !== 'string' || !allowed.includes(entry)) throw untrusted();
      metadata[key] = entry;
      continue;
    }
    if (key === 'integration_reason') {
      if (isIntegrationOwnerReasonMetadata(reasonCode, entry)) metadata[key] = entry;
      continue;
    }
    if (!['permission_id', 'permission_reason', 'permission_admission', 'diagnostic_stage',
      'local_development_reason_code', 'local_import_reason', 'policy_reason', 'policy_revision', 'grpc_status_code', 'integration_reason'].includes(key)
      || typeof entry !== 'string'
      || entry.length === 0
      || entry.length > 2048
      || entry.trim() !== entry
      || /[\u0000-\u001f\u007f]/u.test(entry)) throw untrusted();
    metadata[key] = entry;
  }
  return Object.freeze(metadata);
}

function readStreamId(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw untrusted();
  const streamId = (value as Record<string, unknown>).streamId;
  if (typeof streamId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(streamId)) throw untrusted();
  return streamId;
}

function isBoundedReasonCode(value: string): boolean {
  return value.length > 0
    && value.length <= 128
    && /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value);
}

let firstPartyUnaryRequestCounter = 0;

function createFirstPartyUnaryInternalRequestId(
  owner: 'machine' | 'account' | 'bundled-app',
  callerRequestId: string | undefined,
): string {
  const admittedCallerRequestId = typeof callerRequestId === 'string' ? callerRequestId.trim() : '';
  if (admittedCallerRequestId
    && (admittedCallerRequestId.length > 160 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(admittedCallerRequestId))) {
    throw untrusted();
  }
  firstPartyUnaryRequestCounter += 1;
  return `desktop-protected-${owner}-unary-${Date.now()}-${firstPartyUnaryRequestCounter}`;
}

function isUint8Array(value: unknown): value is Uint8Array {
  return Object.prototype.toString.call(value) === '[object Uint8Array]';
}

function untrusted(): NimiElectronDesktopControlHostError {
  return new NimiElectronDesktopControlHostError('runtime-service-untrusted', false);
}
