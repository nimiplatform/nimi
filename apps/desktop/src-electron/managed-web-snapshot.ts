import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

// @nimi-authority: definition.nimi.platform.app-ecosystem.managed-web-desktop-carrier
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-014a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-043c
export const MANAGED_WEB_EXECUTION_PROFILE_REF = 'nimi-managed-web-v1';
export const MANAGED_WEB_TARGET_ID = 'desktop-universal';
export const MANAGED_WEB_RUNTIME_ENTRY = 'payload/index.html';
export const MANAGED_WEB_MAX_RELEASE_BYTES = 64 * 1024 * 1024;
export const MANAGED_WEB_MAX_RELEASE_ENTRIES = 10_000;
export const MANAGED_WEB_MAX_DIRECTORY_DEPTH = 64;
export const MANAGED_WEB_PAYLOAD_DIGEST_DOMAIN = 'nimi.app-installed-root.v1\0';
export const MANAGED_WEB_DEFAULT_SHELL_VERSION = 'v1';

// Dedicated CSP for managed-web carrier documents. Same-origin `/__nimi/shell/<ver>/shell.js`
// is permitted via `'self'`, and `#nimi-shell-bootstrap` is non-executable `application/json`,
// so script execution stays locked down with zero `'unsafe-inline'` or external script origins.
export const MANAGED_WEB_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "img-src 'self' https: data: blob: nimi-app-asset:",
  "media-src 'self' https: data: blob: nimi-app-asset:",
  "font-src 'self' data:",
  "connect-src 'self' https: wss: data: blob: nimi-app-asset:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const SHA256_REF_PATTERN = /^sha256:[0-9a-f]{64}$/u;
const APP_ID_PATTERN = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/u;
const SHELL_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const FORBIDDEN_NIMI_ENTRY_PATTERN = /^__nimi(?:\/|$)/iu;
const FORBIDDEN_RELEASES_HTML_PATTERN = /^_releases\/.*\.html$/iu;
const MAX_DEV_ICON_BYTES = 512 * 1024;
const MAX_SHELL_BOOTSTRAP_BYTES = 64 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const RETIRED_PACKAGED_V1_DECLARATION_KEYS = new Set([
  'appId',
  'displayName',
  'ai_config_ui',
  'platform',
  'summary',
  'permissions',
  'storage',
  'required_standardized_feature_refs',
]);
const RETIRED_AUTHOR_V1_DECLARATION_KEYS = new Set([
  ...RETIRED_PACKAGED_V1_DECLARATION_KEYS,
  'display_name',
  'capability_contract_refs',
  'version',
]);
const ALLOWED_SLOT_ROUTES = new Set(['local', 'cloud', 'external']);

export type ManagedWebTitleBarStyle = 'native' | 'hidden';
export type ManagedWebShellAccessMode = 'auth-required' | 'guest-preview';
export type ManagedWebShellSurfaceTone = 'light' | 'dark' | 'auto';
export type ManagedWebAiSlotRoute = 'local' | 'cloud' | 'external';

export type ManagedWebDeclaredAiSlot = {
  readonly slotId: string;
  readonly capabilityContract: string;
  readonly label?: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly localOnly?: boolean;
  readonly allowedRoutes?: readonly ManagedWebAiSlotRoute[];
  readonly requiredFeatures?: readonly string[];
};

export type ManagedWebShellBootstrap = {
  readonly appId: string;
  readonly displayName: string;
  readonly description?: string;
  readonly accessMode: ManagedWebShellAccessMode;
  readonly surfaceTone: ManagedWebShellSurfaceTone;
  readonly aiSlots: readonly ManagedWebDeclaredAiSlot[];
  readonly remoteAccess: { readonly mode: 'direct' };
  readonly shellVersion: string;
  readonly carrier: 'managed-web';
};

export type ManagedWebPlatformShellAsset = {
  readonly version: string;
  readonly shellJs: Buffer;
  readonly agentCenterJs: Buffer;
};

export type LoadVerifiedManagedWebSnapshotOptions = {
  readonly platformShell: ManagedWebPlatformShellAsset;
};

export type ManagedWebWindowConfig = {
  readonly width: number;
  readonly height: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly titleBarStyle: ManagedWebTitleBarStyle;
};

export const DEFAULT_MANAGED_WEB_WINDOW_CONFIG: ManagedWebWindowConfig = Object.freeze({
  width: 1280,
  height: 840,
  minWidth: 480,
  minHeight: 420,
  titleBarStyle: 'native',
});

export type VerifiedManagedWebSnapshot = {
  readonly appId: string;
  readonly version: string;
  readonly displayName: string;
  readonly iconPngBytes?: Buffer;
  readonly windowConfig: ManagedWebWindowConfig;
  readonly crossOriginIsolation: boolean;
  readonly shellVersion: string;
  readonly shellBootstrap: ManagedWebShellBootstrap;
  readonly rewrittenHtmlPaths: ReadonlySet<string>;
  readonly platformShellJs: Buffer;
  readonly agentCenterJs: Buffer;
  readonly payloadFiles: ReadonlyMap<string, Buffer>;
};

export type DevManagedWebMetadata = {
  readonly appId: string;
  readonly version: string;
  readonly displayName: string;
  readonly iconPngBytes?: Buffer;
  readonly windowConfig: ManagedWebWindowConfig;
  readonly crossOriginIsolation: boolean;
};

export type OriginalFsLike = Pick<
  typeof nodeFs,
  'lstatSync' | 'readdirSync' | 'readFileSync' | 'realpathSync' | 'openSync' | 'fstatSync' | 'readSync' | 'closeSync' | 'constants'
>;

function resolveOriginalFs(override?: OriginalFsLike): OriginalFsLike {
  if (override) return override;
  if (typeof process.versions?.electron === 'string' && process.versions.electron.length > 0) {
    const req = createRequire(import.meta.url);
    return req('original-fs') as OriginalFsLike;
  }
  return nodeFs;
}

