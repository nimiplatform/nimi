import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { spawnCommand } from './command-runner.mjs';
import { composePnpmSpawn } from './pnpm-command.mjs';
import { runSourceRuntimeDevelopment } from '../dev-runtime.mjs';
import { readDevelopmentRealm, developmentRealmEnvironment, readSupervisorRealm, localBrowserApiOrigin } from './development-realm.mjs';

const execute = promisify(execFile);
const acceptsRealmKeys = (value) => Array.isArray(value?.keys) && value.keys.length > 0
  && value.keys.every((key) => key.kty === 'RSA' && key.kid && key.n && key.e);

export function readDesktopDevEnvironment(root, environment = process.env) {
  const envPath = path.join(root, '.env');
  return { ...(existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {}), ...environment };
}

export function desktopWebRealmOrigin(realm) {
  return realm.name === 'local'
    ? localBrowserApiOrigin(realm.apiOrigin, realm.webOrigin)
    : new URL(realm.apiOrigin).origin;
}

function portOccupied(url) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const socket = net.connect({ host: hostname, port: Number(port) });
    const finish = (occupied) => { socket.destroy(); resolve(occupied); };
    socket.setTimeout(1500, () => finish(true));
    socket.once('connect', () => finish(true));
    socket.once('error', (error) => finish(error.code !== 'ECONNREFUSED'));
  });
}

// A responding unrelated process must never be treated as a ready dependency.
export async function probeDevHttp(url, accepts, { text = false } = {}) {
  let response;
  try {
    response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
  } catch {
    return { state: await portOccupied(url) ? 'unavailable' : 'missing' };
  }
  if (!response.ok) return { state: 'unavailable', detail: `HTTP ${response.status}` };
  try {
    const value = text ? await response.text() : await response.json();
    return { state: accepts(value) ? 'ready' : 'conflict' };
  } catch {
    return { state: 'conflict' };
  }
}

export function desktopHttpDependencies(root, realm = readDevelopmentRealm(root)) {
  if (realm.name === 'official') return [];
  const realmOrigin = realm.apiOrigin;
  const realtimeOrigin = realm.realtimeOrigin;
  const webOrigin = realm.webOrigin;
  const webRoot = realpathSync(path.join(root, 'apps', 'web'));
  const workspace = createHash('sha256').update(process.platform === 'win32' ? webRoot.toLowerCase() : webRoot).digest('hex');
  return [
    { name: 'Realm API', script: 'dev:api', external: true,
      probe: () => probeDevHttp(`${realmOrigin}/api/auth/jwks`, acceptsRealmKeys) },
    { name: 'Realm Realtime', script: 'dev:realtime', external: true,
      probe: () => probeDevHttp(`${realtimeOrigin}/socket.io/?EIO=4&transport=polling`, (value) => {
        if (!value.startsWith('0')) return false;
        const packet = JSON.parse(value.slice(1));
        return typeof packet.sid === 'string' && Array.isArray(packet.upgrades) && packet.pingInterval > 0;
      }, { text: true }) },
    { name: 'Web', script: 'dev:web',
      probe: async ({ afterRealmStartup = false, signal } = {}) => {
        // A matching Web proxy may briefly return 502 when Realm restarts.
        // Recheck ownership on each attempt, including when the old Web exits.
        const deadline = Date.now() + (afterRealmStartup ? 3000 : 0);
        for (;;) {
          signal?.throwIfAborted();
          const identity = await probeDevHttp(`${webOrigin}/__nimi_web_dev__`, (value) => value?.application === 'nimi-web'
            && value.workspace === workspace && value.mode === 'development');
          if (identity.state !== 'ready') return identity;
          const keys = await probeDevHttp(`${webOrigin}/api/auth/jwks`, acceptsRealmKeys);
          if (keys.detail !== 'HTTP 502' || Date.now() >= deadline) return keys;
          await delay(250, undefined, { signal });
        }
      } },
  ];
}

