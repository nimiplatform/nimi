import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  createSourceRuntimeOwner,
  desktopHttpDependencies,
  launchDevService,
  prepareDesktopDevDependencies,
  prepareSourceRuntimeDependency,
  probeDevHttp,
  probeSourceRuntime,
  readDesktopDevEnvironment,
  reportDesktopStartupFailure,
  validateRealmDevDirectory,
  waitForDevDependency,
} from './desktop-dev-dependencies.mjs';

const localRealm = {
  name: 'local', apiOrigin: 'http://127.0.0.1:3002', realtimeOrigin: 'http://127.0.0.1:3003',
  webOrigin: 'http://localhost:3000', environmentId: 'dev',
};
const localFlags = '--realm local --realm-url http://127.0.0.1:3002 --realtime-url http://127.0.0.1:3003 --web-url http://localhost:3000 --realm-environment-id dev';

function sourceObservation({ endpoint = true, extra = [], runtime = {}, supervisor = {}, omitRuntime = false, omitSupervisor = false } = {}) {
  const root = 'C:\\work space\\nimi';
  const executable = path.win32.join(root, '.nimi', 'local', 'imp6', 'runtime-local-development', 'nimi.exe');
  const supervisorPath = 'C:\\temp\\source-owner\\nimi-source-runtime-supervisor.exe';
  const rows = [
    ...(!omitSupervisor ? [{ ProcessId: 10, ParentProcessId: 9, Name: 'nimi-source-runtime-supervisor.exe', ExecutablePath: supervisorPath,
      CommandLine: `"${supervisorPath}" --repo-root "${root}" ${localFlags}`, ...supervisor }] : []),
    ...(!omitRuntime ? [{ ProcessId: 20, ParentProcessId: 10, Name: 'nimi.exe', ExecutablePath: executable, CommandLine: `"${executable}" serve`, ...runtime }] : []),
    ...extra.map(row => ({ ExecutablePath: executable, Name: 'nimi.exe', ...row })),
  ];
  return { root, executable, rows, endpoint };
}
function probeObservation(observation, realm = localRealm) {
  return probeSourceRuntime(observation.root, realm, {
    platform: 'win32', executeCommand: async () => ({ stdout: JSON.stringify(observation) }),
  });
}
test('source Runtime preflight identifies the supervised serve and its exact managed image child', async () => {
  const observation = sourceObservation();
  assert.equal((await probeObservation(observation)).state, 'ready');
  observation.rows.push({ ProcessId: 30, ParentProcessId: 20, Name: 'nimi.exe', ExecutablePath: observation.executable,
    CommandLine: `"${observation.executable}" managed-image-backend serve --port 49208` });
  assert.equal((await probeObservation(observation)).state, 'ready');
});
test('source Runtime preflight waits for supervisor/process/endpoint observations to converge', async () => {
  assert.equal((await probeObservation(sourceObservation({ omitRuntime: true, endpoint: false }))).state, 'starting');
  assert.equal((await probeObservation(sourceObservation({ omitRuntime: true }))).state, 'starting');
  assert.equal((await probeObservation(sourceObservation({ omitRuntime: true, omitSupervisor: true }))).state, 'unavailable');
  assert.equal((await probeObservation(sourceObservation({ supervisor: { CommandLine: null } }))).state, 'unavailable');
  assert.equal((await probeObservation(sourceObservation({ runtime: { ExecutablePath: null } }))).state, 'unavailable');
  assert.equal((await probeObservation(sourceObservation({ endpoint: false }))).state, 'starting');
  assert.equal((await probeObservation(sourceObservation({ omitRuntime: true, omitSupervisor: true, endpoint: false }))).state, 'missing');
});
test('source Runtime preflight never exempts another serve or a foreign executable as a managed child', async () => {
  const observation = sourceObservation();
  for (const extra of [
    { ProcessId: 30, ParentProcessId: 20, CommandLine: `"${observation.executable}" serve` },
    { ProcessId: 30, ParentProcessId: 20, ExecutablePath: 'C:\\other\\nimi.exe', CommandLine: 'C:\\other\\nimi.exe managed-image-backend serve' },
    { ProcessId: 30, ParentProcessId: 10, CommandLine: `"${observation.executable}" managed-image-backend serve` },
  ]) assert.equal((await probeObservation(sourceObservation({ extra: [extra] }))).state, 'conflict');
  assert.equal((await probeObservation(sourceObservation({ extra: [{ ProcessId: 30, ParentProcessId: 20, CommandLine: null }] }))).state, 'unavailable');
});
test('a concurrent installed CLI client does not occupy the source Runtime slot', async () => {
  const executable = 'C:\\Program Files\\Nimi\\nimi.exe';
  const processRow = { ProcessId: 30, ParentProcessId: 1, ExecutablePath: executable, Name: 'nimi.exe' };
  for (const command of ['status --json', '-- app watch']) {
    const extra = [{ ...processRow, CommandLine: `"${executable}" ${command}` }];
    assert.equal((await probeObservation(sourceObservation({ extra }))).state, 'ready');
    assert.equal((await probeObservation(sourceObservation({ extra, omitRuntime: true, omitSupervisor: true, endpoint: false }))).state, 'missing');
  }
  const unreadable = [{ ...processRow, CommandLine: null }];
  assert.equal((await probeObservation(sourceObservation({ extra: unreadable }))).state, 'unavailable');
});
test('source Runtime preflight keeps empty/truncated CIM output unavailable without exposing process arguments', async () => {
  for (const stdout of ['', '  \r\n', '{"rows":', '{"rows":[{"CommandLine":"private-test-marker', '{"rows":null,"endpoint":true}', '{"rows":[]}']) {
    const result = await probeSourceRuntime('C:\\work space\\nimi', localRealm, { platform: 'win32', executeCommand: async () => ({ stdout }) });
    assert.equal(result.state, 'unavailable');
    assert.ok(!JSON.stringify(result).includes('private-test-marker'));
  }
  const result = await probeSourceRuntime('C:\\work space\\nimi', localRealm, { platform: 'win32', executeCommand: async () => { throw new Error('CIM query failed'); } });
  assert.equal(result.state, 'unavailable');
});
test('source Runtime preflight waits for normal asynchronous stdout and rejects incomplete output from an exiting producer', async () => {
  const execute = promisify(execFile);
  const complete = '{"rows":[],"endpoint":false}';
  const normal = await probeSourceRuntime('C:\\work space\\nimi', localRealm, {
    platform: 'win32', executeCommand: async (_command, _args, options) => execute(process.execPath, ['-e', `process.stdout.write('{"rows":');setTimeout(()=>process.stdout.write('[],"endpoint":false}'),30);`], options),
  });
  assert.equal(normal.state, 'missing');
  const child = `setTimeout(() => process.stdout.write('[],"endpoint":false}'), 80);`;
  const parent = `const {spawn}=require('node:child_process');process.stdout.write('{"rows":',()=>spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:['ignore','inherit','inherit'],windowsHide:true}).unref());`;
  let observed;
  const result = await probeSourceRuntime('C:\\work space\\nimi', localRealm, {
    platform: 'win32', executeCommand: async (_command, _args, options) => {
      const output = await execute(process.execPath, ['-e', parent], options);
      observed = output.stdout;
      return output;
    },
  });
  assert.equal(result.state, observed === complete ? 'missing' : 'unavailable');
});
test('source Runtime reuse compares the active selection for both default and custom local deployments', async () => {
  const observation = sourceObservation();
  const ready = await probeObservation(observation);
  const { apiOrigin, ...fields } = localRealm;
  assert.deepEqual(ready.observed, { host: 'source', realm: { ...fields, origin: apiOrigin }, runtimePid: 20 });
  for (const changed of [
    { name: 'official', apiOrigin: 'https://realm.nimi.ai' }, { apiOrigin: 'http://127.0.0.1:8080' },
    { environmentId: 'other-dev' }, { webOrigin: 'http://localhost:4000' }, { realtimeOrigin: 'http://127.0.0.1:4003' },
  ]) {
    const result = await probeObservation(observation, { ...localRealm, ...changed });
    assert.equal(result.state, 'conflict');
    assert.deepEqual(result.observed, ready.observed);
  }
  const owner = observation.rows[0];
  owner.CommandLine = owner.CommandLine.replace('--realm local', '--realm="local"').replace('--realm-environment-id dev', '--realm-environment-id other-dev');
  assert.equal((await probeObservation(observation, { ...localRealm, environmentId: 'other-dev' })).state, 'ready');
  assert.equal((await probeObservation(observation)).state, 'conflict');
  owner.CommandLine = `"${owner.ExecutablePath}" --realm local --realm-url ${localRealm.apiOrigin}`;
  const incomplete = await probeObservation(observation);
  assert.equal(incomplete.state, 'unconfirmed');
  assert.deepEqual(incomplete.observed.realm, { name: 'local', origin: localRealm.apiOrigin });
});

