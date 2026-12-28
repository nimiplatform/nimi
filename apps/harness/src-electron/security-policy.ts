// Shared PC Body security policy enforcing Plan Packet v2.1 Gates 2, 3, 4, and 5:
//   - Strict path normalization rejecting @, file://, \\?\, NTFS ADS, Bidi, trailing dots/spaces (pre-trim)
//   - Shared isSensitivePath() across read, write, edit, delete, grep, glob, and workspace-files
//   - Case-folded control-plane file wall (at any depth, normalized against workspaceRoot) requiring initial approval
//   - Free Shell toolchain environment inheritance + explicit secret denylist + bounded workspace/cwd .env* canary redaction
// @nimi-authority: rule.nimi.harness.assistant.security-gates
import { realpathSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const BIDI_CONTROL_RE = /[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const CONTROL_CHAR_RE = /\p{Cc}/u;

const EXPLICIT_CANARY_KEY_NAME_RE = /(?:SECRET|TOKEN|KEY|PASSWORD)/i;
const MIN_CANARY_SECRET_LENGTH = 16;
const BENIGN_ENV_LITERALS = new Set([
  'true', 'false', 'yes', 'no', 'on', 'off', 'null', 'none', 'undefined',
  'development', 'production', 'staging', 'test', 'testing', 'local',
  'localhost', '127.0.0.1', '0.0.0.0', '::1', 'utf8', 'utf-8', 'c.utf-8',
  'info', 'debug', 'warn', 'warning', 'error', 'trace', 'silent',
]);

const MAX_CANARY_ANCESTRY_DEPTH = 16;
const MAX_CANARY_ENV_FILE_BYTES = 512 * 1024;

const DENIED_SHELL_ENV_EXACT = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ASAR',
  'ELECTRON_ENABLE_LOGGING',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_ENABLE_STACK_DUMPING',
  'ELECTRON_FORCE_IS_PACKAGED',
  'ELECTRON_CRASHPAD_PIPE_NAME',
  'NODE_CHANNEL_FD',
  'NODE_CHANNEL_SERIALIZATION_MODE',
  'PGPASSWORD',
  'MYSQL_PWD',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_SECURITY_TOKEN',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITLAB_TOKEN',
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
  'PYPI_TOKEN',
  'TWINE_PASSWORD',
  'CARGO_REGISTRY_TOKEN',
  'HF_TOKEN',
  'HUGGING_FACE_HUB_TOKEN',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_API_KEY',
  'SLACK_TOKEN',
  'SLACK_BOT_TOKEN',
  'DISCORD_TOKEN',
  'TELEGRAM_BOT_TOKEN',
  'GOOGLE_APPLICATION_CREDENTIALS',
]);

const DENIED_SHELL_ENV_SEGMENT_RE = /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|SIGNING_KEY|CLIENT_SECRET|AUTH_TOKEN|BEARER_TOKEN|SESSION_KEY|SESSION_TOKEN|MASTER_KEY|ENCRYPTION_KEY|CREDENTIALS?)(?:$|_)/i;

export function sanitizeBidi(text: string): string {
  return text.replace(BIDI_CONTROL_RE, '');
}

/**
 * Truncates UTF-8 text strictly by byte budget (never splitting a multi-byte
 * scalar value), optionally preserving the tail for shell/log diagnostics.
 */
