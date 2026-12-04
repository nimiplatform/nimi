import { loadNimiElectronProtectedLocalPackage } from './protected-local-binding-loader.js';
import {
  NimiElectronLocalAppHostError,
  resolveNimiElectronProtectedLocalBindingPackage,
} from './local-app-host.js';

export interface NimiHarnessJobProcessInput {
  readonly executable: string;
  readonly args: readonly string[];
  readonly workingDirectory: string;
  /** Explicit minimal environment allowlist. Parent environment is never inherited. */
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
}

export interface NimiHarnessJobProcessResult {
  readonly pid: number;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly killed: boolean;
  readonly stdoutBase64: string;
  readonly stderrBase64: string;
  readonly stdoutUtf8: string;
  readonly stderrUtf8: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly activeProcessesRemaining: number;
}

export interface NimiHarnessSpawnedJob {
  readonly jobId: string;
  readonly pid: number;
}

export interface NimiHarnessKillJobResult {
  readonly killed: boolean;
  readonly activeProcessesRemaining: number;
}

export interface NimiHarnessJobOutputChunk {
  readonly stream: 'stdout' | 'stderr';
  readonly dataBase64: string;
}

export interface NimiHarnessJobOutputRead {
  readonly chunks: readonly NimiHarnessJobOutputChunk[];
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly eof: boolean;
}

export interface NimiHarnessJobProcessStatus {
  readonly pid: number;
  readonly activeProcessesRemaining: number;
  readonly exited: boolean;
  readonly exitCode: number | null;
  readonly killed: boolean;
}

export interface NimiHarnessVerifiedPath {
  readonly canonicalWorkspaceRoot: string;
  readonly finalPath: string;
  readonly relativePath: string;
  readonly isDirectory: boolean;
  readonly sizeBytes: number;
  readonly objectId: string;
  readonly nNumberOfLinks: number;
}

export interface NimiHarnessSecureReadResult {
  readonly finalPath: string;
  readonly contentBase64: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly objectId: string;
  readonly nNumberOfLinks: number;
}

export interface NimiHarnessSecureWriteInput {
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly content: Uint8Array;
  readonly preconditionSha256?: string;
  readonly allowCreate?: boolean;
  readonly mustNotExist?: boolean;
  readonly snapshotPath?: string;
  readonly snapshotRoot?: string;
}

export interface NimiHarnessSecureWriteResult {
  readonly finalPath: string;
  readonly sha256: string;
  readonly previousSha256: string | null;
  readonly bytesWritten: number;
  readonly created: boolean;
  readonly snapshotWritten: boolean;
}

export interface NimiHarnessSecureDeleteInput {
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly preconditionSha256?: string;
  readonly snapshotPath?: string;
  readonly snapshotRoot?: string;
}

export interface NimiHarnessSecureDeleteResult {
  readonly finalPath: string;
  readonly previousSha256: string;
  readonly snapshotWritten: boolean;
}

type NativeOutcome =
  | { readonly status: 'ok'; readonly value: unknown }
  | {
      readonly status: 'error';
      readonly reasonCode?: string;
      readonly retryable?: boolean;
      readonly reasonMetadata?: Record<string, string>;
    };