test('missing, duplicate or unsafe supervisor flags leave Realm unknown without revealing arguments', async () => {
  for (const flags of [
    '--realm local', '--realm-url http://127.0.0.1:3002',
    '--realm local --realm invalid --realm-url http://127.0.0.1:3002',
    '--realm local --realm-url http://127.0.0.1:3002 --realm-url',
    '--realm official --realm-url https://other.example',
    '--realm local --realm-url https://private-test-marker@realm.example',
    '--realm local --realm-url https://realm.example/?key=private-test-marker',
    `${localFlags} --web-url https://private-test-marker@example.com`,
  ]) {
    const observation = sourceObservation();
    const owner = observation.rows[0];
    owner.CommandLine = `"${owner.ExecutablePath}" ${flags}`;
    const result = await probeObservation(observation);
    assert.equal(result.state, 'unavailable');
    assert.equal(result.observed.realm, null);
    assert.ok(!JSON.stringify(result).includes('private-test-marker'));
  }
  assert.equal((await probeObservation(sourceObservation({ omitSupervisor: true }))).state, 'unavailable');
});

test('a conflicting source Runtime stops local setup before it invokes the Realm workspace', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-dev-conflict-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'apps', 'web'), { recursive: true });
  writeFileSync(path.join(root, '.env'), 'NIMI_DEV_REALM_DIR=unused\n');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await new Promise(resolve => server.close(resolve));
  await assert.rejects(prepareDesktopDevDependencies(root, {
    realm: { ...localRealm, apiOrigin: origin, webOrigin: origin, realtimeOrigin: origin },
    probeRuntime: async () => ({ state: 'conflict', detail: 'A different local deployment is active.' }),
  }), /different local deployment/);
});
test('source Runtime preflight verifies the macOS worker ancestry and the exact Runtime-owned socket', async () => {
  const root = '/workspace/nimi', homeDirectory = '/Users/test';
  const executable = `${root}/.nimi/local/imp3/runtime-local-development/nimi-runtime`;
  const supervisor = '/tmp/source owner/nimi-source-runtime-supervisor';
  const commands = { 10: `${supervisor} --repo-root ${root} ${localFlags}`, 20: `${executable} serve`, 30: `${executable} managed-image-backend serve` };
  const result = await probeSourceRuntime(root, localRealm, { platform: 'darwin', homeDirectory, executeCommand: async (command, args) => {
    if (command === '/usr/sbin/lsof') return { stdout: `p20\nn${homeDirectory}/Library/Application Support/Nimi/RuntimeLocalDevelopment/run/runtime-desktop.sock\n` };
    if (args[0] === '-axo') return { stdout: `10 9 ${supervisor}\n20 10 ${executable}\n30 20 ${executable}\n` };
    return { stdout: commands[args[2]] };
  } });
  assert.equal(result.state, 'ready');
});
test('macOS startup waits for the executable path and distinguishes installed Runtime from Home', async () => {
  const root = '/workspace/nimi';
  const homeDirectory = '/Users/test';
  const source = `${root}/.nimi/local/imp3/runtime-local-development/nimi-runtime`;
  const supervisor = '/tmp/nimi-source-runtime-supervisor';
  const installed = '/Applications/Nimi.app/Contents/Library/LaunchServices/nimi-runtime';
  const installedHome = '/Applications/Nimi.app/Contents/MacOS/Nimi';
  const probe = (runtimePath, extraExecutable) => probeSourceRuntime(root, localRealm, {
    platform: 'darwin', homeDirectory,
    executeCommand: async (command, args) => {
      if (command === '/usr/sbin/lsof') return { stdout: `p20\nn${homeDirectory}/Library/Application Support/Nimi/RuntimeLocalDevelopment/run/runtime-desktop.sock\n` };
      assert.equal(command, '/bin/ps');
      if (args[0] === '-axo') {
        const extraRow = extraExecutable ? `30 1 ${extraExecutable}\n` : '';
        return { stdout: `10 9 ${supervisor}\n20 10 ${runtimePath}\n${extraRow}` };
      }
      if (args[2] === '10') return { stdout: `${supervisor} ${localFlags}` };
      if (args[2] === '20') return { stdout: `${runtimePath} serve` };
      assert.equal(args[2], '30');
      return { stdout: extraExecutable };
    },
  });
  assert.equal((await probe('nimi-runtime')).state, 'unavailable');
  assert.equal((await probe(source, installed)).state, 'conflict');
  assert.equal((await probe(source, installedHome)).state, 'ready');
});
test('startup failure is visible before blocked cleanup and remains the original failure after cleanup rejects', async () => {
  const messages = [], original = new Error('empty process JSON');
  let finish;
  const cleanup = new Promise(resolve => { finish = resolve; });
  const pending = reportDesktopStartupFailure(original, 'Source Runtime startup', () => {
    assert.match(messages[0], /Source Runtime startup: empty process JSON/);
    return cleanup;
  }, message => messages.push(message));
  const rejected = assert.rejects(pending, error => error === original);
  assert.match(messages[1], /Waiting for owned dependency cleanup/);
  finish(); await rejected;
  const second = [];
  await assert.rejects(reportDesktopStartupFailure(original, 'preflight', async () => { throw new Error('owner cleanup failed'); }, message => second.push(message)), error => error === original);
  assert.match(second[2], /Cleanup failed: owner cleanup failed/);
});
test('uncertain initial observation starts an owner only after confirmed absence, once, without adopting an exiting owner', async () => {
  let starts = 0;
  const owner = { start: () => { starts++; }, failure: () => undefined };
  const states = ['unavailable', 'missing', 'missing', 'ready'];
  await prepareSourceRuntimeDependency({ name: 'Source Runtime', probe: async () => ({ state: states.shift() }) }, owner, { timeoutMs: 5000 });
  assert.equal(starts, 1);
  starts = 0;
  const existing = ['starting', 'missing'];
  await assert.rejects(prepareSourceRuntimeDependency({ name: 'Source Runtime', probe: async () => ({ state: existing.shift() }) }, owner, { timeoutMs: 5000 }), /owner terminal/);
  assert.equal(starts, 0);
  await assert.rejects(prepareSourceRuntimeDependency({ name: 'Source Runtime', probe: async () => ({ state: 'conflict' }) }, owner), /another service/);
  assert.equal(starts, 0);
});