export function isCanonicalSha256DigestRef(value: unknown): value is string {
  return typeof value === 'string' && SHA256_REF_PATTERN.test(value);
}

/**
 * Computes the exact same `sha256:<64-lowercase-hex>` PayloadRootDigest as Go's
 * `nimiapppackage.digestMaterializedRoot` (package.go:939-991) for `os != "macos"`:
 * UTF-8 byte-sorted relative slash paths, uint64LE UTF-8 byte lengths, and raw file bytes.
 */
export function computeManagedWebPayloadRootDigest(entries: ReadonlyMap<string, Buffer>): string {
  const sorted = [...entries.entries()].map(([name, content]) => ({
    name,
    nameBuf: Buffer.from(name, 'utf8'),
    content,
  }));
  sorted.sort((left, right) => Buffer.compare(left.nameBuf, right.nameBuf));

  const hash = createHash('sha256');
  hash.update(Buffer.from(MANAGED_WEB_PAYLOAD_DIGEST_DOMAIN, 'utf8'));
  const lengthBuffer = Buffer.allocUnsafe(8);
  for (const item of sorted) {
    lengthBuffer.writeBigUInt64LE(BigInt(item.nameBuf.byteLength), 0);
    hash.update(lengthBuffer);
    hash.update(item.nameBuf);
    lengthBuffer.writeBigUInt64LE(BigInt(item.content.byteLength), 0);
    hash.update(lengthBuffer);
    hash.update(item.content);
  }
  return `sha256:${hash.digest('hex')}`;
}

export function parseDesktopWindowConfig(declaration: unknown): ManagedWebWindowConfig {
  if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
    throw new Error('managed-web-declaration-invalid');
  }
  const root = declaration as Record<string, unknown>;
  if (root.desktop === undefined) {
    return DEFAULT_MANAGED_WEB_WINDOW_CONFIG;
  }
  if (!root.desktop || typeof root.desktop !== 'object' || Array.isArray(root.desktop)) {
    throw new Error('managed-web-desktop-window-invalid');
  }
  const desktop = root.desktop as Record<string, unknown>;
  for (const key of Object.keys(desktop)) {
    if (key !== 'window') {
      throw new Error(`managed-web-desktop-key-unsupported:${key}`);
    }
  }
  if (desktop.window === undefined) {
    return DEFAULT_MANAGED_WEB_WINDOW_CONFIG;
  }
  if (!desktop.window || typeof desktop.window !== 'object' || Array.isArray(desktop.window)) {
    throw new Error('managed-web-desktop-window-invalid');
  }
  const win = desktop.window as Record<string, unknown>;
  let width = DEFAULT_MANAGED_WEB_WINDOW_CONFIG.width;
  let height = DEFAULT_MANAGED_WEB_WINDOW_CONFIG.height;
  let minWidth = DEFAULT_MANAGED_WEB_WINDOW_CONFIG.minWidth;
  let minHeight = DEFAULT_MANAGED_WEB_WINDOW_CONFIG.minHeight;
  let titleBarStyle: ManagedWebTitleBarStyle = DEFAULT_MANAGED_WEB_WINDOW_CONFIG.titleBarStyle;

  for (const [key, value] of Object.entries(win)) {
    switch (key) {
      case 'width':
        width = parseBoundedInt(value, 400, 2560, 'desktop.window.width');
        break;
      case 'height':
        height = parseBoundedInt(value, 360, 1600, 'desktop.window.height');
        break;
      case 'min_width':
        minWidth = parseBoundedInt(value, 320, 1280, 'desktop.window.min_width');
        break;
      case 'min_height':
        minHeight = parseBoundedInt(value, 320, 960, 'desktop.window.min_height');
        break;
      case 'title_bar_style':
        if (value !== 'native' && value !== 'hidden') {
          throw new Error('managed-web-window-title-bar-style-invalid');
        }
        titleBarStyle = value;
        break;
      default:
        throw new Error(`managed-web-window-key-unsupported:${key}`);
    }
  }
  if (minWidth > width || minHeight > height) {
    throw new Error('managed-web-window-bounds-invalid');
  }
  return Object.freeze({ width, height, minWidth, minHeight, titleBarStyle });
}

function parseBoundedInt(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`managed-web-window-bound-invalid:${label}`);
  }
  return value;
}

export function isValidManagedWebShellVersion(value: unknown): value is string {
  return typeof value === 'string' && SHELL_VERSION_PATTERN.test(value) && !value.includes('..');
}

export function isForbiddenManagedWebPayloadEntry(relativePath: string): boolean {
  return FORBIDDEN_NIMI_ENTRY_PATTERN.test(relativePath) || FORBIDDEN_RELEASES_HTML_PATTERN.test(relativePath);
}

/**
 * Escapes JSON identically to `apps/hosted-web/shell-bootstrap.mjs:serializeSafeJsonForScript`
 * so embedding inside `<script type="application/json" id="nimi-shell-bootstrap">`
 * can never break out of the tag or inject HTML/JS.
 */
export function serializeSafeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');
}

export function buildManagedWebInjectedHeadHtml(safeBootstrapJson: string, shellVersion: string): string {
  if (!isValidManagedWebShellVersion(shellVersion)) {
    throw new Error('managed-web-shell-version-invalid');
  }
  const encodedVersion = encodeURIComponent(shellVersion);
  return [
    `<script type="application/json" id="nimi-shell-bootstrap">${safeBootstrapJson}</script>`,
    `<script type="module" src="/__nimi/shell/${encodedVersion}/shell.js"></script>`,
  ].join('');
}