export function validateRealmDevDirectory(directory, baseDirectory = process.cwd()) {
  if (!directory) throw new Error('Realm services are missing. Set NIMI_DEV_REALM_DIR in .env to your configured Realm development workspace, or start Realm API (3002) and Realtime (3003) separately.');
  const root = realpathSync(path.resolve(baseDirectory, directory));
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const command of ['dev:infra', 'dev:api', 'dev:realtime']) {
    if (typeof manifest.scripts?.[command] !== 'string') throw new Error(`Realm development workspace must provide pnpm ${command}: ${root}`);
  }
  return root;
}

function assertCompatibleDependency(name, result) {
  if (result.state === 'unconfirmed') throw new Error(`${name}: ${result.detail}`);
  if (result.state === 'conflict') throw new Error(`${name}: ${result.detail || 'another service or workspace occupies the required endpoint.'} Coordinate a switch with its owner.`);
}

export async function waitForDevDependency(service, { signal, timeoutMs = 180_000, failure = () => undefined } = {}) {
  const deadline = Date.now() + timeoutMs;
  let result;
  do {
    signal?.throwIfAborted();
    const error = failure();
    if (error) throw error;
    result = await service.probe();
    if (result.state === 'ready') return;
    assertCompatibleDependency(service.name, result);
    await delay(500, undefined, { signal });
  } while (Date.now() < deadline);
  throw new Error(`${service.name} did not become ready within ${timeoutMs / 1000}s (${result?.detail || result?.state}).`);
}

