import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PassThrough, Writable } from 'node:stream';
import { assertLocalDevelopmentPlatform, assertProjectElectronRuntime, runDevShell } from '../scripts/dev-shell.mjs';

test('registration listing only reads Desktop-issued selectors and never starts a new subject', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const calls = [];
  let output = '';
  try {
    const rows = [{ selector: 'dev-project-existing', displayName: 'Existing Widget', registeredAtUnixMs: 1_700_000_000_000 }];
    const result = await runDevShell(input.project, {
      listRegistrations: true, descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return response({ status: 'ok', registrations: rows }); },
      output: { write(value) { output += value; } },
    });
    assert.deepEqual(result, rows);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('/v1/registrations'));
    assert.equal(calls[0].body.appId, 'acme.widget');
    assert.match(output, /dev-project-existing/);
    assert.match(output, /--resume <selector>/);
  } finally { rmSync(input.root, { recursive: true, force: true }); }
});

test('explicit resume forwards the owner-issued selector without inventing a registration', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const calls = [];
  const controller = new AbortController();
  controller.abort();
  try {
    await runDevShell(input.project, {
      resume: 'dev-project-existing', descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return response({ status: 'ok', run: runStatus(url.endsWith('/v1/cancel') ? 'stopped' : 'running') }); },
      signal: controller.signal, installSignalHandlers: false,
      output: { write() {} }, errorOutput: { write() {} },
    });
    assert.equal(calls[0].body.registrationSelector, 'dev-project-existing');
    assert.ok(calls[0].url.endsWith('/v1/start'));
    assert.equal(calls.length, 2);
  } finally { rmSync(input.root, { recursive: true, force: true }); }
});

test('resume rejects App IDs and raw owner handles as selectors before dispatch', async () => {
  for (const resume of ['nimi.lab', '11'.repeat(32), 'dev-project-stale\n']) {
    await assert.rejects(runDevShell(process.cwd(), { resume }), { reasonCode: 'local-development-selector-invalid' });
  }
});

const FIXTURE_CALLER_TOKEN = 'ab'.repeat(32);

test('ordinary non-interactive dev refuses existing registrations without starting another identity', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  try {
    for (const count of [1, 20]) {
      const calls = [];
      let output = '';
      await assert.rejects(runDevShell(input.project, {
        descriptorPath: input.descriptorPath, now: () => Date.parse('2026-07-12T00:00:02.000Z'),
        input: { isTTY: false }, output: { write(value) { output += value; } },
        fetch: async (url) => {
          calls.push(new URL(url).pathname);
          return response({ status: 'ok', registrations: Array.from({ length: count }, (_, index) => ({
            selector: `dev-project-${index}`, displayName: 'Widget', registeredAtUnixMs: 1_700_000_000_000 + index,
          })) });
        },
      }), { reasonCode: 'local-development-registration-selection-required' });
      assert.deepEqual(calls, ['/v1/registrations']);
      assert.match(output, /dev-project-0/);
    }
  } finally { rmSync(input.root, { recursive: true, force: true }); }
});

test('interactive dev resumes the explicit selection and cancellation creates nothing', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const fixtureInput = fixture();
  try {
    for (const answer of ['2', '', '99']) {
      const input = new PassThrough(); input.isTTY = true;
      const output = new Writable({ write(chunk, _encoding, done) {
        if (String(chunk).includes('empty cancels')) setImmediate(() => input.write(`${answer}\n`));
        done();
      } }); output.isTTY = true;
      const calls = [];
      const pending = runDevShell(fixtureInput.project, {
        descriptorPath: fixtureInput.descriptorPath, now: () => Date.parse('2026-07-12T00:00:02.000Z'),
        input, output, installSignalHandlers: false,
        fetch: async (url, init) => {
          calls.push({ route: new URL(url).pathname, body: JSON.parse(init.body) });
          return url.endsWith('/v1/registrations')
            ? response({ status: 'ok', registrations: [1, 2].map(index => ({ selector: `dev-project-${index}`, displayName: 'Widget', registeredAtUnixMs: 1_700_000_000_000 })) })
            : response({ status: 'ok', run: runStatus('stopped') });
        },
      });
      if (answer === '2') {
        await pending;
        assert.equal(calls[1].body.registrationSelector, 'dev-project-2');
        assert.equal(calls[1].body.newRegistration, undefined);
      } else {
        await assert.rejects(pending, { reasonCode: 'local-development-registration-selection-required' });
        assert.equal(calls.length, 1);
      }
      input.destroy(); output.destroy();
    }
  } finally { rmSync(fixtureInput.root, { recursive: true, force: true }); }
});

