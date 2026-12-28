// SecureWorkspaceExecutionEnv replaces pi-durable's NodeExecutionEnv with all
// 7 v2.1 PC Body Security Gates:
//   Gate 1: Rust Win32 Job Object / POSIX process-group supervision (zero grandchild residue)
//   Gate 2: Handle-level NTFS/POSIX file ops (GetFinalPathNameByHandleW + hardlink read / break-on-write + CAS)
//   Gate 3: Control-plane file wall + shared isSensitivePath() across read/write/edit/delete/grep/glob
//   Gate 4: Free Shell toolchain env inheritance with secret denylist + bounded workspace/cwd .env* canary redaction
//   Gate 6: Overlapping workspace write mutex + persistent pre-write snapshots & conflict-checked restore
//   Gate 7: Redirected Spill directory (2 GiB / 14d recursive LRU) + 256 KiB UTF-8 byte frame ceiling
// Fail-closed invariant (Fork 4): on Windows & macOS, missing native security host NEVER silently falls back.
// @nimi-authority: rule.nimi.harness.assistant.security-gates
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rm, rmdir, stat, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@earendil-works/chord/context';
import {
  err,
  ExecutionError,
  FileError,
  ok,
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  type FileChange,
  type FileInfo,
  type FileListEntry,
  type FileListing,
  type FileWatcher,
  type LineScan,
  type ListFilesOptions,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type TextLine,
  type TextLineReader,
  type WatchTarget,
} from '@earendil-works/pi-durable/env';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import {
  createNimiElectronHarnessSecurityHost,
  type NimiElectronHarnessSecurityBinding,
  type NimiElectronHarnessSecurityHost,
  type NimiHarnessJobProcessStatus,
} from '@nimiplatform/kit/shell/electron/main';
import {
  buildMinimalShellEnv,
  safeGitArgs,
  extractWorkspaceEnvCanarySecrets,
  filterSafeCallerEnvOverrides,
  isControlPlanePath,
  isSensitivePath,
  resolveSafeWorkspacePath,
  StreamingCanaryRedactor,
  truncateUtf8Bytes,
} from './security-policy.js';

export const SPILL_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const SPILL_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const MAX_CONTROL_FRAME_BYTES = 256 * 1024; // 256 KiB (UTF-8 bytes)
export const MAX_SPILL_FILE_BYTES = 64 * 1024 * 1024; // 64 MiB per spill log
const MAX_NATIVE_EXEC_OUTPUT_BYTES = 4 * 1024 * 1024; // 4 MiB unread queue cap per stream
const NATIVE_OUTPUT_READ_WAIT_MS = 250;
const LINGERING_JOB_POLL_INTERVAL_MS = 100;

const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'rev-list',
  'branch',
  'tag',
  'ls-files',
  'ls-tree',
  'blame',
  'shortlog',
  'describe',
  'name-rev',
  'merge-base',
  'cat-file',
  'for-each-ref',
  'show-ref',
  'show-branch',
  'whatchanged',
  'grep',
  'diff-tree',
  'diff-files',
  'diff-index',
  'cherry',
  'count-objects',
  'reflog',
]);

const DENIED_GIT_LONG_FLAGS: readonly string[] = [
  '--config',
  '--config-env',
  '--exec',
  '--exec-path',
  '--upload-pack',
  '--receive-pack',
  '--ext-diff',
  '--textconv',
  '--filters',
  '--output',
  '--no-index',
  '--git-dir',
  '--work-tree',
  '--open-files-in-pager',
  '--paginate',
  '--namespace',
  '--super-prefix',
  '--exclude-from',
  '--exclude-per-directory',
  '--mailmap-file',
  '--ignore-revs-file',
];

const BENIGN_EXACT_GIT_LONG_FLAGS = new Set([
  '--exclude',
  '--exclude-standard',
]);

const SUBCOMMAND_DENIED_LONG_FLAGS: Readonly<Record<string, readonly string[]>> = {
  grep: ['--untracked', '--file'],
  blame: ['--contents'],
  branch: [
    '--delete', '--move', '--copy', '--force', '--set-upstream-to', '--unset-upstream',
    '--track', '--no-track', '--no-list', '--edit-description', '--create-reflog', '--recurse-submodules',
  ],
  tag: [
    '--delete', '--annotate', '--sign', '--local-user', '--force', '--message',
    '--file', '--edit', '--verify', '--create-reflog', '--cleanup', '--no-list', '--trailer',
  ],
  reflog: [
    '--rewrite', '--updateref', '--stale-fix', '--expire', '--expire-unreachable',
  ],
};

const SUBCOMMAND_DENIED_SHORT_CHARS: Readonly<Record<string, readonly string[]>> = {
  grep: ['O', 'f'],
  'ls-files': ['X'],
  blame: ['S'],
  diff: ['O', 'L'],
  log: ['O', 'L'],
  show: ['O', 'L'],
  whatchanged: ['O', 'L'],
  shortlog: ['O', 'L'],
  'diff-tree': ['O', 'L'],
  'diff-files': ['O', 'L'],
  'diff-index': ['O', 'L'],
  reflog: ['O', 'L'],
  branch: ['d', 'D', 'm', 'M', 'c', 'C', 'f', 'u', 't', 'l'],
  tag: ['d', 'a', 's', 'u', 'f', 'm', 'F', 'e', 'v'],
};

const BRANCH_READ_ONLY_BOOLEAN_FLAGS = new Set([
  '--list', '--all', '--remotes', '--verbose', '--quiet', '--show-current',
  '--no-abbrev', '--no-color', '--no-column', '--ignore-case', '--omit-empty',
]);

const BRANCH_READ_ONLY_INLINE_OPT_FLAGS = new Set([
  '--color', '--column', '--abbrev',
]);

const TAG_READ_ONLY_BOOLEAN_FLAGS = new Set([
  '--list', '--no-color', '--no-column', '--ignore-case', '--omit-empty',
]);

const TAG_READ_ONLY_INLINE_OPT_FLAGS = new Set([
  '--color', '--column',
]);

const BRANCH_TAG_READ_ONLY_VALUE_FLAGS = new Set([
  '--format', '--sort', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at',
]);

const BRANCH_READ_ONLY_SHORT_CHARS = new Set(['a', 'r', 'v', 'q', 'i']);

const DENIED_REFLOG_VERBS = new Set(['write', 'delete', 'drop', 'expire']);

const DENIED_GIT_CONFIG_TOKEN_RE = /(?:core\.fsmonitor|core\.hookspath|core\.sshcommand|core\.pager|core\.editor|diff\.external|credential\.helper|protocol\.ext\.allow|fsmonitor)/i;
const GIT_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u;

function matchesDeniedLongFlag(
  flagHead: string,
  deniedFlags: readonly string[],
  benignExact?: ReadonlySet<string>,
): boolean {
  if (!flagHead.startsWith('--') || flagHead === '--') return false;
  if (benignExact?.has(flagHead)) return false;
  // Block both exact names and Git parse-options unambiguous prefix abbreviations (e.g. --open-files, --edit-desc, --textc).
  return deniedFlags.some(denied => denied === flagHead || (flagHead.length >= 3 && denied.startsWith(flagHead)));
}

function stripGitPathspecMagic(token: string): string {
  let current = token;
  for (;;) {
    const longMagic = /^:\([^)]*\)/.exec(current);
    if (longMagic) {
      current = current.slice(longMagic[0].length);
      continue;
    }
    if (/^:[!^/]+/.test(current)) {
      current = current.replace(/^:[!^/]+/, '');
      continue;
    }
    break;
  }
  return current;
}

function extractGitPathCandidates(token: string): string[] {
  const candidates = new Set<string>();
  const addWithMagicStripped = (raw: string) => {
    if (!raw) return;
    candidates.add(raw);
    const stripped = stripGitPathspecMagic(raw);
    if (stripped) candidates.add(stripped);
  };
  addWithMagicStripped(token);
  // Inspect every colon-delimited suffix so index-stage refs (e.g. `:0:.env`, `HEAD:.env`)
  // and magic prefixes (`:(top).env`, `:(icase).ENV`) are all normalized before sensitivity/traversal checks.
  for (let idx = token.indexOf(':'); idx >= 0; idx = token.indexOf(':', idx + 1)) {
    addWithMagicStripped(token.slice(idx + 1));
  }
  return [...candidates];
}

function isSuspiciousGitPathToken(token: string): boolean {
  if (!token) return false;
  for (const candidate of extractGitPathCandidates(token)) {
    if (candidate.startsWith('/') || candidate.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(candidate)) return true;
    if (/^file:/i.test(candidate)) return true;
    // Allow git revision ranges like HEAD~1..HEAD or main...feature while rejecting filesystem .. path traversal.
    const pathParts = candidate.split(/[\\/]/);
    if (pathParts.some(part => part === '..')) return true;
    if (isSensitivePath(candidate)) return true;
  }
  return false;
}

function hasUnsafeGitArg(arg: string, subcommand: string): boolean {
  if (GIT_CONTROL_CHAR_RE.test(arg)) return true;
  const lower = arg.toLowerCase();
  if (DENIED_GIT_CONFIG_TOKEN_RE.test(lower)) return true;

  const eqIndex = arg.indexOf('=');
  const flagHead = eqIndex > 0 ? arg.slice(0, eqIndex).toLowerCase() : lower;
  const flagValue = eqIndex > 0 ? arg.slice(eqIndex + 1) : '';

  if (arg === '-c' || arg.startsWith('-c') || arg === '-o' || arg.startsWith('-o')) return true;
  if (flagHead.startsWith('--')) {
    if (matchesDeniedLongFlag(flagHead, DENIED_GIT_LONG_FLAGS, BENIGN_EXACT_GIT_LONG_FLAGS)) {
      return true;
    }
    const subDeniedLong = SUBCOMMAND_DENIED_LONG_FLAGS[subcommand];
    if (subDeniedLong && matchesDeniedLongFlag(flagHead, subDeniedLong)) {
      return true;
    }
  } else if (arg.startsWith('-') && arg.length > 1) {
    // Inspect bundled short-flag clusters (e.g. `-iOsh`, `-f.env`, `-X/etc/passwd`, `-S.env`, `-O.env`, `-L1,10:.env`).
    const subDeniedShort = SUBCOMMAND_DENIED_SHORT_CHARS[subcommand];
    if (subDeniedShort) {
      const cluster = arg.slice(1);
      for (const deniedChar of subDeniedShort) {
        if (cluster.includes(deniedChar)) return true;
      }
    }
    if (arg.includes(':') && isSuspiciousGitPathToken(arg)) return true;
  }

  if (eqIndex > 0 && flagValue) {
    if (isSuspiciousGitPathToken(flagValue)) return true;
  } else if (!arg.startsWith('-')) {
    if (isSuspiciousGitPathToken(arg)) return true;
  }
  return false;
}