// Process/endpoint observations decide whether to start the source supervisor.
// Desktop still performs the protected native admission and readiness handshake.
export async function probeSourceRuntime(root, realm, { platform = process.platform, executeCommand = execute, homeDirectory = os.homedir() } = {}) {
  let rows;
  let endpoint;
  const runtimeName = /^(?:nimi(?:\.exe)?|nimi-runtime)$/iu;
  const supervisorName = /^nimi-source-runtime-supervisor(?:\.exe)?$/iu;
  const unavailable = (detail) => ({ state: 'unavailable', detail });
  try {
    if (platform === 'win32') {
      const command = [
        '$ErrorActionPreference = "Stop"',
        '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value.ToLowerInvariant()',
        '$hash = [System.Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($sid))',
        '$identity = ([BitConverter]::ToString($hash)).Replace("-", "").ToLowerInvariant()',
        '$pipe = "\\\\.\\pipe\\nimi-runtime-source-local-development-$identity-desktop-v1"',
        '$rows = @(Get-CimInstance Win32_Process -Filter "Name = \'nimi.exe\' OR Name = \'nimi-source-runtime-supervisor.exe\'" | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine)',
        '@{ rows = $rows; endpoint = (Test-Path -LiteralPath $pipe) } | ConvertTo-Json -Depth 4 -Compress',
      ].join('\n');
      const { stdout } = await executeCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 10_000 });
      if (typeof stdout !== 'string' || !stdout.trim()) return unavailable('PowerShell source Runtime observation returned empty JSON output.');
      let observation;
      try { observation = JSON.parse(stdout); }
      catch { return unavailable(`PowerShell source Runtime observation returned incomplete or invalid JSON (${Buffer.byteLength(stdout)} bytes).`); }
      ({ rows, endpoint } = observation || {});
    } else if (platform === 'darwin') {
      const { stdout } = await executeCommand('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { timeout: 10_000 });
      rows = stdout.split('\n').flatMap((line) => {
        const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/u);
        if (!match) return [];
        const [, pid, parentPid, executable] = match;
        return [{
          ProcessId: Number(pid),
          ParentProcessId: Number(parentPid),
          // During exec, ps can report the process name before the absolute path is available.
          ExecutablePath: path.posix.isAbsolute(executable) ? executable : null,
          Name: path.posix.basename(executable),
        }];
      }).filter(row => row.Name === 'nimi-runtime' || supervisorName.test(row.Name));
      for (const row of rows) {
        try { row.CommandLine = (await executeCommand('/bin/ps', ['-ww', '-p', String(row.ProcessId), '-o', 'args='], { timeout: 10_000 })).stdout; }
        catch (error) { if (error.code !== 1) throw error; row.CommandLine = null; }
      }
    } else {
      throw new Error('Desktop source development requires Windows x64 or macOS arm64.');
    }
  } catch (error) {
    if (!['win32', 'darwin'].includes(platform)) throw error;
    // Never turn failed/partial process discovery into permission to spawn.
    // Do not print the captured command lines or raw CIM response.
    return unavailable('Source Runtime process/endpoint observation is unavailable.');
  }
  if (!Array.isArray(rows) || (platform === 'win32' && typeof endpoint !== 'boolean')
    || rows.some(row => !row || typeof row.Name !== 'string' || !Number.isSafeInteger(row.ProcessId) || row.ProcessId < 1
      || !Number.isSafeInteger(row.ParentProcessId) || row.ParentProcessId < 1
      || (!runtimeName.test(row.Name) && !supervisorName.test(row.Name)))) {
    return unavailable('Source Runtime process observation is incomplete.');
  }
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const expected = pathApi.join(root, '.nimi', 'local', platform === 'win32' ? 'imp6' : 'imp3', 'runtime-local-development', platform === 'win32' ? 'nimi.exe' : 'nimi-runtime');
  const normalize = value => typeof value === 'string' && value ? (platform === 'win32' ? pathApi.normalize(value).toLowerCase() : value) : '';
  const commandTail = row => {
    if (!normalize(row.ExecutablePath) || typeof row.CommandLine !== 'string' || !row.CommandLine.trim()) return null;
    if (normalize(pathApi.basename(row.ExecutablePath)) !== normalize(row.Name)) return null;
    const command = row.CommandLine.trim();
    // ps joins argv without quoting; its exact comm prefix can contain spaces.
    if (platform === 'darwin' && command.startsWith(row.ExecutablePath + ' ')) return command.slice(row.ExecutablePath.length + 1).trim();
    const match = command.match(/^(?:"([^"]+)"|([^\s"]+))(?:\s+(.*))?$/su);
    return match && normalize(match[1] || match[2]) === normalize(row.ExecutablePath) ? (match[3] || '') : null;
  };
  // The same CLI executable also has client commands such as status and app
  // watch. Only exclude them when the executable and its command are readable.
  const clientCommand = /^(?:--\s+)*(?:app|audit|config|doctor|health|logs|status|version)(?:\s|$)/u;
  const runtimes = rows.filter(row => runtimeName.test(row.Name) && !clientCommand.test(commandTail(row) ?? ''));
  const supervisors = rows.filter(row => supervisorName.test(row.Name));
  if (runtimes.some(row => commandTail(row) !== null && normalize(row.ExecutablePath) !== normalize(expected))) {
    return { state: 'conflict', detail: 'A Nimi process uses a different Runtime executable.' };
  }
  if (runtimes.some(row => commandTail(row) === null)) return unavailable('A Nimi process has incomplete executable or command information.');
  const candidates = runtimes.filter(row => /^serve(?:\s|$)/u.test(commandTail(row))
    && supervisors.some(owner => owner.ProcessId === row.ParentProcessId));
  if (candidates.length > 1) return { state: 'conflict', detail: 'More than one supervised Runtime serve process was observed.' };
  const runtime = candidates[0];
  for (const row of runtimes) {
    if (row === runtime) continue;
    // This helper is launched by the Runtime itself. A second serve, another
    // executable, or a process with unverified ancestry is never exempted.
    if (runtime && row.ParentProcessId === runtime.ProcessId && /^managed-image-backend\s+serve(?:\s|$)/u.test(commandTail(row))) continue;
    if (!runtime && !rows.some(parent => parent.ProcessId === row.ParentProcessId)) return unavailable('The source Runtime process owner has not been observed.');
    return { state: 'conflict', detail: 'An additional Nimi process is not the owned managed image backend.' };
  }
  if (supervisors.length > 1) return unavailable('Multiple source supervisors are still being observed.');
  const owner = runtime ? supervisors.find(row => row.ProcessId === runtime.ParentProcessId) : supervisors[0];
  let observed;
  if (owner) {
    const command = commandTail(owner);
    const active = command === null ? null : readSupervisorRealm(command);
    observed = { host: 'source', realm: null, runtimePid: runtime?.ProcessId ?? null };
    if (!active) {
      return { ...unavailable('Source supervisor Realm information is unavailable or ambiguous.'), observed };
    }
    const { apiOrigin, ...fields } = active;
    observed.realm = { ...fields, origin: apiOrigin };
    const different = Object.keys(active).find(key => active[key] !== realm[key]);
    if (different) {
      return { state: 'conflict', observed, detail: `Source supervisor ${different} is ${active[different]}. Requested ${realm[different]}.` };
    }
    if (active.name === 'local' && ['realtimeOrigin', 'webOrigin', 'environmentId'].some(key => !Object.hasOwn(active, key))) {
      return { state: 'unconfirmed', observed, detail: 'This supervisor does not report the full local Realm selection. Check its owner terminal before switching.' };
    }
  }
  if (platform === 'darwin' && runtime) {
    const socket = path.posix.join(homeDirectory, 'Library', 'Application Support', 'Nimi', 'RuntimeLocalDevelopment', 'run', 'runtime-desktop.sock');
    try {
      const { stdout } = await executeCommand('/usr/sbin/lsof', ['-nP', '-a', '-p', String(runtime.ProcessId), '-U', '-Fn'], { timeout: 10_000 });
      endpoint = stdout.split('\n').includes(`n${socket}`);
    } catch (error) {
      if (error.code !== 1) return { ...unavailable('Source Runtime socket observation is unavailable.'), observed };
      endpoint = false;
    }
  }
  if (runtime) return { state: endpoint ? 'ready' : 'starting', observed };
  if (owner) return { state: 'starting', observed, detail: 'Source supervisor is present; waiting for its Runtime serve process.' };
  return endpoint ? unavailable('Source endpoint appeared before its process owner could be identified.') : { state: 'missing' };
}