const LEADING_HTML_WS_RE = /\s+/yu;
const LEADING_HTML_DOCTYPE_RE = /<!doctype(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?>/iyu;
const LEADING_HTML_OPEN_RE = /<html(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?>/iyu;

function matchStickyAt(pattern: RegExp, input: string, pos: number): number {
  pattern.lastIndex = pos;
  return pattern.exec(input) ? pattern.lastIndex : -1;
}

function findHtmlPreambleInsertionIndex(html: string): number {
  let pos = html.startsWith('\uFEFF') ? 1 : 0;

  const skipWhitespaceAndComments = () => {
    while (pos < html.length) {
      const wsEnd = matchStickyAt(LEADING_HTML_WS_RE, html, pos);
      if (wsEnd !== -1) {
        pos = wsEnd;
        continue;
      }
      if (html.startsWith('<!--', pos)) {
        const commentEnd = html.indexOf('-->', pos + 4);
        if (commentEnd === -1) {
          break;
        }
        pos = commentEnd + 3;
        continue;
      }
      break;
    }
  };

  skipWhitespaceAndComments();

  const doctypeEnd = matchStickyAt(LEADING_HTML_DOCTYPE_RE, html, pos);
  if (doctypeEnd !== -1) {
    pos = doctypeEnd;
    skipWhitespaceAndComments();
  }

  const htmlOpenEnd = matchStickyAt(LEADING_HTML_OPEN_RE, html, pos);
  if (htmlOpenEnd !== -1) {
    pos = htmlOpenEnd;
  }

  return pos;
}

export function injectManagedWebShellIntoHtml(html: string, injectedHtml: string): string {
  const tokenPattern = /<!--[\s\S]*?-->|<head(?:\s[^>]*)?>|<body(?:\s[^>]*)?>/giu;
  let bodyStart = -1;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(html)) !== null) {
    const token = match[0];
    if (token.startsWith('<!--')) continue;
    if (/^<head\b/iu.test(token)) {
      const insertAt = match.index + token.length;
      return html.slice(0, insertAt) + injectedHtml + html.slice(insertAt);
    }
    if (bodyStart === -1 && /^<body\b/iu.test(token)) {
      bodyStart = match.index;
    }
  }
  if (bodyStart !== -1) {
    return html.slice(0, bodyStart) + `<head>${injectedHtml}</head>` + html.slice(bodyStart);
  }
  const insertAt = findHtmlPreambleInsertionIndex(html);
  return html.slice(0, insertAt) + injectedHtml + html.slice(insertAt);
}

function parseCrossOriginIsolation(
  declaration: Record<string, unknown>,
  errorCode: string,
): boolean {
  const value = declaration.cross_origin_isolation;
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw new Error(errorCode);
  }
  return value;
}

function assertV2ManagedWebDeclaration(
  declaration: Record<string, unknown>,
  retiredKeys: ReadonlySet<string>,
  errorCode: string,
): void {
  if (declaration.schema_version !== 2) {
    throw new Error(errorCode);
  }
  for (const key of Object.keys(declaration)) {
    if (retiredKeys.has(key)) {
      throw new Error(errorCode);
    }
  }
}