export function truncateUtf8Bytes(text: string, maxBytes: number, keepTail = false): string {
  if (maxBytes <= 0 || !text) return '';
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return text;
  if (!keepTail) {
    let end = maxBytes;
    while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
    return buf.subarray(0, end).toString('utf8');
  }
  let start = buf.byteLength - maxBytes;
  while (start < buf.byteLength && (buf[start] & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString('utf8');
}

/**
 * Validates raw workspace path input BEFORE trimming so Windows trailing-space
 * and trailing-dot canonicalization bypasses (e.g. ".env ", "package.json ")
 * are rejected unconditionally.
 */
export function validateRawWorkspacePathInput(rawPath: string): void {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || !rawPath.trim()) {
    throw new Error('Workspace path must be a non-empty string.');
  }
  if (CONTROL_CHAR_RE.test(rawPath) || rawPath.search(BIDI_CONTROL_RE) !== -1) {
    throw new Error('Workspace path contains forbidden control or Bidi characters.');
  }
  // Reject leading/trailing whitespace BEFORE trimming (NTFS strips trailing spaces!).
  if (rawPath !== rawPath.trim()) {
    throw new Error('Workspace path must not contain leading or trailing whitespace.');
  }
  if (rawPath.startsWith('@')) {
    throw new Error('Workspace paths starting with "@" are forbidden.');
  }
  if (/^file:/i.test(rawPath)) {
    throw new Error('file:// URI paths are forbidden.');
  }
  if (
    rawPath.startsWith('\\\\?\\')
    || rawPath.startsWith('\\\\.\\')
    || rawPath.startsWith('\\??\\')
    || rawPath.startsWith('//')
    || (process.platform === 'win32' && /^[\\/]/.test(rawPath))
    || rawPath.startsWith('\\\\')
  ) {
    throw new Error('Win32 extended, UNC, or device path prefixes are forbidden.');
  }
  // Reject NTFS Alternate Data Streams (any ':' other than a single Windows drive letter prefix like C:\).
  const withoutDrive = /^[A-Za-z]:[\\/]/.test(rawPath) ? rawPath.slice(2) : rawPath;
  if (withoutDrive.includes(':')) {
    throw new Error('Colons and NTFS Alternate Data Streams are forbidden in workspace paths.');
  }
  // Reject trailing dots or spaces in any raw path segment (Windows canonicalization bypass).
  const segments = withoutDrive.split(/[\\/]+/);
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') continue;
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw new Error(`Invalid trailing dot or space in path segment "${segment}".`);
    }
    const stem = segment.split('.')[0]?.toUpperCase() ?? '';
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) {
      throw new Error(`Windows reserved device name "${segment}" is forbidden.`);
    }
  }
}

// A Mac may have both case-sensitive and case-insensitive volumes. For an
// alternate absolute spelling, ask the volume about the existing root only.
function projectPath(root: string, rawPath: string): string | undefined {
  const candidate = resolve(root, rawPath);
  if (process.platform !== 'darwin' || !isAbsolute(rawPath) || candidate === root || candidate.startsWith(root + sep)) return candidate;
  const components = candidate.replace(/^\/(var|tmp|etc)(?=\/|$)/, '/private/$1').split('/');
  const prefix = components.splice(0, root.split('/').length).join('/');
  if (prefix.normalize().toLowerCase() !== root.normalize().toLowerCase()) return candidate;
  try {
    return realpathSync.native(prefix) === root ? join(root, ...components) : undefined;
  } catch {
    return undefined;
  }
}

export function resolveSafeWorkspacePath(workspaceRoot: string, rawPath: string): {
  absolutePath: string;
  relativePosix: string;
} {
  validateRawWorkspacePathInput(rawPath);
  const root = resolve(workspaceRoot);
  const candidate = projectPath(root, rawPath);
  if (!candidate) throw new Error('Cannot verify this path against the active workspace root.');
  const rel = relative(root, candidate);
  if (rel === '..' || rel.startsWith('..' + sep) || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error(`Path "${rawPath}" escapes the active workspace root.`);
  }
  const relativePosix = rel ? rel.split(sep).join('/') : '';
  return { absolutePath: join(root, rel), relativePosix };
}

function normalizePosixForPolicy(rawPath: string, workspaceRoot?: string): string {
  const cleaned = sanitizeBidi(rawPath).trim();
  if (!cleaned) return '';
  // A selected subdirectory retains the protections of its parent directories.
  const target = workspaceRoot ? resolve(workspaceRoot, cleaned) : cleaned;
  // Collapse redundant ./ and normalize backslashes; reject/preserve segments faithfully.
  const parts = target
    .replace(/\\/g, '/')
    .split('/')
    .map(p => p.trim())
    .filter(p => p.length > 0 && p !== '.');
  return parts.join('/').toLowerCase();
}