// Preserve the first failure even if graceful cleanup blocks or itself fails.
export async function reportDesktopStartupFailure(error, phase, close, report = message => process.stderr.write(message)) {
  const message = error instanceof Error ? error.message : String(error);
  report(`[desktop-deps] Startup ${error?.name === 'AbortError' ? 'canceled' : 'failed'} during ${phase}: ${message}\n`);
  report('[desktop-deps] Waiting for owned dependency cleanup.\n');
  try { await close(); }
  catch (cleanupError) { report(`[desktop-deps] Cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}\n`); }
  throw error;
}

export async function prepareSourceRuntimeDependency(runtime, owner, { signal, log = () => undefined, timeoutMs } = {}) {
  let started = false;
  let observedOtherOwner = false;
  let waitingReported = false;
  await waitForDevDependency({ ...runtime, probe: async () => {
    const result = await runtime.probe();
    if (result.state === 'missing' && !started) {
      if (observedOtherOwner) throw new Error('The independently started source Runtime stopped before becoming ready. Restart it in its owner terminal.');
      log('Starting source Runtime…');
      owner.start(); started = true;
      return { state: 'starting' };
    }
    if (result.state === 'starting' && !started) observedOtherOwner = true;
    if (result.state === 'ready' && !started) log('Reusing source Runtime.');
    else if (['starting', 'unavailable', 'missing'].includes(result.state) && !waitingReported) {
      log('Waiting for source Runtime observations to become complete.'); waitingReported = true;
    }
    return result;
  } }, { signal, timeoutMs, failure: owner.failure });
}

// pnpm can exit before its descendants release their listeners. On Darwin
// a group with only exiting members can briefly report EPERM before ESRCH.
async function stopOwnedProcessGroup(pid) {
  for (const [signal, graceMs] of [['SIGTERM', 3000], ['SIGKILL', 1000]]) {
    let denied;
    try { process.kill(-pid, signal); }
    catch (cause) {
      if (cause.code === 'ESRCH') return;
      if (cause.code !== 'EPERM') throw cause;
      denied = cause;
    }
    const deadline = Date.now() + (denied ? 250 : graceMs);
    for (;;) {
      await delay(25);
      try { process.kill(-pid, 0); }
      catch (cause) {
        if (cause.code === 'ESRCH') return;
        if (cause.code !== 'EPERM' || Date.now() >= deadline) throw cause;
        continue;
      }
      if (Date.now() >= deadline) break;
    }
    if (denied) throw denied;
  }
  throw new Error(`Owned development process group ${pid} did not exit after SIGKILL.`);
}