test('explicit Home relaunch waits for its own Runtime shutdown and never adopts another owner', async () => {
  let finish;
  let starts = 0;
  const owner = createSourceRuntimeOwner(signal => {
    starts++;
    return new Promise(resolve => { finish = resolve; signal.addEventListener('abort', () => {}); });
  });
  await assert.rejects(owner.restart(), /owner terminal/);
  owner.start();
  await Promise.resolve();
  const restart = owner.restart();
  assert.equal(starts, 1, 'replacement cannot overlap the old process');
  finish();
  await restart;
  await Promise.resolve();
  assert.equal(starts, 2);
  assert.equal(owner.failure(), undefined);
  const closing = owner.close();
  finish();
  await closing;
  await assert.rejects(owner.restart(), /owner terminal/);
});

test('HTTP readiness rejects unrelated services, errors and malformed responses', async (t) => {
  let body = '{"application":"expected"}';
  let status = 200;
  const server = createServer((_request, response) => { response.writeHead(status); response.end(body); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const accepts = (value) => value?.application === 'expected';
  assert.equal((await probeDevHttp(url, accepts)).state, 'ready');
  body = '{"application":"unrelated"}';
  assert.equal((await probeDevHttp(url, accepts)).state, 'conflict');
  body = '<html>another server</html>';
  assert.equal((await probeDevHttp(url, accepts)).state, 'conflict');
  status = 503;
  assert.deepEqual(await probeDevHttp(url, accepts), { state: 'unavailable', detail: 'HTTP 503' });
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.equal((await probeDevHttp(url, accepts)).state, 'missing');
});

test('startup waiting surfaces process exit, occupied endpoints, timeout and cancellation', async () => {
  await assert.rejects(waitForDevDependency({ name: 'API', probe: async () => ({ state: 'missing' }) }, {
    failure: () => new Error('compiler exited'),
  }), /compiler exited/u);
  await assert.rejects(waitForDevDependency({ name: 'Web', probe: async () => ({ state: 'conflict' }) }), /another service/u);
  await assert.rejects(waitForDevDependency({ name: 'API', probe: async () => ({ state: 'unavailable' }) }, { timeoutMs: 1 }), /did not become ready/u);
  const abort = new AbortController();
  const waiting = waitForDevDependency({ name: 'Runtime', probe: async () => ({ state: 'starting' }) }, { signal: abort.signal });
  abort.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
});

test('Realm startup requires an explicit workspace with the guarded commands', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'desktop-deps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => validateRealmDevDirectory(''), /NIMI_DEV_REALM_DIR/u);
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'dev:api': 'node api.mjs' } }));
  assert.throws(() => validateRealmDevDirectory(root), /dev:infra/u);
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: {
    'dev:infra': 'node infra.mjs', 'dev:api': 'node api.mjs', 'dev:realtime': 'node realtime.mjs',
  } }));
  assert.equal(validateRealmDevDirectory(root), realpathSync(root));
});