/**
 * Gate 3: Shared sensitive-file hard-deny matcher used uniformly by read, write,
 * edit, delete, glob, grep, and workspace-files. Blocks .env*, private keys, SSH/cloud credentials.
 */
export function isSensitivePath(rawPath: string, workspaceRoot?: string): boolean {
  const norm = normalizePosixForPolicy(rawPath, workspaceRoot);
  if (!norm) return false;
  const parts = norm.split('/').filter(Boolean);
  const name = parts[parts.length - 1] ?? '';

  // Deny any path inside .ssh, .aws, .gnupg, .kube at ANY depth.
  if (parts.some(p => p === '.ssh' || p === '.aws' || p === '.gnupg' || p === '.kube')) {
    return true;
  }
  // Deny .env, .envrc, and .env* (except explicit .env.example / .env.sample / .env.template).
  // Strip trailing dots/spaces defensively in case caller skipped validateRawWorkspacePathInput.
  const canonicalName = name.replace(/[. ]+$/g, '');
  if (
    canonicalName === '.env'
    || canonicalName === '.envrc'
    || (canonicalName.startsWith('.env') && !['.env.example', '.env.sample', '.env.template'].includes(canonicalName))
  ) {
    return true;
  }
  if (/\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i.test(canonicalName)) {
    return true;
  }
  if (
    canonicalName === '.npmrc'
    || canonicalName === '.pypirc'
    || canonicalName === '.netrc'
    || canonicalName === '_netrc'
    || canonicalName === 'credentials.json'
    || canonicalName === 'service-account.json'
    || canonicalName.startsWith('id_rsa')
    || canonicalName.startsWith('id_ed25519')
    || canonicalName.startsWith('id_ecdsa')
    || /^secrets?\.(?:json|ya?ml|toml|txt|ini)$/i.test(canonicalName)
  ) {
    return true;
  }
  return false;
}

/**
 * Gate 3: Windows case-folded control-plane file wall (checked at ANY depth and
 * normalized against workspaceRoot). Mutations targeting these files require
 * initial explicit approval (and may be remembered for the current session),
 * even under workspace-edit mode.
 */
export function isControlPlanePath(rawPath: string, workspaceRoot?: string): boolean {
  const target = workspaceRoot ? projectPath(workspaceRoot, rawPath) : rawPath;
  // An approval view may outlive its folder. Never downgrade an unresolved target.
  if (target === undefined) return true;
  const full = normalizePosixForPolicy(target).split('/');
  if (full.some(p => p === '.git' || p === '.github' || p === '.husky' || p === '.vscode')) return true;
  // Ordinary ancestor names such as Scripts do not make a project a control directory.
  const parts = workspaceRoot ? normalizePosixForPolicy(relative(workspaceRoot, target)).split('/') : full;
  if (parts.includes('scripts')) return true;
  const name = (parts[parts.length - 1] ?? '').replace(/[. ]+$/g, '');
  if (
    name === 'package.json'
    || name === 'package-lock.json'
    || name === 'pnpm-lock.yaml'
    || name === 'yarn.lock'
    || name === 'makefile'
    || name === 'dockerfile'
    || name === 'conftest.py'
    || name === 'build.rs'
    || name === 'cargo.toml'
    || name === 'go.mod'
    || name === 'pyproject.toml'
  ) {
    return true;
  }
  if (
    /^(?:vitest|jest|vite|webpack|rollup|babel|eslint|prettier|playwright)\.config\./i.test(name)
    || /^tsconfig(?:\..+)?\.json$/i.test(name)
  ) {
    return true;
  }
  if (/\.(?:ps1|psm1|psd1|sh|bash|zsh|bat|cmd|cjs|mjs)$/i.test(name)) {
    return true;
  }
  return false;
}

/**
 * Gate 3: Safe Shell-less git invocation arguments disabling untrusted repo hooks/pagers.
 */