test('fresh creation is explicit and a refused resume never falls back to it', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  try {
    for (const options of [{ newRegistration: true }, { resume: 'dev-project-expired' }]) {
      const calls = [];
      const pending = runDevShell(input.project, {
        ...options, descriptorPath: input.descriptorPath, now: () => Date.parse('2026-07-12T00:00:02.000Z'),
        installSignalHandlers: false, output: { write() {} }, errorOutput: { write() {} },
        fetch: async (url, init) => {
          calls.push({ route: new URL(url).pathname, body: JSON.parse(init.body) });
          return response(options.resume ? { status: 'error', reasonCode: 'local-development-registration-not-found' }
            : { status: 'ok', run: runStatus('stopped') });
        },
      });
      if (options.resume) await assert.rejects(pending, { reasonCode: 'local-development-registration-not-found' });
      else { await pending; assert.equal(calls[0].body.newRegistration, true); }
      assert.equal(calls.length, 1);
      assert.equal(calls[0].route, '/v1/start');
    }
    await assert.rejects(runDevShell(input.project, { newRegistration: true, resume: 'dev-project-a' }), { reasonCode: 'local-development-intent-invalid' });
  } finally { rmSync(input.root, { recursive: true, force: true }); }
});

function fixture() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'nimi-app-dev-shell-')));
  const project = path.join(root, 'project');
  const descriptorPath = path.join(root, 'presence.v1.json');
  mkdirSync(project, { recursive: true });
  const electronDirectory = path.join(project, 'node_modules', 'electron', 'dist');
  mkdirSync(electronDirectory, { recursive: true });
  writeFileSync(path.join(electronDirectory, 'electron.exe'), 'dependency-presence unit fixture; never executed');
  writeFileSync(path.join(project, 'nimi.app.yaml'), 'app_id: acme.widget\n');
  writeFileSync(descriptorPath, `${JSON.stringify({
    schemaVersion: 1,
    desktopAppId: 'nimi.desktop',
    desktopPid: process.pid,
    endpoint: 'http://127.0.0.1:49111',
    callerToken: FIXTURE_CALLER_TOKEN,
    startedAt: '2026-07-12T00:00:00.000Z',
    lastHeartbeatAt: '2026-07-12T00:00:01.000Z',
  }, null, 2)}\n`);
  return { root, project, descriptorPath };
}

test('missing Windows Electron is diagnosed before a start request and does not block registration listing', {
  skip: process.platform !== 'win32',
}, async () => {
  const input = fixture();
  const calls = [];
  const options = {
    descriptorPath: input.descriptorPath,
    now: () => Date.parse('2026-07-12T00:00:02.000Z'),
    fetch: async (url) => { calls.push(url); return response({ status: 'ok', registrations: [] }); },
    output: { write() {} },
  };
  try {
    unlinkSync(path.join(input.project, 'node_modules', 'electron', 'dist', 'electron.exe'));
    await assert.rejects(runDevShell(input.project, options), (error) => (
      error.reasonCode === 'local-development-launcher-unavailable' && /pnpm exec install-electron --no/u.test(error.message)
    ));
    assert.deepEqual(calls, []);
    await runDevShell(input.project, { ...options, listRegistrations: true });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].endsWith('/v1/registrations'));
    await assert.doesNotReject(assertProjectElectronRuntime(input.project, 'darwin'));
  } finally { rmSync(input.root, { recursive: true, force: true }); }
});