test('local startup configuration is read without overwriting explicit shell settings', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'desktop-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'services'));
  writeFileSync(path.join(root, '.env'), 'NIMI_DEV_REALM_DIR="./services"\nNIMI_REALM_URL=http://127.0.0.1:3002\n');
  assert.equal(readDesktopDevEnvironment(root, {}).NIMI_DEV_REALM_DIR, './services');
  assert.equal(readDesktopDevEnvironment(root, { NIMI_DEV_REALM_DIR: '/explicit' }).NIMI_DEV_REALM_DIR, '/explicit');
});

test('Web attachment rechecks workspace identity while its Realm proxy recovers', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'desktop-web-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'apps', 'web'), { recursive: true });
  const webRoot = realpathSync(path.join(root, 'apps', 'web'));
  const workspace = createHash('sha256').update(process.platform === 'win32' ? webRoot.toLowerCase() : webRoot).digest('hex');
  const identity = { application: 'nimi-web', workspace, mode: 'development' };
  const keys = { keys: [{ kty: 'RSA', kid: 'id', n: 'n', e: 'e' }] };
  const gateway = () => new Response(null, { status: 502 });
  const web = desktopHttpDependencies(root, localRealm).find(service => service.name === 'Web');
  const paths = [];
  const responses = [Response.json(identity), gateway(), Response.json(identity), Response.json(keys)];
  t.mock.method(globalThis, 'fetch', async url => {
    paths.push(new URL(url).pathname);
    return responses.shift() ?? new Response(null, { status: 500 });
  });
  const marker = '/__nimi_web_dev__', jwks = '/api/auth/jwks';
  assert.equal((await web.probe({ afterRealmStartup: true })).state, 'ready');
  assert.deepEqual(paths.splice(0), [marker, jwks, marker, jwks]);
  responses.push(Response.json(identity), gateway(), Response.json({ ...identity, workspace: 'other' }));
  assert.equal((await web.probe({ afterRealmStartup: true })).state, 'conflict');
  assert.deepEqual(paths.splice(0), [marker, jwks, marker]);
  responses.push(gateway());
  assert.equal((await web.probe({ afterRealmStartup: true })).state, 'unavailable');
  assert.deepEqual(paths.splice(0), [marker]);
  responses.push(Response.json(identity), gateway());
  assert.equal((await web.probe()).state, 'unavailable');
  assert.deepEqual(paths.splice(0), [marker, jwks]);
  responses.push(Response.json(identity), gateway());
  await assert.rejects(web.probe({ afterRealmStartup: true, signal: AbortSignal.timeout(20) }), { name: 'AbortError' });
  assert.deepEqual(paths, [marker, jwks]);
});