function equalStringArrays(left: unknown, right: unknown): boolean {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (typeof left[index] !== 'string' || typeof right[index] !== 'string' || left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

export function loadBundledManagedWebPlatformShell(
  carrierDir: string,
  options?: { readonly fallbackAppShellRoot?: string | null },
): ManagedWebPlatformShellAsset | undefined {
  const readAsset = (file: string) => {
    const stat = nodeFs.lstatSync(file);
    if (!stat.isFile() || stat.size === 0) throw new Error('managed-web-platform-shell-invalid');
    return nodeFs.readFileSync(file);
  };
  const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  try {
    const shellJs = readAsset(path.join(carrierDir, 'nimi-app-shell.js'));
    const agentCenterJs = readAsset(path.join(carrierDir, 'nimi-agent-center.js'));
    const meta = JSON.parse(readAsset(path.join(carrierDir, 'nimi-app-shell.meta.json')).toString('utf8'));
    if (isValidManagedWebShellVersion(meta.version) && digest(shellJs) === meta.sha256
      && digest(agentCenterJs) === meta.agentSha256) {
      return { version: meta.version, shellJs, agentCenterJs };
    }
  } catch {
    // Only development may resolve the complete asset set from its workspace.
  }
  const root = options?.fallbackAppShellRoot;
  if (root) {
    try {
      const dir = path.join(root, 'dist', 'browser');
      const { version } = JSON.parse(readAsset(path.join(root, 'package.json')).toString('utf8'));
      if (isValidManagedWebShellVersion(version)) {
        return {
          version,
          shellJs: readAsset(path.join(dir, 'shell.js')),
          agentCenterJs: readAsset(path.join(dir, 'agent-center.js')),
        };
      }
    } catch {
      // No complete development asset set.
    }
  }
  return undefined;
}

function normalizeDeclaredAiSlots(raw: unknown): readonly ManagedWebDeclaredAiSlot[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const slots: ManagedWebDeclaredAiSlot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const slotId = typeof entry.slot_id === 'string' ? entry.slot_id.trim() : '';
    const capabilityContract = typeof entry.capability_contract === 'string' ? entry.capability_contract.trim() : '';
    if (!slotId || !capabilityContract) continue;
    const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : undefined;
    const description = typeof entry.description === 'string' && entry.description.trim()
      ? entry.description.trim()
      : undefined;
    const required = typeof entry.required === 'boolean' ? entry.required : undefined;
    const localOnly = typeof entry.local_only === 'boolean' ? entry.local_only : undefined;
    const allowedRoutes = Array.isArray(entry.allowed_routes)
      ? Object.freeze(
        entry.allowed_routes.filter(
          (v): v is ManagedWebAiSlotRoute => typeof v === 'string' && ALLOWED_SLOT_ROUTES.has(v),
        ),
      )
      : undefined;
    const requiredFeatures = Array.isArray(entry.required_features)
      ? Object.freeze(entry.required_features.filter((v): v is string => typeof v === 'string' && v.trim().length > 0))
      : undefined;
    slots.push(Object.freeze({
      slotId,
      capabilityContract,
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
      ...(required !== undefined ? { required } : {}),
      ...(localOnly !== undefined ? { localOnly } : {}),
      ...(allowedRoutes && allowedRoutes.length > 0 ? { allowedRoutes } : {}),
      ...(requiredFeatures && requiredFeatures.length > 0 ? { requiredFeatures } : {}),
    }));
  }
  return Object.freeze(slots);
}

function buildManagedWebShellBootstrap(input: {
  readonly appId: string;
  readonly displayName: string;
  readonly appInfo: Record<string, unknown>;
  readonly declaration: Record<string, unknown>;
  readonly shellVersion: string;
}): ManagedWebShellBootstrap {
  const rawAccessMode = input.declaration.access_mode;
  let accessMode: ManagedWebShellAccessMode;
  if (rawAccessMode === undefined) {
    accessMode = 'auth-required';
  } else if (rawAccessMode === 'auth-required' || rawAccessMode === 'guest-preview') {
    accessMode = rawAccessMode;
  } else {
    throw new Error('managed-web-access-mode-invalid');
  }
  const rawSurfaceTone = input.declaration.surface_tone;
  let surfaceTone: ManagedWebShellSurfaceTone;
  if (rawSurfaceTone === undefined) {
    surfaceTone = 'auto';
  } else if (rawSurfaceTone === 'light' || rawSurfaceTone === 'dark' || rawSurfaceTone === 'auto') {
    surfaceTone = rawSurfaceTone;
  } else {
    throw new Error('managed-web-surface-tone-invalid');
  }
  const aiSlots = normalizeDeclaredAiSlots(
    input.declaration.ai_slots ?? input.appInfo.ai_slots,
  );
  const rawSummary = typeof input.appInfo.summary === 'string' ? input.appInfo.summary.trim() : '';
  return Object.freeze({
    appId: input.appId,
    displayName: input.displayName,
    ...(rawSummary ? { description: rawSummary } : {}),
    accessMode,
    surfaceTone,
    aiSlots,
    remoteAccess: Object.freeze({ mode: 'direct' as const }),
    shellVersion: input.shellVersion,
    carrier: 'managed-web' as const,
  });
}

/**
 * Loads `<releaseRoot>` once through Electron `original-fs` (rejecting every
 * symlink and enforcing <= 64 MiB and <= 10,000 entries), verifies the exact
 * UTF-8 PayloadRootDigest against Runtime's `--nimi-payload-digest`, parses all
 * control metadata from the verified memory buffers, drops control buffers,
 * rejects reserved `payload/__nimi` and `_releases/*.html` entries
 * fail-closed, rewrites `payload/index.html` in memory with the XSS-escaped
 * `#nimi-shell-bootstrap` JSON script and `/__nimi/shell/<ver>/shell.js` entry,
 * and returns an immutable snapshot for zero-TOCTOU protocol serving.
 */
export function loadVerifiedManagedWebSnapshot(
  releaseRoot: string,
  expectedDigest: string,
  fsOverride?: OriginalFsLike,
  options?: LoadVerifiedManagedWebSnapshotOptions,
): VerifiedManagedWebSnapshot {
  if (!isCanonicalSha256DigestRef(expectedDigest)) {
    throw new Error('managed-web-digest-arg-invalid');
  }
  if (typeof releaseRoot !== 'string' || !releaseRoot || !path.isAbsolute(releaseRoot)) {
    throw new Error('managed-web-release-root-invalid');
  }
  const fs = resolveOriginalFs(fsOverride);
  const rootStat = fs.lstatSync(releaseRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('managed-web-release-root-not-directory');
  }
  const canonicalRoot = fs.realpathSync(releaseRoot);
  const allFiles = new Map<string, Buffer>();
  let totalBytes = 0;
  let dirCount = 0;
  const openFlags = fs.constants.O_RDONLY | (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);

  const readRegularFileBounded = (fullPath: string, expectedSize: number, maxAllowed: number): Buffer => {
    const fd = fs.openSync(fullPath, openFlags);
    try {
      const fdStat = fs.fstatSync(fd);
      if (!fdStat.isFile()) {
        throw new Error('managed-web-non-regular-entry-rejected');
      }
      if (!Number.isSafeInteger(fdStat.size) || fdStat.size < 0 || fdStat.size !== expectedSize) {
        throw new Error('managed-web-file-size-changed-during-read');
      }
      if (fdStat.size > maxAllowed) {
        throw new Error('managed-web-size-limit-exceeded');
      }
      const chunks: Buffer[] = [];
      let readTotal = 0;
      const chunkSize = Math.min(Math.max(fdStat.size, 1), 64 * 1024);
      const scratch = Buffer.allocUnsafe(chunkSize);
      while (true) {
        const remaining = maxAllowed - readTotal;
        const toRead = Math.min(scratch.byteLength, remaining + 1);
        const bytesRead = fs.readSync(fd, scratch, 0, toRead, null);
        if (bytesRead === 0) break;
        readTotal += bytesRead;
        if (readTotal > maxAllowed) {
          throw new Error('managed-web-size-limit-exceeded');
        }
        chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
      }
      if (readTotal !== expectedSize) {
        throw new Error('managed-web-file-size-changed-during-read');
      }
      return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, readTotal);
    } finally {
      fs.closeSync(fd);
    }
  };

  const visit = (currentDir: string, relativePrefix: string, depth: number): void => {
    if (depth > MANAGED_WEB_MAX_DIRECTORY_DEPTH) {
      throw new Error('managed-web-directory-depth-exceeded');
    }
    const dirents = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const dirent of dirents) {
      const name = dirent.name;
      if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) {
        throw new Error('managed-web-entry-name-invalid');
      }
      const fullPath = path.join(currentDir, name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error('managed-web-symlink-rejected');
      }
      const relative = relativePrefix ? `${relativePrefix}/${name}` : name;
      if (stat.isDirectory()) {
        dirCount += 1;
        if (dirCount > MANAGED_WEB_MAX_RELEASE_ENTRIES) {
          throw new Error('managed-web-entry-limit-exceeded');
        }
        visit(fullPath, relative, depth + 1);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error('managed-web-non-regular-entry-rejected');
      }
      if (allFiles.size + 1 > MANAGED_WEB_MAX_RELEASE_ENTRIES) {
        throw new Error('managed-web-entry-limit-exceeded');
      }
      const remainingBudget = MANAGED_WEB_MAX_RELEASE_BYTES - totalBytes;
      if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > remainingBudget) {
        throw new Error('managed-web-size-limit-exceeded');
      }
      const content = readRegularFileBounded(fullPath, stat.size, remainingBudget);
      totalBytes += content.byteLength;
      if (totalBytes > MANAGED_WEB_MAX_RELEASE_BYTES) {
        throw new Error('managed-web-size-limit-exceeded');
      }
      allFiles.set(relative, content);
    }
  };

  visit(canonicalRoot, '', 0);

  const observedDigest = computeManagedWebPayloadRootDigest(allFiles);
  if (observedDigest !== expectedDigest) {
    throw new Error('managed-web-payload-digest-mismatch');
  }

  const manifestRaw = allFiles.get('manifest.json');
  const appInfoRaw = allFiles.get('app-info.json');
  const declarationRaw = allFiles.get('nimi.app.yaml');
  if (!manifestRaw || !appInfoRaw || !declarationRaw || !allFiles.has(MANAGED_WEB_RUNTIME_ENTRY)) {
    throw new Error('managed-web-required-entries-missing');
  }

  const manifest = parseJsonRecord(manifestRaw, 'manifest.json');
  const appId = requireExactString(manifest.app_id, 'manifest.app_id');
  const version = requireExactString(manifest.version, 'manifest.version');
  if (!APP_ID_PATTERN.test(appId)) {
    throw new Error('managed-web-app-id-invalid');
  }
  const nativeTrust = requireRecord(manifest.native_trust, 'manifest.native_trust');
  const executionProfile = requireRecord(manifest.execution_profile, 'manifest.execution_profile');
  if (
    manifest.format !== 'nimi.app-package/v2'
    || manifest.target_id !== MANAGED_WEB_TARGET_ID
    || manifest.os !== 'any'
    || manifest.arch !== 'any'
    || manifest.runtime_entry !== MANAGED_WEB_RUNTIME_ENTRY
    || nativeTrust.posture !== 'nimi-managed-carrier'
    || nativeTrust.certificate_subject !== null
    || executionProfile.launch_mode !== MANAGED_WEB_EXECUTION_PROFILE_REF
  ) {
    throw new Error('managed-web-manifest-contract-invalid');
  }

  const appInfo = parseJsonRecord(appInfoRaw, 'app-info.json');
  const storagePolicy = requireRecord(appInfo.storage_policy, 'app-info.storage_policy');
  if (
    appInfo.format !== 'nimi.app-info/v1'
    || appInfo.app_id !== appId
    || appInfo.version !== version
    || appInfo.target_id !== MANAGED_WEB_TARGET_ID
    || storagePolicy.kind !== 'nimi-mediated-default'
  ) {
    throw new Error('managed-web-app-info-contract-invalid');
  }
  const displayName = requireExactString(appInfo.display_name, 'app-info.display_name');
  const iconPngBytes = decodeOptionalPngIcon(appInfo.icon);

  const declarationText = new TextDecoder('utf-8', { fatal: true }).decode(declarationRaw);
  const declaration = parseYaml(declarationText) as Record<string, unknown>;
  if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration) || declaration.app_id !== appId) {
    throw new Error('managed-web-declaration-contract-invalid');
  }
  assertV2ManagedWebDeclaration(
    declaration,
    RETIRED_PACKAGED_V1_DECLARATION_KEYS,
    'managed-web-declaration-contract-invalid',
  );
  if (declaration.version !== version || declaration.display_name !== displayName) {
    throw new Error('managed-web-declaration-contract-invalid');
  }
  if (
    declaration.capability_contract_refs !== undefined
    && !equalStringArrays(declaration.capability_contract_refs, appInfo.capability_contract_refs)
  ) {
    throw new Error('managed-web-declaration-contract-invalid');
  }
  const windowConfig = parseDesktopWindowConfig(declaration);
  const crossOriginIsolation = parseCrossOriginIsolation(
    declaration,
    'managed-web-declaration-contract-invalid',
  );

  const rawPlatformShell = options?.platformShell;
  if (
    !rawPlatformShell
    || !Buffer.isBuffer(rawPlatformShell.shellJs)
    || rawPlatformShell.shellJs.byteLength === 0
    || !Buffer.isBuffer(rawPlatformShell.agentCenterJs) || rawPlatformShell.agentCenterJs.byteLength === 0
  ) {
    throw new Error('managed-web-platform-shell-missing');
  }
  const shellVersion = rawPlatformShell.version;
  if (!isValidManagedWebShellVersion(shellVersion)) {
    throw new Error('managed-web-shell-version-invalid');
  }
  const platformShellJs = Buffer.from(rawPlatformShell.shellJs);

  const payloadFiles = new Map<string, Buffer>();
  for (const [key, value] of allFiles.entries()) {
    if (isForbiddenManagedWebPayloadEntry(key)) {
      throw new Error(`managed-web-forbidden-payload-entry:${key}`);
    }
    if (key.startsWith('payload/')) {
      const relativePayloadPath = key.slice('payload/'.length);
      if (isForbiddenManagedWebPayloadEntry(relativePayloadPath)) {
        throw new Error(`managed-web-forbidden-payload-entry:${key}`);
      }
      payloadFiles.set(relativePayloadPath, value);
    }
  }
  allFiles.clear();

  const rawIndexHtml = payloadFiles.get('index.html');
  if (!rawIndexHtml) {
    throw new Error('managed-web-payload-index-missing');
  }

  const shellBootstrap = buildManagedWebShellBootstrap({
    appId,
    displayName,
    appInfo,
    declaration,
    shellVersion,
  });
  const safeBootstrapJson = serializeSafeJsonForScript(shellBootstrap);
  if (Buffer.byteLength(safeBootstrapJson, 'utf8') > MAX_SHELL_BOOTSTRAP_BYTES) {
    throw new Error('managed-web-shell-bootstrap-too-large');
  }
  const injectedHeadHtml = buildManagedWebInjectedHeadHtml(safeBootstrapJson, shellVersion);
  const originalIndexHtml = new TextDecoder('utf-8', { fatal: true }).decode(rawIndexHtml);
  const rewrittenIndexHtml = injectManagedWebShellIntoHtml(originalIndexHtml, injectedHeadHtml);
  payloadFiles.set('index.html', Buffer.from(rewrittenIndexHtml, 'utf8'));
  const rewrittenHtmlPaths: ReadonlySet<string> = new Set(['index.html']);

  return Object.freeze({
    appId,
    version,
    displayName,
    ...(iconPngBytes ? { iconPngBytes } : {}),
    windowConfig,
    crossOriginIsolation,
    shellVersion,
    shellBootstrap,
    rewrittenHtmlPaths,
    platformShellJs,
    agentCenterJs: Buffer.from(rawPlatformShell.agentCenterJs),
    payloadFiles,
  });
}

