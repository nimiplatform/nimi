import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type {
  NimiElectronLocalDevelopmentControl,
  NimiElectronLocalDevelopmentRegistration,
} from '@nimiplatform/kit/shell/electron/main';
import {
  ElectronLocalDevelopmentHost,
  type LocalDevelopmentWebHostDependencies,
} from '../src-electron/local-development-host.js';
import type { WebDevAccountStatusInput } from '../src-electron/local-development-web.js';

const WEB_HANDLE = 'aa'.repeat(32);
const ELECTRON_HANDLE = 'bb'.repeat(32);

function makeWebRegistration(
  projectRoot: string,
  overrides: Partial<NimiElectronLocalDevelopmentRegistration> = {},
): NimiElectronLocalDevelopmentRegistration {
  return {
    registrationHandle: WEB_HANDLE,
    project: {
      appId: 'nimi.shijing',
      displayName: 'Shijing',
      canonicalProjectRoot: projectRoot,
      canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'),
      shell: 'web',
      appAccess: ['ai.text', 'integration.consume'],
      sourceGeneration: 2,
      declarationGeneration: 5,
    },
    registeredAtUnixMs: 1_721_000_000_000,
    updatedAtUnixMs: 1_722_000_000_000,
    ...overrides,
  };
}

function makeAccountStatus(overrides: Partial<{
  state: string;
  authorizationRevision: string;
  accountId: string;
  displayName: string;
  realmEnvironmentId: string;
}> = {}): WebDevAccountStatusInput {
  return {
    state: overrides.state ?? 'authenticated',
    authorizationRevision: overrides.authorizationRevision ?? 'rev-account-1',
    accountProjection: {
      accountId: overrides.accountId ?? 'acct-1',
      displayName: overrides.displayName ?? 'Alice',
      realmEnvironmentId: overrides.realmEnvironmentId ?? 'realm-official',
    },
  };
}

async function createTempProject(): Promise<{ homeDir: string; projectRoot: string; cleanup: () => Promise<void> }> {
  const realTmp = await realpath(os.tmpdir());
  const base = await mkdtemp(path.join(realTmp, 'nimi-web-dev-host-test-'));
  const homeDir = path.join(base, 'home');
  const projectRoot = path.join(base, 'project');
  await mkdir(homeDir, { recursive: true });
  await mkdir(projectRoot, { recursive: true });
  await writeFile(
    path.join(projectRoot, 'nimi.app.yaml'),
    [
      'schema_version: 2',
      'app_id: nimi.shijing',
      'carriers:',
      '  - web',
      'locales:',
      '  en:',
      '    display_name: Shijing',
      '    summary: Shijing local web preview',
      'ai_slots:',
      '  - slot_id: main',
      '    capability_contract: text.generate',
      '  - slot_id: vision',
      '    capability_contract: image.generate',
      '',
    ].join('\n'),
    'utf8',
  );
  return {
    homeDir,
    projectRoot,
    cleanup: () => rm(base, { recursive: true, force: true }),
  };
}

async function readPresence(homeDir: string): Promise<{ endpoint: string; callerToken: string }> {
  const filePath = path.join(homeDir, '.nimi', 'run', 'desktop', 'local-development', 'presence.v1.json');
  const parsed = JSON.parse(await readFile(filePath, 'utf8')) as { endpoint: string; callerToken: string };
  return parsed;
}