export function safeGitArgs(args: readonly string[]): string[] {
  return [
    '-c', 'core.fsmonitor=false',
    '-c', 'diff.external=',
    '-c', 'core.pager=cat',
    '-c', 'core.hooksPath=',
    '-c', 'core.editor=false',
    '-c', 'protocol.ext.allow=never',
    '-c', 'credential.helper=',
    ...args,
  ];
}

export function isDeniedShellEnvKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  if (upper.startsWith('NIMI_')) return true;
  if (DENIED_SHELL_ENV_EXACT.has(upper)) return true;
  if (DENIED_SHELL_ENV_SEGMENT_RE.test(upper)) return true;
  return false;
}

/**
 * Gate 4: Inherit user Shell toolchain environment (Windows profile/AppData/ProgramFiles,
 * proxy vars, Go/Rust/Node/Python/SSH agent vars, etc.) while explicitly stripping Nimi
 * internal runtime/session/host vars and well-known secret-bearing env vars.
 */
export function buildMinimalShellEnv(sourceEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NO_COLOR: '1',
  };
  const seenUpper = new Set<string>(Object.keys(out).map(k => k.toUpperCase()));
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (typeof v !== 'string' || v.length === 0) continue;
    if (!k || k.includes('=') || k.includes('\0') || v.includes('\0')) continue;
    const upper = k.toUpperCase();
    if (seenUpper.has(upper)) continue;
    if (isDeniedShellEnvKey(k)) continue;
    out[k] = v;
    seenUpper.add(upper);
  }
  return out;
}

const CALLER_ENV_OVERRIDE_ALLOWLIST = new Set([
  'TERM', 'CI', 'NO_COLOR', 'FORCE_COLOR', 'TZ', 'LANG', 'LC_ALL', 'GIT_TERMINAL_PROMPT',
]);

export function filterSafeCallerEnvOverrides(overrides?: Record<string, string>): Record<string, string> {
  if (!overrides) return {};
  const safe: Record<string, string> = {};
  const seenUpper = new Set<string>();
  for (const [k, v] of Object.entries(overrides)) {
    const upper = k.toUpperCase();
    if (typeof v === 'string' && CALLER_ENV_OVERRIDE_ALLOWLIST.has(upper) && !seenUpper.has(upper)) {
      safe[upper] = v;
      seenUpper.add(upper);
    }
  }
  return safe;
}