function isReadOnlyBranchOrTagInvocation(subcommand: 'branch' | 'tag', args: readonly string[]): boolean {
  const allowedBooleanFlags = subcommand === 'branch'
    ? BRANCH_READ_ONLY_BOOLEAN_FLAGS
    : TAG_READ_ONLY_BOOLEAN_FLAGS;
  const allowedInlineOptFlags = subcommand === 'branch'
    ? BRANCH_READ_ONLY_INLINE_OPT_FLAGS
    : TAG_READ_ONLY_INLINE_OPT_FLAGS;

  let hasListFlag = false;
  let hasPositionalArg = false;
  let expectFlagValue = false;
  let afterDoubleDash = false;

  for (const arg of args) {
    if (expectFlagValue) {
      // Value-taking flags ALWAYS consume the next token as their value, even if it
      // starts with `-` (e.g. `--format --list evil` treats `--list` as the format
      // string, never as `--list`). Reject `--` as an ambiguous flag value.
      if (arg === '--') return false;
      expectFlagValue = false;
      continue;
    }
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (afterDoubleDash) {
      // Everything after `--` is strictly positional in Git (never a flag).
      hasPositionalArg = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      const head = eqIdx > 0 ? arg.slice(0, eqIdx) : arg;
      if (allowedBooleanFlags.has(head)) {
        if (eqIdx >= 0) return false;
        if (head === '--list') hasListFlag = true;
        continue;
      }
      if (allowedInlineOptFlags.has(head)) {
        // `--color`, `--column`, and `--abbrev` only accept inline `=<value>` in Git, never a separate arg.
        continue;
      }
      if (BRANCH_TAG_READ_ONLY_VALUE_FLAGS.has(head)) {
        if (eqIdx < 0) expectFlagValue = true;
        continue;
      }
      // Strict allowlist: reject all unknown flags, mutating flags, and prefix abbreviations (e.g. `--form`).
      return false;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      const cluster = arg.slice(1);
      if (subcommand === 'branch') {
        for (const ch of cluster) {
          if (!BRANCH_READ_ONLY_SHORT_CHARS.has(ch)) return false;
        }
        continue;
      }
      for (let i = 0; i < cluster.length; i++) {
        const ch = cluster[i]!;
        if (ch === 'l') {
          hasListFlag = true;
          continue;
        }
        if (ch === 'i') {
          continue;
        }
        if (ch === 'n') {
          const rest = cluster.slice(i + 1);
          if (rest.length === 0) {
            expectFlagValue = true;
            break;
          }
          if (/^\d+$/.test(rest)) {
            break;
          }
          return false;
        }
        return false;
      }
      continue;
    }
    hasPositionalArg = true;
  }

  return !hasPositionalArg || hasListFlag;
}

export function isAllowedNonDevExecCommand(command: string | readonly string[]): boolean {
  if (typeof command === 'string' || command.length < 2) return false;
  if (!['git', 'git.exe'].includes(command[0]?.toLowerCase() ?? '')) return false;
  const subcommand = command[1] ?? '';
  // Reject global git flags before subcommand (e.g. -c, -C, --git-dir, --exec-path)
  // as well as mutating subcommands, aliases, and external git-* helpers.
  if (!subcommand || subcommand.startsWith('-') || !READ_ONLY_GIT_SUBCOMMANDS.has(subcommand)) {
    return false;
  }
  const rest = command.slice(2);
  let afterDoubleDash = false;
  for (const arg of rest) {
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (afterDoubleDash) {
      if (GIT_CONTROL_CHAR_RE.test(arg) || isSuspiciousGitPathToken(arg)) return false;
      continue;
    }
    if (hasUnsafeGitArg(arg, subcommand)) return false;
  }
  if (subcommand === 'branch' || subcommand === 'tag') {
    return isReadOnlyBranchOrTagInvocation(subcommand, rest);
  }
  if (subcommand === 'reflog') {
    return isReadOnlyReflogInvocation(rest);
  }
  return true;
}

function isReadOnlyReflogInvocation(args: readonly string[]): boolean {
  // Read-only reflog modes are implicit show, `show`, `list`, and `exists`;
  // reject mutating verbs (`write`, `delete`, `drop`, `expire`) and `--expire*`
  // anywhere before `--` (denied long flags like `--rewrite`/`--updateref`/`--stale-fix`
  // are also caught by SUBCOMMAND_DENIED_LONG_FLAGS.reflog).
  for (const arg of args) {
    if (arg === '--') break;
    const lower = arg.toLowerCase();
    if (lower.startsWith('--expire')) return false;
    if (!arg.startsWith('-') && DENIED_REFLOG_VERBS.has(lower)) return false;
  }
  return true;
}

const lineScanEncoder = new TextEncoder();

function decodedByteLength(text: string): number {
  return text === '' ? 0 : lineScanEncoder.encode(text).length;
}

function scanLineBytes(data: Uint8Array, startLine: number, endLine = Number.POSITIVE_INFINITY): LineScan {
  if (!Number.isSafeInteger(startLine) || startLine < 0 || !(endLine > startLine)) {
    throw new RangeError('Invalid line range');
  }
  if (endLine !== Number.POSITIVE_INFINITY && !Number.isSafeInteger(endLine)) {
    throw new RangeError('Invalid line range');
  }
  const hasBom = data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf;
  let newlines = 0;
  let lineStart = 0;
  let start: number | undefined;
  let end: number | undefined;
  let firstLineEnd: number | undefined;
  let lastLineStart: number | undefined;
  let selectedBytes = 0;
  let firstLineBytes = 0;
  let selectionDecoder: TextDecoder | undefined;
  let firstLineDecoder: TextDecoder | undefined;

  const begin = (pos: number) => {
    start = pos;
    if (startLine === endLine - 1) lastLineStart = pos;
    selectionDecoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });
    firstLineDecoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });
  };
  const endFirstLine = (pos: number) => {
    firstLineEnd = pos;
    if (firstLineDecoder) {
      firstLineBytes += decodedByteLength(firstLineDecoder.decode());
      firstLineDecoder = undefined;
    }
  };
  const endSelection = (pos: number) => {
    end = pos;
    if (selectionDecoder) {
      selectedBytes += decodedByteLength(selectionDecoder.decode());
      selectionDecoder = undefined;
    }
  };
  const feed = (from: number, to: number) => {
    if (hasBom && from < 3) from = Math.min(to, 3);
    if (to <= from) return;
    const slice = data.subarray(from, to);
    if (selectionDecoder) {
      selectedBytes += decodedByteLength(selectionDecoder.decode(slice, { stream: true }));
    }
    if (firstLineDecoder) {
      firstLineBytes += decodedByteLength(firstLineDecoder.decode(slice, { stream: true }));
    }
  };

  if (startLine === 0) begin(0);
  let from = 0;
  for (let index = data.indexOf(0x0a); index !== -1; index = data.indexOf(0x0a, index + 1)) {
    feed(from, index);
    const line = newlines;
    if (line === startLine) endFirstLine(index);
    if (line === endLine - 1) endSelection(index);
    feed(index, index + 1);
    from = index + 1;
    newlines++;
    lineStart = index + 1;
    if (newlines === startLine) begin(lineStart);
    if (newlines === endLine - 1) lastLineStart = lineStart;
  }
  feed(from, data.length);
  const size = data.length;
  if (start === undefined) {
    return {
      newlines,
      start: size,
      end: size,
      firstLineEnd: size,
      lastLineStart: size,
      selectedBytes: 0,
      firstLineBytes: 0,
    };
  }
  if (firstLineEnd === undefined) endFirstLine(size);
  if (end === undefined) endSelection(size);
  return {
    newlines,
    start,
    end: end ?? size,
    firstLineEnd: firstLineEnd ?? size,
    lastLineStart: lastLineStart ?? lineStart,
    selectedBytes,
    firstLineBytes,
  };
}

export interface PreWriteSnapshotRecord {
  readonly snapshotId: string;
  readonly sessionId: string;
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly snapshotPath: string;
  readonly existedBefore: boolean;
  readonly beforeSha256: string | null;
  readonly afterSha256: string | null;
  readonly createdAt: number;
  readonly restoredAt?: number;
}

export interface RecentAiEditRecord {
  readonly relativePath: string;
  readonly isControlPlane: boolean;
  readonly editedAt: number;
}

type PersistedEnvIndex = {
  snapshots: PreWriteSnapshotRecord[];
  recentAiEdits: RecentAiEditRecord[];
};

/**
 * Gate 6: Overlapping canonical workspace write mutex.
 * Allows concurrent reads while serializing writes across identical, ancestor,
 * or descendant paths, and freezes writes after an aborted/timed-out command
 * until the process group confirms zero active descendants.
 */
export class WorkspaceWriteCoordinator {
  private readonly activeLocks = new Map<string, Promise<void>>();
  private readonly frozenCounts = new Map<string, number>();

  private overlaps(a: string, b: string): boolean {
    const normA = resolve(a).toLowerCase();
    const normB = resolve(b).toLowerCase();
    if (normA === normB) return true;
    const prefA = normA.endsWith(sep) ? normA : normA + sep;
    const prefB = normB.endsWith(sep) ? normB : normB + sep;
    return normA.startsWith(prefB) || normB.startsWith(prefA);
  }

  freezeWorkspace(workspaceRoot: string): void {
    const key = resolve(workspaceRoot).toLowerCase();
    this.frozenCounts.set(key, (this.frozenCounts.get(key) ?? 0) + 1);
  }

  unfreezeWorkspace(workspaceRoot: string): void {
    const key = resolve(workspaceRoot).toLowerCase();
    const next = (this.frozenCounts.get(key) ?? 0) - 1;
    if (next <= 0) this.frozenCounts.delete(key);
    else this.frozenCounts.set(key, next);
  }

  isFrozen(workspaceRoot: string): boolean {
    const target = resolve(workspaceRoot).toLowerCase();
    for (const [frozen, count] of this.frozenCounts.entries()) {
      if (count > 0 && this.overlaps(frozen, target)) return true;
    }
    return false;
  }

  async withWriteLock<T>(workspaceRoot: string, fn: () => Promise<T>): Promise<T> {
    const key = resolve(workspaceRoot).toLowerCase();
    if (this.isFrozen(key)) {
      throw new FileError('permission_denied', 'Workspace writes are frozen until active child processes finish terminating.', workspaceRoot);
    }
    for (;;) {
      const blocking: Promise<void>[] = [];
      for (const [held, promise] of this.activeLocks.entries()) {
        if (this.overlaps(held, key)) {
          blocking.push(promise);
        }
      }
      if (blocking.length === 0) break;
      await Promise.all(blocking);
    }
    if (this.isFrozen(key)) {
      throw new FileError('permission_denied', 'Workspace writes are frozen until active child processes finish terminating.', workspaceRoot);
    }
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    this.activeLocks.set(key, gate);
    try {
      return await fn();
    } finally {
      this.activeLocks.delete(key);
      release();
    }
  }
}

export const sharedWorkspaceWriteCoordinator = new WorkspaceWriteCoordinator();

export interface SecureWorkspaceExecutionEnvOptions {
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly explicitDevWorkspace: boolean;
  readonly dataRoot: string;
  readonly securityHost?: NimiElectronHarnessSecurityHost | null;
  readonly writeCoordinator?: WorkspaceWriteCoordinator;
  readonly authorizeSideEffect?: (input: { actionKind: string; relativePath: string; payloadHash: string }) => Promise<void>;
  /**
   * True ONLY when verified by Electron main (`process.defaultApp === true`) and
   * passed to a child `utilityProcess` in source-local-development mode (`p-napp-037a`).
   */
  readonly allowSourceLocalDev?: boolean;
  /**
   * Test-only opt-in allowing non-native Node fs/spawn fallback when running
   * isolated unit tests without the native addon. Production MUST leave false.
   */
  readonly allowInsecureTestFallback?: boolean;
}

