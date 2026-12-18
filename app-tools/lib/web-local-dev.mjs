// @nimi-authority: rule.nimi.platform.remote-clients.local-web-development
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { realpathSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { isSensitiveDevPath } from './web-development.mjs';
import { readLocalWebDevelopment } from './web-server.mjs';
import { CROSS_ORIGIN_ISOLATION_HEADERS } from './web-shell-assets.mjs';

const DESCRIPTOR_RELATIVE_PATH = ['.nimi', 'run', 'desktop', 'local-development', 'presence.v1.json'];
const MAX_HEARTBEAT_AGE_MS = 10_000;
const DEFAULT_START_TIMEOUT_MS = 135_000;
const DEFAULT_BRIDGE_TIMEOUT_MS = 5_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 10_000;
const AUTH_REQUEST_TTL_MS = 5 * 60 * 1000;
const AUTH_CODE_TTL_MS = 60 * 1000;
const CONTEXT_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_JSON_BODY_BYTES = 256 * 1024;
const MAX_FORM_BODY_BYTES = 8 * 1024;

const RUNTIME_ACCESS_PREFIX = '/api/runtime-access';
const BROWSER_PREFIX = '/api/runtime-access/browser/v1/';
const LOCAL_CONTEXT_END_PATH = '/_nimi/local-web/context-end';
const DEV_COOKIE_NAME = 'nimi_dev_rc';
const DEV_CLEAR_COOKIE =
  `${DEV_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
const LOCAL_DEV_BINDING_ID = 'local-dev';

export class LocalWebDevError extends Error {
  constructor(reasonCode, message) {
    super(message);
    this.name = 'LocalWebDevError';
    this.reasonCode = reasonCode;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireText(value) {
  if (typeof value !== 'string' || !value || value.trim() !== value) throw new Error('text');
  return value;
}

function normalizeLoopbackEndpoint(value) {
  const parsed = new URL(requireText(value));
  const hostname = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'http:'
    || !['127.0.0.1', '[::1]', '::1'].includes(hostname)
    || !parsed.port
    || parsed.username
    || parsed.password
    || parsed.search
    || parsed.hash
    || (parsed.pathname !== '/' && parsed.pathname !== '')
  ) {
    throw new Error('endpoint');
  }
  return parsed.origin;
}

async function assertRegularFileWithoutSymlinkAncestry(filePath) {
  const resolved = path.resolve(filePath);
  const parsed = path.parse(resolved);
  let current = parsed.root;
  for (const segment of path.relative(parsed.root, resolved).split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    const metadata = await lstat(current);
    if (metadata.isSymbolicLink()) throw new Error('symlink');
  }
  const metadata = await lstat(resolved);
  if (!metadata.isFile()) throw new Error('not-file');
}

export function defaultPresenceDescriptorPath() {
  return path.join(homedir(), ...DESCRIPTOR_RELATIVE_PATH);
}

export async function readDesktopLocalDevPresence(descriptorPath = defaultPresenceDescriptorPath(), now = Date.now()) {
  try {
    await assertRegularFileWithoutSymlinkAncestry(descriptorPath);
    const raw = JSON.parse(await readFile(descriptorPath, 'utf8'));
    if (!isPlainObject(raw) || Object.keys(raw).sort().join(',') !== [
      'callerToken',
      'desktopAppId',
      'desktopPid',
      'endpoint',
      'lastHeartbeatAt',
      'schemaVersion',
      'startedAt',
    ].sort().join(',')) {
      throw new Error('shape');
    }
    if (raw.schemaVersion !== 1 || raw.desktopAppId !== 'nimi.desktop') throw new Error('identity');
    if (!Number.isSafeInteger(raw.desktopPid) || raw.desktopPid <= 0) throw new Error('pid');
    const heartbeat = Date.parse(requireText(raw.lastHeartbeatAt));
    if (!Number.isFinite(heartbeat) || now - heartbeat > MAX_HEARTBEAT_AGE_MS || heartbeat - now > 5_000) {
      throw new Error('heartbeat');
    }
    if (typeof raw.callerToken !== 'string' || !/^[0-9a-f]{64}$/u.test(raw.callerToken)) {
      throw new Error('caller-token');
    }
    return { endpoint: normalizeLoopbackEndpoint(raw.endpoint), callerToken: raw.callerToken };
  } catch {
    throw new LocalWebDevError(
      'local-development-desktop-not-running',
      'Nimi Home is not running. Open Nimi Home, sign in, enable Developer Mode, and run this command again.',
    );
  }
}

function normalizeBridgeAccount(value) {
  if (!isPlainObject(value)) return null;
  const accountId = typeof value.accountId === 'string' ? value.accountId.trim() : '';
  const displayName = typeof value.displayName === 'string' ? value.displayName : '';
  const rawGen = value.accountGeneration;
  const accountGeneration = (typeof rawGen === 'string' || typeof rawGen === 'number')
    ? String(rawGen).trim()
    : '';
  if (!accountId || !accountGeneration) return null;
  return {
    accountId,
    displayName: displayName || accountId,
    handle: typeof value.handle === 'string' && value.handle.trim() ? value.handle.trim() : null,
    avatarUrl: typeof value.avatarUrl === 'string' && value.avatarUrl.trim() ? value.avatarUrl.trim() : null,
    accountGeneration,
  };
}

function normalizeBridgeApp(value, fallbackAppId) {
  if (!isPlainObject(value)) return null;
  const appId = typeof value.appId === 'string' && value.appId.trim() ? value.appId.trim() : fallbackAppId;
  if (!appId) return null;
  const displayName = typeof value.displayName === 'string' && value.displayName.trim()
    ? value.displayName.trim()
    : appId;
  const appAccess = Array.isArray(value.appAccess)
    ? value.appAccess.filter(item => typeof item === 'string' && item.trim())
    : [];
  const capabilityContractRefs = Array.isArray(value.capabilityContractRefs)
    ? value.capabilityContractRefs.filter(item => typeof item === 'string' && item.trim())
    : [];
  return { appId, displayName, appAccess, capabilityContractRefs };
}

function normalizeSourceRevision(value, fallback = 1) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function formatStartFailure(reasonCode, message, origin) {
  if (reasonCode === 'local-development-developer-mode-disabled') {
    return 'Developer Mode is disabled in Nimi Home. Enable Developer Mode in Nimi Home settings and try again.';
  }
  if (reasonCode === 'local-development-account-required') {
    return 'No active Nimi account is signed in to Nimi Home. Sign in to Nimi Home and try again.';
  }
  if (reasonCode === 'local-development-consent-denied') {
    return 'Local Web development confirmation was declined in Nimi Home.';
  }
  if (reasonCode === 'local-development-origin-invalid') {
    return `Nimi Home rejected the local Web development origin (${origin}).`;
  }
  return message
    ? `Nimi Home rejected local Web development (${reasonCode}): ${message}`
    : `Nimi Home rejected local Web development (${reasonCode}).`;
}

export function createDesktopWebBridgeClient(options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new LocalWebDevError('local-development-launcher-unavailable', 'This Node.js runtime does not provide fetch.');
  }
  const descriptorPath = options.descriptorPath ? path.resolve(options.descriptorPath) : defaultPresenceDescriptorPath();
  const nowFn = options.now ?? (() => Date.now());
  const staticBridge = options.endpoint && options.callerToken
    ? { endpoint: normalizeLoopbackEndpoint(options.endpoint), callerToken: options.callerToken }
    : null;

  async function resolveBridge() {
    if (staticBridge) return staticBridge;
    return readDesktopLocalDevPresence(descriptorPath, nowFn());
  }

  async function post(route, payload, timeoutMs) {
    const desktop = await resolveBridge();
    let response;
    try {
      response = await fetchImpl(`${desktop.endpoint}${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${desktop.callerToken}`,
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new LocalWebDevError(
        'local-development-launcher-unavailable',
        'Nimi Home local development bridge is unavailable.',
      );
    }
    const text = await response.text().catch(() => '');
    let body = null;
    if (text) {
      try { body = JSON.parse(text); } catch { body = null; }
    }
    return { httpStatus: response.status, body };
  }

  return {
    async startWebRun({ appId, projectRoot, origin, timeoutMs = DEFAULT_START_TIMEOUT_MS }) {
      const { httpStatus, body } = await post('/v1/web/start', {
        schemaVersion: 1,
        appId,
        projectRoot,
        origin,
      }, timeoutMs);
      if (
        httpStatus === 404
        || httpStatus === 405
        || httpStatus === 501
        || (httpStatus === 200 && body?.status === 'error' && body?.reasonCode === 'local-development-intent-invalid')
      ) {
        throw new LocalWebDevError(
          'local-development-web-unsupported',
          'The running Nimi Home does not support local WebRTC Web development (/v1/web/start). Upgrade Nimi Home, or pass --realm official or --realm local for Realm-backed Web development.',
        );
      }
      if (httpStatus !== 200 || !isPlainObject(body)) {
        throw new LocalWebDevError(
          'local-development-launcher-unavailable',
          `Nimi Home returned an invalid /v1/web/start response (HTTP ${httpStatus}).`,
        );
      }
      if (body.status === 'error') {
        const reasonCode = typeof body.reasonCode === 'string' && body.reasonCode
          ? body.reasonCode
          : 'local-development-launcher-unavailable';
        const message = typeof body.message === 'string' ? body.message : '';
        throw new LocalWebDevError(reasonCode, formatStartFailure(reasonCode, message, origin));
      }
      const runId = typeof body.runId === 'string' && body.runId.trim() ? body.runId.trim() : '';
      const registrationHandle = typeof body.registrationHandle === 'string' && body.registrationHandle.trim()
        ? body.registrationHandle.trim()
        : '';
      const account = normalizeBridgeAccount(body.account);
      const app = normalizeBridgeApp(body.app, appId);
      if (body.status !== 'ok' || !runId || !registrationHandle || !account || !app) {
        throw new LocalWebDevError(
          'local-development-launcher-unavailable',
          'Nimi Home returned an incomplete /v1/web/start payload.',
        );
      }
      return {
        runId,
        registrationHandle,
        sourceRevision: normalizeSourceRevision(body.sourceRevision, 1),
        account,
        app,
      };
    },

    async getWebStatus(runId, timeoutMs = DEFAULT_BRIDGE_TIMEOUT_MS) {
      if (!runId) {
        return { active: false, developerMode: false, account: null, app: null, sourceRevision: null, reasonCode: 'local-development-run-not-found' };
      }
      let result;
      try {
        result = await post('/v1/web/status', { schemaVersion: 1, runId }, timeoutMs);
      } catch (error) {
        return {
          active: false,
          developerMode: false,
          account: null,
          app: null,
          sourceRevision: null,
          reasonCode: error instanceof LocalWebDevError ? error.reasonCode : 'local-development-desktop-not-running',
        };
      }
      const { httpStatus, body } = result;
      if (httpStatus !== 200 || !isPlainObject(body)) {
        return { active: false, developerMode: false, account: null, app: null, sourceRevision: null, reasonCode: 'local-development-launcher-unavailable' };
      }
      if (body.status !== 'ok') {
        return {
          active: false,
          developerMode: false,
          account: null,
          app: null,
          sourceRevision: null,
          reasonCode: typeof body.reasonCode === 'string' ? body.reasonCode : 'local-development-run-not-found',
        };
      }
      return {
        active: body.active === true,
        developerMode: body.developerMode === true,
        account: normalizeBridgeAccount(body.account),
        app: body.app ? normalizeBridgeApp(body.app, '') : null,
        sourceRevision: Number.isSafeInteger(body.sourceRevision) && body.sourceRevision > 0 ? body.sourceRevision : null,
        reasonCode: typeof body.reasonCode === 'string' ? body.reasonCode : null,
      };
    },

    async connectWebPeer({ runId, origin, offerSdp, expectedAccountId, expectedAccountGeneration, timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS }) {
      let result;
      try {
        result = await post('/v1/web/connect', { schemaVersion: 1, runId, origin, offerSdp, expectedAccountId, expectedAccountGeneration }, timeoutMs);
      } catch (error) {
        return {
          ok: false,
          reasonCode: error instanceof LocalWebDevError ? error.reasonCode : 'local-development-desktop-not-running',
          message: error instanceof Error ? error.message : 'Desktop bridge unavailable.',
        };
      }
      const { httpStatus, body } = result;
      if (httpStatus !== 200 || !isPlainObject(body)) {
        return { ok: false, reasonCode: 'DIRECT_CONNECTION_UNAVAILABLE', message: `Desktop /v1/web/connect failed (HTTP ${httpStatus}).` };
      }
      if (body.status !== 'ok') {
        return {
          ok: false,
          reasonCode: typeof body.reasonCode === 'string' ? body.reasonCode : 'DIRECT_CONNECTION_UNAVAILABLE',
          message: typeof body.message === 'string' ? body.message : 'Desktop rejected local WebRTC connection.',
        };
      }
      const connectionId = typeof body.connectionId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/u.test(body.connectionId)
        ? body.connectionId
        : '';
      const answerSdp = typeof body.answerSdp === 'string' && body.answerSdp.trim() ? body.answerSdp : '';
      const expiresAt = typeof body.expiresAt === 'string' && Number.isFinite(Date.parse(body.expiresAt))
        ? body.expiresAt
        : '';
      if (!connectionId || !answerSdp || !expiresAt) {
        return { ok: false, reasonCode: 'DIRECT_CONNECTION_UNAVAILABLE', message: 'Desktop returned an invalid WebRTC answer payload.' };
      }
      return { ok: true, connectionId, answerSdp, expiresAt };
    },

    async disconnectWebPeers({ runId, connectionIds, timeoutMs = DEFAULT_BRIDGE_TIMEOUT_MS }) {
      if (!runId || !Array.isArray(connectionIds) || connectionIds.length === 0) return { ok: true, closedPeers: 0 };
      try {
        const { httpStatus, body } = await post('/v1/web/disconnect', {
          schemaVersion: 1,
          runId,
          connectionIds,
        }, timeoutMs);
        if (httpStatus === 200 && body?.status === 'ok') {
          return { ok: true, closedPeers: Number(body.closedPeers || 0) };
        }
        return { ok: false, reasonCode: body?.reasonCode || 'local-development-disconnect-failed' };
      } catch (error) {
        return { ok: false, reasonCode: error instanceof LocalWebDevError ? error.reasonCode : 'local-development-disconnect-failed' };
      }
    },

    async stopWebRun(runId, timeoutMs = DEFAULT_BRIDGE_TIMEOUT_MS) {
      if (!runId) return { ok: true, stopped: true, reasonCode: null };
      try {
        const { httpStatus, body } = await post('/v1/web/stop', { schemaVersion: 1, runId }, timeoutMs);
        const stopped = httpStatus === 200 && body?.status === 'ok' && body.stopped === true;
        const reasonCode = stopped
          ? null
          : (typeof body?.reasonCode === 'string' && body.reasonCode ? body.reasonCode : 'local-development-stop-unconfirmed');
        return { ok: stopped, stopped, reasonCode };
      } catch (error) {
        return {
          ok: false,
          stopped: false,
          reasonCode: error instanceof LocalWebDevError ? error.reasonCode : 'local-development-launcher-unavailable',
        };
      }
    },
  };
}

export async function assertLocalPortAvailable(port, siteOrigin) {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', (error) => {
      if (error?.code === 'EADDRINUSE') {
        reject(new LocalWebDevError(
          'local-development-port-in-use',
          `Port ${port} is already in use on 127.0.0.1 (required for deterministic local Web origin ${siteOrigin}). Free port ${port}, pass --port <port>, or set local_development.web.local_port in nimi.app.yaml.`,
        ));
        return;
      }
      reject(error);
    });
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      probe.close(() => resolve());
    });
  });
}

async function terminateRendererTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const taskkill = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    const [status] = await once(taskkill, 'close');
    if (status !== 0 && child.exitCode === null && child.signalCode === null) throw new Error('Could not stop the Web renderer process tree.');
    return;
  }
  const signalGroup = (signal) => {
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  };
  if (!signalGroup('SIGTERM')) return;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    if (signal === 'SIGKILL' && !signalGroup(signal)) return;
    const deadline = Date.now() + 2000;
    do {
      if (!signalGroup(0)) return;
      await delay(50);
    } while (Date.now() < deadline);
  }
  throw new Error('The Web renderer process group is still running.');
}

export async function runLocalWebDevelopment({ root, manifest, pkg, options = {} }) {
  const localWeb = readLocalWebDevelopment(manifest, { root, port: options.port });
  if (!pkg?.scripts?.[localWeb.script] || /\bnimi-app\s+dev\b/u.test(pkg.scripts[localWeb.script])) {
    throw new Error('Web dev requires a real, non-recursive App-owned renderer script.');
  }
  const projectRoot = realpathSync(root);
  if (!options.skipPortCheck) {
    await assertLocalPortAvailable(localWeb.port, localWeb.site.origin);
  }
  const bridge = options.bridge ?? createDesktopWebBridgeClient({
    descriptorPath: options.descriptorPath,
    fetch: options.fetch,
    now: options.now,
  });
  const started = await bridge.startWebRun({
    appId: manifest.app_id,
    projectRoot,
    origin: localWeb.site.origin,
    ...(options.startTimeoutMs === undefined ? {} : { timeoutMs: options.startTimeoutMs }),
  });

  const output = options.output ?? process.stdout;
  output.write(
    [
      '[nimi-app] Local WebRTC Web dev ready',
      `[nimi-app] App URL:       ${localWeb.site.origin}/`,
      `[nimi-app] Local sign-in: ${localWeb.official.origin}/account/connect`,
      `[nimi-app] Home account:  ${started.account.displayName} (${started.account.accountId})`,
      '[nimi-app] Press Ctrl+C to stop.',
      '',
    ].join('\n'),
  );

  const noticeToken = randomBytes(32).toString('base64url');
  const childEnv = {
    ...(options.env ?? process.env),
    NIMI_APP_CARRIER: 'web',
    NIMI_WEB_LOCAL_DEV: '1',
    NIMI_WEB_LOCAL_DEV_ORIGIN: localWeb.site.origin,
    NIMI_WEB_LOCAL_DEV_PORT: String(localWeb.port),
    NIMI_WEB_LOCAL_DEV_RUN_ID: started.runId,
    NIMI_WEB_LOCAL_DEV_NOTICE_TOKEN: noticeToken,
    NIMI_WEB_LOCAL_DEV_REGISTRATION_HANDLE: started.registrationHandle,
    NIMI_WEB_LOCAL_DEV_APP_META: JSON.stringify({
      app: started.app,
      sourceRevision: started.sourceRevision,
      startedAt: new Date().toISOString(),
    }),
    ...(options.descriptorPath ? { NIMI_WEB_LOCAL_DEV_PRESENCE_PATH: path.resolve(options.descriptorPath) } : {}),
  };

  let stopPromise = null;
  const stopRunOnce = () => {
    stopPromise ??= bridge.stopWebRun(started.runId).catch((error) => ({
      ok: false,
      stopped: false,
      reasonCode: error instanceof LocalWebDevError ? error.reasonCode : 'local-development-launcher-unavailable',
    }));
    return stopPromise;
  };

  let stopping = false;
  let termination;
  let child = null;
  const signalHandlers = new Map();
  const removeSignalHandlers = () => {
    for (const [sig, fn] of signalHandlers) process.off(sig, fn);
    signalHandlers.clear();
  };

  const handleTermination = () => {
    if (stopping) return;
    stopping = true;
    termination = notifyRenderer({ kind: 'run-ended' }).then(() => terminateRendererTree(child));
    // Observe failures here and propagate them from the awaited cleanup below.
    termination.catch(() => {});
    void stopRunOnce();
  };

  let checking = false;
  let lastNotifiedAccountKey = started.account ? accountStatusKey(started.account) : null;
  async function notifyRenderer(notice) {
    // The launcher and middleware live in different processes. Wait until the
    // middleware has flushed the active pages' responses before stopping it.
    try {
      const reply = await fetch(new URL(LOCAL_CONTEXT_END_PATH, localWeb.official.origin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(DEFAULT_BRIDGE_TIMEOUT_MS),
        headers: { authorization: `Bearer ${noticeToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ runId: started.runId, ...notice }),
      });
      await reply.body?.cancel();
      return reply.ok;
    } catch {
      /* The renderer may already have exited. */
      return false;
    }
  }
  const heartbeat = async () => {
    if (checking || stopping) return;
    checking = true;
    try {
      const status = await bridge.getWebStatus(started.runId);
      if (stopping) return;
      if (['local-development-run-stopped', 'local-development-developer-mode-disabled'].includes(status.reasonCode)) {
        output.write(status.reasonCode === 'local-development-run-stopped'
          ? '[nimi-app] Nimi Home stopped this Web run. Stopping the development server.\n'
          : '[nimi-app] Developer Mode was disabled in Nimi Home. Stopping the development server.\n');
        handleTermination();
      } else if (status.active && (status.account || status.reasonCode === 'local-development-account-required')) {
        const account = status.account;
        const currentAccountKey = accountStatusKey(account);
        if (currentAccountKey !== lastNotifiedAccountKey) {
          const delivered = await notifyRenderer({ kind: 'account-status', account: account
            ? { accountId: account.accountId, accountGeneration: account.accountGeneration } : null });
          if (delivered) lastNotifiedAccountKey = currentAccountKey;
        }
      } else {
        lastNotifiedAccountKey = null;
      }
    } catch {
      // Keep the launcher alive while Home restarts or a status request times out,
      // and reconcile account state once when Home responds again.
      lastNotifiedAccountKey = null;
    } finally {
      checking = false;
    }
  };
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const heartbeatTimer = heartbeatIntervalMs > 0 ? setInterval(heartbeat, heartbeatIntervalMs) : null;
  heartbeatTimer?.unref();

  if (options.installSignalHandlers !== false) {
    for (const sig of ['SIGINT', 'SIGTERM']) {
      signalHandlers.set(sig, handleTermination);
      process.on(sig, handleTermination);
    }
  }

  let rendererFailed = false;
  try {
    if (typeof options.runCommand === 'function') {
      const result = await options.runCommand(root, localWeb.command, { env: childEnv });
      if (!stopping && result && result.status !== 0) {
        throw new Error(`Web development command exited with ${result.status}${result.stderr ? `: ${result.stderr}` : ''}`);
      }
      return { runId: started.runId, origin: localWeb.site.origin, port: localWeb.port };
    }
    const windows = process.platform === 'win32';
    child = spawn(localWeb.command, {
      cwd: root,
      shell: true,
      // Give Windows a hidden console with piped I/O and POSIX a process group.
      // Only the launcher should receive the terminal's Ctrl+C.
      detached: !windows,
      stdio: windows ? 'pipe' : 'inherit',
      env: childEnv,
      windowsHide: true,
    });
    child.stdout?.pipe(process.stdout, { end: false });
    child.stderr?.pipe(process.stderr, { end: false });
    if (child.stdin) {
      child.stdin.on('error', error => {
        if (error.code !== 'EPIPE') child.emit('error', error);
      });
      process.stdin.pipe(child.stdin);
    }
    const [status, signal] = await once(child, 'close');
    if (stopping) {
      return { runId: started.runId, origin: localWeb.site.origin, port: localWeb.port };
    }
    if (signal) {
      throw new Error(`Web development command ended with signal ${signal}`);
    }
    if (status !== 0) {
      throw new Error(`Web development command exited with ${status}`);
    }
    return { runId: started.runId, origin: localWeb.site.origin, port: localWeb.port };
  } catch (error) {
    rendererFailed = true;
    throw error;
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    removeSignalHandlers();
    const [, stop] = await Promise.all([termination ?? terminateRendererTree(child), stopRunOnce()]);
    if (!stop.ok) {
      if (stopping && stop.reasonCode === 'local-development-desktop-not-running') {
        output.write('[nimi-app] Nimi Home is not running; local Web development server stopped.\n');
      } else {
        const message = 'Nimi Home did not confirm that the Web run stopped. Check the run in Home.';
        if (!rendererFailed) throw new Error(message);
        output.write(`[nimi-app] ${message}\n`);
      }
    }
  }
}