test('owned service cleanup waits for descendants after the launcher exits', { skip: process.platform === 'win32', timeout: 10_000 }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'desktop-owned-group-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'pnpm'), '#!/bin/sh\nexec node leader.cjs\n', { mode: 0o755 });
  writeFileSync(path.join(root, 'leader.cjs'), `
    require('node:fs').writeFileSync('leader', String(process.pid));
    require('node:child_process').spawn(process.execPath, ['leaf.cjs'], { stdio: 'ignore' });
  `);
  writeFileSync(path.join(root, 'leaf.cjs'), `
    const fs = require('node:fs');
    process.once('SIGTERM', () => setTimeout(() => {
      fs.writeFileSync('released', 'yes');
      process.exit(0);
    }, 150));
    fs.writeFileSync('ready', 'yes');
    setTimeout(() => process.exit(1), 5000);
  `);
  const child = launchDevService(root, { name: 'owned test', script: 'dev' }, { PATH: root + path.delimiter + process.env.PATH }, root);
  t.after(() => child.stop());
  const deadline = Date.now() + 3000;
  while (!existsSync(path.join(root, 'ready')) && Date.now() < deadline) {
    if (child.failure()) throw child.failure();
    await delay(20);
  }
  assert.ok(existsSync(path.join(root, 'ready')));
  const group = -Number(readFileSync(path.join(root, 'leader'), 'utf8'));
  const send = process.kill.bind(process);
  let denied = true;
  let firstProbe = true;
  const kill = t.mock.method(process, 'kill', (pid, signal) => {
    assert.equal(pid, group);
    assert.notEqual(signal, 'SIGKILL');
    if (denied || (signal === 0 && firstProbe)) {
      if (!denied) firstProbe = false;
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    }
    return send(pid, signal);
  });
  try {
    await assert.rejects(child.stop(), { code: 'EPERM' });
    denied = false;
    await child.stop();
  } finally { kill.mock.restore(); }
  assert.equal(firstProbe, false);
  assert.ok(existsSync(path.join(root, 'released')), 'cleanup returned before the owned descendant released its resources');
});