function toFileError(error: unknown, path?: string): FileError {
  if (error instanceof FileError) return error;
  const reason = (error as { reasonCode?: unknown })?.reasonCode;
  const msg = error instanceof Error ? error.message : String(error);
  if (reason === 'not-found' || /\bnot-found\b/i.test(msg)) {
    return new FileError('not_found', msg, path);
  }
  return new FileError('permission_denied', msg, path);
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function resolveWindowsPowerShellAbsolutePath(): string {
  const sysRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
  return join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function hasHarnessSecurityExports(candidate: unknown): candidate is NimiElectronHarnessSecurityBinding {
  if (!candidate || typeof candidate !== 'object') return false;
  const record = candidate as Record<string, unknown>;
  return typeof record.harnessRunJobProcess === 'function'
    && typeof record.harnessSpawnJobProcess === 'function'
    && typeof record.harnessWaitJobProcess === 'function'
    && typeof record.harnessKillJobProcess === 'function'
    && typeof record.harnessReadJobOutput === 'function'
    && typeof record.harnessPollJobProcess === 'function'
    && typeof record.harnessListWorkspaceDirectory === 'function'
    && typeof record.harnessVerifyWorkspacePath === 'function'
    && typeof record.harnessSecureReadFile === 'function'
    && typeof record.harnessSecureWriteFile === 'function'
    && typeof record.harnessSecureDeleteFile === 'function';
}

function tryLoadNativeSecurityHost(
  injected?: NimiElectronHarnessSecurityHost | null,
  allowSourceLocalDev = false,
): NimiElectronHarnessSecurityHost | null {
  if (injected !== undefined) return injected;
  if (process.platform !== 'win32' && process.platform !== 'darwin') return null;

  // Prefer Kit's canonical p-napp-037a verified loader: resolves packaged macOS
  // Resources/nimi-native/protected-local, packaged Windows node_modules, and
  // main-verified source-local-development native entries.
  try {
    return createNimiElectronHarnessSecurityHost({
      allowSourceLocalDevFromMain: allowSourceLocalDev,
    });
  } catch {
    if (process.versions.electron && (process.platform === 'darwin' || !allowSourceLocalDev)) return null;
    // Standalone Node tests may load the workspace build.
  }

  const isNodeTest = !process.versions.electron && Boolean(process.env.NODE_TEST_CONTEXT);
  const packageName = process.platform === 'win32'
    ? '@nimiplatform/kit-protected-local-win32-x64'
    : '@nimiplatform/kit-protected-local-darwin-arm64';
  if (!allowSourceLocalDev && process.platform === 'darwin' && !isNodeTest) {
    // Never bypass macOS Resources/nimi-native/protected-local integrity verification in packaged mode.
    return null;
  }
  try {
    const req = createRequire(import.meta.url);
    const loaded = req(packageName) as unknown;
    if (hasHarnessSecurityExports(loaded)) {
      return createNimiElectronHarnessSecurityHost(loaded);
    }
  } catch {
    // Fall through to workspace-built native addon only in source-dev / node --test.
  }

  const isSourceOrTest = allowSourceLocalDev
    || process.execArgv.includes('--test')
    || Boolean(process.env.NODE_TEST_CONTEXT);
  if (!isSourceOrTest) {
    return null;
  }

  const artifact = process.platform === 'win32'
    ? 'nimi_shell_protected_local_node.dll'
    : 'libnimi_shell_protected_local_node.dylib';
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidateDirs = [
    resolve(moduleDir, '../../../kit/shell/protected-local-node/target/windows-production/release'),
    resolve(moduleDir, '../../../kit/shell/protected-local-node/target/debug'),
    resolve(moduleDir, '../../../kit/shell/protected-local-node/target/release'),
  ];
  for (const dir of candidateDirs) {
    const addonPath = join(dir, artifact);
    if (!existsSync(addonPath)) continue;
    try {
      const nativeModule: { exports: Record<string, unknown> } = { exports: {} };
      process.dlopen(nativeModule, addonPath);
      if (hasHarnessSecurityExports(nativeModule.exports)) {
        return createNimiElectronHarnessSecurityHost(nativeModule.exports);
      }
    } catch {
      // Try next build target.
    }
  }
  return null;
}

function extractContextAbortSignal(ctx: Context): AbortSignal | undefined {
  const candidate = ctx as unknown as { abortSignal?: AbortSignal; signal?: AbortSignal };
  return candidate?.abortSignal ?? candidate?.signal;
}

export class SecureWorkspaceExecutionEnv implements ExecutionEnv {
  readonly id: string;
  cwd: string;
  private readonly sessionId: string;
  private readonly workspaceRoot: string;
  private readonly explicitDevWorkspace: boolean;
  private readonly spillDir: string;
  private readonly snapshotDir: string;
  private readonly indexPath: string;
  private readonly nativeHost: NimiElectronHarnessSecurityHost | null;
  private readonly allowInsecureFallback: boolean;
  private readonly coordinator: WorkspaceWriteCoordinator;
  private readonly authorizeSideEffect?: SecureWorkspaceExecutionEnvOptions['authorizeSideEffect'];
  private readonly inner: NodeExecutionEnv;
  private readonly snapshots: PreWriteSnapshotRecord[] = [];
  private readonly recentAiEdits = new Map<string, RecentAiEditRecord>();
  private readonly activeJobIds = new Set<string>();
  private readonly jobDrainStates = new Map<string, {
    drained: boolean;
    activeScopes: number;
    clearFrozenCallbacks: Array<() => void>;
    monitor: {
      timer: ReturnType<typeof setTimeout> | null;
      inFlightPoll: Promise<void> | null;
      stopped: boolean;
    } | null;
  }>();

  constructor(options: SecureWorkspaceExecutionEnvOptions) {
    this.sessionId = options.sessionId;
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.cwd = this.workspaceRoot;
    this.id = `nimi-secure-workspace:${this.workspaceRoot.toLowerCase()}`;
    this.explicitDevWorkspace = options.explicitDevWorkspace;
    this.spillDir = join(resolve(options.dataRoot), 'spill');
    this.snapshotDir = join(resolve(options.dataRoot), 'snapshots', options.sessionId);
    this.indexPath = join(this.snapshotDir, 'index.json');
    this.nativeHost = tryLoadNativeSecurityHost(options.securityHost, Boolean(options.allowSourceLocalDev));
    this.allowInsecureFallback = Boolean(options.allowInsecureTestFallback);
    this.coordinator = options.writeCoordinator ?? sharedWorkspaceWriteCoordinator;
    this.authorizeSideEffect = options.authorizeSideEffect;
    this.inner = new NodeExecutionEnv({ cwd: this.workspaceRoot });
    this.loadPersistedIndexSync();
  }

  private loadPersistedIndexSync(): void {
    try {
      if (!existsSync(this.indexPath)) return;
      const raw = readFileSync(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedEnvIndex>;
      if (Array.isArray(parsed.snapshots)) {
        for (const item of parsed.snapshots) {
          if (item && typeof item.snapshotId === 'string' && typeof item.relativePath === 'string') {
            this.snapshots.push(item);
          }
        }
      }
      if (Array.isArray(parsed.recentAiEdits)) {
        for (const edit of parsed.recentAiEdits) {
          if (edit && typeof edit.relativePath === 'string') {
            this.recentAiEdits.set(edit.relativePath.toLowerCase(), edit);
          }
        }
      }
    } catch {
      // Corrupt or missing snapshot index starts empty without crashing boot.
    }
  }

  private async persistIndex(): Promise<void> {
    await mkdir(this.snapshotDir, { recursive: true, mode: 0o700 });
    const payload: PersistedEnvIndex = {
      snapshots: this.snapshots.slice(-256),
      recentAiEdits: [...this.recentAiEdits.values()].slice(-256),
    };
    const tmpPath = `${this.indexPath}.${randomUUID()}.tmp`;
    await writeFile(tmpPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
    // Atomic rename replacement on POSIX; on Windows unlink+rename or writeFile fallback.
    try {
      const { rename } = await import('node:fs/promises');
      await rename(tmpPath, this.indexPath);
    } catch {
      await writeFile(this.indexPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
      await unlink(tmpPath).catch(() => {});
    }
  }

  private requireNativeHostOrFailClosed(operation: string): NimiElectronHarnessSecurityHost | null {
    if (this.nativeHost) return this.nativeHost;
    if (this.allowInsecureFallback) return null;
    if (process.platform === 'win32' || process.platform === 'darwin') {
      throw new FileError(
        'permission_denied',
        `Native Harness security host is unavailable on ${process.platform}; refusing ${operation} fail-closed.`,
      );
    }
    return null;
  }

  getSnapshots(): readonly PreWriteSnapshotRecord[] {
    return this.snapshots.filter(record => this.inCurrentWorkspace(record));
  }

  private inCurrentWorkspace(record: PreWriteSnapshotRecord): boolean {
    return record.sessionId === this.sessionId
      && relative(this.workspaceRoot, record.absolutePath).split(sep).join('/') === record.relativePath;
  }

  getRecentAiEditedFiles(): readonly RecentAiEditRecord[] {
    return [...this.recentAiEdits.values()].sort((a, b) => b.editedAt - a.editedAt);
  }

  isExplicitDevWorkspace(): boolean {
    return this.explicitDevWorkspace;
  }

  private resolveGuardedPath(rawPath: string, allowSensitive = false): { absolutePath: string; relativePosix: string } {
    const resolved = resolveSafeWorkspacePath(this.workspaceRoot, rawPath);
    if (!allowSensitive && isSensitivePath(resolved.relativePosix, this.workspaceRoot)) {
      throw new FileError('permission_denied', `Access to sensitive file "${resolved.relativePosix}" is blocked by Harness security policy.`, rawPath);
    }
    return resolved;
  }

  private async enforceSpillQuota(pendingBytes = 0): Promise<void> {
    await mkdir(this.spillDir, { recursive: true, mode: 0o700 });
    const now = Date.now();
    const files: { path: string; size: number; mtimeMs: number }[] = [];
    const dirs: string[] = [];
    let totalBytes = 0;

    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          await walk(full);
          dirs.push(full);
          continue;
        }
        if (!entry.isFile()) continue;
        try {
          const info = await stat(full);
          if (now - info.mtimeMs > SPILL_MAX_AGE_MS) {
            await unlink(full).catch(() => {});
            continue;
          }
          files.push({ path: full, size: info.size, mtimeMs: info.mtimeMs });
          totalBytes += info.size;
        } catch {
          // Ignore raced deletions.
        }
      }
    };
    await walk(this.spillDir);

    const budget = Math.max(0, SPILL_MAX_BYTES - Math.max(0, pendingBytes));
    if (totalBytes > budget) {
      files.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const file of files) {
        if (totalBytes <= budget) break;
        await unlink(file.path).catch(() => {});
        totalBytes -= file.size;
      }
    }
    for (const dir of dirs) {
      await rmdir(dir).catch(() => {});
    }
  }

  async restorePreWriteSnapshot(snapshotId: string): Promise<{ restored: boolean; relativePath: string }> {
    const index = this.snapshots.findIndex(item => item.snapshotId === snapshotId && this.inCurrentWorkspace(item));
    if (index < 0) {
      throw new FileError('not_found', `Pre-write snapshot "${snapshotId}" not found.`);
    }
    const record = this.snapshots[index];
    const native = this.requireNativeHostOrFailClosed('restorePreWriteSnapshot');
    return this.coordinator.withWriteLock(this.workspaceRoot, async () => {
      if (record.afterSha256 !== null) {
        let currentSha: string | null = null;
        try {
          if (native) {
            const read = await native.secureReadFile({
              workspaceRoot: this.workspaceRoot,
              relativePath: record.relativePath,
            });
            currentSha = read.sha256;
          } else {
            const bytes = await readFile(record.absolutePath);
            currentSha = sha256Bytes(bytes);
          }
        } catch {
          currentSha = null;
        }
        if (currentSha !== record.afterSha256) {
          throw new FileError(
            'permission_denied',
            `Cannot restore "${record.relativePath}": file was modified after the recorded edit.`,
            record.relativePath,
          );
        }
      } else {
        // File was deleted by AI: verify no new user file now exists at that path before restoring!
        let stillExists = false;
        try {
          if (native) {
            await native.verifyWorkspacePath({
              workspaceRoot: this.workspaceRoot,
              relativePath: record.relativePath,
              expectDirectory: false,
            });
            stillExists = true;
          } else {
            await stat(record.absolutePath);
            stillExists = true;
          }
        } catch {
          stillExists = false;
        }
        if (stillExists) {
          throw new FileError(
            'permission_denied',
            `Cannot restore deleted file "${record.relativePath}": a newer file now exists at this path.`,
            record.relativePath,
          );
        }
      }

      if (!record.existedBefore) {
        if (native) {
          await native.secureDeleteFile({
            workspaceRoot: this.workspaceRoot,
            relativePath: record.relativePath,
            snapshotRoot: this.snapshotDir,
            ...(record.afterSha256 ? { preconditionSha256: record.afterSha256 } : {}),
          });
        } else {
          await unlink(record.absolutePath);
        }
      } else {
        const snapshotBytes = await readFile(record.snapshotPath);
        if (native) {
          await native.secureWriteFile({
            workspaceRoot: this.workspaceRoot,
            relativePath: record.relativePath,
            content: snapshotBytes,
            ...(record.afterSha256 ? { preconditionSha256: record.afterSha256 } : {}),
            allowCreate: true,
            mustNotExist: record.afterSha256 === null,
          });
        } else if (record.afterSha256 === null) {
          await writeFile(record.absolutePath, snapshotBytes, { flag: 'wx' });
        } else {
          await writeFile(record.absolutePath, snapshotBytes);
        }
      }

      this.snapshots[index] = { ...record, restoredAt: Date.now() };
      await this.persistIndex();
      return { restored: true, relativePath: record.relativePath };
    });
  }

  async absolutePath(path: string, _context: Context): Promise<Result<string, FileError>> {
    try {
      const { absolutePath } = this.resolveGuardedPath(path);
      return ok(absolutePath);
    } catch (error) {
      return err(error instanceof FileError ? error : new FileError('permission_denied', String(error), path));
    }
  }

  async joinPath(parts: string[], _context: Context): Promise<Result<string, FileError>> {
    try {
      const joined = join(...parts);
      const { absolutePath } = this.resolveGuardedPath(joined);
      return ok(absolutePath);
    } catch (error) {
      return err(error instanceof FileError ? error : new FileError('permission_denied', String(error)));
    }
  }

  async readBinaryFile(path: string, _context: Context): Promise<Result<Uint8Array, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('readBinaryFile');
      if (native) {
        const res = await native.secureReadFile({
          workspaceRoot: this.workspaceRoot,
          relativePath: relativePosix,
        });
        return ok(Uint8Array.from(Buffer.from(res.contentBase64, 'base64')));
      }
      const bytes = await readFile(absolutePath);
      return ok(Uint8Array.from(bytes));
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async readTextFile(path: string, context: Context): Promise<Result<string, FileError>> {
    const bin = await this.readBinaryFile(path, context);
    if (!bin.ok) return bin;
    return ok(new TextDecoder('utf-8', { fatal: false }).decode(bin.value));
  }

  async readTextLines(path: string, options: { maxLines?: number } | undefined, context: Context): Promise<Result<string[], FileError>> {
    const text = await this.readTextFile(path, context);
    if (!text.ok) return text;
    const lines = text.value.split(/\r?\n/);
    return ok(options?.maxLines !== undefined ? lines.slice(0, options.maxLines) : lines);
  }

  async openTextLineReader(path: string, context: Context): Promise<Result<TextLineReader, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('openTextLineReader');
      if (native) {
        // Read via handle-level native security host so TOCTOU/symlink/hardlink/8.3 checks are atomic.
        const res = await native.secureReadFile({
          workspaceRoot: this.workspaceRoot,
          relativePath: relativePosix,
        });
        const decoded = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.from(res.contentBase64, 'base64'));
        const lines: TextLine[] = [];
        if (decoded.length > 0) {
          let start = 0;
          for (let i = 0; i < decoded.length; i++) {
            if (decoded.charCodeAt(i) === 0x0a) {
              const end = i > start && decoded.charCodeAt(i - 1) === 0x0d ? i - 1 : i;
              lines.push({ text: decoded.slice(start, end), terminated: true });
              start = i + 1;
            }
          }
          if (start < decoded.length) {
            lines.push({ text: decoded.slice(start), terminated: false });
          }
        }
        let idx = 0;
        const reader: TextLineReader = {
          async readLine(_ctx: Context) {
            if (idx >= lines.length) return ok(undefined);
            return ok(lines[idx++]);
          },
          async close(_ctx: Context) { /* memory backed */ },
        };
        return ok(reader);
      }
      return this.inner.openTextLineReader(absolutePath, context);
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  /**
   * Handle-level secure read helper exposed for workspace search tools (grep) so
   * reading candidate files never falls back to racy path-based realpath + open.
   */
  async createImportedFile(path: string, bytes: Uint8Array, authorize?: () => void): Promise<void> {
    const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
    if (bytes.byteLength > 32 * 1024 * 1024 || isControlPlanePath(relativePosix, this.workspaceRoot)) {
      throw new FileError('permission_denied', 'Attachment exceeds the size limit or targets a protected file.', path);
    }
    const native = this.requireNativeHostOrFailClosed('createImportedFile');
    await this.coordinator.withWriteLock(this.workspaceRoot, async () => {
      if (native) {
        authorize?.();
        await native.secureWriteFile({ workspaceRoot: this.workspaceRoot, relativePath: relativePosix, content: bytes,
          allowCreate: true, mustNotExist: true });
        return;
      }
      await mkdir(dirname(absolutePath), { recursive: true, mode: 0o700 });
      authorize?.();
      await writeFile(absolutePath, bytes, { flag: 'wx', mode: 0o600 });
    });
  }

  workspaceBrowsingHost() { return this.requireNativeHostOrFailClosed('workspace browsing'); }

  async readWorkspaceFileSecure(relativePath: string, maxBytes: number): Promise<Uint8Array> {
    const { absolutePath, relativePosix } = this.resolveGuardedPath(relativePath);
    const native = this.requireNativeHostOrFailClosed('readWorkspaceFileSecure');
    if (native) {
      const res = await native.secureReadFile({
        workspaceRoot: this.workspaceRoot,
        relativePath: relativePosix,
        maxBytes,
      });
      return Uint8Array.from(Buffer.from(res.contentBase64, 'base64'));
    }
    const bytes = await readFile(absolutePath);
    if (bytes.byteLength > maxBytes) {
      throw new FileError('invalid', 'File exceeds maximum read limit.', relativePath);
    }
    return Uint8Array.from(bytes);
  }

  async openBinaryReader(path: string, options: { noFollow?: boolean } | undefined, context: Context): Promise<Result<BinaryReader, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('openBinaryReader');
      if (native) {
        const res = await native.secureReadFile({
          workspaceRoot: this.workspaceRoot,
          relativePath: relativePosix,
          maxBytes: 32 * 1024 * 1024,
        });
        const data = Uint8Array.from(Buffer.from(res.contentBase64, 'base64'));
        let mtimeMs = Date.now();
        try {
          mtimeMs = (await stat(absolutePath)).mtimeMs;
        } catch {
          // Use snapshot timestamp if path vanished right after handle read.
        }
        const fileInfoValue: FileInfo = {
          name: basename(absolutePath),
          path: absolutePath,
          kind: 'file',
          size: data.byteLength,
          mtimeMs,
        };
        const reader: BinaryReader = {
          async info(_ctx: Context) {
            return ok({ ...fileInfoValue });
          },
          async read(offset: number, length: number, _ctx: Context) {
            if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) {
              return err(new FileError('invalid', 'Invalid binary read range.', path));
            }
            if (offset >= data.byteLength || length === 0) return ok(new Uint8Array(0));
            const end = Math.min(data.byteLength, offset + length);
            return ok(data.slice(offset, end));
          },
          async scanLines(scanOptions: { startLine: number; endLine?: number }, _ctx: Context) {
            try {
              return ok(scanLineBytes(data, scanOptions.startLine, scanOptions.endLine));
            } catch (scanErr) {
              return err(new FileError('invalid', scanErr instanceof Error ? scanErr.message : String(scanErr), path));
            }
          },
          async close(_ctx: Context) { /* memory backed */ },
        };
        return ok(reader);
      }
      return this.inner.openBinaryReader(absolutePath, { ...options, noFollow: true }, context);
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async writeFile(path: string, content: string | Uint8Array, _context: Context): Promise<Result<void, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('writeFile');
      const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
      const afterSha = sha256Bytes(bytes);

      await this.coordinator.withWriteLock(this.workspaceRoot, async () => {
        await mkdir(this.snapshotDir, { recursive: true, mode: 0o700 });
        if (this.authorizeSideEffect) {
          await this.authorizeSideEffect({ actionKind: 'file_write', relativePath: relativePosix, payloadHash: afterSha });
        }
        const snapshotId = randomUUID();
        const snapshotPath = join(this.snapshotDir, `${snapshotId}.bak`);
        let existedBefore = false;
        let beforeSha: string | null = null;

        if (native) {
          const result = await native.secureWriteFile({
            workspaceRoot: this.workspaceRoot,
            relativePath: relativePosix,
            content: bytes,
            allowCreate: true,
            snapshotPath,
            snapshotRoot: this.snapshotDir,
          });
          existedBefore = !result.created;
          beforeSha = result.previousSha256;
        } else {
          try {
            const prev = await readFile(absolutePath);
            existedBefore = true;
            beforeSha = sha256Bytes(prev);
            await writeFile(snapshotPath, prev);
          } catch {
            existedBefore = false;
            beforeSha = null;
          }
          await mkdir(dirname(absolutePath), { recursive: true });
          await writeFile(absolutePath, bytes);
        }

        this.snapshots.push({
          snapshotId,
          sessionId: this.sessionId,
          relativePath: relativePosix,
          absolutePath,
          snapshotPath,
          existedBefore,
          beforeSha256: beforeSha,
          afterSha256: afterSha,
          createdAt: Date.now(),
        });
        this.recentAiEdits.set(relativePosix.toLowerCase(), {
          relativePath: relativePosix,
          isControlPlane: isControlPlanePath(relativePosix, this.workspaceRoot),
          editedAt: Date.now(),
        });
        await this.persistIndex();
      });

      return ok(undefined);
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async appendFile(path: string, content: string | Uint8Array, context: Context): Promise<Result<void, FileError>> {
    const existing = await this.readBinaryFile(path, context);
    const prev = existing.ok ? existing.value : new Uint8Array(0);
    const next = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    const combined = Buffer.concat([Buffer.from(prev), next]);
    return this.writeFile(path, combined, context);
  }

  async truncateFile(path: string, size: number, context: Context): Promise<Result<void, FileError>> {
    const existing = await this.readBinaryFile(path, context);
    if (!existing.ok) return existing;
    const resized = Buffer.alloc(Math.max(0, size));
    Buffer.from(existing.value).copy(resized, 0, 0, Math.min(existing.value.byteLength, resized.byteLength));
    return this.writeFile(path, resized, context);
  }

  async flushFile(path: string, context: Context): Promise<Result<void, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('flushFile');
      if (native) {
        await native.verifyWorkspacePath({ workspaceRoot: this.workspaceRoot, relativePath: relativePosix, expectDirectory: false });
        return ok(undefined);
      }
      return this.inner.flushFile(absolutePath, context);
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async flushDir(path: string, _context: Context): Promise<Result<void, FileError>> {
    // pi-durable's JSONL store needs a directory durability barrier. Harness
    // uses SQLite WAL and its guarded workspace host exposes no such operation.
    return err(new FileError('not_supported', 'Workspace directory flush is unavailable.', path));
  }

  async renameFile(sourcePath: string, destinationPath: string, context: Context): Promise<Result<void, FileError>> {
    try {
      const src = this.resolveGuardedPath(sourcePath);
      const dst = this.resolveGuardedPath(destinationPath);
      const native = this.requireNativeHostOrFailClosed('renameFile');
      if (native) {
        await this.coordinator.withWriteLock(this.workspaceRoot, async () => {
          if (this.authorizeSideEffect) {
            await this.authorizeSideEffect({
              actionKind: 'file_rename',
              relativePath: dst.relativePosix,
              payloadHash: sha256Bytes(Buffer.from(`${src.relativePosix}->${dst.relativePosix}`)),
            });
          }
          const read = await native.secureReadFile({
            workspaceRoot: this.workspaceRoot,
            relativePath: src.relativePosix,
          });
          const bytes = Buffer.from(read.contentBase64, 'base64');
          await mkdir(this.snapshotDir, { recursive: true, mode: 0o700 });
          const snapshotId = randomUUID();
          const snapshotPath = join(this.snapshotDir, `${snapshotId}.bak`);
          await native.secureWriteFile({
            workspaceRoot: this.workspaceRoot,
            relativePath: dst.relativePosix,
            content: bytes,
            allowCreate: true,
            snapshotPath,
            snapshotRoot: this.snapshotDir,
          });
          await native.secureDeleteFile({
            workspaceRoot: this.workspaceRoot,
            relativePath: src.relativePosix,
            preconditionSha256: read.sha256,
            snapshotRoot: this.snapshotDir,
          });
        });
        return ok(undefined);
      }
      return await this.coordinator.withWriteLock(this.workspaceRoot, async () => {
        if (this.authorizeSideEffect) {
          await this.authorizeSideEffect({
            actionKind: 'file_rename',
            relativePath: dst.relativePosix,
            payloadHash: sha256Bytes(Buffer.from(`${src.relativePosix}->${dst.relativePosix}`)),
          });
        }
        return this.inner.renameFile(src.absolutePath, dst.absolutePath, context);
      });
    } catch (error) {
      return err(toFileError(error, sourcePath));
    }
  }

  async fileInfo(path: string, context: Context): Promise<Result<FileInfo, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('fileInfo');
      if (native) {
        if (!relativePosix) {
          await native.verifyWorkspacePath({ workspaceRoot: this.workspaceRoot, relativePath: '.', expectDirectory: true });
        } else {
          try {
            await native.verifyWorkspacePath({ workspaceRoot: this.workspaceRoot, relativePath: relativePosix, expectDirectory: false });
          } catch (firstErr) {
            const firstReason = (firstErr as { reasonCode?: unknown })?.reasonCode;
            if (firstReason === 'is-directory') {
              await native.verifyWorkspacePath({ workspaceRoot: this.workspaceRoot, relativePath: relativePosix, expectDirectory: true });
            } else {
              throw firstErr;
            }
          }
        }
      }
      return this.inner.fileInfo(absolutePath, context);
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async listDir(path: string, context: Context): Promise<Result<FileInfo[], FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path, true);
      const native = this.requireNativeHostOrFailClosed('listDir');
      if (native) {
        if (context.abortSignal?.aborted) return err(new FileError('aborted', 'Directory read cancelled.'));
        const entries = await native.listWorkspaceDirectory({ workspaceRoot: this.workspaceRoot, relativePath: relativePosix || '.' });
        return ok(entries.filter(entry => !isSensitivePath(join(relativePosix, entry.name), this.workspaceRoot))
          .map(entry => ({ name: entry.name, path: join(absolutePath, entry.name),
            kind: entry.directory ? 'directory' : 'file', size: entry.size, mtimeMs: entry.mtimeMs })));
      }
      const listed = await this.inner.listDir(absolutePath, context);
      if (!listed.ok) return listed;
      return ok(listed.value.filter(item => {
        if (item.kind === 'symlink') return false;
        const rel = relative(this.workspaceRoot, item.path).split(sep).join('/');
        return !isSensitivePath(rel, this.workspaceRoot);
      }));
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async listFiles(path: string, options: ListFilesOptions | undefined, context: Context): Promise<Result<FileListing, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path, true);
      const native = this.requireNativeHostOrFailClosed('listFiles');
      if (native) return err(new FileError('not_supported', 'Use the guarded directory reader for workspace traversal.'));
      const innerEnv: ExecutionEnv = this.inner;
      if (!innerEnv.listFiles) return err(new FileError('not_supported', 'listFiles unavailable'));
      const listed = await innerEnv.listFiles(absolutePath, options, context);
      if (!listed.ok) return listed;
      const prefix = relativePosix ? `${relativePosix}/` : '';
      const filtered: FileListEntry[] = listed.value.entries.filter((entry: FileListEntry) =>
        entry.kind !== 'symlink' && !isSensitivePath(`${prefix}${entry.path}`, this.workspaceRoot),
      );
      return ok({ entries: filtered, truncated: listed.value.truncated });
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path, true);
      const native = this.requireNativeHostOrFailClosed('openDirReader');
      if (native) {
        const result = await this.listDir(absolutePath, context);
        if (!result.ok) return result;
        let entries = result.value;
        let offset = 0;
        return ok({
          async next(maxEntries, ctx) {
            if (ctx.abortSignal?.aborted) return err(new FileError('aborted', 'Directory read cancelled.'));
            if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) return err(new FileError('invalid', 'Invalid directory page size.'));
            const page = entries.slice(offset, offset + maxEntries);
            offset += page.length;
            return ok({ entries: page, done: offset >= entries.length });
          },
          async close() { entries = []; },
        });
      }
      const opened = await this.inner.openDirReader(absolutePath, context);
      if (!opened.ok) return opened;
      const innerReader = opened.value;
      const workspaceRoot = this.workspaceRoot;
      const guarded: DirReader = {
        async next(maxEntries: number, ctx: Context) {
          for (;;) {
            const page = await innerReader.next(maxEntries, ctx);
            if (!page.ok) return page;
            const filtered = page.value.entries.filter(item => {
              if (item.kind === 'symlink') return false;
              const rel = relative(workspaceRoot, item.path).split(sep).join('/');
              return !isSensitivePath(rel, workspaceRoot);
            });
            if (filtered.length > 0 || page.value.done) {
              return ok({ entries: filtered, done: page.value.done });
            }
          }
        },
        close: (ctx: Context) => innerReader.close(ctx),
      };
      return ok(guarded);
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async watch(targets: readonly WatchTarget[], onChange: (change: FileChange) => void, context: Context): Promise<Result<FileWatcher, FileError>> {
    try {
      const native = this.requireNativeHostOrFailClosed('watch');
      const guardedTargets: WatchTarget[] = [];
      for (const target of targets) {
        const resolved = this.resolveGuardedPath(target.path, true);
        if (native) {
          try {
            await native.verifyWorkspacePath({
              workspaceRoot: this.workspaceRoot,
              relativePath: resolved.relativePosix || '.',
              expectDirectory: true,
            });
          } catch (verifyErr) {
            const reason = (verifyErr as { reasonCode?: unknown })?.reasonCode;
            if (reason !== 'not-found' && reason !== 'not-directory') {
              throw verifyErr;
            }
          }
        }
        guardedTargets.push({ ...target, path: resolved.absolutePath });
      }
      const workspaceRoot = this.workspaceRoot;
      const filteredOnChange = (change: FileChange) => {
        if (change.kind !== 'paths') {
          onChange(change);
          return;
        }
        const safePaths = change.paths.filter(p => {
          const rel = relative(workspaceRoot, p).split(sep).join('/');
          return !rel.startsWith('..') && !isSensitivePath(rel, workspaceRoot);
        });
        if (safePaths.length > 0) {
          onChange({ kind: 'paths', paths: safePaths });
        }
      };
      return this.inner.watch(guardedTargets, filteredOnChange, context);
    } catch (error) {
      return err(toFileError(error));
    }
  }

  async canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('canonicalPath');
      if (native) {
        if (!relativePosix) {
          const verifiedRoot = await native.verifyWorkspacePath({
            workspaceRoot: this.workspaceRoot,
            relativePath: '.',
            expectDirectory: true,
          });
          return ok(verifiedRoot.finalPath);
        }
        try {
          const verified = await native.verifyWorkspacePath({
            workspaceRoot: this.workspaceRoot,
            relativePath: relativePosix,
            expectDirectory: false,
          });
          return ok(verified.finalPath);
        } catch (firstErr) {
          const firstReason = (firstErr as { reasonCode?: unknown })?.reasonCode;
          if (firstReason === 'is-directory') {
            const verifiedDir = await native.verifyWorkspacePath({
              workspaceRoot: this.workspaceRoot,
              relativePath: relativePosix,
              expectDirectory: true,
            });
            return ok(verifiedDir.finalPath);
          }
          throw firstErr;
        }
      }
      return this.inner.canonicalPath(absolutePath, context);
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
    try {
      const resolved = resolveSafeWorkspacePath(this.workspaceRoot, path);
      // Never disclose existence of sensitive files such as .env or private keys.
      if (isSensitivePath(resolved.relativePosix, this.workspaceRoot)) {
        return ok(false);
      }
      const native = this.requireNativeHostOrFailClosed('exists');
      if (native) {
        if (!resolved.relativePosix) {
          await native.verifyWorkspacePath({ workspaceRoot: this.workspaceRoot, relativePath: '.', expectDirectory: true });
          return ok(true);
        }
        try {
          await native.verifyWorkspacePath({ workspaceRoot: this.workspaceRoot, relativePath: resolved.relativePosix, expectDirectory: false });
          return ok(true);
        } catch (firstErr) {
          const reason = (firstErr as { reasonCode?: unknown })?.reasonCode;
          if (reason === 'not-found') return ok(false);
          if (reason === 'is-directory') {
            await native.verifyWorkspacePath({ workspaceRoot: this.workspaceRoot, relativePath: resolved.relativePosix, expectDirectory: true });
            return ok(true);
          }
          throw firstErr;
        }
      }
      return this.inner.exists(resolved.absolutePath, context);
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async createDir(path: string, options: { recursive?: boolean } | undefined, context: Context): Promise<Result<void, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('createDir');
      if (native) {
        // New parents are created by the authorized native write while anchored.
        // A standalone directory mutation has no grant in the Body protocol.
        await native.verifyWorkspacePath({ workspaceRoot: this.workspaceRoot, relativePath: relativePosix || '.', expectDirectory: true });
        return ok(undefined);
      }
      return await this.coordinator.withWriteLock(this.workspaceRoot, async () => {
        // Walk every existing ancestor segment from workspaceRoot downward and reject symlinks/reparse points.
        const segments = relativePosix ? relativePosix.split('/') : [];
        let cursor = this.workspaceRoot;
        for (let i = 0; i < segments.length; i++) {
          cursor = join(cursor, segments[i]!);
          try {
            const info = await lstat(cursor);
            if (info.isSymbolicLink()) {
              throw new FileError('permission_denied', `Refusing createDir across symlink segment "${segments.slice(0, i + 1).join('/')}".`, path);
            }
          } catch (statErr) {
            if ((statErr as NodeJS.ErrnoException)?.code === 'ENOENT') break;
            throw statErr;
          }
        }
        return this.inner.createDir(absolutePath, options, context);
      });
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async remove(path: string, options: { recursive?: boolean; force?: boolean } | undefined, _context: Context): Promise<Result<void, FileError>> {
    try {
      const { absolutePath, relativePosix } = this.resolveGuardedPath(path);
      const native = this.requireNativeHostOrFailClosed('remove');
      if (native && options?.recursive) throw new FileError('permission_denied', 'Recursive removal requires individual file authorizations.', path);
      await this.coordinator.withWriteLock(this.workspaceRoot, async () => {
        if (this.authorizeSideEffect) {
          await this.authorizeSideEffect({
            actionKind: 'file_delete',
            relativePath: relativePosix,
            payloadHash: sha256Bytes(Buffer.from(relativePosix)),
          });
        }
        await mkdir(this.snapshotDir, { recursive: true, mode: 0o700 });
        const snapshotId = randomUUID();
        const snapshotPath = join(this.snapshotDir, `${snapshotId}.bak`);
        if (native) {
          const del = await native.secureDeleteFile({
            workspaceRoot: this.workspaceRoot,
            relativePath: relativePosix,
            snapshotPath,
            snapshotRoot: this.snapshotDir,
          });
          this.snapshots.push({
            snapshotId,
            sessionId: this.sessionId,
            relativePath: relativePosix,
            absolutePath,
            snapshotPath,
            existedBefore: true,
            beforeSha256: del.previousSha256,
            afterSha256: null,
            createdAt: Date.now(),
          });
          await this.persistIndex();
        } else {
          try {
            const info = await stat(absolutePath);
            if (info.isFile()) {
              const prev = await readFile(absolutePath);
              await writeFile(snapshotPath, prev);
              this.snapshots.push({
                snapshotId,
                sessionId: this.sessionId,
                relativePath: relativePosix,
                absolutePath,
                snapshotPath,
                existedBefore: true,
                beforeSha256: sha256Bytes(prev),
                afterSha256: null,
                createdAt: Date.now(),
              });
              await this.persistIndex();
            }
          } catch {
            // File may already be missing when force=true.
          }
          await rm(absolutePath, { recursive: options?.recursive ?? false, force: options?.force ?? false });
        }
      });
      return ok(undefined);
    } catch (error) {
      return err(error instanceof FileError ? error : new FileError('permission_denied', error instanceof Error ? error.message : String(error), path));
    }
  }

  /** Gate 7: Redirect all temp directories strictly into `<dataRoot>/spill/` (never os.tmpdir()). */
  async createTempDir(prefix: string | undefined, _context: Context): Promise<Result<string, FileError>> {
    try {
      await this.enforceSpillQuota();
      const safePrefix = (prefix ?? 'dir-').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 32);
      const dirPath = join(this.spillDir, `${safePrefix}${randomUUID()}`);
      await mkdir(dirPath, { recursive: true, mode: 0o700 });
      return ok(dirPath);
    } catch (error) {
      return err(new FileError('unknown', String(error)));
    }
  }

  /** Gate 7: Redirect all temp spill files strictly into `<dataRoot>/spill/` with 2 GiB / 14d recursive LRU. */
  async createTempFile(options: { prefix?: string; suffix?: string } | undefined, _context: Context): Promise<Result<string, FileError>> {
    try {
      await this.enforceSpillQuota();
      const safePrefix = (options?.prefix ?? 'spill-').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 32);
      const safeSuffix = (options?.suffix ?? '.log').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 16);
      const filePath = join(this.spillDir, `${safePrefix}${randomUUID()}${safeSuffix}`);
      await writeFile(filePath, new Uint8Array(0), { mode: 0o600 });
      return ok(filePath);
    } catch (error) {
      return err(new FileError('unknown', String(error)));
    }
  }

  /**
   * Gates 1 & 4: Executes an approved shell/process command inside a supervised
   * OS Job Object (Win32) or POSIX process group, enforcing:
   *   - Explicit dev workspace required for string shell AND interpreter array commands
   *   - Fail-closed when native Job Object / process-group host is unavailable on Windows/macOS
   *   - inheritEnv: false (strict minimal environment allowlist + safe caller subset only)
   *   - Recursive .env* secret canary extraction & cross-chunk redaction wiped on exit
   *   - pi-durable timeout is in SECONDS -> converted to ms; uses context.abortSignal
   *   - Workspace write freeze on abort/timeout until ActiveProcesses == 0
   */
  async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const isStringShell = typeof command === 'string';
    if (!isStringShell && command.length === 0) {
      return err(new ExecutionError('spawn_error', 'Command must not be empty.'));
    }
    // Closed non-dev allowlist: outside an explicitly bound dev workspace, block ALL shell
    // strings and non-allowlisted executables (only read-only git inspection without -c/-C/etc.).
    if (!this.explicitDevWorkspace && !isAllowedNonDevExecCommand(command)) {
      return err(new ExecutionError('shell_unavailable', 'Free shell and process execution are only permitted inside an explicitly bound development workspace.'));
    }

    let native: NimiElectronHarnessSecurityHost | null;
    try {
      native = this.requireNativeHostOrFailClosed('exec');
    } catch (error) {
      return err(new ExecutionError('shell_unavailable', error instanceof Error ? error.message : String(error)));
    }

    let execCwd: string;
    try {
      execCwd = options?.cwd ? resolveSafeWorkspacePath(this.workspaceRoot, options.cwd).absolutePath : this.workspaceRoot;
    } catch (error) {
      return err(new ExecutionError('spawn_error', error instanceof Error ? error.message : String(error)));
    }

    const minimalEnv: Record<string, string> = { ...buildMinimalShellEnv() };
    const setEnvCaseInsensitive = (entries: Record<string, string>) => {
      for (const [k, v] of Object.entries(entries)) {
        const upper = k.toUpperCase();
        for (const existing of Object.keys(minimalEnv)) {
          if (existing.toUpperCase() === upper) delete minimalEnv[existing];
        }
        minimalEnv[k] = v;
      }
    };
    setEnvCaseInsensitive(filterSafeCallerEnvOverrides(options?.env));
    setEnvCaseInsensitive({
      PAGER: 'cat',
      GIT_PAGER: 'cat',
      GIT_TERMINAL_PROMPT: '0',
    });

    const commandSummary = isStringShell ? command : command.join(' ');
    // Gate 4 Layer 3: Extract bounded workspace-root / cwd-ancestry .env* canary secrets in memory; wipe in finally!
    const canarySecrets = await extractWorkspaceEnvCanarySecrets(this.workspaceRoot, execCwd);
    // pi-durable ShellExecOptions.timeout is specified in SECONDS (convert to ms cleanly!).
    const timeoutSeconds = typeof options?.timeout === 'number' && Number.isFinite(options.timeout) && options.timeout > 0
      ? options.timeout
      : 120;
    const timeoutMs = Math.max(100, Math.min(Math.round(timeoutSeconds * 1000), 600_000));

    try {
      const { executable, args } = isStringShell
        ? (process.platform === 'win32'
          ? {
            executable: resolveWindowsPowerShellAbsolutePath(),
            args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`],
          }
          : { executable: '/bin/sh', args: ['-c', command] })
        : {
          executable: process.platform === 'win32' && /^(?:powershell(?:\.exe)?)$/i.test(command[0] ?? '')
            ? resolveWindowsPowerShellAbsolutePath()
            : command[0],
          args: ['git', 'git.exe'].includes(command[0]?.toLowerCase() ?? '') ? safeGitArgs(command.slice(1)) : command.slice(1),
        };

      if (this.authorizeSideEffect) {
        try {
          await this.authorizeSideEffect({
            actionKind: 'shell_exec',
            relativePath: relative(this.workspaceRoot, execCwd) || '.',
            payloadHash: sha256Bytes(Buffer.from(commandSummary, 'utf8')),
          });
        } catch (error) {
          return err(new ExecutionError('spawn_error', error instanceof Error ? error.message : String(error)));
        }
      }
      if (native) {
        let spawned;
        try {
          spawned = await native.spawnJobProcess({
            executable,
            args,
            workingDirectory: execCwd,
            env: minimalEnv,
            timeoutMs,
            maxOutputBytes: MAX_NATIVE_EXEC_OUTPUT_BYTES,
          });
        } catch (spawnErr) {
          return err(new ExecutionError('spawn_error', spawnErr instanceof Error ? spawnErr.message : String(spawnErr)));
        }
        this.activeJobIds.add(spawned.jobId);
        const jobDrainState = this.getOrCreateJobDrainState(spawned.jobId);
        jobDrainState.activeScopes += 1;
        let aborted = false;
        let workspaceFrozenByJob = false;
        let keepJobActiveAfterExec = false;
        let waitSettled = false;
        const releaseNativeJobIfDrained = () => {
          try {
            void native!.pollJobProcess({ jobId: spawned.jobId, releaseIfExited: true }).catch(() => {});
          } catch {
            // Best-effort native registry cleanup; never block unfreeze.
          }
        };
        const clearFrozen = () => {
          if (workspaceFrozenByJob) {
            workspaceFrozenByJob = false;
            this.coordinator.unfreezeWorkspace(this.workspaceRoot);
          }
        };
        const markFrozen = () => {
          if (this.isJobDrained(spawned.jobId)) {
            clearFrozen();
            return;
          }
          if (!workspaceFrozenByJob) {
            workspaceFrozenByJob = true;
            this.coordinator.freezeWorkspace(this.workspaceRoot);
            this.registerJobClearFrozen(spawned.jobId, clearFrozen);
          }
        };
        const onAbort = () => {
          aborted = true;
          markFrozen();
          void native!.killJobProcess({ jobId: spawned.jobId })
            .then(killRes => {
              if (killRes && killRes.activeProcessesRemaining === 0) {
                if (waitSettled) {
                  releaseNativeJobIfDrained();
                }
                this.confirmJobDrained(spawned.jobId);
              }
            })
            .catch(() => {});
        };
        const abortSignal = extractContextAbortSignal(context);
        if (abortSignal?.aborted) {
          onAbort();
        } else {
          abortSignal?.addEventListener('abort', onAbort, { once: true });
        }

        const stdoutDecoder = new TextDecoder('utf-8', { fatal: false });
        const stderrDecoder = new TextDecoder('utf-8', { fatal: false });
        const stdoutRedactor = new StreamingCanaryRedactor(canarySecrets);
        const stderrRedactor = new StreamingCanaryRedactor(canarySecrets);
        let callbackError: unknown;
        let nativeStdoutTruncated = false;
        let nativeStderrTruncated = false;

        const spillConfig = options?.spill;
        const pendingSpillParts: string[] = [];
        let totalObservedBytes = 0;
        let totalNewlines = 0;
        let lastObservedCharWasNewline = true;
        let spillActivated = false;
        let spillPath: string | undefined;
        let spillHandle: FileHandle | null = null;
        let spillBytesWritten = 0;
        let spillFileTruncated = false;
        let spillWriteError: string | null = null;
        let spillWriteChain: Promise<void> = Promise.resolve();

        const formatSpillWriteError = (error: unknown): string => {
          const code = (error as NodeJS.ErrnoException | null)?.code;
          if (typeof code === 'string' && code.length > 0) return code;
          if (error instanceof Error && error.message) return error.message;
          return 'write-failed';
        };

        const writeBufferFullyToSpill = async (buf: Buffer): Promise<void> => {
          if (!spillHandle || buf.byteLength === 0) return;
          let offset = 0;
          while (offset < buf.byteLength) {
            const { bytesWritten } = await spillHandle.write(buf, offset, buf.byteLength - offset);
            if (!Number.isFinite(bytesWritten) || bytesWritten <= 0) {
              throw new Error('short-write');
            }
            offset += bytesWritten;
            spillBytesWritten += bytesWritten;
          }
        };

        const writeTextToSpillHandle = async (text: string): Promise<void> => {
          if (!text || !spillHandle || spillFileTruncated || spillWriteError !== null) return;
          const remaining = MAX_SPILL_FILE_BYTES - spillBytesWritten;
          if (remaining <= 0) {
            spillFileTruncated = true;
            return;
          }
          const buf = Buffer.from(text, 'utf8');
          if (buf.byteLength <= remaining) {
            await writeBufferFullyToSpill(buf);
            return;
          }
          const clipped = truncateUtf8Bytes(text, remaining, false);
          if (clipped) {
            await writeBufferFullyToSpill(Buffer.from(clipped, 'utf8'));
          }
          spillFileTruncated = true;
        };

        const closeSpillHandle = async (): Promise<boolean> => {
          const handle = spillHandle;
          if (!handle) return false;
          spillHandle = null;
          await handle.close().catch(() => {});
          return true;
        };

        const activateSpillStreaming = (initialParts: string[], initialBytes: number): void => {
          if (spillActivated) return;
          spillActivated = true;
          spillWriteChain = spillWriteChain.then(async () => {
            try {
              await this.enforceSpillQuota(initialBytes);
              const temp = await this.createTempFile({ prefix: 'exec-', suffix: '.log' }, context);
              if (!temp.ok) {
                spillWriteError = temp.error.message || 'create-temp-failed';
                return;
              }
              spillHandle = await open(temp.value, 'a+', 0o600);
              spillPath = temp.value;
              for (const part of initialParts) {
                await writeTextToSpillHandle(part);
              }
            } catch (error) {
              spillWriteError = formatSpillWriteError(error);
            }
          });
        };

        const queueSpillPiece = (piece: string): void => {
          if (!spillConfig || !piece) return;
          const pieceBytes = Buffer.byteLength(piece, 'utf8');
          totalObservedBytes += pieceBytes;
          for (let i = 0; i < piece.length; i += 1) {
            if (piece.charCodeAt(i) === 10) totalNewlines += 1;
          }
          lastObservedCharWasNewline = piece.charCodeAt(piece.length - 1) === 10;

          if (!spillActivated) {
            pendingSpillParts.push(piece);
            const exceededBytes = totalObservedBytes > spillConfig.afterBytes;
            const exceededLines = typeof spillConfig.afterLines === 'number' && totalNewlines > spillConfig.afterLines;
            if (exceededBytes || exceededLines) {
              const initialParts = pendingSpillParts.splice(0);
              activateSpillStreaming(initialParts, totalObservedBytes);
            }
          } else if (!spillFileTruncated && spillWriteError === null) {
            spillWriteChain = spillWriteChain.then(async () => {
              if (spillWriteError !== null) return;
              try {
                await writeTextToSpillHandle(piece);
              } catch (error) {
                spillWriteError = formatSpillWriteError(error);
              }
            });
          }
        };

        const emitOutputFrames = (stream: 'stdout' | 'stderr', piece: string): void => {
          if (!piece || !options?.onOutput || callbackError !== undefined) return;
          if (Buffer.byteLength(piece, 'utf8') <= MAX_CONTROL_FRAME_BYTES) {
            try {
              options.onOutput(piece, context, { stream });
            } catch (error) {
              callbackError = error;
            }
            return;
          }
          let rest = piece;
          while (rest.length > 0 && callbackError === undefined) {
            const frame = truncateUtf8Bytes(rest, MAX_CONTROL_FRAME_BYTES, false);
            if (!frame) break;
            try {
              options.onOutput(frame, context, { stream });
            } catch (error) {
              callbackError = error;
              break;
            }
            rest = rest.slice(frame.length);
          }
        };

        const emitSanitized = (stream: 'stdout' | 'stderr', piece: string): void => {
          if (!piece) return;
          queueSpillPiece(piece);
          emitOutputFrames(stream, piece);
        };

        const pushRawBytes = (stream: 'stdout' | 'stderr', raw: Uint8Array): void => {
          if (raw.byteLength === 0) return;
          const decoder = stream === 'stdout' ? stdoutDecoder : stderrDecoder;
          const redactor = stream === 'stdout' ? stdoutRedactor : stderrRedactor;
          const decoded = decoder.decode(raw, { stream: true });
          if (!decoded) return;
          emitSanitized(stream, redactor.push(decoded));
        };

        const flushStreams = (): void => {
          const tailDecodedOut = stdoutDecoder.decode();
          if (tailDecodedOut) emitSanitized('stdout', stdoutRedactor.push(tailDecodedOut));
          emitSanitized('stdout', stdoutRedactor.flush());

          const tailDecodedErr = stderrDecoder.decode();
          if (tailDecodedErr) emitSanitized('stderr', stderrRedactor.push(tailDecodedErr));
          emitSanitized('stderr', stderrRedactor.flush());
        };

        let stopStreamLoop = false;
        const streamLoop = (async () => {
          for (;;) {
            if (stopStreamLoop) break;
            let batch;
            try {
              batch = await native!.readJobOutput({
                jobId: spawned.jobId,
                timeoutMs: NATIVE_OUTPUT_READ_WAIT_MS,
              });
            } catch {
              break;
            }
            if (batch.stdoutTruncated) nativeStdoutTruncated = true;
            if (batch.stderrTruncated) nativeStderrTruncated = true;
            for (const chunk of batch.chunks) {
              if (!chunk.dataBase64) continue;
              pushRawBytes(chunk.stream, Buffer.from(chunk.dataBase64, 'base64'));
            }
            if (spillActivated) {
              await spillWriteChain;
            }
            if (batch.eof || (stopStreamLoop && batch.chunks.length === 0)) break;
          }
        })();

        try {
          let result;
          try {
            result = await native.waitJobProcess({ jobId: spawned.jobId, timeoutMs });
            waitSettled = true;
          } catch (waitErr) {
            waitSettled = true;
            stopStreamLoop = true;
            await streamLoop.catch(() => {});
            if (!this.isJobDrained(spawned.jobId)) {
              markFrozen();
              keepJobActiveAfterExec = true;
              this.watchLingeringJobUntilDrained(native, spawned.jobId, clearFrozen);
            } else {
              clearFrozen();
              if ((waitErr as { reasonCode?: unknown })?.reasonCode !== 'not-found') {
                releaseNativeJobIfDrained();
              }
            }
            return err(new ExecutionError(
              'unknown',
              waitErr instanceof Error ? waitErr.message : String(waitErr),
              waitErr instanceof Error ? waitErr : undefined,
            ));
          }

          if (result.stdoutTruncated) nativeStdoutTruncated = true;
          if (result.stderrTruncated) nativeStderrTruncated = true;

          if (result.activeProcessesRemaining > 0) {
            if (!this.isJobDrained(spawned.jobId)) {
              markFrozen();
              keepJobActiveAfterExec = true;
              this.watchLingeringJobUntilDrained(native, spawned.jobId, clearFrozen);
            } else {
              clearFrozen();
              releaseNativeJobIfDrained();
            }
            stopStreamLoop = true;
          } else {
            this.confirmJobDrained(spawned.jobId);
            clearFrozen();
          }

          await streamLoop;

          const feedLeftoverBase64 = (stream: 'stdout' | 'stderr', b64: string): void => {
            if (!b64) return;
            const buf = Buffer.from(b64, 'base64');
            const SLICE_BYTES = 64 * 1024;
            for (let offset = 0; offset < buf.byteLength; offset += SLICE_BYTES) {
              pushRawBytes(stream, buf.subarray(offset, Math.min(offset + SLICE_BYTES, buf.byteLength)));
            }
          };
          feedLeftoverBase64('stdout', result.stdoutBase64);
          feedLeftoverBase64('stderr', result.stderrBase64);
          flushStreams();

          if (spillConfig && !spillActivated && totalObservedBytes > 0) {
            const finalLines = totalNewlines + (lastObservedCharWasNewline ? 0 : 1);
            if (
              totalObservedBytes > spillConfig.afterBytes
              || (typeof spillConfig.afterLines === 'number' && finalLines > spillConfig.afterLines)
            ) {
              const initialParts = pendingSpillParts.splice(0);
              activateSpillStreaming(initialParts, totalObservedBytes);
            }
          }
          await spillWriteChain;

          const appendSpillNotice = async (notice: string): Promise<void> => {
            if (!spillHandle) return;
            const buf = Buffer.from(notice, 'utf8');
            try {
              await writeBufferFullyToSpill(buf);
              return;
            } catch {
              // If the file cannot grow (e.g. RLIMIT_FSIZE / EFBIG / ENOSPC), stamp
              // the incomplete notice in place within existing bytes when possible
              // so the log file never silently masquerades as complete output.
            }
            if (!spillPath) return;
            let patchHandle: FileHandle | null = null;
            try {
              // Reopen r+ (without O_APPEND) so positional pwrite stays within the
              // existing file size ceiling.
              patchHandle = await open(spillPath, 'r+');
              const actualSize = (await patchHandle.stat()).size;
              if (actualSize < buf.byteLength) return;
              const pos = actualSize - buf.byteLength;
              let writtenTotal = 0;
              while (writtenTotal < buf.byteLength) {
                const { bytesWritten } = await patchHandle.write(
                  buf,
                  writtenTotal,
                  buf.byteLength - writtenTotal,
                  pos + writtenTotal,
                );
                if (!Number.isFinite(bytesWritten) || bytesWritten <= 0) break;
                writtenTotal += bytesWritten;
              }
            } catch {
              // Best-effort stamp; terminal stream still carries the explicit warning.
            } finally {
              await patchHandle?.close().catch(() => {});
            }
          };

          if (nativeStdoutTruncated || nativeStderrTruncated) {
            const streams = [
              nativeStdoutTruncated ? 'stdout' : null,
              nativeStderrTruncated ? 'stderr' : null,
            ].filter(Boolean).join('/');
            const notice = `\n[nimi-harness] Output truncated (${streams}): earlier unread bytes were dropped after exceeding the ${Math.round(MAX_NATIVE_EXEC_OUTPUT_BYTES / (1024 * 1024))} MiB native buffer limit; trailing output was preserved.\n`;
            emitOutputFrames('stderr', notice);
            await appendSpillNotice(notice);
          }

          if (spillFileTruncated) {
            const notice = `\n[nimi-harness] Spill log truncated after reaching the ${Math.round(MAX_SPILL_FILE_BYTES / (1024 * 1024))} MiB file limit; live terminal output continued with trailing lines.\n`;
            emitOutputFrames('stderr', notice);
            await appendSpillNotice(notice);
          }

          if (spillWriteError !== null) {
            const notice = `\n[nimi-harness] Spill log incomplete (write failed: ${spillWriteError}; wrote ${spillBytesWritten} of ${totalObservedBytes} bytes); live terminal output preserved.\n`;
            emitOutputFrames('stderr', notice);
            await appendSpillNotice(notice);
          }

          if (await closeSpillHandle()) {
            await this.enforceSpillQuota();
          }

          if (result.activeProcessesRemaining > 0) {
            const stillFrozen = !this.isJobDrained(spawned.jobId);
            const frozenErr = new ExecutionError(
              aborted ? 'aborted' : 'timeout',
              stillFrozen
                ? `Workspace writes remain frozen: ${result.activeProcessesRemaining} child process(es) did not terminate.`
                : aborted
                  ? 'Command aborted; process tree exited and workspace writes are unfrozen.'
                  : `Command timed out after ${timeoutMs}ms; process tree exited and workspace writes are unfrozen.`,
            );
            if (spillPath) frozenErr.spillPath = spillPath;
            return err(frozenErr);
          }
          if (aborted) {
            const abortErr = new ExecutionError('aborted', 'Command aborted and process tree terminated.');
            if (spillPath) abortErr.spillPath = spillPath;
            return err(abortErr);
          }
          if (result.timedOut) {
            const timeoutErr = new ExecutionError('timeout', `Command timed out after ${timeoutMs}ms (remaining=${result.activeProcessesRemaining}).`);
            if (spillPath) timeoutErr.spillPath = spillPath;
            return err(timeoutErr);
          }
          if (callbackError !== undefined) {
            return err(new ExecutionError(
              'callback_error',
              callbackError instanceof Error ? callbackError.message : String(callbackError),
              callbackError instanceof Error ? callbackError : undefined,
            ));
          }
          return ok({ exitCode: result.exitCode ?? 1, ...(spillPath ? { spillPath } : {}) });
        } finally {
          await spillWriteChain.catch(() => {});
          await closeSpillHandle();
          abortSignal?.removeEventListener('abort', onAbort);
          if (!keepJobActiveAfterExec || this.isJobDrained(spawned.jobId)) {
            this.activeJobIds.delete(spawned.jobId);
          }
          jobDrainState.activeScopes = Math.max(0, jobDrainState.activeScopes - 1);
          this.pruneJobDrainStateIfIdle(spawned.jobId);
        }
      }

      // Test-only / Linux POSIX process-group path with streaming cross-chunk canary redaction.
      return await new Promise<Result<ShellExecResult, ExecutionError>>(resolvePromise => {
        const child = spawn(executable, args, {
          cwd: execCwd,
          env: minimalEnv,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const stdoutRedactor = new StreamingCanaryRedactor(canarySecrets);
        const stderrRedactor = new StreamingCanaryRedactor(canarySecrets);
        let stdout = '';
        let stderr = '';
        let settled = false;
        const abortSignal = extractContextAbortSignal(context);
        const killTree = () => {
          try {
            if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
            else child.kill('SIGKILL');
          } catch { /* already exited */ }
        };
        const finish = (res: Result<ShellExecResult, ExecutionError>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          abortSignal?.removeEventListener('abort', onAbort);
          resolvePromise(res);
        };
        const onAbort = () => {
          killTree();
          finish(err(new ExecutionError('aborted', 'Command aborted and process tree terminated.')));
        };
        abortSignal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => {
          killTree();
          finish(err(new ExecutionError('timeout', `Command timed out after ${timeoutMs}ms.`)));
        }, timeoutMs);
        child.stdout?.on('data', (chunk: Buffer) => {
          const piece = stdoutRedactor.push(new TextDecoder('utf-8', { fatal: false }).decode(chunk));
          if (piece) {
            stdout += piece;
            options?.onOutput?.(truncateUtf8Bytes(piece, MAX_CONTROL_FRAME_BYTES, true), context, { stream: 'stdout' });
          }
        });
        child.stderr?.on('data', (chunk: Buffer) => {
          const piece = stderrRedactor.push(new TextDecoder('utf-8', { fatal: false }).decode(chunk));
          if (piece) {
            stderr += piece;
            options?.onOutput?.(truncateUtf8Bytes(piece, MAX_CONTROL_FRAME_BYTES, true), context, { stream: 'stderr' });
          }
        });
        child.on('error', e => finish(err(new ExecutionError('spawn_error', e.message, e))));
        child.on('close', code => {
          const tailOut = stdoutRedactor.flush();
          if (tailOut) {
            stdout += tailOut;
            options?.onOutput?.(truncateUtf8Bytes(tailOut, MAX_CONTROL_FRAME_BYTES, true), context, { stream: 'stdout' });
          }
          const tailErr = stderrRedactor.flush();
          if (tailErr) {
            stderr += tailErr;
            options?.onOutput?.(truncateUtf8Bytes(tailErr, MAX_CONTROL_FRAME_BYTES, true), context, { stream: 'stderr' });
          }
          void (async () => {
            let spillPath: string | undefined;
            const combinedText = stdout + (stderr ? `\n${stderr}` : '');
            const totalBytes = Buffer.byteLength(combinedText, 'utf8');
            if (options?.spill && totalBytes > options.spill.afterBytes) {
              await this.enforceSpillQuota(totalBytes);
              const temp = await this.createTempFile({ prefix: 'exec-', suffix: '.log' }, context);
              if (temp.ok) {
                await writeFile(temp.value, combinedText, { encoding: 'utf8', mode: 0o600 });
                await this.enforceSpillQuota();
                spillPath = temp.value;
              }
            }
            finish(ok({ exitCode: code ?? 1, ...(spillPath ? { spillPath } : {}) }));
          })();
        });
      });
    } finally {
      canarySecrets.fill('');
      canarySecrets.length = 0;
    }
  }

  private getOrCreateJobDrainState(jobId: string) {
    let state = this.jobDrainStates.get(jobId);
    if (!state) {
      state = {
        drained: false,
        activeScopes: 0,
        clearFrozenCallbacks: [],
        monitor: null,
      };
      this.jobDrainStates.set(jobId, state);
    }
    return state;
  }

  private isJobDrained(jobId: string): boolean {
    return this.jobDrainStates.get(jobId)?.drained === true;
  }

  private registerJobClearFrozen(jobId: string, clearFrozen: () => void): void {
    const state = this.getOrCreateJobDrainState(jobId);
    if (state.drained) {
      clearFrozen();
      return;
    }
    if (!state.clearFrozenCallbacks.includes(clearFrozen)) {
      state.clearFrozenCallbacks.push(clearFrozen);
    }
  }

  private pruneJobDrainStateIfIdle(jobId: string): void {
    const state = this.jobDrainStates.get(jobId);
    if (!state) return;
    if (state.activeScopes === 0 && state.monitor === null && !this.activeJobIds.has(jobId)) {
      this.jobDrainStates.delete(jobId);
    }
  }

  /**
   * Single authoritative drain rule: once any real OS probe (wait, kill, or poll)
   * confirms activeProcessesRemaining === 0 for a jobId, mark the job drained,
   * stop any lingering monitor, clear every freeze registered for that jobId,
   * and let any late wait/exec/cleanup path observe the drained state.
   * `not-found` alone must NEVER call this method.
   */
  private confirmJobDrained(jobId: string): void {
    const state = this.getOrCreateJobDrainState(jobId);
    state.drained = true;
    const monitor = state.monitor;
    if (monitor) {
      monitor.stopped = true;
      if (monitor.timer) {
        clearTimeout(monitor.timer);
        monitor.timer = null;
      }
      if (!monitor.inFlightPoll) {
        state.monitor = null;
      }
    }
    this.activeJobIds.delete(jobId);
    const callbacks = state.clearFrozenCallbacks.splice(0);
    for (const cb of callbacks) {
      cb();
    }
    this.pruneJobDrainStateIfIdle(jobId);
  }

  private async pauseJobMonitor(jobId: string): Promise<void> {
    const state = this.jobDrainStates.get(jobId);
    const monitor = state?.monitor;
    if (!state || !monitor) return;
    monitor.stopped = true;
    if (monitor.timer) {
      clearTimeout(monitor.timer);
      monitor.timer = null;
    }
    const pending = monitor.inFlightPoll;
    if (pending) {
      await pending.catch(() => {});
    } else if (state.monitor === monitor) {
      state.monitor = null;
    }
  }

  private watchLingeringJobUntilDrained(
    native: NimiElectronHarnessSecurityHost,
    jobId: string,
    clearFrozen?: () => void,
  ): void {
    const state = this.getOrCreateJobDrainState(jobId);
    if (clearFrozen) {
      this.registerJobClearFrozen(jobId, clearFrozen);
    }
    if (state.drained) {
      this.confirmJobDrained(jobId);
      return;
    }
    if (state.monitor && !state.monitor.stopped) {
      return;
    }
    const monitor: {
      timer: ReturnType<typeof setTimeout> | null;
      inFlightPoll: Promise<void> | null;
      stopped: boolean;
    } = {
      timer: null,
      inFlightPoll: null,
      stopped: false,
    };
    state.monitor = monitor;

    const pollOnce = (): Promise<void> => {
      if (monitor.stopped || state.drained) return Promise.resolve();
      const run = (async (): Promise<void> => {
        try {
          const status = await native.pollJobProcess({ jobId, releaseIfExited: true });
          // Always honor a real OS confirmation of 0 remaining processes even if
          // cleanup() paused this monitor while the poll was already in flight —
          // otherwise the native job record has already been evicted and a
          // subsequent cleanup() poll would see `not-found` and leave writes frozen.
          if (status.activeProcessesRemaining === 0) {
            this.confirmJobDrained(jobId);
            return;
          }
        } catch (error) {
          const reason = (error as { reasonCode?: unknown })?.reasonCode;
          // Never treat a missing/removed record as activeProcessesRemaining === 0;
          // stop polling but keep workspace writes frozen fail-closed unless an
          // authoritative 0 confirmation was already recorded via confirmJobDrained().
          if (reason === 'not-found') {
            monitor.stopped = true;
            if (monitor.timer) {
              clearTimeout(monitor.timer);
              monitor.timer = null;
            }
            if (!state.drained && state.monitor === monitor) {
              this.activeJobIds.delete(jobId);
            }
            return;
          }
        }
        if (!monitor.stopped && !state.drained && state.monitor === monitor) {
          monitor.timer = setTimeout(() => { void pollOnce(); }, LINGERING_JOB_POLL_INTERVAL_MS);
          monitor.timer.unref?.();
        }
      })().finally(() => {
        if (monitor.inFlightPoll === run) {
          monitor.inFlightPoll = null;
        }
        if ((monitor.stopped || state.drained) && state.monitor === monitor) {
          state.monitor = null;
        }
        this.pruneJobDrainStateIfIdle(jobId);
      });
      monitor.inFlightPoll = run;
      return run;
    };

    monitor.timer = setTimeout(() => { void pollOnce(); }, LINGERING_JOB_POLL_INTERVAL_MS);
    monitor.timer.unref?.();
  }

  async cleanup(context: Context): Promise<void> {
    // Pause future timer ticks on existing lingering monitors and await any
    // already in-flight poll so an OS confirmation of activeProcessesRemaining === 0
    // is recorded via confirmJobDrained() before cleanup() takes over polling.
    const inFlightPolls: Promise<void>[] = [];
    for (const state of this.jobDrainStates.values()) {
      const monitor = state.monitor;
      if (!monitor) continue;
      monitor.stopped = true;
      if (monitor.timer) {
        clearTimeout(monitor.timer);
        monitor.timer = null;
      }
      if (monitor.inFlightPoll) {
        inFlightPolls.push(monitor.inFlightPoll);
      } else {
        state.monitor = null;
      }
    }
    if (inFlightPolls.length > 0) {
      await Promise.allSettled(inFlightPolls);
    }

    if (this.nativeHost) {
      for (const jobId of [...this.activeJobIds]) {
        const state = this.getOrCreateJobDrainState(jobId);
        state.activeScopes += 1;
        try {
          await this.pauseJobMonitor(jobId);
          if (state.drained) {
            this.confirmJobDrained(jobId);
            continue;
          }

          let notFound = false;

          const killResult = await this.nativeHost.killJobProcess({ jobId }).catch((error: unknown) => {
            if ((error as { reasonCode?: unknown })?.reasonCode === 'not-found') {
              notFound = true;
            }
            return null;
          });
          if (killResult && killResult.activeProcessesRemaining === 0) {
            this.confirmJobDrained(jobId);
          }

          let pollResult: NimiHarnessJobProcessStatus | null = null;
          try {
            pollResult = await this.nativeHost.pollJobProcess({ jobId, releaseIfExited: true });
          } catch (error: unknown) {
            if ((error as { reasonCode?: unknown })?.reasonCode === 'not-found') {
              notFound = true;
            }
          }
          if (pollResult && pollResult.activeProcessesRemaining === 0) {
            this.confirmJobDrained(jobId);
          }

          if (state.drained) {
            // Re-run confirmJobDrained() to also clear any freeze callback or monitor
            // registered concurrently while killJobProcess/pollJobProcess were in flight.
            this.confirmJobDrained(jobId);
          } else if (notFound) {
            // Never treat not-found as activeProcessesRemaining === 0; keep workspace
            // frozen fail-closed and drop the missing job ID.
            this.activeJobIds.delete(jobId);
          } else {
            if (state.clearFrozenCallbacks.length === 0) {
              let frozen = true;
              this.coordinator.freezeWorkspace(this.workspaceRoot);
              const clearFrozen = () => {
                if (frozen) {
                  frozen = false;
                  this.coordinator.unfreezeWorkspace(this.workspaceRoot);
                }
              };
              this.registerJobClearFrozen(jobId, clearFrozen);
            }
            this.watchLingeringJobUntilDrained(this.nativeHost, jobId);
          }
        } finally {
          state.activeScopes = Math.max(0, state.activeScopes - 1);
          this.pruneJobDrainStateIfIdle(jobId);
        }
      }
    }
    await this.inner.cleanup(context);
  }
}