function accountStatusKey(account) {
  return account ? `${account.accountId}\0${account.accountGeneration}` : 'signed-out';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function timingSafeEqualsText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseCookies(headerValue) {
  const result = [];
  if (typeof headerValue !== 'string' || !headerValue) return result;
  for (const part of headerValue.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === 0) continue;
    // Keep a supplied name without a value distinguishable from an absent cookie.
    if (eq < 0) result.push([trimmed, '']);
    else result.push([trimmed.slice(0, eq), trimmed.slice(eq + 1)]);
  }
  return result;
}

function readDevSessionCookie(req) {
  const matches = parseCookies(req.headers.cookie).filter(([name]) => name === DEV_COOKIE_NAME);
  if (matches.length === 0) return { hasRaw: false, parsed: null };
  if (matches.length !== 1) return { hasRaw: true, parsed: null };
  const parts = matches[0][1].split('|');
  if (parts.length !== 4 || !/^[A-Za-z0-9_-]+$/u.test(parts[2]) || !/^[A-Za-z0-9_-]{43}$/u.test(parts[3])) {
    return { hasRaw: true, parsed: null };
  }
  const [origin, clientId, id, secret] = parts;
  return { hasRaw: true, parsed: { origin, clientId, id, secret } };
}

function readAuthCsrfCookie(req, cookieName) {
  const matches = parseCookies(req.headers.cookie).filter(([name]) => name === cookieName);
  return matches.length === 1 ? matches[0][1] : null;
}