test('owner cancellation stops its process tree before delayed cleanup while another service survives', { timeout: 20_000 }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'desktop-owned-service-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'node service.cjs' } }));
  writeFileSync(path.join(root, 'service.cjs'), `const fs=require('node:fs'); const http=require('node:http'); const server=http.createServer((_,res)=>res.end(JSON.stringify({application:'owned-test-service'}))); server.listen(0,'127.0.0.1',()=>fs.writeFileSync('port',String(server.address().port)));`);
  const independent = createServer((_request, response) => response.end('alive'));
  await new Promise((resolve) => independent.listen(0, '127.0.0.1', resolve));
  t.after(() => { independent.closeAllConnections(); independent.close(); });
  const owner = new AbortController();
  const child = launchDevService(root, { name: 'test service', script: 'dev' }, process.env, root, owner.signal);
  t.after(() => child.stop());
  const deadline = Date.now() + 10_000;
  while (!existsSync(path.join(root, 'port')) && Date.now() < deadline) {
    if (child.failure()) throw child.failure();
    await delay(50);
  }
  const url = `http://127.0.0.1:${readFileSync(path.join(root, 'port'), 'utf8')}`;
  const accepts = (value) => value.application === 'owned-test-service';
  assert.equal((await probeDevHttp(url, accepts)).state, 'ready');
  owner.abort();
  await Promise.race([child.done, delay(3000, undefined, { ref: false })]);
  assert.equal((await probeDevHttp(url, accepts)).state, 'missing');
  await child.stop();
  await child.done;
  assert.equal((await probeDevHttp(url, accepts)).state, 'missing');
  assert.equal(await (await fetch(`http://127.0.0.1:${independent.address().port}`)).text(), 'alive');
});
