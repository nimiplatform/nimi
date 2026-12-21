#!/usr/bin/env node

import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';
import { parse as parseYaml } from 'yaml';

const DESCRIPTOR_RELATIVE_PATH = ['.nimi', 'run', 'desktop', 'local-development', 'presence.v1.json'];
const MAX_HEARTBEAT_AGE_MS = 10_000;
const REQUEST_TIMEOUT_MS = 5_000;
const INTENT_REQUEST_TIMEOUT_MS = 30_000;
const STATUS_POLL_MS = 350;
const AUTO_CDP_PORT = 0;
const CDP_PORT_ENV_KEY = 'NIMI_APP_DEV_CDP_PORT';
const V2_HOST_REQUIREMENT = 'nimi.app.yaml with schema_version: 2 requires Nimi Home 0.3.0-rc.1 or later.';
const TERMINAL_STATES = new Set([
  'cleanup-failed',
  'denied',
  'failed',
  'project-changed',
  'revoked',
  'stopped',
]);

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018a
export async function runDevShell(cwd, options = {}) {
  if (options.realm) throw new Error('Native Apps use the active Nimi Home and its Realm. Select the Realm when starting source Nimi.');
  if ([options.listRegistrations, options.resume, options.newRegistration].filter(Boolean).length > 1) {
    throw new DevShellError('local-development-intent-invalid', '--list-registrations, --resume and --new-registration cannot be combined.');
  }
  if (options.resume && !/^dev-project-[A-Za-z0-9_-]{1,148}$/u.test(options.resume)) {
    throw new DevShellError('local-development-selector-invalid', '--resume requires a current-host selector from --list-registrations.');
  }
  const shell = normalizeShell(options.shell || 'electron');
  assertLocalDevelopmentPlatform(process.platform, shell);
  const projectRoot = await canonicalProjectRoot(cwd, options.dir);
  const cdpPort = options.listRegistrations ? undefined : await resolveRequestedCdpPort(projectRoot, options);
  const { appId, manifestVersion } = await readManifestIdentity(projectRoot);
  const descriptorPath = options.descriptorPath
    ? path.resolve(options.descriptorPath)
    : path.join(homedir(), ...DESCRIPTOR_RELATIVE_PATH);
  const descriptor = await readPresenceDescriptor(descriptorPath, options.now?.() ?? Date.now());
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new DevShellError('local-development-launcher-unavailable', 'This Node.js runtime does not provide fetch.');
  }
  if (!options.listRegistrations && !(await isManagedWebProject(projectRoot))) {
    await assertProjectElectronRuntime(projectRoot);
  }
  let registrationSelector = options.resume;
  if (options.listRegistrations || (!options.resume && !options.newRegistration)) {
    const listed = await postJson(fetchImpl, descriptor, '/v1/registrations', {
      schemaVersion: 1, appId, projectRoot, shell,
    });
    if (listed?.status === 'error' && listed.reasonCode === 'local-development-protocol-version-unsupported') {
      throw protocolVersionError();
    }
    if (listed?.status !== 'ok' || !Array.isArray(listed.registrations)) {
      throw new DevShellError(listed?.reasonCode || 'local-development-intent-invalid', 'Desktop could not list current-host registrations.');
    }
    const output = options.output ?? process.stdout;
    for (const row of listed.registrations) {
      if (typeof row.selector !== 'string' || !/^dev-project-[A-Za-z0-9_-]{1,148}$/u.test(row.selector)
        || typeof row.displayName !== 'string' || !Number.isSafeInteger(row.registeredAtUnixMs)) {
        throw new DevShellError('local-development-intent-invalid', 'Desktop returned an invalid registration projection.');
      }
    }
    if (options.listRegistrations) {
      printRegistrations(output, listed.registrations);
      output.write(listed.registrations.length
        ? '[nimi-app dev] Resume an explicit selection with: pnpm dev -- --resume <selector>\n'
        : '[nimi-app dev] No current-host registrations for this project. Run pnpm dev to create one.\n');
      return listed.registrations;
    }
    if (listed.registrations.length) {
      registrationSelector = await selectRegistration(listed.registrations, options);
    }
  }

  const startIntent = {
    schemaVersion: 1,
    appId,
    projectRoot,
    shell,
    ...(cdpPort === undefined ? {} : { cdpPort }),
    ...(registrationSelector ? { registrationSelector } : {}),
    ...(options.newRegistration ? { newRegistration: true } : {}),
  };
  const start = await postJson(fetchImpl, descriptor, '/v1/start', startIntent);
  if (start?.reasonCode === 'local-development-project-already-registered') {
    throw new DevShellError(start.reasonCode, 'Another folder is registered for this App. Remove its development registration in Home before switching folders.');
  }
  if (start?.reasonCode === 'local-development-registration-selection-required') {
    throw new DevShellError(start.reasonCode, 'This project is already registered. Use --list-registrations and --resume <selector>.');
  }
  // Older Home builds read the retired top-level display_name. Their v1
  // response cannot distinguish that failure from an actual project change.
  if (manifestVersion === 2
    && start?.status === 'error' && start.reasonCode === 'local-development-project-changed') {
    throw new DevShellError(start.reasonCode,
      `Home could not verify the project. ${V2_HOST_REQUIREMENT} If Home is older, update and restart it. `
      + 'Otherwise check the project path, app_id and package.json dev scripts for changes.');
  }
  const initial = parseBridgeRun(start);
  if (!initial.runId) {
    throw bridgeError(start, initial);
  }
  const output = options.output ?? process.stdout;
  const errorOutput = options.errorOutput ?? process.stderr;
  const signal = options.signal;
  let lastState = '';
  let lastLogSequence = 0;
  let cancelling = false;

  const cancel = async () => {
    if (cancelling) return;
    cancelling = true;
    try {
      await postJson(fetchImpl, descriptor, '/v1/cancel', {
        schemaVersion: 1,
        runId: initial.runId,
      });
    } catch {
      // Desktop owns final process cleanup. Signal handling never invents success.
    }
  };
  const removeSignalHandlers = installSignalHandlers(cancel, options.installSignalHandlers !== false);

  try {
    let current = initial;
    for (;;) {
      printStatusTransition(output, current, lastState);
      if (current.state !== lastState) lastState = current.state;
      lastLogSequence = printNewLogs(output, current, lastLogSequence);
      if (TERMINAL_STATES.has(current.state)) {
        // Desktop may finish an ordinary stop from its own UI, without a CLI signal.
        if (current.state === 'stopped') return current;
        throw new DevShellError(
          current.reasonCode || `local-development-${current.state}`,
          current.message || `Nimi local development ended in state ${current.state}.`,
        );
      }
      if (signal?.aborted) {
        await cancel();
        return current;
      }
      await delay(STATUS_POLL_MS, signal);
      const response = await postJson(fetchImpl, descriptor, '/v1/status', {
        schemaVersion: 1,
        runId: initial.runId,
      });
      current = parseBridgeRun(response);
    }
  } catch (error) {
    if (signal?.aborted) {
      await cancel();
      return initial;
    }
    const message = error instanceof Error ? error.message : String(error);
    errorOutput.write(`[nimi-app dev] ${message}\n`);
    throw error;
  } finally {
    removeSignalHandlers();
  }
}