function stripDevCookieHeaderValue(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue) return null;
  const kept = [];
  for (const part of headerValue.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    const name = (eq < 0 ? trimmed : trimmed.slice(0, eq)).trim();
    if (name === DEV_COOKIE_NAME) continue;
    kept.push(trimmed);
  }
  return kept.length > 0 ? kept.join('; ') : null;
}

function stripDevSessionCookie(req) {
  if (typeof req.headers?.cookie === 'string') {
    const cleaned = stripDevCookieHeaderValue(req.headers.cookie);
    if (cleaned === null) delete req.headers.cookie;
    else req.headers.cookie = cleaned;
  } else if (Array.isArray(req.headers?.cookie)) {
    const cleaned = req.headers.cookie.map(stripDevCookieHeaderValue).filter(Boolean);
    if (cleaned.length === 0) delete req.headers.cookie;
    else req.headers.cookie = cleaned.join('; ');
  }
  if (req.headersDistinct && Array.isArray(req.headersDistinct.cookie)) {
    const cleaned = req.headersDistinct.cookie.map(stripDevCookieHeaderValue).filter(Boolean);
    if (cleaned.length === 0) delete req.headersDistinct.cookie;
    else req.headersDistinct.cookie = cleaned;
  }
  if (Array.isArray(req.rawHeaders)) {
    for (let i = req.rawHeaders.length - 2; i >= 0; i -= 2) {
      if (typeof req.rawHeaders[i] === 'string' && req.rawHeaders[i].toLowerCase() === 'cookie') {
        const cleaned = stripDevCookieHeaderValue(req.rawHeaders[i + 1]);
        if (cleaned === null) req.rawHeaders.splice(i, 2);
        else req.rawHeaders[i + 1] = cleaned;
      }
    }
  }
}