function response(payload) {
  return { status: 200, async json() { return payload; } };
}

function runStatus(state = 'running', cdpPort) {
  return {
    schemaVersion: 1,
    runId: 'dev-run-public-selector',
    state,
    appId: 'acme.widget',
    displayName: 'Acme Widget',
    canonicalProjectRoot: 'C:\\project',
    shell: 'electron',
    rendererOrigin: 'http://127.0.0.1:1466',
    message: state === 'running' ? 'Supervised electron host is running' : 'Development run stopped',
    retryable: state === 'runtime-unavailable',
    hostGeneration: state === 'running' ? 1 : 0,
    ...(cdpPort === undefined ? {} : { cdpPort }),
    logSequence: 0,
    logs: [],
  };
}

test('only an ambiguous initial v2 refusal suggests checking the Home version alongside project changes', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async (t) => {
  const input = fixture();
  t.after(() => rmSync(input.root, { recursive: true, force: true }));
  const reasonCode = 'local-development-project-changed';
  const options = {
    descriptorPath: input.descriptorPath, now: () => Date.parse('2026-07-12T00:00:02.000Z'),
    installSignalHandlers: false, output: { write() {} }, errorOutput: { write() {} },
    fetch: async url => response(url.endsWith('/v1/registrations')
      ? { status: 'ok', registrations: [] }
      : { status: 'error', reasonCode }),
  };
  const projectChanged = { reasonCode, message: /^Nimi rejected local development \(local-development-project-changed\)\.$/u };
  await assert.rejects(runDevShell(input.project, options), projectChanged);
  writeFileSync(path.join(input.project, 'nimi.app.yaml'), 'schema_version: 2\napp_id: acme.widget\ncarriers: [managed-web]\n');
  const ambiguousRefusal = {
    reasonCode, message: /schema_version: 2.*Nimi Home 0\.3\.0-rc\.1 or later.*project/iu,
  };
  await assert.rejects(runDevShell(input.project, options), ambiguousRefusal);
  await assert.rejects(runDevShell(input.project, { ...options, resume: 'dev-project-existing' }), ambiguousRefusal);
  await assert.rejects(runDevShell(input.project, {
    ...options, newRegistration: true,
    fetch: async () => response({ status: 'ok', run: { ...runStatus('project-changed'), reasonCode, message: reasonCode } }),
  }), { reasonCode, message: reasonCode });
});

test('unsupported manifest and development protocol versions give actionable diagnostics', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async (t) => {
  const input = fixture();
  t.after(() => rmSync(input.root, { recursive: true, force: true }));
  const options = {
    newRegistration: true, descriptorPath: input.descriptorPath, now: () => Date.parse('2026-07-12T00:00:02.000Z'),
    installSignalHandlers: false,
  };
  const reasonCode = 'local-development-manifest-version-unsupported';
  await assert.rejects(runDevShell(input.project, {
    ...options, fetch: async () => response({ status: 'error', reasonCode }),
  }), { reasonCode, message: /nimi\.app\.yaml.*schema_version: 2/u });
  const protocolError = {
    reasonCode: 'local-development-protocol-version-unsupported',
    message: /protocol.*Nimi Home 0\.3\.0-rc\.1 or later/iu,
  };
  await assert.rejects(runDevShell(input.project, {
    ...options, newRegistration: false,
    fetch: async () => response({ status: 'error', reasonCode: protocolError.reasonCode }),
  }), protocolError);
  await assert.rejects(runDevShell(input.project, {
    ...options, fetch: async () => response({ status: 'ok', run: { ...runStatus('stopped'), schemaVersion: 2 } }),
  }), protocolError);
  const descriptor = JSON.parse(readFileSync(input.descriptorPath, 'utf8'));
  writeFileSync(input.descriptorPath, JSON.stringify({ ...descriptor, schemaVersion: 2 }));
  await assert.rejects(runDevShell(input.project, { ...options, fetch: async () => assert.fail() }), protocolError);
});