function shannonEntropy(value: string): number {
  if (!value.length) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function parseEnvCanaryValue(rawVal: string): string {
  const trimmed = rawVal.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0];
    const closeIdx = trimmed.indexOf(quote, 1);
    return closeIdx > 0 ? trimmed.slice(1, closeIdx) : trimmed.slice(1);
  }
  // Strip inline unquoted `# comment` suffix before checking value/entropy.
  const commentIdx = trimmed.search(/\s+#/);
  return (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
}

const BENIGN_PUBLIC_URL_RE = /^https?:\/\/[^@\s?]+$/i;

function shouldTrackEnvCanary(key: string, val: string): boolean {
  if (val.length < MIN_CANARY_SECRET_LENGTH) return false;
  const lower = val.toLowerCase();
  if (BENIGN_ENV_LITERALS.has(lower)) return false;
  if (/^\d+$/.test(val)) return false;
  if (EXPLICIT_CANARY_KEY_NAME_RE.test(key)) {
    return true;
  }
  // Avoid false-redacting credential-free local/public URLs (e.g. APP_URL=http://localhost:3000)
  // on generic non-secret keys; URLs with user:pass@ or ?query tokens are still evaluated.
  if (BENIGN_PUBLIC_URL_RE.test(val)) return false;
  if (shannonEntropy(val) >= 3.2) return true;
  return false;
}

/**
 * Gate 4 Layer 3: Scans ONLY the workspace root and bounded cwd ancestry chain
 * (workspaceRoot -> cwd) strictly in memory right before executing an approved
 * Free Shell command, extracting high-entropy or explicit `*SECRET*`/`*TOKEN*`/
 * `*KEY*`/`*PASSWORD*` `.env*` / `.envrc` values (>= 16 chars) plus Base64/URL
 * variants. The caller MUST wipe the returned array on process exit.
 */
export async function extractWorkspaceEnvCanarySecrets(
  workspaceRoot: string,
  cwd?: string,
): Promise<string[]> {
  const secrets = new Set<string>();
  const root = resolve(workspaceRoot);
  const targetDirs: string[] = [root];

  if (cwd) {
    const resolvedCwd = isAbsolute(cwd) ? resolve(cwd) : resolve(root, cwd);
    const rel = relative(root, resolvedCwd);
    if (rel && rel !== '..' && !rel.startsWith('..' + sep) && !rel.startsWith('../') && !isAbsolute(rel)) {
      const segments = rel.split(/[\\/]+/).filter(Boolean).slice(0, MAX_CANARY_ANCESTRY_DEPTH);
      let cursor = root;
      for (const seg of segments) {
        cursor = join(cursor, seg);
        try {
          const info = await lstat(cursor);
          if (info.isSymbolicLink() || !info.isDirectory()) break;
          targetDirs.push(cursor);
        } catch {
          break;
        }
      }
    }
  }

  for (const dir of targetDirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (
        lower !== '.env'
        && lower !== '.envrc'
        && !(lower.startsWith('.env') && !['.env.example', '.env.sample', '.env.template'].includes(lower))
      ) {
        continue;
      }
      try {
        const filePath = join(dir, entry.name);
        const info = await lstat(filePath);
        if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > MAX_CANARY_ENV_FILE_BYTES) continue;
        const content = await readFile(filePath, 'utf8');
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const eq = trimmed.indexOf('=');
          if (eq <= 0) continue;
          const key = trimmed.slice(0, eq).replace(/^export\s+/i, '').trim();
          const val = parseEnvCanaryValue(trimmed.slice(eq + 1));
          if (!shouldTrackEnvCanary(key, val)) continue;
          secrets.add(val);
          const b64 = Buffer.from(val, 'utf8').toString('base64');
          if (b64.length >= MIN_CANARY_SECRET_LENGTH) secrets.add(b64);
          const urlEnc = encodeURIComponent(val);
          if (urlEnc !== val && urlEnc.length >= MIN_CANARY_SECRET_LENGTH) secrets.add(urlEnc);
        }
      } catch {
        // Ignore unreadable env files; never fail open on redaction.
      }
    }
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

export function redactCanarySecrets(text: string, canarySecrets: readonly string[]): string {
  if (!text || canarySecrets.length === 0) return text;
  let result = text;
  for (const secret of canarySecrets) {
    if (secret && result.includes(secret)) {
      result = result.split(secret).join('[REDACTED_WORKSPACE_SECRET]');
    }
  }
  return result;
}

/**
 * Sliding-window streaming canary redactor preventing secret leaks split across
 * adjacent stdout/stderr chunks.
 */
export class StreamingCanaryRedactor {
  private buffer = '';
  private readonly overlap: number;
  private readonly canFlushAtNewline: boolean;

  constructor(private readonly secrets: readonly string[]) {
    this.overlap = secrets.reduce((max, s) => Math.max(max, s.length), 0);
    this.canFlushAtNewline = secrets.every(s => !s.includes('\n'));
  }

  push(chunk: string): string {
    if (!chunk) return '';
    if (this.secrets.length === 0) return chunk;
    const combined = redactCanarySecrets(this.buffer + chunk, this.secrets);
    const keep = Math.max(0, this.overlap - 1);
    let emitLen = combined.length > keep ? combined.length - keep : 0;
    if (this.canFlushAtNewline) {
      const lastNewline = combined.lastIndexOf('\n');
      if (lastNewline >= 0) {
        emitLen = Math.max(emitLen, lastNewline + 1);
      }
    }
    if (emitLen <= 0) {
      this.buffer = combined;
      return '';
    }
    const out = combined.slice(0, emitLen);
    this.buffer = combined.slice(emitLen);
    return out;
  }

  flush(): string {
    const out = redactCanarySecrets(this.buffer, this.secrets);
    this.buffer = '';
    return out;
  }
}