export function loadDevManagedWebProjectMetadata(
  workingDirectory: string,
  fsOverride?: OriginalFsLike,
): DevManagedWebMetadata {
  const fs = resolveOriginalFs(fsOverride);
  const canonicalRoot = fs.realpathSync(workingDirectory);
  const manifestPath = path.join(canonicalRoot, 'nimi.app.yaml');
  const raw = fs.readFileSync(manifestPath);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  const declaration = parseYaml(text) as Record<string, unknown>;
  if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
    throw new Error('managed-web-dev-manifest-invalid');
  }
  assertV2ManagedWebDeclaration(
    declaration,
    RETIRED_AUTHOR_V1_DECLARATION_KEYS,
    'managed-web-dev-manifest-invalid',
  );
  if (!Array.isArray(declaration.carriers) || !declaration.carriers.includes('managed-web')) {
    throw new Error('managed-web-dev-manifest-invalid');
  }
  const appId = requireExactString(declaration.app_id, 'app_id');
  const locales = declaration.locales && typeof declaration.locales === 'object' && !Array.isArray(declaration.locales)
    ? declaration.locales as Record<string, unknown>
    : undefined;
  const enLocale = locales?.en && typeof locales.en === 'object' && !Array.isArray(locales.en)
    ? locales.en as Record<string, unknown>
    : undefined;
  const displayName = requireExactString(
    enLocale?.display_name,
    'locales.en.display_name',
  );
  if (!APP_ID_PATTERN.test(appId)) {
    throw new Error('managed-web-dev-app-id-invalid');
  }
  let version = '0.0.0-dev';
  try {
    const pkgRaw = fs.readFileSync(path.join(canonicalRoot, 'package.json'));
    const pkg = JSON.parse(pkgRaw.toString('utf8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      version = pkg.version.trim();
    }
  } catch {
    // Keep dev fallback version if package.json is absent.
  }
  const windowConfig = parseDesktopWindowConfig(declaration);
  const crossOriginIsolation = parseCrossOriginIsolation(
    declaration,
    'managed-web-dev-manifest-invalid',
  );
  let iconPngBytes: Buffer | undefined;
  const metadata = declaration.metadata;
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    const iconRel = (metadata as Record<string, unknown>).icon;
    if (typeof iconRel === 'string' && iconRel && !path.isAbsolute(iconRel) && !iconRel.includes('\\')
      && !iconRel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
      try {
        const iconPath = path.join(canonicalRoot, iconRel);
        const stat = fs.lstatSync(iconPath);
        if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= MAX_DEV_ICON_BYTES) {
          const bytes = fs.readFileSync(iconPath);
          if (bytes.length >= PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
            iconPngBytes = bytes;
          }
        }
      } catch {
        // Optional dev icon.
      }
    }
  }
  return Object.freeze({
    appId,
    version,
    displayName,
    ...(iconPngBytes ? { iconPngBytes } : {}),
    windowConfig,
    crossOriginIsolation,
  });
}