async function readBodyBuffer(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) throw new Error('body-too-large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function writeJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function writeHtml(res, status, html, extraHeaders = {}, formActionOrigin = null) {
  const formAction = formActionOrigin ? `'self' ${formActionOrigin}` : "'self'";
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'`,
    ...extraHeaders,
  });
  res.end(html);
}

function writeRedirect(res, location, extraHeaders = {}) {
  res.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end();
}

function renderAuthorizePage({ lang, app, account, origin, requestId, csrf, unavailableReason }) {
  const isZh = lang === 'zh';
  const title = isZh ? 'Nimi 本地开发登录确认' : 'Nimi Local Dev Sign-In';
  const badge = isZh ? '同机本地开发模式 · WebRTC' : 'Local Development Mode · WebRTC';
  const confirmLabel = isZh ? '确认登录' : 'Confirm';
  const cancelLabel = isZh ? '取消' : 'Cancel';
  const retryLabel = isZh ? '重新检查' : 'Retry';
  const capabilities = app.capabilityContractRefs.length > 0
    ? app.capabilityContractRefs.map(item => `<li><code>${escapeHtml(item)}</code></li>`).join('')
    : `<li>${escapeHtml(isZh ? '未声明额外能力合约' : 'No additional capability contracts declared')}</li>`;
  const accesses = app.appAccess.length > 0
    ? app.appAccess.map(item => `<code>${escapeHtml(item)}</code>`).join(' ')
    : `<code>runtime.consume</code>`;

  const accountSection = account
    ? `<div class="card">
        <div class="label">${escapeHtml(isZh ? '当前 Nimi Home 账号' : 'Active Nimi Home Account')}</div>
        <div class="value">${escapeHtml(account.displayName)}${account.handle ? ` <span class="muted">@${escapeHtml(account.handle)}</span>` : ''}</div>
        <div class="muted small">${escapeHtml(account.accountId)}</div>
      </div>`
    : `<div class="card warn">
        <div class="label">${escapeHtml(isZh ? '无法完成本地登录' : 'Local Sign-In Unavailable')}</div>
        <div class="value">${escapeHtml(unavailableReason || (isZh ? '请在 Nimi Home 登录并开启 Developer Mode。' : 'Sign in to Nimi Home and enable Developer Mode.'))}</div>
      </div>`;

  const actions = account && !unavailableReason
    ? `<form method="POST" action="/account/connect" class="actions">
        <input type="hidden" name="request_id" value="${escapeHtml(requestId)}" />
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}" />
        <button type="submit" name="decision" value="cancel" data-testid="local-auth-cancel" class="btn secondary">${escapeHtml(cancelLabel)}</button>
        <button type="submit" name="decision" value="approve" data-testid="local-auth-confirm" class="btn primary">${escapeHtml(confirmLabel)}</button>
      </form>`
    : `<form method="POST" action="/account/connect" class="actions">
        <input type="hidden" name="request_id" value="${escapeHtml(requestId)}" />
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}" />
        <button type="submit" name="decision" value="cancel" data-testid="local-auth-cancel" class="btn secondary">${escapeHtml(cancelLabel)}</button>
        <a href="" class="btn primary">${escapeHtml(retryLabel)}</a>
      </form>`;

  return `<!doctype html>
<html lang="${isZh ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #0f172a; color: #e2e8f0; }
    main { width: 100%; max-width: 440px; background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 24px; box-shadow: 0 20px 50px rgba(0,0,0,0.35); }
    .badge { display: inline-block; font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 999px; background: rgba(56,189,248,0.16); color: #7dd3fc; margin-bottom: 12px; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 16px; color: #94a3b8; font-size: 14px; line-height: 1.5; }
    .card { background: rgba(15,23,42,0.55); border: 1px solid #334155; border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; }
    .card.warn { border-color: #f59e0b; background: rgba(245,158,11,0.1); }
    .label { font-size: 12px; color: #94a3b8; margin-bottom: 4px; }
    .value { font-size: 15px; font-weight: 600; }
    .muted { color: #94a3b8; font-weight: 400; }
    .small { font-size: 12px; margin-top: 2px; word-break: break-all; }
    ul { margin: 6px 0 0; padding-left: 18px; font-size: 13px; color: #cbd5e1; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: rgba(148,163,184,0.16); padding: 2px 5px; border-radius: 4px; }
    .actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
    .btn { appearance: none; border: 1px solid transparent; border-radius: 8px; padding: 9px 16px; font-size: 14px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
    .btn.primary { background: #38bdf8; color: #082f49; }
    .btn.secondary { background: transparent; color: #e2e8f0; border-color: #475569; }
  </style>
</head>
<body>
  <main>
    <div class="badge">${escapeHtml(badge)}</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(isZh ? '仅用于本机开发调试：授权该本地页面通过本机 WebRTC 连接当前 Nimi Runtime。' : 'Local development only: allow this loopback Web App to connect directly to your local Nimi Runtime over WebRTC.')}</p>
    <div class="card">
      <div class="label">${escapeHtml(isZh ? '应用信息' : 'Application')}</div>
      <div class="value">${escapeHtml(app.displayName)}</div>
      <div class="muted small">${escapeHtml(app.appId)} · ${escapeHtml(origin)}</div>
    </div>
    ${accountSection}
    <div class="card">
      <div class="label">${escapeHtml(isZh ? '声明访问与能力' : 'Declared Access & Capabilities')}</div>
      <div class="small">${accesses}</div>
      <ul>${capabilities}</ul>
    </div>
    ${actions}
  </main>
</body>
</html>`;
}