export function launchDevService(root, service, env, logRoot, ownerSignal) {
  ownerSignal?.throwIfAborted();
  const plan = composePnpmSpawn(['run', service.script], { env });
  const child = spawnCommand(plan.command, plan.args, {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    windowsVerbatimArguments: plan.windowsVerbatimArguments, detached: process.platform !== 'win32',
  });
  const logPath = path.join(logRoot, `${service.script.replaceAll(':', '-')}-${child.pid}.log`);
  let error;
  let exited = false;
  let groupStopped = false;
  let stopping = false;
  let writes = Promise.resolve();
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk) => { writes = writes.then(() => appendFile(logPath, chunk)).catch((cause) => { error = cause; }); });
  }
  const done = new Promise((resolve) => {
    child.once('error', (cause) => { error = cause; exited = true; resolve(); });
    child.once('exit', (code, signal) => {
      exited = true;
      if (!stopping && (service.script !== 'dev:infra' || code !== 0)) error = new Error(`${service.name} exited (${code ?? signal}). See ${logPath}`);
      resolve();
    });
  });
  // Terminal interruption can end the pnpm launcher before Electron finishes
  // quitting. Signal our detached services immediately and join the same
  // cleanup task when the Desktop owner reaches close().
  let stopTask;
  const stop = () => stopTask ??= stopService().catch((cause) => {
    stopTask = undefined;
    throw cause;
  });
  const onAbort = () => { void stop().catch((cause) => { error = cause; }); };
  ownerSignal?.addEventListener('abort', onAbort, { once: true });
  async function stopService() {
    stopping = true;
    ownerSignal?.removeEventListener('abort', onAbort);
    if (process.platform === 'win32') {
      if (!exited && child.pid) {
        await execute('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).catch((cause) => {
          if (!exited) throw cause;
        });
      }
    } else if (!groupStopped && child.pid) {
      await stopOwnedProcessGroup(child.pid);
      groupStopped = true;
    }
    await writes;
  }
  return { logPath, failure: () => error, done, stop };
}