function printRegistrations(output, registrations) {
  for (const [index, row] of registrations.entries()) {
    output.write(`${index + 1}. ${row.selector}\t${new Date(row.registeredAtUnixMs).toISOString()}\t${row.displayName}\n`);
  }
}

async function selectRegistration(registrations, options) {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  printRegistrations(output, registrations);
  const guidance = 'Resume with --resume <selector>. To start over, remove the existing development registration in Home first.';
  if (!input.isTTY || !output.isTTY) {
    throw new DevShellError('local-development-registration-selection-required', guidance);
  }
  const prompt = createInterface({ input, output });
  try {
    const answer = (await prompt.question(
      '[nimi-app dev] Resume which registration? Enter its number (empty cancels): ',
      options.signal ? { signal: options.signal } : undefined,
    )).trim();
    const index = /^\d+$/u.test(answer) ? Number(answer) - 1 : -1;
    if (!Number.isSafeInteger(index) || !registrations[index]) {
      throw new DevShellError('local-development-registration-selection-required', guidance);
    }
    return registrations[index].selector;
  } finally {
    prompt.close();
  }
}

export function assertLocalDevelopmentPlatform(platform, shell) {
  if (shell !== 'electron') {
    throw new DevShellError(
      'local-development-platform-unsupported',
      'Nimi local development accepts only the Desktop-supervised Electron carrier.',
    );
  }
  if (platform === 'win32' || platform === 'darwin') return;
  throw new DevShellError(
    'local-development-platform-unsupported',
    'Nimi protected local development is not admitted on this platform.',
  );
}