test('official dev launcher requests automatic loopback CDP by default', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const requests = [];
  const controller = new AbortController();
  controller.abort();
  try {
    const fetch = async (url, init) => {
      if (url.endsWith('/v1/registrations')) return response({ status: 'ok', registrations: [] });
      requests.push({ url, init, body: JSON.parse(init.body) });
      if (url.endsWith('/v1/start')) return response({ status: 'ok', run: runStatus() });
      if (url.endsWith('/v1/cancel')) return response({ status: 'ok', run: runStatus('stopped') });
      throw new Error(`unexpected route: ${url}`);
    };
    await runDevShell(input.project, {
      descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch,
      signal: controller.signal,
      installSignalHandlers: false,
      output: { write() {} },
      errorOutput: { write() {} },
    });
    assert.deepEqual(requests[0].body, {
      schemaVersion: 1,
      appId: 'acme.widget',
      projectRoot: await import('node:fs/promises').then(({ realpath }) => realpath(input.project)),
      shell: 'electron',
      cdpPort: 0,
    });
    // The only non-content header is Desktop's own local caller proof from the
    // presence file; no App, Runtime or session credential travels.
    assert.deepEqual(Object.keys(requests[0].init.headers), ['Content-Type', 'Authorization']);
    assert.equal(requests[0].init.headers.Authorization, `Bearer ${FIXTURE_CALLER_TOKEN}`);
    assert.equal(JSON.stringify(requests).match(/token|ticket|session|credential|runtimeEndpoint/gi), null);
    assert.equal(requests.at(-1).url.endsWith('/v1/cancel'), true);
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

function writeProjectPort(project) {
  writeFileSync(path.join(project, '.env'), 'NIMI_APP_DEV_CDP_PORT=19482\n');
}

test('official dev launcher forwards one validated loopback CDP observation port', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const requests = [];
  const controller = new AbortController();
  controller.abort();
  try {
    writeProjectPort(input.project);
    const fetch = async (url, init) => {
      if (url.endsWith('/v1/registrations')) return response({ status: 'ok', registrations: [] });
      requests.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith('/v1/start')) return response({ status: 'ok', run: runStatus() });
      if (url.endsWith('/v1/cancel')) return response({ status: 'ok', run: runStatus('stopped') });
      throw new Error(`unexpected route: ${url}`);
    };
    await runDevShell(input.project, {
      cdpPort: '9334',
      descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch,
      signal: controller.signal,
      installSignalHandlers: false,
      output: { write() {} },
      errorOutput: { write() {} },
    });
    assert.deepEqual(requests[0].body, {
      schemaVersion: 1,
      appId: 'acme.widget',
      projectRoot: await import('node:fs/promises').then(({ realpath }) => realpath(input.project)),
      shell: 'electron',
      cdpPort: 9334,
    });
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

test('official dev launcher reads a stable CDP override from the project .env', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const requests = [];
  const output = [];
  const controller = new AbortController();
  controller.abort();
  try {
    writeProjectPort(input.project);
    const fetch = async (url, init) => {
      if (url.endsWith('/v1/registrations')) return response({ status: 'ok', registrations: [] });
      requests.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith('/v1/start')) return response({ status: 'ok', run: runStatus('running', 19482) });
      if (url.endsWith('/v1/cancel')) return response({ status: 'ok', run: runStatus('stopped', 19482) });
      throw new Error(`unexpected route: ${url}`);
    };
    await runDevShell(input.project, {
      descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch,
      signal: controller.signal,
      installSignalHandlers: false,
      output: { write(value) { output.push(value); } },
      errorOutput: { write() {} },
    });
    assert.equal(requests[0].body.cdpPort, 19482);
    assert.match(output.join(''), /CDP http:\/\/127\.0\.0\.1:19482/u);
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

test('official dev launcher supports an explicit no-CDP run', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const requests = [];
  const controller = new AbortController();
  controller.abort();
  try {
    writeProjectPort(input.project);
    const fetch = async (url, init) => {
      if (url.endsWith('/v1/registrations')) return response({ status: 'ok', registrations: [] });
      requests.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith('/v1/start')) return response({ status: 'ok', run: runStatus() });
      if (url.endsWith('/v1/cancel')) return response({ status: 'ok', run: runStatus('stopped') });
      throw new Error(`unexpected route: ${url}`);
    };
    await runDevShell(input.project, {
      noCdp: true,
      descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch,
      signal: controller.signal,
      installSignalHandlers: false,
      output: { write() {} },
      errorOutput: { write() {} },
    });
    assert.equal(Object.hasOwn(requests[0].body, 'cdpPort'), false);
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

test('official dev launcher rejects invalid CDP ports before contacting Desktop', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  try {
    for (const cdpPort of ['01024', '1023', '65536', '9334.5', '9334x', -1]) {
      let called = false;
      await assert.rejects(
        runDevShell(input.project, {
          cdpPort,
          descriptorPath: input.descriptorPath,
          now: () => Date.parse('2026-07-12T00:00:02.000Z'),
          fetch: async () => { called = true; },
          installSignalHandlers: false,
        }),
        (error) => error?.reasonCode === 'local-development-cdp-port-invalid',
      );
      assert.equal(called, false);
    }
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

test('official dev launcher stays attached while Desktop recovers a Runtime restart', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const controller = new AbortController();
  let statusRequests = 0;
  try {
    const fetch = async (url) => {
      if (url.endsWith('/v1/registrations')) return response({ status: 'ok', registrations: [] });
      if (url.endsWith('/v1/start')) {
        return response({
          status: 'ok',
          run: {
            ...runStatus('runtime-unavailable'),
            reasonCode: 'runtime-service-unavailable',
            message: 'Runtime is restarting',
          },
        });
      }
      if (url.endsWith('/v1/status')) {
        statusRequests += 1;
        controller.abort();
        return response({ status: 'ok', run: runStatus('running') });
      }
      if (url.endsWith('/v1/cancel')) return response({ status: 'ok', run: runStatus('stopped') });
      throw new Error(`unexpected route: ${url}`);
    };
    await runDevShell(input.project, {
      shell: 'electron',
      descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch,
      signal: controller.signal,
      installSignalHandlers: false,
      output: { write() {} },
      errorOutput: { write() {} },
    });
    assert.equal(statusRequests, 1);
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

test('losing Home before its final status leaves the development run unconfirmed', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async (t) => {
  const input = fixture();
  t.after(() => rmSync(input.root, { recursive: true, force: true }));
  await assert.rejects(runDevShell(input.project, {
    resume: 'dev-project-existing', descriptorPath: input.descriptorPath,
    now: () => Date.parse('2026-07-12T00:00:02.000Z'),
    fetch: async (url) => {
      if (url.endsWith('/v1/start')) return response({ status: 'ok', run: runStatus('running') });
      assert.ok(url.endsWith('/v1/status'));
      throw new Error('connection closed');
    },
    installSignalHandlers: false, output: { write() {} }, errorOutput: { write() {} },
  }), { reasonCode: 'local-development-desktop-not-running', message: /final App status/ });
});

test('official dev launcher accepts a completed Desktop UI stop without sending another cancel', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const requests = [];
  const errors = [];
  try {
    const result = await runDevShell(input.project, {
      shell: 'electron',
      descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch: async (url) => {
        const pathname = new URL(url).pathname;
        requests.push(pathname);
        if (pathname === '/v1/registrations') return response({ status: 'ok', registrations: [] });
        if (pathname === '/v1/start') return response({ status: 'ok', run: runStatus('running') });
        if (pathname === '/v1/status') return response({ status: 'ok', run: runStatus('stopped') });
        throw new Error(`unexpected route: ${url}`);
      },
      installSignalHandlers: false,
      output: { write() {} },
      errorOutput: { write(message) { errors.push(message); } },
    });
    assert.equal(result.state, 'stopped');
    assert.deepEqual(requests, ['/v1/registrations', '/v1/start', '/v1/status']);
    assert.deepEqual(errors, []);
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

test('official dev launcher exits when Desktop reports terminal process cleanup failure', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  try {
    await assert.rejects(
      runDevShell(input.project, {
        shell: 'electron',
        descriptorPath: input.descriptorPath,
        now: () => Date.parse('2026-07-12T00:00:02.000Z'),
        fetch: async (url) => {
          if (url.endsWith('/v1/registrations')) return response({ status: 'ok', registrations: [] });
          if (url.endsWith('/v1/start')) {
            return response({
              status: 'ok',
              run: {
                ...runStatus('cleanup-failed'),
                reasonCode: 'local-development-process-cleanup-failed',
                message: 'local-development-process-cleanup-failed',
              },
            });
          }
          throw new Error(`unexpected route: ${url}`);
        },
        installSignalHandlers: false,
        output: { write() {} },
        errorOutput: { write() {} },
      }),
      (error) => error?.reasonCode === 'local-development-process-cleanup-failed',
    );
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

test('official dev launcher rejects stale or non-loopback Desktop presence before any request', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  let called = false;
  try {
    await assert.rejects(
      runDevShell(input.project, {
        shell: 'electron',
        descriptorPath: input.descriptorPath,
        now: () => Date.parse('2026-07-12T00:01:00.000Z'),
        fetch: async () => { called = true; },
        installSignalHandlers: false,
      }),
      (error) => error?.reasonCode === 'local-development-desktop-not-running',
    );
    assert.equal(called, false);
  } finally {
    rmSync(input.root, { recursive: true, force: true });
  }
});

test('platform matrix admits only Electron on Windows and macOS', () => {
  assert.doesNotThrow(() => assertLocalDevelopmentPlatform('win32', 'electron'));
  assert.doesNotThrow(() => assertLocalDevelopmentPlatform('darwin', 'electron'));
  assert.throws(
    () => assertLocalDevelopmentPlatform('win32', 'tauri'),
    (error) => error?.reasonCode === 'local-development-platform-unsupported'
      && /only the Desktop-supervised Electron carrier/u.test(error.message),
  );
  assert.throws(
    () => assertLocalDevelopmentPlatform('darwin', 'tauri'),
    (error) => error?.reasonCode === 'local-development-platform-unsupported'
      && /only the Desktop-supervised Electron carrier/u.test(error.message),
  );
  assert.throws(
    () => assertLocalDevelopmentPlatform('linux', 'electron'),
    (error) => error?.reasonCode === 'local-development-platform-unsupported',
  );
});

test('official dev launcher proves itself to Desktop with the presence caller token', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const headers = [];
  try {
    await runDevShell(input.project, {
      descriptorPath: input.descriptorPath,
      now: () => Date.parse('2026-07-12T00:00:02.000Z'),
      fetch: async (_url, init) => { headers.push(init.headers); return response({ status: 'ok', registrations: [] }); },
      output: { write() {} },
      listRegistrations: true,
      installSignalHandlers: false,
    });
    assert.equal(headers.length, 1);
    assert.equal(headers[0].Authorization, `Bearer ${FIXTURE_CALLER_TOKEN}`);
  } finally { rmSync(input.root, { recursive: true, force: true }); }
});

test('official dev launcher refuses a Desktop presence that carries no caller token', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const input = fixture();
  const descriptor = JSON.parse(readFileSync(input.descriptorPath, 'utf8'));
  delete descriptor.callerToken;
  writeFileSync(input.descriptorPath, `${JSON.stringify(descriptor)}\n`);
  let called = false;
  try {
    await assert.rejects(
      runDevShell(input.project, {
        descriptorPath: input.descriptorPath,
        now: () => Date.parse('2026-07-12T00:00:02.000Z'),
        fetch: async () => { called = true; },
        listRegistrations: true,
        installSignalHandlers: false,
      }),
      (error) => error?.reasonCode === 'local-development-desktop-not-running',
    );
    assert.equal(called, false);
  } finally { rmSync(input.root, { recursive: true, force: true }); }
});