export async function prepareDesktopDevDependencies(root, { signal, realm = readDevelopmentRealm(root), externalEnvironment = process.env, probeRuntime = probeSourceRuntime } = {}) {
  const env = readDesktopDevEnvironment(root);
  const logRoot = path.join(root, '.nimi', 'local', 'dev-services');
  mkdirSync(logRoot, { recursive: true });
  const owned = [];
  let awaitingRuntimeConstruction = false;
  const runtimeOwner = createSourceRuntimeOwner((runtimeSignal) => {
    awaitingRuntimeConstruction = process.platform === 'win32';
    return runSourceRuntimeDevelopment({
      argv: ['--realm', realm.name], env: { ...env, ...developmentRealmEnvironment(realm) }, repoRoot: root, signal: runtimeSignal,
      onRuntimeConstructed: () => { awaitingRuntimeConstruction = false; },
    });
  });
  let closeTask;
  let phase = 'dependency preflight';
  const log = (message) => process.stdout.write(`[desktop-deps] ${message}\n`);
  log(`Realm: ${realm.name} (${realm.apiOrigin})`);
  const close = () => {
    closeTask ??= (async () => {
      await runtimeOwner.close();
      const stopped = await Promise.allSettled(owned.reverse().map((child) => child.stop()));
      for (const result of stopped) if (result.status === 'rejected') process.stderr.write(`[desktop-deps] cleanup failed: ${result.reason}\n`);
    })();
    return closeTask;
  };
  try {
    const runtime = { name: 'Source Runtime', probe: async () => {
      const result = await probeRuntime(root, realm);
      // The owned Windows child creates its endpoint before it validates the
      // selected root. Let its startup result win that race. An independently
      // running Runtime retains its existing attach and protected-probe path.
      return awaitingRuntimeConstruction && result.state === 'ready' ? { ...result, state: 'starting' } : result;
    } };
    const services = desktopHttpDependencies(root, realm);
    const states = await Promise.all(services.map((service) => service.probe()));
    for (let index = 0; index < services.length; index += 1) {
      assertCompatibleDependency(services[index].name, states[index]);
    }
    // Resolve configuration before starting anything, so incomplete setup cannot
    // leave an unexplained half-started Desktop session.
    const needsRealm = services.some((service, index) => service.external && states[index].state === 'missing');
    if (realm.name === 'local' && (env.NIMI_DEV_REALM_DIR || states.some(state => state.state === 'missing'))) {
      // dev:infra can start persistent containers. Check for a known conflict
      // before starting services, and recheck at attachment after they start.
      assertCompatibleDependency(runtime.name, await runtime.probe());
    }
    const realmRoot = realm.name === 'local' && (env.NIMI_DEV_REALM_DIR || needsRealm) ? validateRealmDevDirectory(env.NIMI_DEV_REALM_DIR, root) : undefined;
    if (realmRoot) {
      phase = 'Realm data services';
      signal?.throwIfAborted();
      log('Checking Realm data services…');
      const infra = launchDevService(realmRoot, { name: 'Realm data services', script: 'dev:infra' }, externalEnvironment, logRoot);
      owned.push(infra);
      await Promise.race([
        infra.done,
        delay(180_000, undefined, { signal, ref: false }).then(() => { throw new Error(`Realm data-service check timed out. See ${infra.logPath}`); }),
      ]);
      if (infra.failure()) throw infra.failure();
    }
    for (const service of services) {
      phase = service.name;
      signal?.throwIfAborted();
      const state = await service.probe({ afterRealmStartup: !service.external, signal });
      if (state.state === 'ready') { log(`Reusing ${service.name}.`); continue; }
      if (state.state !== 'missing') throw new Error(`${service.name} is listening but not ready (${state.detail || state.state}). Stop or repair the occupying service; it will not be replaced.`);
      log(`Starting ${service.name}…`);
      // The probe can use a numeric loopback address. Browser authentication
      // must keep the configured Realm origin so its session cookies stay same-site.
      const serviceEnv = service.external ? externalEnvironment : { ...env, ...developmentRealmEnvironment(realm), NIMI_REALM_URL: desktopWebRealmOrigin(realm) };
      const child = launchDevService(service.external ? realmRoot : root, service, serviceEnv, logRoot, signal);
      owned.push(child);
      log(`${service.name} log: ${child.logPath}`);
      await waitForDevDependency(service, { signal, failure: child.failure });
    }
    phase = 'Source Runtime startup';
    await prepareSourceRuntimeDependency(runtime, runtimeOwner, { signal, log });
    log('Dependencies are available; starting Desktop for protected Runtime admission.');
    return { close, async restartRuntime() {
      signal?.throwIfAborted();
      log('Home selected its data root; restarting the owned source Runtime before Home relaunch.');
      await runtimeOwner.restart();
      await waitForDevDependency(runtime, { signal, failure: runtimeOwner.failure });
    } };
  } catch (error) {
    await reportDesktopStartupFailure(error, phase, close);
  }
}

// Home's explicit profile-relaunch outcome is the only restart trigger. An
// independently started supervisor is not adopted, and crashes are not retried.
export function createSourceRuntimeOwner(launch) {
  let task, abort, failure;
  let closed = false;
  const start = () => {
    if (closed || task) throw new Error('Source Runtime owner is already active or closed.');
    abort = new AbortController();
    const current = abort;
    task = Promise.resolve().then(() => launch(current.signal))
      .then(() => { if (!current.signal.aborted) failure = new Error('Source Runtime exited.'); })
      .catch(error => { failure = error; });
  };
  return { start, failure: () => failure,
    async close() { closed = true; abort?.abort(); await task; },
    async restart() {
      if (closed || !task) throw new Error('Restart the independently started source Runtime in its owner terminal, then start Home again.');
      abort.abort();
      await task;
      if (closed) throw new Error('Source Runtime owner is closing.');
      if (failure) throw failure;
      task = undefined; failure = undefined;
      start();
    },
  };
}