function parseInitialAppMeta(env, manifest) {
  const displayNameFromLocales = typeof manifest?.locales?.en?.display_name === 'string' && manifest.locales.en.display_name.trim()
    ? manifest.locales.en.display_name.trim()
    : '';
  const displayName = displayNameFromLocales
    || (typeof manifest?.display_name === 'string' && manifest.display_name.trim() ? manifest.display_name.trim() : manifest.app_id);
  const derivedCaps = Array.isArray(manifest?.ai_slots)
    ? [...new Set(manifest.ai_slots.map((slot) => slot?.capability_contract).filter((x) => typeof x === 'string' && x.trim()))]
    : [];
  const fallback = {
    app: {
      appId: manifest.app_id,
      displayName,
      appAccess: Array.isArray(manifest.app_access) ? manifest.app_access.filter(x => typeof x === 'string') : ['runtime.consume'],
      capabilityContractRefs: derivedCaps,
    },
    sourceRevision: 1,
  };
  if (!env?.NIMI_WEB_LOCAL_DEV_APP_META) return fallback;
  try {
    const parsed = JSON.parse(env.NIMI_WEB_LOCAL_DEV_APP_META);
    const app = normalizeBridgeApp(parsed?.app, manifest.app_id) ?? fallback.app;
    return { app, sourceRevision: normalizeSourceRevision(parsed?.sourceRevision, 1) };
  } catch {
    return fallback;
  }
}

export function createUnmatchedApiFallbackMiddleware() {
  return (req, res, next) => {
    const pathname = (req.url || '/').split('?')[0];
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      writeJson(res, 404, { reasonCode: 'NOT_FOUND', message: 'Not found.' });
      return;
    }
    next();
  };
}