async function postBridge(
  presence: { endpoint: string; callerToken: string },
  route: string,
  body: Record<string, unknown>,
  token = presence.callerToken,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`${presence.endpoint}${route}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    json: (await response.json()) as Record<string, unknown>,
  };
}

function makeControl(
  projectRoot: string,
  overrides: Partial<NimiElectronLocalDevelopmentControl> = {},
): NimiElectronLocalDevelopmentControl {
  const webReg = makeWebRegistration(projectRoot);
  return {
    register: async () => webReg,
    listRegistrations: async () => [webReg],
    removeRegistration: async () => undefined,
    launch: async () => ({
      processId: 42,
      bindDeadlineUnixMs: Date.now() + 10_000,
      hostProfileRoot: path.join(projectRoot, '.host-profile'),
    }),
    access: async () => ({
      available: true,
      reasonCode: 'ACTION_EXECUTED',
      executionScopeRef: `execution_scope_${'A'.repeat(43)}`,
    }),
    hostStatus: async () => ({ running: false, exitCode: null }),
    focusHost: async () => undefined,
    terminateHost: async () => undefined,
    endRun: async () => undefined,
    connectLocalDevelopmentWebPeer: async ({ offerSdp }) => ({
      connectionId: 'peer-1',
      answerSdp: `answer:${offerSdp.slice(0, 16)}`,
      expiresAtUnixMs: 1_760_000_000_000,
    }),
    disconnectLocalDevelopmentWebPeers: async ({ connectionIds }) => ({
      closedPeers: connectionIds.length,
    }),
    ...overrides,
  };
}

function makeHost(
  projectRoot: string,
  homeDir: string,
  controlOverrides: Partial<NimiElectronLocalDevelopmentControl> = {},
  webDeps: LocalDevelopmentWebHostDependencies = {},
): ElectronLocalDevelopmentHost {
  return new ElectronLocalDevelopmentHost(
    makeControl(projectRoot, controlOverrides),
    homeDir,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    webDeps,
  );
}

describe('Desktop local-development Web WebRTC bridge', () => {
  it('completes /v1/web/{start,status,connect,disconnect,stop} with one-time IPC approval and separates disconnect from stop', async () => {
    const fixture = await createTempProject();
    let focusedCount = 0;
    const endedRuns: Array<readonly [string, string]> = [];
    const disconnectedCalls: Array<{ handle: string; supervisorRunId: string; connectionIds: readonly string[] }> = [];
    const connectCalls: Array<{ origin: string; offerLength: number }> = [];
    let peerSeq = 0;

    const host = makeHost(
      fixture.projectRoot,
      fixture.homeDir,
      {
        connectLocalDevelopmentWebPeer: async ({ origin, offerSdp }) => {
          peerSeq += 1;
          connectCalls.push({ origin, offerLength: offerSdp.length });
          return {
            connectionId: `dev-peer-${peerSeq}`,
            answerSdp: `v=0\r\nanswer-${peerSeq}\r\n`,
            expiresAtUnixMs: 1_760_000_000_000,
          };
        },
        disconnectLocalDevelopmentWebPeers: async ({ registrationHandle, supervisorRunId, connectionIds }) => {
          disconnectedCalls.push({ handle: registrationHandle, supervisorRunId, connectionIds });
          return { closedPeers: connectionIds.length };
        },
        endRun: async (registrationHandle, supervisorRunId) => {
          endedRuns.push([registrationHandle, supervisorRunId]);
        },
      },
      {
        readDeveloperModeStatus: async () => ({ state: 'enabled', revision: 2 }),
        readAccountSessionStatus: async () => makeAccountStatus(),
        focusHomeWindow: async () => { focusedCount += 1; },
      },
    );

    try {
      await host.start();
      const presence = await readPresence(fixture.homeDir);

      // Unauthenticated request gets 401
      const unauth = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      }, '00'.repeat(32));
      assert.equal(unauth.status, 401);

      // Invalid origin returns distinct business reasonCode (not local-development-intent-invalid)
      const badOrigin = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'https://evil.example:4512',
      });
      assert.equal(badOrigin.status, 200);
      assert.equal(badOrigin.json.status, 'error');
      assert.equal(badOrigin.json.reasonCode, 'local-development-origin-invalid');

      const otherFolder = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: path.join(fixture.projectRoot, 'other'),
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(otherFolder.json.reasonCode, 'local-development-project-already-registered');
      assert.match(String(otherFolder.json.message), /Nimi Home/);
      assert.equal(focusedCount, 0);

      // Start triggers one-time Home IPC approval
      const startPromise = postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });

      let approvals: Array<{ requestId: string; appId: string; origin: string; accountDisplayName: string }> = [];
      for (let attempt = 0; attempt < 40; attempt += 1) {
        approvals = await host.invoke('local_development_web_approvals_list', {}) as typeof approvals;
        if (approvals.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(approvals.length, 1);
      assert.equal(approvals[0]?.appId, 'nimi.shijing');
      assert.equal(approvals[0]?.origin, 'http://shijing.localhost:4512');
      assert.equal(approvals[0]?.accountDisplayName, 'Alice');
      assert.equal(focusedCount, 1);

      await host.invoke('local_development_web_approval_resolve', {
        payload: { requestId: approvals[0]!.requestId, approved: true },
      });

      const started = await startPromise;
      assert.equal(started.status, 200);
      assert.equal(started.json.status, 'ok');
      const runId = String(started.json.runId);
      assert.match(runId, /^dev-run-/u);
      assert.equal(started.json.registrationHandle, WEB_HANDLE);
      assert.equal(started.json.sourceRevision, 5);
      assert.deepEqual(started.json.account, {
        accountId: 'acct-1',
        displayName: 'Alice',
        handle: null,
        avatarUrl: null,
        accountGeneration: 'rev-account-1',
      });
      assert.deepEqual(started.json.app, {
        appId: 'nimi.shijing',
        displayName: 'Shijing',
        appAccess: ['ai.text', 'integration.consume'],
        capabilityContractRefs: ['text.generate', 'image.generate'],
      });
      assert.equal(host.hasActiveRuns(), true);
      assert.deepEqual(host.quitImpact(), ['Shijing']);

      // Renderer IPC lists active Web run without leaking registrationHandle
      const listedRuns = await host.invoke('local_development_web_runs_list', {}) as Array<Record<string, unknown>>;
      assert.equal(listedRuns.length, 1);
      assert.equal(listedRuns[0]?.runId, runId);
      assert.equal(listedRuns[0]?.origin, 'http://shijing.localhost:4512');
      assert.equal(JSON.stringify(listedRuns).includes(WEB_HANDLE), false);

      // /v1/web/status reports active run & accountGeneration
      const status1 = await postBridge(presence, '/v1/web/status', { schemaVersion: 1, runId });
      assert.equal(status1.json.status, 'ok');
      assert.equal(status1.json.active, true);
      assert.equal(status1.json.developerMode, true);
      assert.equal((status1.json.account as Record<string, unknown>).accountGeneration, 'rev-account-1');
      assert.equal(status1.json.reasonCode, null);

      // /v1/web/connect rejects origin mismatch and accepts >40KiB SDP offer
      const badConnect = await postBridge(presence, '/v1/web/connect', {
        expectedAccountId: 'acct-1',
        expectedAccountGeneration: 'rev-account-1',
        schemaVersion: 1,
        runId,
        origin: 'http://other.localhost:4512',
        offerSdp: 'v=0\r\n',
      });
      assert.equal(badConnect.json.status, 'error');
      assert.equal(badConnect.json.reasonCode, 'local-development-origin-invalid');

      const largeOffer = `v=0\r\n${'a=candidate:1 1 udp 1 127.0.0.1 1234 typ host\r\n'.repeat(1200)}`;
      assert.ok(largeOffer.length > 40_000);
      const connected1 = await postBridge(presence, '/v1/web/connect', {
        expectedAccountId: 'acct-1',
        expectedAccountGeneration: 'rev-account-1',
        schemaVersion: 1,
        runId,
        origin: 'http://shijing.localhost:4512',
        offerSdp: largeOffer,
      });
      assert.equal(connected1.json.status, 'ok');
      assert.equal(connected1.json.connectionId, 'dev-peer-1');
      assert.equal(connected1.json.expiresAt, new Date(1_760_000_000_000).toISOString());
      assert.equal(connectCalls[0]?.offerLength, largeOffer.length);

      // /v1/web/disconnect closes ONLY the specified peers and NEVER stops runId
      const disconnected = await postBridge(presence, '/v1/web/disconnect', {
        schemaVersion: 1,
        runId,
        connectionIds: ['dev-peer-1'],
      });
      assert.equal(disconnected.json.status, 'ok');
      assert.equal(disconnected.json.closedPeers, 1);
      assert.equal(disconnectedCalls.length, 1);
      assert.deepEqual(disconnectedCalls[0]?.connectionIds, ['dev-peer-1']);
      assert.equal(endedRuns.length, 0);

      // Run stays alive after disconnect, and re-connecting works without re-approving!
      const statusAfterDisconnect = await postBridge(presence, '/v1/web/status', { schemaVersion: 1, runId });
      assert.equal(statusAfterDisconnect.json.active, true);
      const connected2 = await postBridge(presence, '/v1/web/connect', {
        expectedAccountId: 'acct-1',
        expectedAccountGeneration: 'rev-account-1',
        schemaVersion: 1,
        runId,
        origin: 'http://shijing.localhost:4512',
        offerSdp: 'v=0\r\nreconnect\r\n',
      });
      assert.equal(connected2.json.status, 'ok');
      assert.equal(connected2.json.connectionId, 'dev-peer-2');
      assert.equal(focusedCount, 1);

      // /v1/web/stop calls endRun and is idempotent
      const stopped = await postBridge(presence, '/v1/web/stop', { schemaVersion: 1, runId });
      assert.equal(stopped.json.status, 'ok');
      assert.equal(stopped.json.stopped, true);
      assert.equal(endedRuns.length, 1);
      assert.equal(endedRuns[0]?.[0], WEB_HANDLE);
      assert.equal(host.hasActiveRuns(), false);

      const stoppedAgain = await postBridge(presence, '/v1/web/stop', { schemaVersion: 1, runId });
      assert.equal(stoppedAgain.json.status, 'ok');
      assert.equal(stoppedAgain.json.stopped, true);
      assert.equal(endedRuns.length, 1);

      const statusAfterStop = await postBridge(presence, '/v1/web/status', { schemaVersion: 1, runId });
      assert.equal(statusAfterStop.json.active, false);
      assert.equal(statusAfterStop.json.reasonCode, 'local-development-run-stopped');

      const connectAfterStop = await postBridge(presence, '/v1/web/connect', {
        expectedAccountId: 'acct-1',
        expectedAccountGeneration: 'rev-account-1',
        schemaVersion: 1,
        runId,
        origin: 'http://shijing.localhost:4512',
        offerSdp: 'v=0\r\n',
      });
      assert.equal(connectAfterStop.json.status, 'error');
      assert.equal(connectAfterStop.json.reasonCode, 'local-development-run-not-found');
    } finally {
      await host.shutdown();
      await fixture.cleanup();
    }
  });

  it('binds answer delivery to both live account snapshots and refuses unapproved accounts without prompting', async () => {
    const fixture = await createTempProject();
    const revision = '01KBCBN5P59Q3WGNF6SN42ASX7';
    const original = makeAccountStatus({ authorizationRevision: revision });
    const switched = makeAccountStatus({ accountId: 'acct-2', authorizationRevision: '01KBCBN5P59Q3WGNF6SN42ASX8' });
    const returned = makeAccountStatus({ authorizationRevision: '01KBCBN5P59Q3WGNF6SN42ASX9' });
    let account: WebDevAccountStatusInput | null = original;
    let afterOffer: WebDevAccountStatusInput | null = original;
    let prompts = 0;
    let connects = 0;
    const closed: string[] = [];
    const host = makeHost(fixture.projectRoot, fixture.homeDir, {
      connectLocalDevelopmentWebPeer: async () => {
        account = afterOffer;
        return { connectionId: `peer-${++connects}`, answerSdp: 'answer', expiresAtUnixMs: Date.now() + 5000 };
      },
      disconnectLocalDevelopmentWebPeers: async ({ connectionIds }) => {
        closed.push(...connectionIds);
        return { closedPeers: connectionIds.length };
      },
    }, {
      readDeveloperModeStatus: async () => ({ state: 'enabled', revision: 2 }),
      confirmWebDevelopment: async () => { prompts++; return true; },
      readAccountSessionStatus: async () => {
        if (!account) throw new Error('status unavailable');
        return account;
      },
    });
    try {
      await host.start();
      const presence = await readPresence(fixture.homeDir);
      const origin = 'http://shijing.localhost:4512';
      const started = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1, appId: 'nimi.shijing', projectRoot: fixture.projectRoot, origin,
      });
      assert.equal(started.json.status, 'ok');
      const request = { schemaVersion: 1, runId: started.json.runId, origin, offerSdp: 'offer',
        expectedAccountId: 'acct-1', expectedAccountGeneration: revision };
      for (const before of [switched, returned, null]) {
        account = before;
        const { json } = await postBridge(presence, '/v1/web/connect', request);
        assert.equal(json.reasonCode, before ? 'local-development-account-required' : 'local-development-launcher-unavailable');
        assert.equal(json.answerSdp, undefined);
      }
      assert.equal(connects, 0);
      for (const after of [switched, returned, null]) {
        account = original;
        afterOffer = after;
        const { json } = await postBridge(presence, '/v1/web/connect', request);
        assert.equal(json.reasonCode, after ? 'local-development-account-required' : 'local-development-launcher-unavailable');
        assert.equal(json.answerSdp, undefined);
        assert.equal(closed.at(-1), `peer-${connects}`);
      }
      assert.equal(closed.length, 3);
      account = switched;
      const { json } = await postBridge(presence, '/v1/web/connect', {
        ...request, expectedAccountId: 'acct-2', expectedAccountGeneration: switched.authorizationRevision,
      });
      assert.equal(json.reasonCode, 'local-development-approval-required');
      assert.match(String(json.message), /Ctrl\+C.*rerun.*Nimi Home/u);
      assert.equal(prompts, 1);
      assert.equal(connects, 3);
    } finally {
      await host.shutdown();
      await fixture.cleanup();
    }
  });

  it('retains runs through unavailable probes, retries unconfirmed stop and lists missing projects for removal', async () => {
    const fixture = await createTempProject();
    let probe: 'enabled' | 'unavailable' | 'throws' = 'enabled';
    let releases = 0;
    const host = makeHost(fixture.projectRoot, fixture.homeDir, {
      endRun: async () => { if (++releases <= 2) throw new Error('runtime-service-unavailable'); },
    }, {
      readDeveloperModeStatus: async () => {
        if (probe === 'throws') throw new Error('unavailable');
        return { state: probe, revision: 2 };
      },
      readAccountSessionStatus: async () => makeAccountStatus(),
      confirmWebDevelopment: async () => true,
    });
    try {
      await host.start();
      const presence = await readPresence(fixture.homeDir);
      const origin = 'http://shijing.localhost:4512';
      const started = await postBridge(presence, '/v1/web/start', { schemaVersion: 1, appId: 'nimi.shijing', projectRoot: fixture.projectRoot, origin });
      const payload = { schemaVersion: 1, runId: started.json.runId };
      for (const state of ['throws', 'unavailable'] as const) {
        probe = state;
        await (host as unknown as { refreshWebRunsHealth(): Promise<void> }).refreshWebRunsHealth();
        assert.equal((await postBridge(presence, '/v1/web/status', payload)).json.reasonCode, 'local-development-launcher-unavailable');
        assert.equal(releases, 0);
      }
      probe = 'enabled';
      assert.equal((await postBridge(presence, '/v1/web/status', payload)).json.active, true);
      assert.equal((await postBridge(presence, '/v1/web/stop', payload)).json.reasonCode, 'runtime-service-unavailable');
      assert.equal(host.hasActiveRuns(), true);
      assert.equal((await postBridge(presence, '/v1/web/status', payload)).json.reasonCode, 'local-development-run-stopping');
      assert.equal((await postBridge(presence, '/v1/web/connect', { ...payload, origin, offerSdp: 'offer',
        expectedAccountId: 'acct-1', expectedAccountGeneration: 'rev-account-1' })).json.status, 'error');
      await (host as unknown as { refreshWebRunsHealth(): Promise<void> }).refreshWebRunsHealth();
      assert.equal((await postBridge(presence, '/v1/web/status', payload)).json.reasonCode, 'local-development-run-stopped');
      assert.equal(releases, 3);
      assert.equal(host.hasActiveRuns(), false);
      await writeFile(path.join(fixture.projectRoot, 'nimi.app.yaml'), 'schema_version: [bad yaml');
      const [broken] = await host.invoke('local_development_web_registrations_list', {}) as Array<{ selector: string; sourceUnavailable?: true }>;
      assert.equal(broken?.sourceUnavailable, true);
      await rm(fixture.projectRoot, { recursive: true });
      const rows = await host.invoke('local_development_web_registrations_list', {}) as Array<{ selector: string; capabilityContractRefs: string[] }>;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.selector, broken?.selector);
      assert.deepEqual(rows[0]!.capabilityContractRefs, []);
      assert.deepEqual(await host.invoke('local_development_web_registration_remove', { payload: { selector: rows[0]!.selector } }),
        { selector: rows[0]!.selector, removed: true });
    } finally {
      await host.shutdown();
      await fixture.cleanup();
    }
  });

  it('reuses persisted one-time approval across host restarts and revokes it when registration is removed', async () => {
    const fixture = await createTempProject();
    let confirmPrompts = 0;
    const removedHandles: string[] = [];

    const deps: LocalDevelopmentWebHostDependencies = {
      readDeveloperModeStatus: async () => ({ state: 'enabled', revision: 2 }),
      readAccountSessionStatus: async () => makeAccountStatus(),
      confirmWebDevelopment: async () => {
        confirmPrompts += 1;
        return true;
      },
    };

    const host1 = makeHost(fixture.projectRoot, fixture.homeDir, {}, deps);
    try {
      await host1.start();
      const presence1 = await readPresence(fixture.homeDir);
      const firstStart = await postBridge(presence1, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(firstStart.json.status, 'ok');
      assert.equal(confirmPrompts, 1);
    } finally {
      await host1.shutdown();
    }

    // Second host instance reads persisted web-approvals.v1.json and does not re-prompt
    const host2 = makeHost(fixture.projectRoot, fixture.homeDir, {
      removeRegistration: async (handle) => { removedHandles.push(handle); },
    }, deps);
    try {
      await host2.start();
      const presence2 = await readPresence(fixture.homeDir);
      const secondStart = await postBridge(presence2, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(secondStart.json.status, 'ok');
      assert.equal(confirmPrompts, 1);

      const registrations = await host2.invoke('local_development_web_registrations_list', {}) as Array<{ selector: string }>;
      assert.equal(registrations.length, 1);
      await host2.invoke('local_development_web_registration_remove', {
        payload: { selector: registrations[0]!.selector },
      });
      assert.deepEqual(removedHandles, [WEB_HANDLE]);
      assert.equal(host2.hasActiveRuns(), false);

      // Starting again after removal requires a fresh confirmation
      const thirdStart = await postBridge(presence2, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(thirdStart.json.status, 'ok');
      assert.equal(confirmPrompts, 2);
    } finally {
      await host2.shutdown();
      await fixture.cleanup();
    }
  });

  it('rejects start on Developer Mode off, signed-out account, denied consent, and cleans up runs when Developer Mode turns off or Desktop shuts down', async () => {
    const fixture = await createTempProject();
    let devModeEnabled = false;
    let account: WebDevAccountStatusInput | null = null;
    let approve = false;
    const endedRuns: Array<readonly [string, string]> = [];

    const host = makeHost(
      fixture.projectRoot,
      fixture.homeDir,
      {
        endRun: async (handle, runId) => { endedRuns.push([handle, runId]); },
      },
      {
        readDeveloperModeStatus: async () => ({ state: devModeEnabled ? 'enabled' : 'disabled', revision: 2 }),
        readAccountSessionStatus: async () => account,
        confirmWebDevelopment: async () => approve,
      },
    );

    try {
      await host.start();
      const presence = await readPresence(fixture.homeDir);

      // Developer Mode OFF -> rejected
      const offRes = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(offRes.json.status, 'error');
      assert.equal(offRes.json.reasonCode, 'local-development-developer-mode-disabled');

      // Developer Mode ON, signed out -> rejected
      devModeEnabled = true;
      const noAcctRes = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(noAcctRes.json.status, 'error');
      assert.equal(noAcctRes.json.reasonCode, 'local-development-account-required');

      // Signed in, consent denied -> rejected and endRun called
      account = makeAccountStatus();
      const deniedRes = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(deniedRes.json.status, 'error');
      assert.equal(deniedRes.json.reasonCode, 'local-development-consent-denied');
      assert.equal(endedRuns.length, 1);

      // Consent granted -> run starts
      approve = true;
      const okRes = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(okRes.json.status, 'ok');
      const runId = String(okRes.json.runId);

      // Account switch is immediately reflected in /v1/web/status
      account = makeAccountStatus({ accountId: 'acct-2', displayName: 'Bob', authorizationRevision: 'rev-account-2' });
      const switchedStatus = await postBridge(presence, '/v1/web/status', { schemaVersion: 1, runId });
      assert.equal(switchedStatus.json.active, true);
      assert.equal((switchedStatus.json.account as Record<string, unknown>).accountGeneration, 'rev-account-2');

      // Turning Developer Mode OFF stops active Web runs immediately
      devModeEnabled = false;
      const disabledStatus = await postBridge(presence, '/v1/web/status', { schemaVersion: 1, runId });
      assert.equal(disabledStatus.json.active, false);
      assert.equal(disabledStatus.json.developerMode, false);
      assert.equal(disabledStatus.json.reasonCode, 'local-development-developer-mode-disabled');
      assert.equal(endedRuns.length, 2);
      assert.equal(host.hasActiveRuns(), false);

      // Start again and verify Home IPC local_development_web_run_stop stops the run cleanly
      devModeEnabled = true;
      account = makeAccountStatus();
      const okRes2 = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(okRes2.json.status, 'ok');
      const runId2 = String(okRes2.json.runId);
      assert.deepEqual(await host.invoke('local_development_web_run_stop', {
        payload: { runId: runId2 },
      }), { runId: runId2, stopped: true });
      assert.equal(endedRuns.length, 3);
      assert.equal(host.hasActiveRuns(), false);

      // Start again and verify background health check stops active Web runs when Developer Mode turns off
      const okRes3 = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(okRes3.json.status, 'ok');
      devModeEnabled = false;
      await (host as unknown as { refreshWebRunsHealth: () => Promise<void> }).refreshWebRunsHealth();
      assert.equal(endedRuns.length, 4);
      assert.equal(host.hasActiveRuns(), false);

      // Start again and verify Desktop shutdown() ends active Web runs cleanly
      devModeEnabled = true;
      const okRes4 = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(okRes4.json.status, 'ok');
      assert.equal(host.hasActiveRuns(), true);
      await host.shutdown();
      assert.equal(endedRuns.length, 5);
      assert.equal(host.hasActiveRuns(), false);
    } finally {
      await host.shutdown().catch(() => undefined);
      await fixture.cleanup();
    }
  });

  it('allows Tier 3 concurrent Electron + Web runs for the exact same (appId, projectRoot) without duplicate-run rejection', async () => {
    const fixture = await createTempProject();
    const endedRuns: Array<readonly [string, string]> = [];
    const electronReg: NimiElectronLocalDevelopmentRegistration = {
      registrationHandle: ELECTRON_HANDLE,
      project: {
        appId: 'nimi.shijing',
        displayName: 'Shijing',
        canonicalProjectRoot: fixture.projectRoot,
        canonicalManifestPath: path.join(fixture.projectRoot, 'nimi.app.yaml'),
        shell: 'electron',
        appAccess: ['ai.text'],
        sourceGeneration: 1,
        declarationGeneration: 1,
      },
      registeredAtUnixMs: 1_721_000_000_000,
      updatedAtUnixMs: 1_722_000_000_000,
    };
    const webReg = makeWebRegistration(fixture.projectRoot);

    const host = makeHost(
      fixture.projectRoot,
      fixture.homeDir,
      {
        register: async ({ shell }) => (shell === 'web' ? webReg : electronReg),
        listRegistrations: async () => [electronReg, webReg],
        endRun: async (handle, runId) => { endedRuns.push([handle, runId]); },
      },
      {
        readDeveloperModeStatus: async () => ({ state: 'enabled', revision: 2 }),
        readAccountSessionStatus: async () => makeAccountStatus(),
        confirmWebDevelopment: async () => true,
      },
    );

    try {
      await host.start();
      const presence = await readPresence(fixture.homeDir);

      // Seed an active Electron run for the exact same (appId, projectRoot)
      const internal = host as unknown as {
        runs: Map<string, Record<string, unknown>>;
        startLauncherIntent: (appId: string, projectRoot: string, shell: string, cdp?: number, newReg?: boolean) => Promise<unknown>;
        startIntent: (...args: unknown[]) => Promise<unknown>;
      };
      internal.runs.set('dev-run-electron', {
        intentSequence: 1,
        plan: {
          carrier: 'native',
          shell: 'electron',
          appId: 'nimi.shijing',
          displayName: 'Shijing',
          projectRoot: fixture.projectRoot,
          rendererOrigin: 'http://127.0.0.1:1420',
          electronExecutable: '/runtime/electron',
          mainEntry: path.join(fixture.projectRoot, 'dist-electron', 'main.js'),
          hostSourceDirectory: path.join(fixture.projectRoot, 'src-electron'),
        },
        supervisorRunId: '33'.repeat(32),
        desktopManaged: false,
        registrationOwnerHandle: ELECTRON_HANDLE,
        registrationHandle: ELECTRON_HANDLE,
        stopped: false,
        stoppedCleanupComplete: false,
        tearingDown: false,
        supervising: false,
        rebuilding: false,
        rebuildRequested: false,
        refreshingRegistration: false,
        recoveringRuntimeTransport: false,
        status: {
          schemaVersion: 1,
          runId: 'dev-run-electron',
          state: 'running',
          appId: 'nimi.shijing',
          displayName: 'Shijing',
          canonicalProjectRoot: fixture.projectRoot,
          shell: 'electron',
          rendererOrigin: 'http://127.0.0.1:1420',
          message: 'Supervised electron host is running',
          retryable: false,
          hostGeneration: 1,
          logSequence: 0,
          logs: [],
        },
      });

      // A duplicate Electron launcher start for the same project MUST still reject
      await assert.rejects(
        internal.startLauncherIntent('nimi.shijing', fixture.projectRoot, 'electron', undefined, true),
        /local-development-registration-selection-required/u,
      );

      // A different shell check in startLauncherIntent does NOT reject because of the Electron run
      let startIntentCalledWithShell = '';
      const originalStartIntent = internal.startIntent.bind(host);
      internal.startIntent = async (...args: unknown[]) => {
        startIntentCalledWithShell = String(args[2]);
        return { shell: startIntentCalledWithShell };
      };
      await internal.startLauncherIntent('nimi.shijing', fixture.projectRoot, 'web', undefined, true);
      assert.equal(startIntentCalledWithShell, 'web');
      internal.startIntent = originalStartIntent;

      // Starting a concurrent Web run via /v1/web/start succeeds alongside the active Electron run
      const webStarted = await postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });
      assert.equal(webStarted.json.status, 'ok');
      const webRunId = String(webStarted.json.runId);

      // Stopping the Web run leaves the Electron run active and untouched
      await postBridge(presence, '/v1/web/stop', { schemaVersion: 1, runId: webRunId });
      assert.equal(endedRuns.length, 1);
      assert.equal(endedRuns[0]?.[0], WEB_HANDLE);
      assert.equal((internal.runs.get('dev-run-electron') as { stopped: boolean }).stopped, false);
      internal.runs.clear();
    } finally {
      await host.shutdown();
      await fixture.cleanup();
    }
  });

  it('aborts pending Web approval if Home account changes before the user decides', async () => {
    const fixture = await createTempProject();
    let currentAccount: WebDevAccountStatusInput | null = makeAccountStatus();
    const endedRuns: Array<readonly [string, string]> = [];

    const host = makeHost(
      fixture.projectRoot,
      fixture.homeDir,
      {
        endRun: async (handle, runId) => { endedRuns.push([handle, runId]); },
      },
      {
        readDeveloperModeStatus: async () => ({ state: 'enabled', revision: 2 }),
        readAccountSessionStatus: async () => currentAccount,
      },
    );

    try {
      await host.start();
      const presence = await readPresence(fixture.homeDir);

      const startPromise = postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: 'http://shijing.localhost:4512',
      });

      let approvals: Array<{ requestId: string }> = [];
      for (let attempt = 0; attempt < 40; attempt += 1) {
        approvals = await host.invoke('local_development_web_approvals_list', {}) as typeof approvals;
        if (approvals.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(approvals.length, 1);

      // Switch Home account while modal is open -> approval immediately aborts fail-closed
      currentAccount = makeAccountStatus({ accountId: 'acct-2', displayName: 'Bob', authorizationRevision: 'rev-account-2' });
      host.observeAccountProjection(currentAccount);

      const result = await startPromise;
      assert.equal(result.json.status, 'error');
      assert.equal(result.json.reasonCode, 'local-development-account-required');
      assert.equal(endedRuns.length, 1);
    } finally {
      await host.shutdown();
      await fixture.cleanup();
    }
  });

  it('admits [::1] loopback origin, rejects non-loopback IPv6, pushes pending approval changes, and uses 10s web health cadence except 2s during stopping retry', async () => {
    const fixture = await createTempProject();
    let approvalChangeEvents = 0;
    let failStop = false;

    const host = makeHost(
      fixture.projectRoot,
      fixture.homeDir,
      {
        endRun: async () => {
          if (failStop) throw new Error('runtime-service-unavailable');
        },
      },
      {
        readDeveloperModeStatus: async () => ({ state: 'enabled', revision: 2 }),
        readAccountSessionStatus: async () => makeAccountStatus(),
        onPendingWebApprovalsChanged: () => { approvalChangeEvents += 1; },
      },
    );

    try {
      await host.start();
      const presence = await readPresence(fixture.homeDir);

      // Non-loopback IPv6 and non-127.0.0.1 IPv4 origins must be rejected.
      for (const badOrigin of [
        'http://[::]:4512',
        'http://[fe80::1]:4512',
        'http://[fc00::1]:4512',
        'http://[fd00::1]:4512',
        'http://[2001:db8::1]:4512',
        'http://[::ffff:127.0.0.1]:4512',
        'http://127.0.0.2:4512',
      ]) {
        const rejected = await postBridge(presence, '/v1/web/start', {
          schemaVersion: 1,
          appId: 'nimi.shijing',
          projectRoot: fixture.projectRoot,
          origin: badOrigin,
        });
        assert.equal(rejected.json.status, 'error');
        assert.equal(rejected.json.reasonCode, 'local-development-origin-invalid');
      }
      assert.equal(approvalChangeEvents, 0);

      // True IPv6 loopback [::1] origin is admitted and triggers onPendingWebApprovalsChanged on enqueue & settle.
      const ipv6Origin = 'http://[::1]:4512';
      const startPromise = postBridge(presence, '/v1/web/start', {
        schemaVersion: 1,
        appId: 'nimi.shijing',
        projectRoot: fixture.projectRoot,
        origin: ipv6Origin,
      });

      let approvals: Array<{ requestId: string; origin: string }> = [];
      for (let attempt = 0; attempt < 40; attempt += 1) {
        approvals = await host.invoke('local_development_web_approvals_list', {}) as typeof approvals;
        if (approvals.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(approvals.length, 1);
      assert.equal(approvals[0]?.origin, ipv6Origin);
      assert.equal(approvalChangeEvents, 1);

      await host.invoke('local_development_web_approval_resolve', {
        payload: { requestId: approvals[0]!.requestId, approved: true },
      });
      assert.equal(approvalChangeEvents, 2);

      const started = await startPromise;
      assert.equal(started.json.status, 'ok');
      const runId = String(started.json.runId);

      // Healthy Web run uses 10_000ms health timer, not Electron's 2_000ms timer.
      const internal = host as unknown as {
        webHealthTimerIntervalMs?: number;
        refreshWebRunsHealth(): Promise<void>;
      };
      assert.equal(internal.webHealthTimerIntervalMs, 10_000);

      // /v1/web/connect accepts the matching [::1] origin.
      const connected = await postBridge(presence, '/v1/web/connect', {
        schemaVersion: 1,
        runId,
        origin: ipv6Origin,
        offerSdp: 'v=0\r\nipv6-offer\r\n',
        expectedAccountId: 'acct-1',
        expectedAccountGeneration: 'rev-account-1',
      });
      assert.equal(connected.json.status, 'ok');

      // Failed /v1/web/stop leaves run.stopping === true and switches health retry timer to 2_000ms.
      failStop = true;
      const failedStop = await postBridge(presence, '/v1/web/stop', { schemaVersion: 1, runId });
      assert.equal(failedStop.json.status, 'error');
      assert.equal(failedStop.json.reasonCode, 'runtime-service-unavailable');
      assert.equal(internal.webHealthTimerIntervalMs, 2_000);

      // Once stop retry succeeds and no web runs remain, health timer clears cleanly.
      failStop = false;
      await internal.refreshWebRunsHealth();
      assert.equal(host.hasActiveRuns(), false);
      assert.equal(internal.webHealthTimerIntervalMs, undefined);
    } finally {
      await host.shutdown();
      await fixture.cleanup();
    }
  });
});