// Reused verbatim from kit/shell/electron/src/main/app-asset-protocol.ts:302
export function parseHttpRange(
  value: string | null,
  total: number,
): { readonly offset: number; readonly length: number } | undefined | null {
  if (value === null) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value);
  if (!match || (!match[1] && !match[2]) || value.includes(',')) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    if (total <= 0) return null;
    const length = Math.min(suffix, total);
    return { offset: total - length, length };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : total - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || end < start) {
    return null;
  }
  return { offset: start, length: Math.min(end, total - 1) - start + 1 };
}

export function managedWebContentType(relativePath: string): string {
  switch (path.extname(relativePath).toLowerCase()) {
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
    case '.cjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.avif':
      return 'image/avif';
    case '.ico':
      return 'image/x-icon';
    case '.woff':
      return 'font/woff';
    case '.woff2':
      return 'font/woff2';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    case '.wasm':
      return 'application/wasm';
    case '.mp3':
      return 'audio/mpeg';
    case '.wav':
      return 'audio/wav';
    case '.ogg':
      return 'audio/ogg';
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.txt':
      return 'text/plain; charset=utf-8';
    case '.md':
      return 'text/markdown; charset=utf-8';
    case '.xml':
      return 'application/xml; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

export function createManagedWebProtocolHandler(
  snapshot: Pick<
    VerifiedManagedWebSnapshot,
    'appId' | 'payloadFiles' | 'shellVersion' | 'rewrittenHtmlPaths' | 'platformShellJs' | 'agentCenterJs'
  > & { readonly crossOriginIsolation?: boolean },
): (request: Request) => Response {
  const expectedHost = snapshot.appId.toLowerCase();
  const shellVersion = snapshot.shellVersion;
  const crossOriginIsolationHeaders: Readonly<Record<string, string>> = snapshot.crossOriginIsolation === true
    ? {
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
        'cross-origin-resource-policy': 'same-origin',
      }
    : {};
  const assets = new Map<string, Buffer>();
  if (isValidManagedWebShellVersion(shellVersion)) {
    assets.set(`__nimi/shell/${shellVersion}/shell.js`, snapshot.platformShellJs);
    assets.set(`__nimi/shell/${shellVersion}/agent-center.js`, snapshot.agentCenterJs);
  }
  const rewrittenHtmlPaths = snapshot.rewrittenHtmlPaths ?? new Set<string>();
  return (request: Request): Response => {
    const method = (request.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('method not allowed', {
        status: 405,
        headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      return new Response('invalid app url', {
        status: 400,
        headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    if (parsed.protocol !== 'nimi-app:' || parsed.hostname.toLowerCase() !== expectedHost) {
      return new Response('unknown app host', {
        status: 404,
        headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    let decodedPathname: string;
    try {
      decodedPathname = decodeURIComponent(parsed.pathname);
    } catch {
      return new Response('invalid app path', {
        status: 400,
        headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
      return new Response('path not admitted', {
        status: 403,
        headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    const relative = decodedPathname === '/' ? 'index.html' : decodedPathname.replace(/^\/+/u, '');
    const segments = relative.split('/');
    if (!relative || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
      return new Response('path not admitted', {
        status: 403,
        headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    if (FORBIDDEN_NIMI_ENTRY_PATTERN.test(relative)) {
      const shellBytes = assets.get(relative);
      if (shellBytes) {
        const body = method === 'HEAD'
          ? null
          : new Uint8Array(shellBytes.buffer as ArrayBuffer, shellBytes.byteOffset, shellBytes.byteLength);
        return new Response(body, {
          status: 200,
          headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'content-length': String(shellBytes.byteLength),
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'cross-origin-resource-policy': 'same-origin',
            ...crossOriginIsolationHeaders,
            'x-nimi-shell-version': shellVersion,
          },
        });
      }
      return new Response('platform shell asset not found', {
        status: 404,
        headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    const payload = snapshot.payloadFiles.get(relative);
    if (!payload) {
      return new Response('app asset not found', {
        status: 404,
        headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    const contentType = managedWebContentType(relative);
    const total = payload.byteLength;
    const isRewrittenHtml = rewrittenHtmlPaths.has(relative);
    if (isRewrittenHtml) {
      const body = method === 'HEAD'
        ? null
        : new Uint8Array(payload.buffer as ArrayBuffer, payload.byteOffset, payload.byteLength);
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': contentType,
          'content-length': String(total),
          'accept-ranges': 'none',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'content-security-policy': MANAGED_WEB_CONTENT_SECURITY_POLICY,
          ...crossOriginIsolationHeaders,
        },
      });
    }
    const rangeHeader = request.headers.get('range');
    const parsedRange = parseHttpRange(rangeHeader, total);
    if (parsedRange === null) {
      return new Response(null, {
        status: 416,
        headers: {
          'content-range': `bytes */${total}`,
          'accept-ranges': 'bytes',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    }
    const baseHeaders: Record<string, string> = {
      'content-type': contentType,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...(contentType.startsWith('text/html') ? { 'content-security-policy': MANAGED_WEB_CONTENT_SECURITY_POLICY } : {}),
      ...crossOriginIsolationHeaders,
    };
    if (parsedRange) {
      const slice = payload.subarray(parsedRange.offset, parsedRange.offset + parsedRange.length);
      const end = parsedRange.offset + parsedRange.length - 1;
      const body = method === 'HEAD'
        ? null
        : new Uint8Array(slice.buffer as ArrayBuffer, slice.byteOffset, slice.byteLength);
      return new Response(body, {
        status: 206,
        headers: {
          ...baseHeaders,
          'content-range': `bytes ${parsedRange.offset}-${end}/${total}`,
          'content-length': String(slice.byteLength),
        },
      });
    }
    const body = method === 'HEAD'
      ? null
      : new Uint8Array(payload.buffer as ArrayBuffer, payload.byteOffset, payload.byteLength);
    return new Response(body, {
      status: 200,
      headers: {
        ...baseHeaders,
        'content-length': String(total),
      },
    });
  };
}

/**
 * Restricts top-level navigation in installed Mode C strictly to the verified
 * `nimi-app://<app-id>/index.html` document (allowing only query/hash updates),
 * preventing same-origin SVG or other non-HTML resources from opening as
 * CSP-free top-level documents.
 */
export function isAllowedManagedWebNavigationUrl(candidateUrl: string, expectedEntryUrl: string): boolean {
  try {
    const candidate = new URL(candidateUrl);
    const expected = new URL(expectedEntryUrl);
    return candidate.protocol === expected.protocol
      && candidate.host.toLowerCase() === expected.host.toLowerCase()
      && candidate.pathname === expected.pathname;
  } catch {
    return false;
  }
}

export type ManagedWebCarrierLaunch =
  | {
    readonly mode: 'installed';
    readonly workingDirectory: string;
    readonly payloadDigest: string;
  }
  | {
    readonly mode: 'dev';
    readonly workingDirectory: string;
    readonly rendererOrigin: string;
    readonly cdpPort?: number;
  };

const FORBIDDEN_CHROMIUM_FLAGS = [
  '--disable-sandbox',
  '--disable-setuid-sandbox',
  '--disable-site-isolation-trials',
  '--disable-web-security',
  '--inspect',
  '--js-flags',
  '--no-sandbox',
  '--remote-allow-origins',
];

export function parseManagedWebCarrierArguments(input: {
  readonly argv: readonly string[];
  readonly workingDirectory: string;
  readonly allowLeadingScriptArgument?: boolean;
}): ManagedWebCarrierLaunch {
  const rawArgs = input.argv.slice(1);
  if (rawArgs.length === 0 || !path.isAbsolute(input.workingDirectory)) {
    throw new Error('managed-web-launch-arguments-invalid');
  }
  const args = [...rawArgs];
  if (args.some((arg) => FORBIDDEN_CHROMIUM_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)))) {
    throw new Error('managed-web-launch-forbidden-flag');
  }

  const hasInstalledFlag = args.includes('--nimi-managed-web-app');
  const hasDevFlag = args.includes('--nimi-managed-web-dev');
  if (hasInstalledFlag === hasDevFlag) {
    throw new Error('managed-web-launch-mode-ambiguous');
  }

  if (hasInstalledFlag) {
    if (input.allowLeadingScriptArgument && args.length > 0 && !args[0]!.startsWith('-')) {
      const scriptName = path.basename(args[0]!);
      if (scriptName !== 'managed-web-carrier.js' && scriptName !== 'main.mjs') {
        throw new Error('managed-web-launch-script-invalid');
      }
      args.shift();
    }
    if (args.length !== 2 || args[0] !== '--nimi-managed-web-app' || !args[1]!.startsWith('--nimi-payload-digest=')) {
      throw new Error('managed-web-installed-arguments-invalid');
    }
    const payloadDigest = args[1]!.slice('--nimi-payload-digest='.length);
    if (!isCanonicalSha256DigestRef(payloadDigest)) {
      throw new Error('managed-web-installed-digest-invalid');
    }
    return Object.freeze({
      mode: 'installed',
      workingDirectory: input.workingDirectory,
      payloadDigest,
    });
  }

  let sawDev = false;
  let sawScript = false;
  let rendererOrigin: string | undefined;
  let userDataDir: string | undefined;
  let debugAddress: string | undefined;
  let cdpPort: number | undefined;
  for (const arg of args) {
    if (arg === '--nimi-managed-web-dev') {
      if (sawDev) throw new Error('managed-web-dev-arguments-duplicate');
      sawDev = true;
      continue;
    }
    if (arg.startsWith('--user-data-dir=')) {
      if (userDataDir !== undefined) throw new Error('managed-web-dev-arguments-duplicate');
      userDataDir = arg.slice('--user-data-dir='.length);
      if (!userDataDir || !path.isAbsolute(userDataDir)) throw new Error('managed-web-dev-user-data-invalid');
      continue;
    }
    if (arg.startsWith('--nimi-dev-renderer-url=')) {
      if (rendererOrigin !== undefined) throw new Error('managed-web-dev-arguments-duplicate');
      rendererOrigin = exactLoopbackOrigin(arg.slice('--nimi-dev-renderer-url='.length));
      continue;
    }
    if (arg === '--remote-debugging-address=127.0.0.1') {
      if (debugAddress !== undefined) throw new Error('managed-web-dev-arguments-duplicate');
      debugAddress = '127.0.0.1';
      continue;
    }
    if (arg.startsWith('--remote-debugging-port=')) {
      if (cdpPort !== undefined) throw new Error('managed-web-dev-arguments-duplicate');
      const rawPort = arg.slice('--remote-debugging-port='.length);
      if (!/^(?:0|[1-9][0-9]*)$/u.test(rawPort)) throw new Error('managed-web-dev-cdp-port-invalid');
      const parsed = Number(rawPort);
      if (!Number.isSafeInteger(parsed) || (parsed !== 0 && (parsed < 1024 || parsed > 65535))) {
        throw new Error('managed-web-dev-cdp-port-invalid');
      }
      cdpPort = parsed;
      continue;
    }
    if (input.allowLeadingScriptArgument && !sawScript && !arg.startsWith('-')) {
      const scriptName = path.basename(arg);
      if (scriptName === 'managed-web-carrier.js' || scriptName === 'main.mjs') {
        sawScript = true;
        continue;
      }
    }
    throw new Error('managed-web-dev-argument-unknown');
  }
  if (!sawDev || !rendererOrigin || !userDataDir || (debugAddress !== undefined) !== (cdpPort !== undefined)) {
    throw new Error('managed-web-dev-arguments-incomplete');
  }
  return Object.freeze({
    mode: 'dev',
    workingDirectory: input.workingDirectory,
    rendererOrigin,
    ...(cdpPort === undefined ? {} : { cdpPort }),
  });
}

function exactLoopbackOrigin(value: string): string {
  const parsed = new URL(value);
  if (
    parsed.protocol !== 'http:'
    || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
    || !parsed.port
    || parsed.username
    || parsed.password
    || parsed.pathname !== '/'
    || parsed.search
    || parsed.hash
    || parsed.origin !== value
  ) {
    throw new Error('managed-web-dev-renderer-origin-invalid');
  }
  return parsed.origin;
}

function parseJsonRecord(buffer: Buffer, label: string): Record<string, unknown> {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  const parsed = JSON.parse(text) as unknown;
  return requireRecord(parsed, label);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`managed-web-object-required:${label}`);
  }
  return value as Record<string, unknown>;
}

function requireExactString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value || value.includes('\0')) {
    throw new Error(`managed-web-string-required:${label}`);
  }
  return value;
}

function decodeOptionalPngIcon(icon: unknown): Buffer | undefined {
  if (!icon || typeof icon !== 'object' || Array.isArray(icon)) return undefined;
  const record = icon as Record<string, unknown>;
  if (record.media_type !== 'image/png' || typeof record.data_base64 !== 'string' || !record.data_base64) {
    return undefined;
  }
  const bytes = Buffer.from(record.data_base64, 'base64');
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return undefined;
  }
  return bytes;
}