export function createLocalWebDevMiddleware({
  root,
  publicDir,
  localWeb,
  manifest,
  env = process.env,
  bridge,
  now = () => Date.now(),
  failClosedApi = false,
}) {
  const { site, official, config } = localWeb;
  const crossOriginIsolation = manifest?.cross_origin_isolation === true;
  const runId = typeof env.NIMI_WEB_LOCAL_DEV_RUN_ID === 'string' ? env.NIMI_WEB_LOCAL_DEV_RUN_ID.trim() : '';
  const initialMeta = parseInitialAppMeta(env, manifest);
  let currentApp = initialMeta.app;
  let currentSourceRevision = initialMeta.sourceRevision;

  const bridgeClient = bridge ?? createDesktopWebBridgeClient({
    descriptorPath: env.NIMI_WEB_LOCAL_DEV_PRESENCE_PATH || undefined,
    now,
  });

  const pendingAuthRequests = new Map();
  const authCodes = new Map();
  const contexts = new Map();
  let latestContextId = null;
  let runEnded = false;

  async function invalidateContext(session) {
    contexts.delete(session.contextId);
    if (latestContextId === session.contextId) latestContextId = null;
    const waiters = [...session.waiters];
    session.waiters.clear();
    await Promise.allSettled(waiters.map(async (res) => {
      const flushed = finished(res, { cleanup: true });
      writeJson(res, 401, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
      await flushed;
    }));
  }

  async function handleLauncherNotice(req, res) {
    const token = env.NIMI_WEB_LOCAL_DEV_NOTICE_TOKEN;
    if (req.method !== 'POST' || req.headers.origin || req.headers['sec-fetch-site'] || !token
      || !timingSafeEqualsText(req.headers.authorization ?? '', `Bearer ${token}`)) {
      writeJson(res, 403, { reasonCode: 'FORBIDDEN' });
      return;
    }
    let notice;
    try { notice = JSON.parse((await readBodyBuffer(req, MAX_FORM_BODY_BYTES)).toString('utf8')); } catch { /* Reject below. */ }
    const account = notice?.account;
    const accountStatus = notice?.kind === 'account-status' && (account === null || (
      isPlainObject(account) && typeof account.accountId === 'string' && account.accountId.length > 0
      && typeof account.accountGeneration === 'string' && account.accountGeneration.length > 0));
    if (!isPlainObject(notice) || notice.runId !== runId || !runId
      || (notice.kind !== 'run-ended' && !accountStatus)) {
      writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' });
      return;
    }
    const sessions = [...contexts.values()];
    if (notice.kind === 'run-ended') {
      runEnded = true;
      await Promise.all(sessions.map(invalidateContext));
    } else {
      const matchesAccount = (session, current) => session.accountId === current?.accountId
        && session.accountGeneration === current?.accountGeneration;
      const candidates = sessions.filter(session => !matchesAccount(session, account));
      if (candidates.length) {
        // A newer login can reach the renderer before the launcher's heartbeat.
        // Check Home after capturing the candidates so a stale notice cannot retire it.
        const status = await bridgeClient.getWebStatus(runId);
        if (status.active && (status.account || status.reasonCode === 'local-development-account-required')) {
          await Promise.all(candidates.filter(session => !matchesAccount(session, status.account)).map(invalidateContext));
        }
      }
    }
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  }

  function pruneExpired() {
    const t = now();
    for (const [id, entry] of pendingAuthRequests) {
      if (entry.expiresAt <= t) pendingAuthRequests.delete(id);
    }
    for (const [code, entry] of authCodes) {
      if (entry.expiresAt <= t) authCodes.delete(code);
    }
  }

  function updateAppMeta(status) {
    if (status?.app) currentApp = status.app;
    if (Number.isSafeInteger(status?.sourceRevision) && status.sourceRevision > 0) {
      currentSourceRevision = status.sourceRevision;
    }
  }

  function buildContextDto(session) {
    return {
      accountId: session.accountId,
      appId: config.appId,
      clientId: config.clientId,
      contextId: session.contextId,
      displayName: session.displayName,
      expiresAt: session.expiresAt,
      ownerApprovedBindingId: null,
      primary: {
        bindingId: LOCAL_DEV_BINDING_ID,
        displayName: 'Local Nimi Runtime',
        presence: 'recently_online',
        publicKey: LOCAL_DEV_BINDING_ID,
        runtimeId: LOCAL_DEV_BINDING_ID,
        validAfter: session.createdAt,
      },
      realmEnvironmentId: config.realmEnvironmentId,
      source: {
        appAccess: [...currentApp.appAccess],
        appId: config.appId,
        capabilityContractRefs: [...currentApp.capabilityContractRefs],
        clientId: config.clientId,
        displayName: currentApp.displayName,
        kind: 'web',
        origin: site.origin,
        redirectUri: config.redirectUri,
        role: 'app',
        sourceRevision: currentSourceRevision,
      },
      stunUrls: [],
    };
  }

  function formatSessionCookie(session) {
    const value = [site.origin, config.clientId, session.contextId, session.secret].join('|');
    return `${DEV_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Strict; Expires=${new Date(session.expiresAt).toUTCString()}`;
  }

  function issueAuthCode({ codeChallenge, state, clientId, redirectUri, account }) {
    const code = randomBytes(32).toString('base64url');
    authCodes.set(code, {
      codeChallenge,
      state,
      clientId,
      redirectUri,
      account: { ...account },
      accountGeneration: account.accountGeneration,
      sourceRevision: currentSourceRevision,
      expiresAt: now() + AUTH_CODE_TTL_MS,
    });
    return code;
  }

  async function handleAuthorizeGet(url, res) {
    pruneExpired();
    const clientId = url.searchParams.get('client_id') || '';
    const redirectUri = url.searchParams.get('redirect_uri') || '';
    const codeChallenge = url.searchParams.get('code_challenge') || '';
    const codeChallengeMethod = url.searchParams.get('code_challenge_method') || '';
    const state = url.searchParams.get('state') || '';
    const lang = url.searchParams.get('lang') === 'zh' ? 'zh' : 'en';
    const prompt = url.searchParams.get('prompt');
    const expectedAccountId = url.searchParams.get('expected_account_id');
    const expectedSourceRevision = url.searchParams.get('source_revision');

    if (
      clientId !== config.clientId
      || redirectUri !== config.redirectUri
      || codeChallengeMethod !== 'S256'
      || !/^[A-Za-z0-9_-]{43}$/u.test(codeChallenge)
      || !/^[A-Za-z0-9_-]{16,128}$/u.test(state)
      || (prompt !== null && prompt !== 'none')
    ) {
      writeHtml(res, 400, '<!doctype html><meta charset="utf-8"><p>Invalid local dev authorization request.</p>');
      return;
    }

    const status = await bridgeClient.getWebStatus(runId);
    updateAppMeta(status);
    const ready = status.active && status.developerMode && status.account !== null;

    if (prompt === 'none') {
      if (!ready) {
        writeRedirect(res, `${redirectUri}?error=login_required&state=${encodeURIComponent(state)}`);
        return;
      }
      const accountMatches = expectedAccountId === status.account.accountId;
      const revisionMatches = expectedSourceRevision === String(currentSourceRevision);
      if (!accountMatches || !revisionMatches) {
        writeRedirect(res, `${redirectUri}?error=consent_required&state=${encodeURIComponent(state)}`);
        return;
      }
      const code = issueAuthCode({
        codeChallenge,
        state,
        clientId,
        redirectUri,
        account: status.account,
      });
      writeRedirect(res, `${redirectUri}?code=${code}&state=${encodeURIComponent(state)}`);
      return;
    }

    const requestId = randomBytes(24).toString('base64url');
    const csrf = randomBytes(24).toString('base64url');
    pendingAuthRequests.set(requestId, {
      csrf,
      clientId,
      redirectUri,
      codeChallenge,
      state,
      canApprove: ready,
      accountId: ready ? status.account.accountId : null,
      accountGeneration: ready ? status.account.accountGeneration : null,
      expiresAt: now() + AUTH_REQUEST_TTL_MS,
    });

    const unavailableReason = !ready
      ? (!status.developerMode
        ? (lang === 'zh' ? 'Nimi Home 未开启 Developer Mode 或本次本地开发运行已停止。' : 'Developer Mode is off in Nimi Home or this local dev run is no longer active.')
        : !status.account
          ? (lang === 'zh' ? '请先在 Nimi Home 登录账号。' : 'Sign in to an account in Nimi Home first.')
          : (lang === 'zh' ? '本次本地开发运行已停止，请重新运行 nimi-app dev --platform web。' : 'This local dev run is no longer active. Restart nimi-app dev --platform web.'))
      : null;

    const html = renderAuthorizePage({
      lang,
      app: currentApp,
      account: ready ? status.account : null,
      origin: site.origin,
      requestId,
      csrf,
      unavailableReason,
    });
    writeHtml(res, 200, html, {
      'Set-Cookie': `nimi_dev_auth_csrf_${requestId}=${csrf}; Path=/account/connect; HttpOnly; SameSite=Strict; Max-Age=${AUTH_REQUEST_TTL_MS / 1000}`,
    }, site.origin);
  }

  async function handleAuthorizePost(req, res) {
    pruneExpired();
    if (req.headers.origin !== official.origin) {
      writeHtml(res, 403, '<!doctype html><meta charset="utf-8"><p>Invalid authorization origin.</p>');
      return;
    }
    const secFetchSite = req.headers['sec-fetch-site'];
    if (secFetchSite !== undefined && secFetchSite !== 'same-origin') {
      writeHtml(res, 403, '<!doctype html><meta charset="utf-8"><p>Same-origin request required.</p>');
      return;
    }
    let rawBody;
    try {
      rawBody = (await readBodyBuffer(req, MAX_FORM_BODY_BYTES)).toString('utf8');
    } catch {
      writeHtml(res, 400, '<!doctype html><meta charset="utf-8"><p>Invalid authorization submission.</p>');
      return;
    }
    const form = new URLSearchParams(rawBody);
    const requestId = form.get('request_id') || '';
    const csrf = form.get('csrf') || '';
    const decision = form.get('decision') || '';
    if (!/^[A-Za-z0-9_-]{32}$/u.test(requestId)) {
      writeHtml(res, 400, '<!doctype html><meta charset="utf-8"><p>Invalid authorization request.</p>');
      return;
    }
    const cookieName = `nimi_dev_auth_csrf_${requestId}`;
    const clearCookie = `${cookieName}=; Path=/account/connect; HttpOnly; SameSite=Strict; Max-Age=0`;
    const cookieCsrf = readAuthCsrfCookie(req, cookieName);

    const pending = pendingAuthRequests.get(requestId);
    pendingAuthRequests.delete(requestId);
    if (
      !pending
      || pending.expiresAt <= now()
      || !cookieCsrf
      || !timingSafeEqualsText(csrf, pending.csrf)
      || !timingSafeEqualsText(cookieCsrf, pending.csrf)
    ) {
      writeHtml(res, 400, '<!doctype html><meta charset="utf-8"><p>Authorization request expired or invalid. Restart sign-in from the App.</p>', {
        'Set-Cookie': clearCookie,
      });
      return;
    }

    if (decision === 'cancel') {
      writeRedirect(res, `${pending.redirectUri}?error=access_denied&state=${encodeURIComponent(pending.state)}`, {
        'Set-Cookie': clearCookie,
      });
      return;
    }

    if (decision !== 'approve' || !pending.canApprove) {
      writeRedirect(res, `${pending.redirectUri}?error=login_required&state=${encodeURIComponent(pending.state)}`, {
        'Set-Cookie': clearCookie,
      });
      return;
    }

    const status = await bridgeClient.getWebStatus(runId);
    updateAppMeta(status);
    if (
      !status.active
      || !status.developerMode
      || !status.account
      || status.account.accountGeneration !== pending.accountGeneration
      || status.account.accountId !== pending.accountId
    ) {
      writeRedirect(res, `${pending.redirectUri}?error=login_required&state=${encodeURIComponent(pending.state)}`, {
        'Set-Cookie': clearCookie,
      });
      return;
    }

    const code = issueAuthCode({
      codeChallenge: pending.codeChallenge,
      state: pending.state,
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      account: status.account,
    });
    writeRedirect(res, `${pending.redirectUri}?code=${code}&state=${encodeURIComponent(pending.state)}`, {
      'Set-Cookie': clearCookie,
    });
  }

  async function retireSessionPeers(session) {
    session.ending = true;
    const connectionIds = [...session.connectionIds];
    if (connectionIds.length > 0) {
      const result = await bridgeClient.disconnectWebPeers({ runId, connectionIds });
      if (!result.ok && result.reasonCode !== 'local-development-desktop-not-running') return false;
    }
    await invalidateContext(session);
    return true;
  }

  async function handleBrowserCoordination(req, res, url) {
    pruneExpired();
    if (url.search) {
      writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', message: 'Unexpected coordination query.' });
      return;
    }
    const route = url.pathname.slice(BROWSER_PREFIX.length);
    const method = req.method || 'GET';
    const isToken = method === 'POST' && route === 'token';
    const isContext = method === 'GET' && route === 'context';
    const watchContext = isContext && req.headers['x-nimi-local-dev-watch'] === 'context-end';
    const isContextEnd = method === 'POST' && route === 'context/end';
    const isCreateConnection = method === 'POST' && route === 'connections';
    const connMatch = method === 'GET' ? /^connections\/([^/]+)$/u.exec(route) : null;
    if (!isToken && !isContext && !isContextEnd && !isCreateConnection && !connMatch) {
      writeJson(res, 404, { reasonCode: 'NOT_FOUND', message: 'Not found.' });
      return;
    }

    const originHeader = req.headers.origin;
    if (
      req.headers['sec-fetch-site'] !== 'same-origin'
      || req.headers.authorization !== undefined
      || (method === 'POST' && originHeader !== site.origin)
      || (originHeader !== undefined && originHeader !== site.origin)
    ) {
      writeJson(res, 403, { reasonCode: 'FORBIDDEN', message: 'A same-origin browser request is required.' });
      return;
    }

    const { hasRaw, parsed: current } = readDevSessionCookie(req);
    const sameScope = Boolean(current && current.origin === site.origin && current.clientId === config.clientId);

    if (isToken) {
      let body;
      try {
        body = JSON.parse((await readBodyBuffer(req, 16 * 1024)).toString('utf8'));
      } catch {
        writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', message: 'Invalid JSON request body.' });
        return;
      }
      if (!isPlainObject(body) || body.clientId !== config.clientId || body.redirectUri !== config.redirectUri) {
        writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', message: 'Invalid App callback or client.' });
        return;
      }
      const code = typeof body.authorizationCode === 'string' ? body.authorizationCode : '';
      const codeVerifier = typeof body.codeVerifier === 'string' ? body.codeVerifier : '';
      const entry = authCodes.get(code);
      authCodes.delete(code);
      if (
        !entry
        || entry.expiresAt <= now()
        || entry.clientId !== body.clientId
        || entry.redirectUri !== body.redirectUri
        || !/^[A-Za-z0-9_-]{43,128}$/u.test(codeVerifier)
      ) {
        writeJson(res, 401, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID', message: 'Authorization code is invalid or expired.' });
        return;
      }
      const computedChallenge = createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
      if (!timingSafeEqualsText(computedChallenge, entry.codeChallenge)) {
        writeJson(res, 401, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID', message: 'PKCE code verifier mismatch.' });
        return;
      }

      const status = await bridgeClient.getWebStatus(runId);
      updateAppMeta(status);
      if (
        runEnded || !status.active
        || !status.developerMode
        || !status.account
        || status.account.accountGeneration !== entry.accountGeneration
        || status.account.accountId !== entry.account.accountId
      ) {
        writeJson(res, 401, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID', message: 'Nimi Home account state changed during sign-in.' });
        return;
      }

      if (sameScope) {
        const prior = contexts.get(current.id);
        if (prior && timingSafeEqualsText(prior.secret, current.secret)) {
          if (!await retireSessionPeers(prior)) {
            writeJson(res, 502, { reasonCode: 'local-development-disconnect-failed' });
            return;
          }
        }
      }

      const createdAtMs = now();
      const session = {
        contextId: `devctx_${randomBytes(16).toString('base64url')}`,
        secret: randomBytes(32).toString('base64url'),
        accountId: status.account.accountId,
        displayName: status.account.displayName,
        accountGeneration: status.account.accountGeneration,
        createdAt: new Date(createdAtMs).toISOString(),
        expiresAt: new Date(createdAtMs + CONTEXT_TTL_MS).toISOString(),
        ending: false,
        connections: new Map(),
        connectionIds: new Set(),
        waiters: new Set(),
      };
      contexts.set(session.contextId, session);
      latestContextId = session.contextId;
      writeJson(res, 200, buildContextDto(session), { 'Set-Cookie': formatSessionCookie(session) });
      return;
    }

    const expectedHeader = req.headers['x-nimi-expected-context-id'];
    const expected = typeof expectedHeader === 'string' ? expectedHeader : null;

    if (current && !sameScope) {
      if (isContext && expected === null) {
        writeJson(res, 401, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
        return;
      }
      writeJson(res, 409, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_MISMATCH' });
      return;
    }
    if (!current) {
      if (isContext && !hasRaw && expected === null && req.headers['x-nimi-optional-context'] === '1') {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      writeJson(
        res,
        401,
        { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' },
        hasRaw && expected === null ? { 'Set-Cookie': DEV_CLEAR_COOKIE } : {},
      );
      return;
    }
    if (expected === null && (!isContext || watchContext)) {
      writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', message: 'Expected context is required.' });
      return;
    }
    if (expected !== null && expected !== current.id) {
      writeJson(res, 409, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_MISMATCH' });
      return;
    }

    const session = contexts.get(current.id);
    const sessionValid = Boolean(
      session
      && timingSafeEqualsText(session.secret, current.secret)
      && Date.parse(session.expiresAt) > now(),
    );

    if (!sessionValid) {
      const shouldClear = isContextEnd || expected === null || latestContextId === current.id;
      if (session && Date.parse(session.expiresAt) <= now()) await invalidateContext(session);
      writeJson(
        res,
        401,
        { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' },
        shouldClear ? { 'Set-Cookie': DEV_CLEAR_COOKIE } : {},
      );
      return;
    }

    if (isContextEnd) {
      if (!await retireSessionPeers(session)) {
        writeJson(res, 502, { reasonCode: 'local-development-disconnect-failed' });
        return;
      }
      writeJson(res, 200, { ended: true }, { 'Set-Cookie': DEV_CLEAR_COOKIE });
      return;
    }

    if (session.ending) {
      writeJson(res, 401, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
      return;
    }

    if (isContext || isCreateConnection) {
      const status = await bridgeClient.getWebStatus(runId);
      if (!status.active && !['local-development-run-not-found', 'local-development-run-stopped',
        'local-development-developer-mode-disabled'].includes(status.reasonCode)) {
        writeJson(res, 503, { reasonCode: 'RUNTIME_COORDINATION_UNAVAILABLE' });
        return;
      }
      updateAppMeta(status);
      if (
        runEnded || !contexts.has(session.contextId) || !status.active
        || !status.developerMode
        || !status.account
        || status.account.accountGeneration !== session.accountGeneration
        || status.account.accountId !== session.accountId
      ) {
        const shouldClear = isContext && (expected === null || latestContextId === session.contextId);
        await invalidateContext(session);
        writeJson(
          res,
          401,
          { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' },
          shouldClear ? { 'Set-Cookie': DEV_CLEAR_COOKIE } : {},
        );
        return;
      }
      session.displayName = status.account.displayName;
      if (watchContext) {
        if (!res.destroyed) {
          session.waiters.add(res);
          res.once('close', () => session.waiters.delete(res));
        }
        return;
      }
      if (isContext) {
        writeJson(res, 200, buildContextDto(session));
        return;
      }
    }

    if (isCreateConnection) {
      let body;
      try {
        body = JSON.parse((await readBodyBuffer(req, MAX_JSON_BODY_BYTES)).toString('utf8'));
      } catch {
        writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', message: 'Invalid connection request body.' });
        return;
      }
      if (
        !isPlainObject(body)
        || body.bindingId !== LOCAL_DEV_BINDING_ID
        || typeof body.offerSdp !== 'string'
        || !body.offerSdp.trim()
      ) {
        writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', message: 'Invalid WebRTC offer payload.' });
        return;
      }
      const connected = await bridgeClient.connectWebPeer({
        runId,
        origin: site.origin,
        offerSdp: body.offerSdp,
        expectedAccountId: session.accountId,
        expectedAccountGeneration: session.accountGeneration,
      });
      if (!connected.ok) {
        if ([
          'local-development-run-not-found',
          'local-development-developer-mode-disabled',
          'local-development-account-required',
        ].includes(connected.reasonCode)) {
          await invalidateContext(session);
          writeJson(res, 401, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
          return;
        }
        writeJson(res, 502, {
          reasonCode: connected.reasonCode || 'DIRECT_CONNECTION_UNAVAILABLE',
          message: connected.message || 'Direct local WebRTC connection failed.',
        });
        return;
      }
      if (session.ending || contexts.get(session.contextId) !== session) {
        await bridgeClient.disconnectWebPeers({ runId, connectionIds: [connected.connectionId] });
        writeJson(res, 401, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
        return;
      }
      session.connections.set(connected.connectionId, {
        connectionId: connected.connectionId,
        bindingId: LOCAL_DEV_BINDING_ID,
        answerSdp: connected.answerSdp,
        expiresAt: connected.expiresAt,
      });
      session.connectionIds.add(connected.connectionId);
      writeJson(res, 200, {
        connectionId: connected.connectionId,
        bindingId: LOCAL_DEV_BINDING_ID,
        status: 'pending',
        answerSdp: null,
        rejectionReason: null,
        expiresAt: connected.expiresAt,
      });
      return;
    }

    // GET /api/runtime-access/browser/v1/connections/:id
    let connectionId;
    try { connectionId = decodeURIComponent(connMatch[1]); }
    catch {
      writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', message: 'Invalid connection id.' });
      return;
    }
    if (!/^[A-Za-z0-9_.:-]{1,128}$/u.test(connectionId)) {
      writeJson(res, 400, { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', message: 'Invalid connection id.' });
      return;
    }
    const cached = session.connections.get(connectionId);
    if (!cached) {
      writeJson(res, 404, { reasonCode: 'RUNTIME_CONNECTION_NOT_FOUND', message: 'Unknown local WebRTC connection.' });
      return;
    }
    if (Date.parse(cached.expiresAt) <= now()) {
      session.connections.delete(connectionId);
      writeJson(res, 200, {
        connectionId: cached.connectionId,
        bindingId: LOCAL_DEV_BINDING_ID,
        status: 'rejected',
        answerSdp: null,
        rejectionReason: 'DIRECT_CONNECTION_UNAVAILABLE',
        expiresAt: cached.expiresAt,
      });
      return;
    }
    writeJson(res, 200, {
      connectionId: cached.connectionId,
      bindingId: LOCAL_DEV_BINDING_ID,
      status: 'answered',
      answerSdp: cached.answerSdp,
      rejectionReason: null,
      expiresAt: cached.expiresAt,
    });
  }

  return (req, res, next) => {
    void (async () => {
      const h1 = req.headers.host;
      const authority = req.headers[':authority'] ?? h1;
      if (
        typeof authority !== 'string'
        || (h1 !== undefined && (typeof h1 !== 'string' || h1.toLowerCase() !== authority.toLowerCase()))
      ) {
        res.writeHead(421, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end(`Use ${site.origin}/`);
        return;
      }
      const requestHost = authority.toLowerCase();

      if (requestHost === official.host) {
        if (req.url === LOCAL_CONTEXT_END_PATH) {
          await handleLauncherNotice(req, res);
          return;
        }
        let url;
        try { url = new URL(req.url || '/', official); }
        catch {
          res.writeHead(400, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        if (url.pathname !== '/account/connect') {
          res.writeHead(421, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
          res.end(`Open the App at ${site.origin}/ (this origin serves only /account/connect).`);
          return;
        }
        if (req.method === 'GET') {
          await handleAuthorizeGet(url, res);
          return;
        }
        if (req.method === 'POST') {
          await handleAuthorizePost(req, res);
          return;
        }
        res.writeHead(405, { Allow: 'GET, POST', 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (requestHost !== site.host) {
        res.writeHead(421, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end(`Use ${site.origin}/`);
        return;
      }

      if (crossOriginIsolation && typeof res.setHeader === 'function') {
        for (const [header, value] of Object.entries(CROSS_ORIGIN_ISOLATION_HEADERS)) {
          res.setHeader(header, value);
        }
      }

      let url;
      try { url = new URL(req.url || '/', site); }
      catch {
        res.writeHead(400, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (url.pathname.startsWith(BROWSER_PREFIX)) {
        await handleBrowserCoordination(req, res, url);
        return;
      }
      if (url.pathname === RUNTIME_ACCESS_PREFIX || url.pathname.startsWith(`${RUNTIME_ACCESS_PREFIX}/`)) {
        res.writeHead(404, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (failClosedApi && (url.pathname === '/api' || url.pathname.startsWith('/api/'))) {
        writeJson(res, 404, { reasonCode: 'NOT_FOUND', message: 'Not found.' });
        return;
      }

      let file;
      try { file = decodeURIComponent(url.pathname).replaceAll('\\', '/'); }
      catch {
        res.writeHead(400, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (isSensitiveDevPath(file, root, publicDir, [])) {
        res.writeHead(403, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      // Framework request handlers can also read Node's raw and distinct headers.
      // Keep only the carrier's HttpOnly cookie inside this server boundary.
      stripDevSessionCookie(req);
      return next();
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('Local Web development middleware error.');
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
  };
}