// This is a dependency-presence check, not executable identity or admission.
// Desktop still verifies and supervises the actual Host process.
export async function assertProjectElectronRuntime(projectRoot, platform = process.platform) {
  if (platform !== 'win32') return;
  const executable = path.join(projectRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  const available = await stat(executable).then((value) => value.isFile()).catch(() => false);
  if (!available) {
    throw new DevShellError(
      'local-development-launcher-unavailable',
      'The project Electron binary is missing (node_modules/electron/dist/electron.exe). '
      + 'For the matched Electron package, run pnpm exec install-electron --no in this project, '
      + 'resolve any reported installation error, then retry nimi-app dev.',
    );
  }
}

export async function isManagedWebProject(projectRoot) {
  try {
    const raw = await readFile(path.join(projectRoot, 'nimi.app.yaml'), 'utf8');
    const parsed = parseYaml(raw);
    return Array.isArray(parsed?.carriers)
      && parsed.carriers.includes('managed-web')
      && !parsed.carriers.includes('native');
  } catch {
    return false;
  }
}

export class DevShellError extends Error {
  constructor(reasonCode, message) {
    super(message);
    this.name = 'DevShellError';
    this.reasonCode = reasonCode;
  }
}

async function canonicalProjectRoot(cwd, requestedDir) {
  const candidate = path.resolve(cwd, String(requestedDir || '.'));
  const canonical = await realpath(candidate).catch(() => null);
  if (!canonical) {
    throw new DevShellError('local-development-project-changed', `Project directory does not exist: ${candidate}`);
  }
  const metadata = await lstat(canonical);
  if (!metadata.isDirectory()) {
    throw new DevShellError('local-development-project-changed', `Project root is not a directory: ${candidate}`);
  }
  return canonical;
}

async function readManifestIdentity(projectRoot) {
  let raw;
  try {
    raw = await readFile(path.join(projectRoot, 'nimi.app.yaml'), 'utf8');
  } catch {
    throw new DevShellError('local-development-project-changed', 'nimi.app.yaml is required.');
  }
  let document;
  try {
    document = parseYaml(raw);
  } catch {
    throw new DevShellError('local-development-project-changed', 'nimi.app.yaml is not valid YAML.');
  }
  const appId = typeof document?.app_id === 'string' ? document.app_id : '';
  if (!isExactIdentifier(appId)) {
    throw new DevShellError('local-development-project-changed', 'nimi.app.yaml requires an exact app_id.');
  }
  return { appId, manifestVersion: document.schema_version };
}

function protocolVersionError() {
  return new DevShellError('local-development-protocol-version-unsupported',
    `Home and App Tools use different development protocol versions. ${V2_HOST_REQUIREMENT} Update both and restart Home.`);
}

async function readPresenceDescriptor(descriptorPath, now) {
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
    if (raw.desktopAppId !== 'nimi.desktop' || !Number.isSafeInteger(raw.schemaVersion)) throw new Error('identity');
    if (!Number.isSafeInteger(raw.desktopPid) || raw.desktopPid <= 0) throw new Error('pid');
    const heartbeat = Date.parse(requireText(raw.lastHeartbeatAt));
    if (!Number.isFinite(heartbeat) || now - heartbeat > MAX_HEARTBEAT_AGE_MS || heartbeat - now > 5_000) {
      throw new Error('heartbeat');
    }
    if (typeof raw.callerToken !== 'string' || !/^[0-9a-f]{64}$/u.test(raw.callerToken)) throw new Error('caller-token');
    const endpoint = normalizeLoopbackEndpoint(raw.endpoint);
    if (raw.schemaVersion !== 1) throw protocolVersionError();
    return { endpoint, callerToken: raw.callerToken };
  } catch (error) {
    if (error instanceof DevShellError) throw error;
    throw new DevShellError(
      'local-development-desktop-not-running',
      'Nimi is not running. Open Nimi, sign in, and run this command again.',
    );
  }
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

async function postJson(fetchImpl, desktop, route, body) {
  let response;
  try {
    response = await fetchImpl(`${desktop.endpoint}${route}`, {
      method: 'POST',
      // The token read from the owner-only presence file proves this caller
      // is the official launcher running as the same OS user.
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${desktop.callerToken}` },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(route === '/v1/start' || route === '/v1/registrations'
        ? INTENT_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new DevShellError(
      'local-development-desktop-not-running',
      route === '/v1/status'
        ? 'Nimi Home did not return the final App status. To confirm a planned stop, press Ctrl+C in the App terminal before quitting Home.'
        : 'The Nimi development supervisor is unavailable.',
    );
  }
  if (!response || response.status !== 200) {
    throw new DevShellError('local-development-launcher-unavailable', 'Nimi rejected the development intent transport.');
  }
  try {
    return await response.json();
  } catch {
    throw new DevShellError('local-development-launcher-unavailable', 'Nimi returned an invalid development response.');
  }
}

function parseBridgeRun(response) {
  if (!isPlainObject(response)) throw new DevShellError('local-development-launcher-unavailable', 'Invalid Desktop response.');
  if (response.status === 'error') {
    throw bridgeError(response, null);
  }
  const run = response.run;
  if (response.status !== 'ok' || !isPlainObject(run) || !Number.isSafeInteger(run.schemaVersion)) {
    throw new DevShellError('local-development-launcher-unavailable', 'Invalid Desktop run status.');
  }
  if (run.schemaVersion !== 1) throw protocolVersionError();
  const expectedKeys = [
    'appId',
    'canonicalProjectRoot',
    ...(run.cdpPort === undefined ? [] : ['cdpPort']),
    'displayName',
    'hostGeneration',
    'logSequence',
    'logs',
    'message',
    'rendererOrigin',
    'retryable',
    'runId',
    'schemaVersion',
    'shell',
    'state',
    ...(run.reasonCode === undefined ? [] : ['reasonCode']),
  ].sort();
  if (Object.keys(run).sort().join(',') !== expectedKeys.join(',')) {
    throw new DevShellError(
      'local-development-launcher-unavailable',
      'Desktop run status contains forbidden fields.',
    );
  }
  const state = requireText(run.state);
  const runId = requireText(run.runId);
  if (!isSelector(runId, 'dev-run') || !isExactIdentifier(run.appId) || run.shell !== 'electron') {
    throw new DevShellError('local-development-launcher-unavailable', 'Desktop run identity validation failed.');
  }
  const logs = Array.isArray(run.logs)
    ? run.logs.map((entry) => parseLog(entry)).filter(Boolean)
    : [];
  return {
    state,
    runId,
    appId: run.appId,
    shell: run.shell,
    message: requireText(run.message),
    reasonCode: typeof run.reasonCode === 'string' ? run.reasonCode : '',
    hostGeneration: Number.isSafeInteger(run.hostGeneration) ? run.hostGeneration : 0,
    cdpPort: run.cdpPort === undefined ? undefined : reportedCdpPort(run.cdpPort),
    logs,
  };
}

function parseLog(value) {
  if (!isPlainObject(value) || !Number.isSafeInteger(value.sequence) || value.sequence <= 0) return null;
  if (typeof value.stream !== 'string' || typeof value.message !== 'string') return null;
  return { sequence: value.sequence, stream: value.stream, message: value.message };
}

function bridgeError(response, run) {
  const reasonCode = typeof response?.reasonCode === 'string'
    ? response.reasonCode
    : run?.reasonCode || 'local-development-launcher-unavailable';
  if (reasonCode === 'local-development-protocol-version-unsupported') return protocolVersionError();
  if (reasonCode === 'local-development-manifest-version-unsupported') {
    return new DevShellError(reasonCode, `Check the manifest format. ${V2_HOST_REQUIREMENT} Run nimi-app check after updating the manifest.`);
  }
  return new DevShellError(reasonCode, `Nimi rejected local development (${reasonCode}).`);
}

function printStatusTransition(output, status, previousState) {
  if (status.state === previousState) return;
  const generation = status.hostGeneration > 0 ? ` · host ${status.hostGeneration}` : '';
  const cdp = status.cdpPort === undefined ? '' : ` · CDP http://127.0.0.1:${status.cdpPort}`;
  output.write(`[nimi-app dev] ${status.state}${generation}${cdp}: ${status.message}\n`);
}

function printNewLogs(output, status, previousSequence) {
  let sequence = previousSequence;
  for (const entry of status.logs) {
    if (entry.sequence <= previousSequence) continue;
    sequence = Math.max(sequence, entry.sequence);
    if (entry.message) output.write(`[${entry.stream}] ${entry.message}\n`);
  }
  return sequence;
}

function installSignalHandlers(cancel, enabled) {
  if (!enabled) return () => {};
  const handlers = new Map();
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const handler = () => { void cancel(); };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}

function normalizeShell(value) {
  if (value !== 'electron') {
    throw new DevShellError(
      'local-development-platform-unsupported',
      '--shell must be electron; Tauri is not an admitted local-development carrier.',
    );
  }
  return value;
}

function normalizeCdpPort(value) {
  const raw = typeof value === 'number' ? String(value) : value;
  if (typeof raw !== 'string'
    || raw.trim() !== raw
    || !/^(?:0|[1-9][0-9]*)$/u.test(raw)) {
    throw new DevShellError(
      'local-development-cdp-port-invalid',
      '--cdp-port must be a canonical decimal integer from 1024 through 65535.',
    );
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    throw new DevShellError(
      'local-development-cdp-port-invalid',
      '--cdp-port must be a canonical decimal integer from 1024 through 65535.',
    );
  }
  return port;
}

async function resolveRequestedCdpPort(projectRoot, options) {
  if (options.noCdp) {
    if (options.cdpPort !== undefined && options.cdpPort !== null && options.cdpPort !== '') {
      throw new DevShellError(
        'local-development-cdp-configuration-conflict',
        '--cdp-port and --no-cdp cannot be combined.',
      );
    }
    return undefined;
  }
  if (options.cdpPort !== undefined && options.cdpPort !== null && options.cdpPort !== '') {
    return normalizeCdpPort(options.cdpPort);
  }
  const configured = await readProjectCdpPort(projectRoot);
  return configured === undefined ? AUTO_CDP_PORT : normalizeCdpPort(configured);
}

async function readProjectCdpPort(projectRoot) {
  let raw;
  try {
    raw = await readFile(path.join(projectRoot, '.env'), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw new DevShellError(
      'local-development-cdp-port-invalid',
      `Unable to read ${CDP_PORT_ENV_KEY} from the project .env.`,
    );
  }
  let declarations;
  try {
    declarations = parseEnv(raw);
  } catch {
    throw new DevShellError(
      'local-development-cdp-port-invalid',
      `The project .env is invalid while reading ${CDP_PORT_ENV_KEY}.`,
    );
  }
  return declarations[CDP_PORT_ENV_KEY];
}

function reportedCdpPort(value) {
  if (!Number.isSafeInteger(value) || value < 1024 || value > 65535) {
    throw new DevShellError(
      'local-development-launcher-unavailable',
      'Desktop returned an invalid Electron CDP port.',
    );
  }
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

function isExactIdentifier(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 160
    && /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$/.test(value);
}

function isSelector(value, prefix) {
  return typeof value === 'string'
    && value.startsWith(`${prefix}-`)
    && value.length <= 160
    && /^[a-zA-Z0-9_-]+$/.test(value);
}

function requireText(value) {
  if (typeof value !== 'string' || !value || value.trim() !== value) throw new Error('text');
  return value;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function delay(ms, signal) {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