export interface NimiElectronHarnessSecurityBinding {
  harnessRunJobProcess(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessSpawnJobProcess(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessWaitJobProcess(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessKillJobProcess(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessReadJobOutput(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessPollJobProcess(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessListWorkspaceDirectory(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessVerifyWorkspacePath(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessSecureReadFile(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessSecureWriteFile(input: Record<string, unknown>): Promise<NativeOutcome>;
  harnessSecureDeleteFile(input: Record<string, unknown>): Promise<NativeOutcome>;
}

export interface NimiElectronHarnessSecurityHost {
  runJobProcess(input: NimiHarnessJobProcessInput): Promise<NimiHarnessJobProcessResult>;
  spawnJobProcess(input: NimiHarnessJobProcessInput): Promise<NimiHarnessSpawnedJob>;
  waitJobProcess(input: { readonly jobId: string; readonly timeoutMs?: number }): Promise<NimiHarnessJobProcessResult>;
  killJobProcess(input: { readonly jobId: string }): Promise<NimiHarnessKillJobResult>;
  readJobOutput(input: { readonly jobId: string; readonly timeoutMs?: number }): Promise<NimiHarnessJobOutputRead>;
  pollJobProcess(input: { readonly jobId: string; readonly releaseIfExited?: boolean }): Promise<NimiHarnessJobProcessStatus>;
  listWorkspaceDirectory(input: {workspaceRoot: string; relativePath: string}): Promise<{name: string; directory: boolean; size: number; mtimeMs: number}[]>;
  verifyWorkspacePath(input: {
    readonly workspaceRoot: string;
    readonly relativePath: string;
    readonly expectDirectory?: boolean;
  }): Promise<NimiHarnessVerifiedPath>;
  secureReadFile(input: {
    readonly workspaceRoot: string;
    readonly relativePath: string;
    readonly maxBytes?: number;
    readonly offset?: number;
  }): Promise<NimiHarnessSecureReadResult>;
  secureWriteFile(input: NimiHarnessSecureWriteInput): Promise<NimiHarnessSecureWriteResult>;
  secureDeleteFile(input: NimiHarnessSecureDeleteInput): Promise<NimiHarnessSecureDeleteResult>;
}

const REQUIRED_METHODS = [
  'harnessRunJobProcess',
  'harnessSpawnJobProcess',
  'harnessWaitJobProcess',
  'harnessKillJobProcess',
  'harnessReadJobOutput',
  'harnessPollJobProcess',
  'harnessVerifyWorkspacePath',
  'harnessListWorkspaceDirectory',
  'harnessSecureReadFile',
  'harnessSecureWriteFile',
  'harnessSecureDeleteFile',
] as const;

function unwrapOutcome<T>(outcome: NativeOutcome): T {
  if (outcome?.status === 'ok') {
    return outcome.value as T;
  }
  const reasonCode = typeof outcome?.reasonCode === 'string' && outcome.reasonCode
    ? outcome.reasonCode
    : 'host-internal-error';
  const retryable = outcome?.retryable === true;
  const metadata = outcome?.reasonMetadata && typeof outcome.reasonMetadata === 'object'
    ? Object.fromEntries(
        Object.entries(outcome.reasonMetadata).filter(([, v]) => typeof v === 'string'),
      )
    : {};
  throw new NimiElectronLocalAppHostError(reasonCode, retryable, metadata);
}

export interface CreateNimiElectronHarnessSecurityHostOptions {
  readonly injectedBinding?: NimiElectronHarnessSecurityBinding;
  /**
   * True ONLY when verified by the Electron main process (`process.defaultApp === true`)
   * and passed over a private MessagePort to a child `utilityProcess` where `process.defaultApp`
   * is undefined. Packaged apps must always pass `false` (or omit) to preserve `p-napp-037a`.
   */
  readonly allowSourceLocalDevFromMain?: boolean;
}

function isInjectedBinding(
  value: NimiElectronHarnessSecurityBinding | CreateNimiElectronHarnessSecurityHostOptions | undefined,
): value is NimiElectronHarnessSecurityBinding {
  return Boolean(
    value
    && typeof value === 'object'
    && 'harnessRunJobProcess' in value
    && typeof (value as unknown as Record<string, unknown>).harnessRunJobProcess === 'function',
  );
}

function loadBinding(
  options?: CreateNimiElectronHarnessSecurityHostOptions,
): NimiElectronHarnessSecurityBinding {
  const candidate = (options?.injectedBinding ?? loadNimiElectronProtectedLocalPackage(
    resolveNimiElectronProtectedLocalBindingPackage(process.platform, process.arch),
    options?.allowSourceLocalDevFromMain === true
      ? { sourceDefaultAppOverride: true }
      : undefined,
  )) as Record<string, unknown>;
  if (!candidate || typeof candidate !== 'object' || REQUIRED_METHODS.some((m) => typeof candidate[m] !== 'function')) {
    throw new NimiElectronLocalAppHostError('protected-carrier-required', false);
  }
  return candidate as unknown as NimiElectronHarnessSecurityBinding;
}

// @nimi-authority: rule.nimi.harness.assistant.security-gates
/** Host-only native Win32 Job Object and NTFS/POSIX handle-security facade for Harness main/utilityProcess. */
export function createNimiElectronHarnessSecurityHost(
  bindingOrOptions?: NimiElectronHarnessSecurityBinding | CreateNimiElectronHarnessSecurityHostOptions,
): NimiElectronHarnessSecurityHost {
  const options: CreateNimiElectronHarnessSecurityHostOptions | undefined = isInjectedBinding(bindingOrOptions)
    ? { injectedBinding: bindingOrOptions }
    : bindingOrOptions;
  // Eagerly resolve and verify the native security binding so missing/tampered binaries fail closed immediately.
  const resolved = loadBinding(options);
  const host: NimiElectronHarnessSecurityHost = {
    async runJobProcess(input) {
      return unwrapOutcome(await resolved.harnessRunJobProcess({
        executable: input.executable,
        args: [...input.args],
        workingDirectory: input.workingDirectory,
        ...(input.env ? { env: { ...input.env } } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.maxOutputBytes !== undefined ? { maxOutputBytes: input.maxOutputBytes } : {}),
      }));
    },
    async spawnJobProcess(input) {
      return unwrapOutcome(await resolved.harnessSpawnJobProcess({
        executable: input.executable,
        args: [...input.args],
        workingDirectory: input.workingDirectory,
        ...(input.env ? { env: { ...input.env } } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.maxOutputBytes !== undefined ? { maxOutputBytes: input.maxOutputBytes } : {}),
      }));
    },
    async waitJobProcess(input) {
      return unwrapOutcome(await resolved.harnessWaitJobProcess({
        jobId: input.jobId,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      }));
    },
    async killJobProcess(input) {
      return unwrapOutcome(await resolved.harnessKillJobProcess({ jobId: input.jobId }));
    },
    async readJobOutput(input) {
      return unwrapOutcome(await resolved.harnessReadJobOutput({
        jobId: input.jobId,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      }));
    },
    async pollJobProcess(input) {
      return unwrapOutcome(await resolved.harnessPollJobProcess({
        jobId: input.jobId,
        ...(input.releaseIfExited !== undefined ? { releaseIfExited: input.releaseIfExited } : {}),
      }));
    },
    async listWorkspaceDirectory(input) {
      return unwrapOutcome(await resolved.harnessListWorkspaceDirectory({ workspaceRoot: input.workspaceRoot, relativePath: input.relativePath }));
    },
    async verifyWorkspacePath(input) {
      return unwrapOutcome(await resolved.harnessVerifyWorkspacePath({
        workspaceRoot: input.workspaceRoot,
        relativePath: input.relativePath,
        ...(input.expectDirectory !== undefined ? { expectDirectory: input.expectDirectory } : {}),
      }));
    },
    async secureReadFile(input) {
      return unwrapOutcome(await resolved.harnessSecureReadFile({
        workspaceRoot: input.workspaceRoot,
        relativePath: input.relativePath,
        ...(input.offset !== undefined ? {offset: input.offset} : {}),
        ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
      }));
    },
    async secureWriteFile(input) {
      return unwrapOutcome(await resolved.harnessSecureWriteFile({
        workspaceRoot: input.workspaceRoot,
        relativePath: input.relativePath,
        content: Buffer.from(input.content.buffer, input.content.byteOffset, input.content.byteLength),
        ...(input.preconditionSha256 !== undefined ? { preconditionSha256: input.preconditionSha256 } : {}),
        ...(input.allowCreate !== undefined ? { allowCreate: input.allowCreate } : {}),
        ...(input.mustNotExist !== undefined ? { mustNotExist: input.mustNotExist } : {}),
        ...(input.snapshotPath !== undefined ? { snapshotPath: input.snapshotPath } : {}),
        ...(input.snapshotRoot !== undefined ? { snapshotRoot: input.snapshotRoot } : {}),
      }));
    },
    async secureDeleteFile(input) {
      return unwrapOutcome(await resolved.harnessSecureDeleteFile({
        workspaceRoot: input.workspaceRoot,
        relativePath: input.relativePath,
        ...(input.preconditionSha256 !== undefined ? { preconditionSha256: input.preconditionSha256 } : {}),
        ...(input.snapshotPath !== undefined ? { snapshotPath: input.snapshotPath } : {}),
        ...(input.snapshotRoot !== undefined ? { snapshotRoot: input.snapshotRoot } : {}),
      }));
    },
  };
  return Object.freeze(host);
}
