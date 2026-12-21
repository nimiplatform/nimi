import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile, link } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BACKGROUND_CONTEXT as context, withAbortSignal } from '@earendil-works/chord/context';
import { createNimiElectronHarnessSecurityHost } from '@nimiplatform/kit/shell/electron/main';
import { openDurableFullStorage } from '../dist-electron/durable-sqlite.js';
import {
  buildMinimalShellEnv,
  extractWorkspaceEnvCanarySecrets,
  isControlPlanePath,
  isDeniedShellEnvKey,
  isSensitivePath,
  redactCanarySecrets,
  resolveSafeWorkspacePath,
  safeGitArgs,
  sanitizeBidi,
  StreamingCanaryRedactor,
  truncateUtf8Bytes,
} from '../dist-electron/security-policy.js';
import {
  isAllowedNonDevExecCommand,
  SecureWorkspaceExecutionEnv,
  WorkspaceWriteCoordinator,
} from '../dist-electron/secure-workspace-env.js';
import {
  decodeBodyStepStreamEvent,
  HarnessBodySymbiosisClient,
  logicalAgentModelId,
} from '../dist-electron/body-symbiosis.js';
import { handleEngineWorkerRequest } from '../dist-electron/engine-worker.js';
import { createApprovalsExtension } from '../dist-electron/harness-extensions.js';

test('an app handoff ID cannot prompt for a workspace copy', async () => {
  const extension = createApprovalsExtension({ getPermissionMode: () => 'strict' });
  const { beforeTool } = extension.hooks.find(hook => hook.handlers.beforeTool).handlers;
  const result = await beforeTool({ name: 'open_attachment', arguments: { id: 'picked-' + crypto.randomUUID() } }, {}, context);
  assert.match(result.block, /attachmentIds/);
});

test('an expired durable approval blocks a workspace write before authorization', async () => {
  const grants = new Map();
  const extension = createApprovalsExtension({
    getWorkspace: tmpdir,
    getPermissionMode: () => 'strict',
    sessionAllowlist: new Set(),
    authorizedGrants: grants,
    getSymbiosis: () => assert.fail('expired approval reached side-effect authorization'),
  });
  const { beforeTool } = extension.hooks.find(hook => hook.handlers.beforeTool).handlers;
  const result = await beforeTool({ name: 'write', arguments: { path: 'note.txt' } }, {
    readSignal: async () => ({ kind: 'expired' }),
  }, context);
  assert.deepEqual(result, { block: 'The decision expired before approval.' });
  assert.equal(grants.size, 0);
});

test('FT-10: openDurableFullStorage verifies WAL + synchronous=FULL (2) via readback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nimi-harness-wal-'));
  try {
    const dbPath = join(dir, 'session.sqlite');
    const opened = await openDurableFullStorage(dbPath);
    try {
      assert.equal(opened.journalMode, 'wal');
      assert.equal(opened.synchronous, 2);
    } finally {
      await opened.db.close();
    }
    const workerRes = await handleEngineWorkerRequest({
      id: 'w-1',
      kind: 'verify-sqlite-durability',
      dbPath,
    });
    assert.equal(workerRes.ok, true);
    assert.deepEqual(workerRes.result, { journalMode: 'wal', synchronous: 2 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('FT-11 & FT-12: Gates 2 & 3 path guards, trailing-space/sub-.git/..notes.md, sensitive hard-deny, control-plane wall, streaming redactor & UTF-8 byte truncation', () => {
  const root = process.platform === 'win32' ? 'D:\\work\\demo' : '/tmp/work/demo';
  for (const bad of ['@secret.txt', 'file:///etc/passwd', '\\\\?\\C:\\Windows', 'note.txt:ads', 'foo./bar.ts', '../outside.txt', '.env ', 'package.json ', 'CON', 'dir/nul.txt']) {
    assert.throws(() => resolveSafeWorkspacePath(root, bad), `expected reject for ${bad}`);
  }
  assert.equal(resolveSafeWorkspacePath(root, 'src/app.ts').relativePosix, 'src/app.ts');
  // Legitimate filenames starting with ".." MUST NOT be false-blocked as parent traversal.
  assert.equal(resolveSafeWorkspacePath(root, '..notes.md').relativePosix, '..notes.md');

  // Gate 3 sensitive hard-deny
  for (const sens of ['.env', '.env ', '.env.local', 'sub/.env.production', 'keys/id_rsa', 'cert.pem', 'tls.key', '.ssh/config', '.npmrc']) {
    assert.equal(isSensitivePath(sens), true, `expected sensitive deny for ${sens}`);
  }
  assert.equal(isSensitivePath('.env.example'), false);
  assert.equal(isSensitivePath('src/index.ts'), false);

  // Gate 3 control-plane file wall (case-folded, normalized at ANY depth!)
  for (const cp of ['.git/config', './.git/config', 'sub/.git/hooks/pre-commit', '.GITHUB/workflows/ci.yml', 'PACKAGE.JSON', 'vitest.config.ts', 'tsconfig.json', 'Makefile', 'deploy.PS1', 'build.rs']) {
    assert.equal(isControlPlanePath(cp), true, `expected control-plane match for ${cp}`);
  }
  assert.equal(isControlPlanePath(join(root, '.git', 'config'), root), true);
  assert.equal(isControlPlanePath('src/components/Button.tsx'), false);

  // Bidi stripping
  assert.equal(sanitizeBidi('safe\u202eevil\u202c.ts'), 'safeevil.ts');

  // Cross-chunk streaming canary redaction
  const secret = 'sk_live_split_secret_987654321';
  const redactor = new StreamingCanaryRedactor([secret]);
  const out1 = redactor.push('prefix sk_live_split_');
  const out2 = redactor.push('secret_987654321 suffix');
  const out3 = redactor.flush();
  const joined = out1 + out2 + out3;
  assert.ok(!joined.includes(secret));
  assert.ok(joined.includes('[REDACTED_WORKSPACE_SECRET]'));

  // Exact UTF-8 byte truncation without corrupting multi-byte CJK scalars
  const cjk = '你好世界测试内容';
  const truncated = truncateUtf8Bytes(cjk, 7);
  assert.ok(Buffer.byteLength(truncated, 'utf8') <= 7);
  assert.equal(truncated, '你好');
});

// Expose synthetic dotenv entries to the scanner without putting credential files on disk.
function virtualCanaryFiles(t, files) {
  const { readdir, lstat, readFile } = fsPromises;
  const stubs = [
    t.mock.method(fsPromises, 'readdir', async (dir, options) => {
      const entries = await readdir(dir, options);
      if (!options?.withFileTypes) return entries;
      for (const file of files.keys()) {
        if (dirname(file) === dir) entries.push({ name: basename(file), isFile: () => true, isSymbolicLink: () => false });
      }
      return entries;
    }),
    t.mock.method(fsPromises, 'lstat', (file, ...args) => files.has(file)
      ? Promise.resolve({ size: Buffer.byteLength(files.get(file)), isFile: () => true, isSymbolicLink: () => false })
      : lstat(file, ...args)),
    t.mock.method(fsPromises, 'readFile', (file, ...args) => files.has(file)
      ? Promise.resolve(files.get(file)) : readFile(file, ...args)),
  ];
  syncBuiltinESMExports();
  t.after(() => { for (const stub of stubs) stub.mock.restore(); syncBuiltinESMExports(); });
}

test('FT-13 & FT-14: Gates 1, 2, 4, 6, 7 — Real write/snapshot persistence/delete-restore conflict, native fail-closed, hardlink read + break-on-write, spill redirect, shell secret denylist, bounded .env canary redaction & Windows Job Object grandchild 0-residue', async t => {
  const baseDir = await mkdtemp(join(tmpdir(), 'nimi-harness-gates-'));
  const workspace = join(baseDir, 'repo');
  const dataRoot = join(baseDir, 'data');
  const outsideDir = join(baseDir, 'outside');
  try {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(workspace, { recursive: true });
    await mkdir(dataRoot, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    // Fork 4: Missing native host MUST fail closed on Windows/macOS (NO silent fallback!).
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const failClosedEnv = new SecureWorkspaceExecutionEnv({
        sessionId: 'sess-fail-closed',
        workspaceRoot: workspace,
        explicitDevWorkspace: true,
        dataRoot,
        securityHost: null,
      });
      const readDenied = await failClosedEnv.readTextFile('hello.txt', context);
      assert.equal(readDenied.ok, false);
      const execDenied = await failClosedEnv.exec('echo hi', { timeout: 5 }, context);
      assert.equal(execDenied.ok, false);
    }

    // Seed .env (root + nested subdir) with secret canaries, short (<16) values, and normal benign vars.
    const canarySecret = 'sk_live_canary_998877665544332211';
    const nestedSecret = 'ghp_nested_subdir_secret_77665544';
    const unrelatedCanary = 'unrelated-directory-test-value';
    const shortSecretVal = 'short_15_chars!';
    const canaryB64 = Buffer.from(canarySecret, 'utf8').toString('base64');
    await mkdir(join(workspace, 'services', 'api'), { recursive: true });
    await mkdir(join(workspace, 'unrelated', 'deep'), { recursive: true });
    virtualCanaryFiles(t, new Map([
      [join(workspace, '.env'), `NODE_ENV=production\nAPP_URL=http://localhost:3000\nAPI_SECRET_KEY=${canarySecret}\nSHORT_API_KEY=${shortSecretVal}\nTOKEN_TTL=3600\n`],
      [join(workspace, 'services', 'api', '.env.local'), 'GITHUB_TOKEN=' + nestedSecret],
      [join(workspace, 'unrelated', 'deep', '.env'), `OTHER_SECRET_TOKEN=${unrelatedCanary}`],
    ]));
    await writeFile(join(workspace, 'hello.txt'), 'original-v1', 'utf8');

    // Bounded ancestry scan: workspace root alone reads root .env without crawling unrelated subdirs;
    // passing cwd=services/api scans root + services + services/api ancestry only, and ignores <16-char values & benign public URLs!
    const rootExtracted = await extractWorkspaceEnvCanarySecrets(workspace);
    assert.ok(rootExtracted.includes(canarySecret));
    assert.ok(!rootExtracted.includes(nestedSecret), 'root scan must not crawl arbitrary subdirs');
    assert.ok(!rootExtracted.includes(shortSecretVal), 'values shorter than 16 chars must not be redacted');
    assert.ok(!rootExtracted.includes('3600'), 'numeric/short values must not be redacted');
    assert.ok(!rootExtracted.includes('http://localhost:3000'), 'credential-free local URL must not be false-redacted');

    const nestedExtracted = await extractWorkspaceEnvCanarySecrets(workspace, join(workspace, 'services', 'api'));
    assert.ok(nestedExtracted.includes(canarySecret));
    assert.ok(nestedExtracted.includes(nestedSecret));
    assert.ok(!nestedExtracted.includes(unrelatedCanary));

    const env = new SecureWorkspaceExecutionEnv({
      sessionId: 'sess-sec-1',
      workspaceRoot: workspace,
      explicitDevWorkspace: true,
      dataRoot,
    });

    // Gate 3: Reading .env MUST fail closed.
    const readEnvRes = await env.readTextFile('.env', context);
    assert.equal(readEnvRes.ok, false);

    // Gate 6: Typed write persists snapshot index across restart -> restorePreWriteSnapshot recovers original-v1!
    const writeRes = await env.writeFile('hello.txt', 'modified-v2', context);
    assert.equal(writeRes.ok, true);
    assert.equal(await readFile(join(workspace, 'hello.txt'), 'utf8'), 'modified-v2');

    // Simulate Harness process restart: reload persisted snapshots & recentAiEdits from disk!
    const restartedEnv = new SecureWorkspaceExecutionEnv({
      sessionId: 'sess-sec-1',
      workspaceRoot: workspace,
      explicitDevWorkspace: true,
      dataRoot,
    });
    const snaps = restartedEnv.getSnapshots();
    assert.equal(snaps.length, 1);
    assert.equal(snaps[0].relativePath, 'hello.txt');
    assert.equal(restartedEnv.getRecentAiEditedFiles().length, 1);

    // External modification causes restore conflict (fail closed)!
    await writeFile(join(workspace, 'hello.txt'), 'external-edit-v3', 'utf8');
    await assert.rejects(() => restartedEnv.restorePreWriteSnapshot(snaps[0].snapshotId));

    // When disk matches afterSha256, restore succeeds atomically!
    await writeFile(join(workspace, 'hello.txt'), 'modified-v2', 'utf8');
    const restored = await restartedEnv.restorePreWriteSnapshot(snaps[0].snapshotId);
    assert.equal(restored.restored, true);
    assert.equal(await readFile(join(workspace, 'hello.txt'), 'utf8'), 'original-v1');

    // Delete snapshot restore MUST fail closed if user created a new file at the deleted path!
    const delRes = await restartedEnv.remove('hello.txt', undefined, context);
    assert.equal(delRes.ok, true);
    const delSnap = restartedEnv.getSnapshots().at(-1);
    assert.equal(delSnap?.afterSha256, null);
    await writeFile(join(workspace, 'hello.txt'), 'user-created-new-file', 'utf8');
    await assert.rejects(() => restartedEnv.restorePreWriteSnapshot(delSnap.snapshotId));

    // Gate 2 (D10=B): Hardlinks inside workspace read freely and perform break-on-write via
    // sibling temp + atomic replace so external hardlink targets (e.g. pnpm store) are NEVER mutated!
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const outsideTarget = join(outsideDir, 'pnpm-store-file.txt');
      await writeFile(outsideTarget, 'outside-store-original', 'utf8');
      await link(outsideTarget, join(workspace, 'hardlinked-pkg.txt'));
      const hlRead = await env.readTextFile('hardlinked-pkg.txt', context);
      assert.equal(hlRead.ok, true, 'Hardlinked workspace file must read cleanly');
      assert.equal(hlRead.value, 'outside-store-original');

      const hlWrite = await env.writeFile('hardlinked-pkg.txt', 'workspace-modified-copy', context);
      assert.equal(hlWrite.ok, true, 'Writing hardlinked workspace file must succeed via break-on-write');
      assert.equal(await readFile(join(workspace, 'hardlinked-pkg.txt'), 'utf8'), 'workspace-modified-copy');
      assert.equal(
        await readFile(outsideTarget, 'utf8'),
        'outside-store-original',
        'External hardlink target MUST NEVER be mutated by break-on-write',
      );
    }

    // Gate 7: createTempFile redirects strictly inside <dataRoot>/spill/ (NEVER os.tmpdir()).
    const spillFile = await env.createTempFile({ prefix: 'out-', suffix: '.log' }, context);
    assert.equal(spillFile.ok, true);
    assert.ok(resolve(spillFile.value).startsWith(resolve(join(dataRoot, 'spill'))));

    // Gate 4 Layer 1: Non-dev workspace refuses string shell AND interpreter array exec!
    const nonDevEnv = new SecureWorkspaceExecutionEnv({
      sessionId: 'sess-nondev',
      workspaceRoot: workspace,
      explicitDevWorkspace: false,
      dataRoot,
    });
    assert.equal((await nonDevEnv.exec('echo blocked', undefined, context)).ok, false);
    assert.equal((await nonDevEnv.exec(['node', '-e', 'console.log(1)'], undefined, context)).ok, false);

    // Gate 4 Layers 1 & 3: inheritEnv: false (parent env not leaked) + .env canary redaction (raw + base64)!
    // NOTE: options.timeout is in SECONDS matching pi-durable ShellExecOptions!
    process.env.NIMI_SUPER_SECRET_PARENT_LEAK = 'LEAKED_PARENT_VALUE_999';
    let capturedOut = '';
    try {
      const cmd = process.platform === 'win32'
        ? `Write-Output "PARENT=$env:NIMI_SUPER_SECRET_PARENT_LEAK RAW=${canarySecret} B64=${canaryB64} ENV=production"`
        : `echo "PARENT=$NIMI_SUPER_SECRET_PARENT_LEAK RAW=${canarySecret} B64=${canaryB64} ENV=production"`;
      const execRes = await env.exec(cmd, {
        timeout: 15,
        onOutput: text => { capturedOut += text; },
      }, context);
      assert.equal(execRes.ok, true);
    } finally {
      delete process.env.NIMI_SUPER_SECRET_PARENT_LEAK;
    }
    assert.ok(!capturedOut.includes('LEAKED_PARENT_VALUE_999'), `Parent env leaked into child: ${capturedOut}`);
    assert.ok(!capturedOut.includes(canarySecret), `Raw .env secret leaked in stdout: ${capturedOut}`);
    assert.ok(!capturedOut.includes(canaryB64), `Base64 .env secret leaked in stdout: ${capturedOut}`);
    assert.ok(capturedOut.includes('[REDACTED_WORKSPACE_SECRET]'), `Expected redaction marker in stdout: ${capturedOut}`);
    assert.ok(capturedOut.includes('ENV=production'), `Benign literal should NOT be false-positive redacted: ${capturedOut}`);

    // Gate 1 (Windows Live Win32 Job Object): Grandchild process MUST have 0 residue after timeout (seconds)!
    if (process.platform === 'win32') {
      const pidFile = join(workspace, 'grandchild.pid');
      const spawnGrandchildCmd = `$p = Start-Process powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 30' -PassThru -WindowStyle Hidden; Set-Content -Path '${pidFile}' -Value $p.Id; Start-Sleep -Seconds 30`;
      const timeoutRes = await env.exec(spawnGrandchildCmd, { timeout: 1.5 }, context);
      assert.equal(timeoutRes.ok, false);
      assert.equal(timeoutRes.error.code, 'timeout');
      const rawPid = await readFile(pidFile, 'utf8').catch(() => '');
      const gcPid = Number.parseInt(rawPid.trim(), 10);
      if (Number.isFinite(gcPid) && gcPid > 0) {
        let alive = true;
        try {
          process.kill(gcPid, 0);
        } catch {
          alive = false;
        }
        assert.equal(alive, false, `Grandchild PID ${gcPid} survived Win32 Job Object termination!`);
      }
    }

    // Gate 6: Overlapping workspace write coordinator freezes & serializes ancestor/descendant writes.
    const coord = new WorkspaceWriteCoordinator();
    coord.freezeWorkspace(workspace);
    assert.equal(coord.isFrozen(join(workspace, 'sub', 'dir')), true);
    coord.unfreezeWorkspace(workspace);
    assert.equal(coord.isFrozen(join(workspace, 'sub', 'dir')), false);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('FT-19..22: HarnessBodySymbiosisClient decodes protobuf-ts payload oneof, enforces acked===true, drains tombstones BEFORE projections, enforces AuthorizeBodySideEffect fail-closed, retries beforeCompact, and streams inference', async () => {
  assert.equal(logicalAgentModelId('agent-alpha'), 'local-agent:agent-alpha');

  // Verify canonical protobuf-ts oneof decoding!
  const decodedDone = decodeBodyStepStreamEvent({
    eventIndex: 2,
    effectiveContextBudgetTokens: 96_000,
    payload: {
      oneofKind: 'done',
      done: {
        finishReason: 'stop',
        usageInputTokens: '420',
        usageOutputTokens: '80',
        stepMac: 'mac-step-1',
        compactionSummary: 'Summary via protobuf-ts oneof',
        postCompactionMac: 'mac-post-1',
        effectiveContextBudgetTokens: 96_000,
      },
    },
  });
  assert.equal(decodedDone?.kind, 'done');
  assert.equal(decodedDone?.compactionSummary, 'Summary via protobuf-ts oneof');
  assert.equal(decodedDone?.usageInputTokens, 420);

  const events = [];
  let compactionAttempts = 0;
  let allowSideEffect = true;

  const fakeClient = {
    async registerBodyCarrier() {
      events.push('register');
      return {
        leaseEpoch: '7',
        heartbeatIntervalMs: 60_000,
        pendingTombstones: [
          { outboxId: 'ob-purge-1', commandKind: 3, workSessionRef: 'ws-old', agentBinding: 'agent-alpha' },
          { outboxId: 'ob-inv-1', commandKind: 2, workSessionRef: 'ws-live', agentBinding: 'agent-alpha' },
        ],
        pendingIntents: [
          { outboxId: 'ob-intent-1', commandKind: 1, workSessionRef: 'ws-live', agentBinding: 'agent-alpha', payloadJson: '{"text":"hello"}' },
        ],
      };
    },
    async heartbeatBodyCarrier() { return { renewed: true, leaseEpoch: '7' }; },
    async unregisterBodyCarrier() { events.push('unregister'); return { unregistered: true }; },
    async subscribeBodyOutbox() {
      return (async function* () { /* idle live stream */ })();
    },
    async ackBodyOutbox(req) {
      events.push(`ack:${req.outboxId}`);
      return { acked: true, outboxId: req.outboxId };
    },
    async authorizeBodySideEffect() {
      return allowSideEffect
        ? { authorized: true }
        : { authorized: false, denyReason: 'memory_read_set_invalidated', memoryInvalidated: true };
    },
    async reportBodySessionProjection(req) {
      events.push(`proj:${req.workSessionRef}:seq=${req.projectionSeq}`);
      return { applied: true, acceptedProjectionSeq: req.projectionSeq };
    },
    async streamLocalAgentBodyStep(req) {
      if (req.purpose === 1) {
        assert.equal(req.bodyAdvisoryContext.workspaceInstructions, 'Use the project glossary.');
        return (async function* () {
          yield { eventIndex: 0, effectiveContextBudgetTokens: 128_000, payload: { oneofKind: 'textDelta', textDelta: 'Hello ' } };
          yield { eventIndex: 1, effectiveContextBudgetTokens: 128_000, payload: { oneofKind: 'toolCallActivity', toolCallActivity: { callId: 'c1', toolName: 'read', argumentsDeltaBytes: 12, accumulatedBytes: 12 } } };
          yield { eventIndex: 2, effectiveContextBudgetTokens: 128_000, payload: { oneofKind: 'done', done: { finishReason: 'stop', usageInputTokens: '10', usageOutputTokens: '5', stepMac: 'm1', compactionSummary: '', postCompactionMac: '', effectiveContextBudgetTokens: 128_000 } } };
        })();
      }
      compactionAttempts += 1;
      if (compactionAttempts === 1) {
        throw new Error('transient network hiccup');
      }
      return (async function* () {
        yield {
          eventIndex: 0,
          effectiveContextBudgetTokens: 128_000,
          payload: {
            oneofKind: 'done',
            done: {
              finishReason: 'stop',
              compactionSummary: 'Verified compacted summary',
              postCompactionMac: 'mac-abc-123',
              usageInputTokens: '500',
              usageOutputTokens: '100',
              effectiveContextBudgetTokens: 128_000,
            },
          },
        };
      })();
    },
  };

  const controller = new AbortController();
  const symbiosis = new HarnessBodySymbiosisClient({
    deviceId: 'dev-win-1',
    client: fakeClient,
    handlers: {
      async onPurgeSession(ref) { events.push(`purge:${ref}`); },
      async onPurgeAgent(agent) { events.push(`purge-agent:${agent}`); },
      async onInvalidateMemory(ref) { events.push(`invalidate:${ref}`); },
      async onNewIntent(env) { events.push(`intent:${env.outboxId}`); },
      async onReconcileAfterTombstones() {
        return [{ workSessionRef: 'ws-live', status: 'interrupted', title: 'Live Session' }];
      },
    },
  });

  await symbiosis.start(controller.signal);

  assert.deepEqual(events, [
    'register',
    'purge:ws-old',
    'ack:ob-purge-1',
    'invalidate:ws-live',
    'ack:ob-inv-1',
    'proj:ws-live:seq=1',
    'intent:ob-intent-1',
    'ack:ob-intent-1',
  ]);

  // Stream inference via StreamLocalAgentBodyStep (purpose=1)
  const stepKinds = [];
  for await (const ev of symbiosis.streamInferenceStep({
    agentHandle: 'handle-alpha',
    agentBinding: 'agent-alpha',
    workSessionRef: 'ws-live',
    workspaceInstructions: 'Use the project glossary.',
    workingMessages: [{ role: 'user', contentJson: '"hi"' }],
    tools: [],
  })) {
    stepKinds.push(ev.kind);
  }
  assert.deepEqual(stepKinds, ['textDelta', 'toolCallActivity', 'done']);

  // AuthorizeBodySideEffect allows when valid and throws fail-closed when invalidated!
  await symbiosis.authorizeSideEffect({
    workSessionRef: 'ws-live',
    callId: 'call_1',
    toolName: 'edit_file',
    actionKind: 'file_write',
    payloadHash: 'hash1',
  });
  allowSideEffect = false;
  await assert.rejects(
    () => symbiosis.authorizeSideEffect({
      workSessionRef: 'ws-live',
      callId: 'call_1',
      toolName: 'edit_file',
      actionKind: 'file_write',
      payloadHash: 'hash1',
    }),
    /memory_read_set_invalidated/,
  );

  // Compaction executes 2 bounded retries and decodes protobuf-ts payload.oneofKind === 'done'!
  const compacted = await symbiosis.executeCompactionWithRetries({
    workSessionRef: 'ws-live',
    agentBinding: 'agent-alpha',
    workingMessages: [{ role: 'user', contentJson: '"turn 1"' }],
    keptTailMessages: [{ role: 'user', contentJson: '"turn 9"' }],
  }, 2);
  assert.equal(compactionAttempts, 2);
  assert.equal(compacted.summary, 'Verified compacted summary');
  assert.equal(compacted.postCompactionMac, 'mac-abc-123');
  assert.equal(symbiosis.getEffectiveContextBudgetTokens(), 128_000);

  const { ReasonCode } = await import('@nimiplatform/sdk/runtime/generated');
  fakeClient.streamLocalAgentBodyStep = async function* () {
    yield { payload: { oneofKind: 'failed', failed: { reasonCode: ReasonCode.AI_CONFIG_INVALID, message: 'Missing model.' } } };
  };
  await assert.rejects(symbiosis.executeCompactionWithRetries({
    workSessionRef: 'ws-live', agentBinding: 'agent-alpha', workingMessages: [], keptTailMessages: [],
  }), { reasonCode: 'AI_CONFIG_INVALID', message: 'Missing model.' });

  controller.abort();
  await symbiosis.stop();
});

test('Sanity: buildMinimalShellEnv inherits toolchain env with explicit secret denylist & non-dev git uses dangerous-flag/mutating-subcommand denylist', async () => {
  const minimal = buildMinimalShellEnv({
    PATH: '/usr/local/bin:/bin',
    HOME: '/Users/dev',
    USERPROFILE: 'C:\\Users\\dev',
    APPDATA: 'C:\\Users\\dev\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    HOMEDRIVE: 'C:',
    HOMEPATH: '\\Users\\dev',
    ProgramFiles: 'C:\\Program Files',
    HTTP_PROXY: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    ALL_PROXY: 'socks5://127.0.0.1:7891',
    NO_PROXY: 'localhost,127.0.0.1',
    GOPATH: '/Users/dev/go',
    CARGO_HOME: '/Users/dev/.cargo',
    NVM_DIR: '/Users/dev/.nvm',
    VIRTUAL_ENV: '/Users/dev/.venv',
    SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
    LANG: 'en',
    '=C:': 'C:\\work',
    AWS_SECRET_ACCESS_KEY: 'super-secret',
    GITHUB_TOKEN: 'ghp_12345678901234567890',
    OPENAI_API_KEY: 'sk-12345678901234567890',
    DB_PASSWORD: 'very-secret-password',
    PGPASSWORD: 'pg-secret-password',
    MYSQL_PWD: 'mysql-secret-password',
    NIMI_RUNTIME_TOKEN: 'nimi-internal-secret',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    ELECTRON_ENABLE_STACK_DUMPING: '1',
    ELECTRON_FORCE_IS_PACKAGED: '1',
    ELECTRON_CRASHPAD_PIPE_NAME: 'pipe-name',
  });
  assert.equal(minimal.LANG, 'C.UTF-8');
  assert.equal(minimal.LC_ALL, 'C.UTF-8');
  assert.equal(minimal.NO_COLOR, '1');
  // User toolchain vars preserved
  assert.equal(minimal.USERPROFILE, 'C:\\Users\\dev');
  assert.equal(minimal.APPDATA, 'C:\\Users\\dev\\AppData\\Roaming');
  assert.equal(minimal.LOCALAPPDATA, 'C:\\Users\\dev\\AppData\\Local');
  assert.equal(minimal.HOMEDRIVE, 'C:');
  assert.equal(minimal.HOMEPATH, '\\Users\\dev');
  assert.equal(minimal.ProgramFiles, 'C:\\Program Files');
  assert.equal(minimal.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.equal(minimal.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.equal(minimal.ALL_PROXY, 'socks5://127.0.0.1:7891');
  assert.equal(minimal.NO_PROXY, 'localhost,127.0.0.1');
  assert.equal(minimal.GOPATH, '/Users/dev/go');
  assert.equal(minimal.CARGO_HOME, '/Users/dev/.cargo');
  assert.equal(minimal.NVM_DIR, '/Users/dev/.nvm');
  assert.equal(minimal.VIRTUAL_ENV, '/Users/dev/.venv');
  assert.equal(minimal.SSH_AUTH_SOCK, '/tmp/ssh-agent.sock');
  // Internal & secret vars stripped
  assert.equal(minimal.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(minimal.GITHUB_TOKEN, undefined);
  assert.equal(minimal.OPENAI_API_KEY, undefined);
  assert.equal(minimal.DB_PASSWORD, undefined);
  assert.equal(minimal.PGPASSWORD, undefined);
  assert.equal(minimal.MYSQL_PWD, undefined);
  assert.equal(minimal.NIMI_RUNTIME_TOKEN, undefined);
  assert.equal(minimal.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(minimal.ELECTRON_NO_ATTACH_CONSOLE, undefined);
  assert.equal(minimal.ELECTRON_ENABLE_STACK_DUMPING, undefined);
  assert.equal(minimal.ELECTRON_FORCE_IS_PACKAGED, undefined);
  assert.equal(minimal.ELECTRON_CRASHPAD_PIPE_NAME, undefined);
  assert.equal(minimal['=C:'], undefined);
  assert.equal(isDeniedShellEnvKey('SSH_AUTH_SOCK'), false);
  assert.equal(isDeniedShellEnvKey('NIMI_SESSION_ID'), true);

  // safeGitArgs hardens editor, ext protocol, and credential helpers in addition to hooks/pager/fsmonitor.
  const hardenedGit = safeGitArgs(['status']);
  assert.ok(hardenedGit.includes('core.editor=false'));
  assert.ok(hardenedGit.includes('protocol.ext.allow=never'));
  assert.ok(hardenedGit.includes('credential.helper='));

  // Non-dev read-only Git denylist: benign inspections work, dangerous/mutating flags & parser bypasses blocked.
  for (const allowed of [
    ['git', 'log', '-n', '5'],
    ['git', 'log', '--oneline', '-10'],
    ['git', 'show', 'HEAD'],
    ['git', 'show', 'HEAD:package.json'],
    ['git', 'diff', '--stat'],
    ['git', 'diff', 'HEAD~1..HEAD', '--', 'src/app.ts'],
    ['git', 'status'],
    ['git', 'status', '-sb'],
    ['git', 'status', '--untracked-files=all'],
    ['git', 'branch'],
    ['git', 'branch', '-a'],
    ['git', 'branch', '--show-current'],
    ['git', 'branch', '-vv'],
    ['git', 'branch', '--list', 'feat/*'],
    ['git', 'branch', '--list', '--', 'feat/*'],
    ['git', 'branch', '--no-merged', 'main'],
    ['git', 'branch', '--format=%(refname:short)', '--list'],
    ['git', 'tag', '--list', 'v*'],
    ['git', 'tag', '-l', 'v*'],
    ['git', 'tag', '-n', '5', '-l', 'v*'],
    ['git', 'tag', '-n5', '-l', 'v*'],
    ['git', 'tag', '--sort=-creatordate', '--list'],
    ['git', 'ls-files', '--deleted'],
    ['git', 'ls-files', '--exclude=*.tmp'],
    ['git', 'rev-parse', '--short', 'HEAD'],
    ['git', 'blame', '-L', '1,10', 'src/app.ts'],
    ['git', 'reflog'],
    ['git', 'reflog', '-n', '5'],
    ['git', 'reflog', 'HEAD'],
    ['git', 'reflog', 'show', 'HEAD'],
    ['git', 'reflog', 'list'],
    ['git', 'reflog', 'exists', 'HEAD'],
  ]) {
    assert.equal(isAllowedNonDevExecCommand(allowed), true, `expected non-dev git allowed: ${allowed.join(' ')}`);
  }
  for (const blocked of [
    'git status',
    ['node', '-e', 'console.log(1)'],
    ['git', '-c', 'core.fsmonitor=evil', 'status'],
    ['git', '-C', '/tmp', 'status'],
    ['git', 'status', '-c', 'core.fsmonitor=evil'],
    ['git', 'log', '--exec=evil'],
    ['git', 'log', '--upload-pack=evil'],
    ['git', 'diff', '--ext-diff'],
    ['git', 'diff', '--ext-d'],
    ['git', 'diff', '--textconv'],
    ['git', 'cat-file', '--textc', 'HEAD:a.txt'],
    ['git', 'cat-file', '--filt', 'HEAD:a.txt'],
    ['git', 'diff', '--no-index', '/etc/passwd', '/dev/null'],
    ['git', 'diff', '--no-ind', '/etc/passwd', '/dev/null'],
    ['git', 'diff', '--output=leak.txt'],
    ['git', 'diff', '--out=leak.txt'],
    ['git', 'show', 'HEAD:.env'],
    ['git', 'show', ':0:.env'],
    ['git', 'log', '-p', '--', ':(top).env'],
    ['git', 'log', '-p', '--', ':(icase).ENV'],
    ['git', 'log', '-p', '--', ':/.env'],
    ['git', 'diff', '--', '../outside.txt'],
    ['git', 'commit', '-m', 'nope'],
    ['git', 'push'],
    ['git', 'reset', '--hard'],
    ['git', 'checkout', '.'],
    ['git', 'config', 'user.name', 'x'],
    ['git', 'branch', '-D', 'main'],
    ['git', 'branch', '--del', 'main'],
    ['git', 'branch', '--edit-desc'],
    ['git', 'branch', '--color', '--edit-description'],
    ['git', 'branch', '--color', 'evil-branch'],
    ['git', 'branch', '--column', 'evil-branch'],
    ['git', 'branch', '-l', 'evil-branch'],
    ['git', 'branch', 'new-branch'],
    ['git', 'branch', '--list', '--no-list', 'new-branch'],
    ['git', 'branch', '--list', '--no-l', 'new-branch'],
    ['git', 'branch', '--no-show-current', 'new-branch'],
    ['git', 'branch', '--', 'new-branch', '--list'],
    ['git', 'branch', '--format', '--list', 'evil'],
    ['git', 'branch', '--form', '--list', 'evil'],
    ['git', 'branch', '--sort', '--list', 'evil'],
    ['git', 'branch', '--contains', '--list', 'evil'],
    ['git', 'branch', '--merged', '--list', 'evil'],
    ['git', 'branch', '--points-at', '--list', 'evil'],
    ['git', 'branch', '--format', '--', '--list', 'evil'],
    ['git', 'tag', 'v9.9.9'],
    ['git', 'tag', '-d', 'v1.0'],
    ['git', 'tag', '--color', 'evil-tag'],
    ['git', 'tag', '--list', '--no-list', 'v9.9.9'],
    ['git', 'tag', '--', 'v9.9.9', '--list'],
    ['git', 'tag', '--', 'v9.9.9', '-l'],
    ['git', 'tag', '--format', '-l', 'evil'],
    ['git', 'tag', '--format', '--list', 'evil'],
    ['git', 'tag', '--form', '-l', 'evil'],
    ['git', 'tag', '--trailer', '-l', 'evil'],
    ['git', 'tag', '--trailer', '--list', 'evil'],
    ['git', 'tag', '-n', '-l', 'evil'],
    ['git', 'tag', '-nl', 'evil'],
    ['git', 'tag', '--unknown-flag', '-l', 'evil'],
    ['git', 'whatchanged', '-O.env'],
    ['git', 'whatchanged', '-O', '/etc/passwd'],
    ['git', 'whatchanged', '--output=leak.txt'],
    ['git', 'whatchanged', '-L1,10:.env'],
    ['git', 'log', '-L1,10:.env'],
    ['git', 'log', '-L', '1,10:.env'],
    ['git', 'log', '-L1,10:../outside.txt'],
    ['git', 'diff', '-O.env'],
    ['git', 'diff', '-L1,10:.env'],
    ['git', 'reflog', 'expire', '--all'],
    ['git', 'reflog', '-n', '5', 'delete', 'HEAD@{0}'],
    ['git', 'reflog', 'drop', '--all'],
    ['git', 'reflog', 'write', 'HEAD', '0000000', '1111111', 'injected'],
    ['git', 'reflog', '-n', '5', 'write', 'HEAD', '0000000', '1111111', 'injected'],
    ['git', 'reflog', '--rewrite', 'HEAD'],
    ['git', 'reflog', '--updateref', 'HEAD'],
    ['git', 'reflog', '--stale-fix'],
    ['git', 'reflog', '--expire=now', '--all'],
    ['git', 'reflog', '--expire-unreachable=now', '--all'],
    ['git', 'reflog', '--exp=now', '--all'],
    ['git', 'grep', '--open-files-in-pager=sh', 'secret'],
    ['git', 'grep', '--open-files=sh -c id', 'pattern'],
    ['git', 'grep', '-iOsh -c id', 'pattern'],
    ['git', 'grep', '-f.env', 'secret'],
    ['git', 'grep', '--untr', 'secret'],
    ['git', 'ls-files', '-X/etc/passwd'],
    ['git', 'blame', '-S.env', 'a.txt'],
    ['git', 'custom-alias'],
  ]) {
    assert.equal(
      isAllowedNonDevExecCommand(blocked),
      false,
      `expected non-dev exec blocked: ${Array.isArray(blocked) ? blocked.join(' ') : blocked}`,
    );
  }

  const redacted = redactCanarySecrets('token=abc1234567890 ok=production', ['abc1234567890']);
  assert.equal(redacted, 'token=[REDACTED_WORKSPACE_SECRET] ok=production');

  // StreamingCanaryRedactor flushes complete lines immediately when no secret contains '\n',
  // while still holding incomplete line tails for cross-chunk redaction and preserving multiline secrets.
  const lineRedactor = new StreamingCanaryRedactor(['sk_live_very_long_single_line_secret_1234567890']);
  assert.equal(lineRedactor.push('STEP_1_SHORT\n'), 'STEP_1_SHORT\n');
  assert.equal(lineRedactor.push('split sk_live_very_long_'), '');
  const redactedLine = lineRedactor.push('single_line_secret_1234567890\n');
  assert.equal(redactedLine, 'split [REDACTED_WORKSPACE_SECRET]\n');
  assert.equal(lineRedactor.flush(), '');

  const multilineSecret = 'lineA_secret\nlineB_secret';
  const multiRedactor = new StreamingCanaryRedactor([multilineSecret]);
  assert.equal(multiRedactor.push('prefix lineA_secret\n'), '');
  const multiTail = multiRedactor.push('lineB_secret suffix') + multiRedactor.flush();
  assert.ok(!multiTail.includes('lineA_secret'));
  assert.ok(!multiTail.includes('lineB_secret'));
  assert.ok(multiTail.includes('[REDACTED_WORKSPACE_SECRET]'));
});

function loadCompiledNativeHarnessHost() {
  const packageName = process.platform === 'win32'
    ? '@nimiplatform/kit-protected-local-win32-x64'
    : '@nimiplatform/kit-protected-local-darwin-arm64';
  try {
    const req = createRequire(import.meta.url);
    const packaged = req(packageName);
    if (
      packaged
      && typeof packaged === 'object'
      && typeof packaged.harnessReadJobOutput === 'function'
      && typeof packaged.harnessPollJobProcess === 'function'
    ) {
      return createNimiElectronHarnessSecurityHost({ injectedBinding: packaged });
    }
  } catch {
    // Fall back to workspace cargo outputs when the packaged .node binary is not staged.
  }
  const library = process.platform === 'darwin'
    ? 'libnimi_shell_protected_local_node.dylib'
    : 'nimi_shell_protected_local_node.dll';
  for (const rel of [
    `../../../kit/shell/protected-local-node/target/windows-production/release/${library}`,
    `../../../kit/shell/protected-local-node/target/release/${library}`,
    `../../../kit/shell/protected-local-node/target/debug/${library}`,
  ]) {
    const candidate = fileURLToPath(new URL(rel, import.meta.url));
    if (!existsSync(candidate)) continue;
    const addon = { exports: {} };
    process.dlopen(addon, candidate);
    return createNimiElectronHarnessSecurityHost({ injectedBinding: addon.exports });
  }
  throw new Error(`Unable to load native Harness security addon (${packageName} or workspace build).`);
}

test(
  'Native terminal exec streams sanitized stdout/stderr BEFORE long-running command finishes and preserves spill behavior',
  { skip: !['win32', 'darwin'].includes(process.platform) },
  async t => {
    const baseDir = await mkdtemp(join(tmpdir(), 'nimi-harness-native-stream-'));
    const workspace = join(baseDir, 'repo');
    const dataRoot = join(baseDir, 'data');
    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(dataRoot, { recursive: true });

      const secret = 'sk_live_streaming_canary_9876543210abcdef'; // pragma: allowlist secret
      virtualCanaryFiles(t, new Map([[join(workspace, '.env'), 'STREAM_API_SECRET=' + secret]]));

      const env = new SecureWorkspaceExecutionEnv({
        sessionId: 'sess-native-stream',
        workspaceRoot: workspace,
        explicitDevWorkspace: true,
        dataRoot,
      });

      const events = [];
      const cmd = process.platform === 'win32'
        ? `Write-Output "LIVE_OUT_1 secret=${secret}"; [Console]::Error.WriteLine("LIVE_ERR_1 secret=${secret}"); Start-Sleep -Milliseconds 1200; Write-Output "LIVE_OUT_2_DONE"`
        : `echo "LIVE_OUT_1 secret=${secret}"; echo "LIVE_ERR_1 secret=${secret}" >&2; /bin/sleep 1.2; echo "LIVE_OUT_2_DONE"`;

      const execRes = await env.exec(cmd, {
        timeout: 15,
        spill: { afterBytes: 24, afterLines: 100 },
        onOutput: (text, _ctx, info) => {
          events.push({ at: Date.now(), stream: info.stream, text });
        },
      }, context);
      const finishedAt = Date.now();

      assert.equal(execRes.ok, true);
      assert.equal(execRes.value.exitCode, 0);

      const firstOutEvent = events.find(e => e.stream === 'stdout' && e.text.includes('LIVE_OUT_1'));
      const firstErrEvent = events.find(e => e.stream === 'stderr' && e.text.includes('LIVE_ERR_1'));
      assert.ok(firstOutEvent, `expected LIVE_OUT_1 in streamed stdout events: ${JSON.stringify(events)}`);
      assert.ok(firstErrEvent, `expected LIVE_ERR_1 in streamed stderr events: ${JSON.stringify(events)}`);

      // Both stdout and stderr chunks MUST arrive BEFORE the 1.2s sleep finishes!
      assert.ok(
        finishedAt - firstOutEvent.at >= 400,
        `stdout chunk did not stream before command exit (delta=${finishedAt - firstOutEvent.at}ms)`,
      );
      assert.ok(
        finishedAt - firstErrEvent.at >= 400,
        `stderr chunk did not stream before command exit (delta=${finishedAt - firstErrEvent.at}ms)`,
      );

      // Every live chunk must already be sanitized (no raw canary secret leaked at any point).
      const allOut = events.filter(e => e.stream === 'stdout').map(e => e.text).join('');
      const allErr = events.filter(e => e.stream === 'stderr').map(e => e.text).join('');
      assert.ok(!allOut.includes(secret), `raw secret leaked in live stdout: ${allOut}`);
      assert.ok(!allErr.includes(secret), `raw secret leaked in live stderr: ${allErr}`);
      assert.ok(allOut.includes('[REDACTED_WORKSPACE_SECRET]'));
      assert.ok(allErr.includes('[REDACTED_WORKSPACE_SECRET]'));
      assert.ok(allOut.includes('LIVE_OUT_2_DONE'));

      // Spill file must be written inside <dataRoot>/spill/ with sanitized output.
      assert.ok(execRes.value.spillPath, 'expected spillPath when output exceeds afterBytes');
      assert.ok(resolve(execRes.value.spillPath).startsWith(resolve(join(dataRoot, 'spill'))));
      const spilled = await readFile(execRes.value.spillPath, 'utf8');
      assert.ok(!spilled.includes(secret), 'raw secret must never appear in spill file');
      assert.ok(spilled.includes('LIVE_OUT_1'));
      assert.ok(spilled.includes('LIVE_OUT_2_DONE'));
      assert.ok(spilled.includes('LIVE_ERR_1'));
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  },
);

test(
  'Native lingering child process keeps workspace writes frozen while alive and automatically unfreezes after real OS exit (and never unfreezes on not-found)',
  { skip: process.platform !== 'darwin' },
  async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'nimi-harness-lingering-freeze-'));
    const workspace = join(baseDir, 'repo');
    const dataRoot = join(baseDir, 'data');
    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(dataRoot, { recursive: true });
      const realHost = loadCompiledNativeHarnessHost();

      for (const mode of ['timeout', 'abort']) {
        const coordinator = new WorkspaceWriteCoordinator();
        let trackedJobId = '';
        let trackedPid = 0;

        // Use the REAL compiled native addon for spawnJobProcess, readJobOutput, and
        // pollJobProcess (real OS kill(-pgid, 0) probe + real Rust HARNESS_JOBS retention),
        // simulating waitJobProcess returning activeProcessesRemaining=1 while the real
        // OS child process tree is still alive.
        const lingeringHost = {
          ...realHost,
          async spawnJobProcess(input) {
            const spawned = await realHost.spawnJobProcess(input);
            trackedJobId = spawned.jobId;
            trackedPid = spawned.pid;
            return spawned;
          },
          async killJobProcess(input) {
            // Simulate a stubborn child surviving initial abort kill (real OS status still >= 1).
            const status = await realHost.pollJobProcess({ jobId: input.jobId, releaseIfExited: false });
            return { killed: true, activeProcessesRemaining: Math.max(1, status.activeProcessesRemaining) };
          },
          async waitJobProcess(input) {
            // Wait briefly so the real grandchild (/bin/sleep 0.7) is spawned, then return
            // with activeProcessesRemaining from real OS poll (without killing the real child).
            await new Promise(r => setTimeout(r, 120));
            const status = await realHost.pollJobProcess({ jobId: input.jobId, releaseIfExited: false });
            return {
              pid: trackedPid,
              exitCode: null,
              timedOut: mode === 'timeout',
              killed: mode === 'abort',
              stdoutBase64: '',
              stderrBase64: '',
              stdoutUtf8: '',
              stderrUtf8: '',
              stdoutTruncated: false,
              stderrTruncated: false,
              activeProcessesRemaining: Math.max(1, status.activeProcessesRemaining),
            };
          },
        };

        const env = new SecureWorkspaceExecutionEnv({
          sessionId: `sess-lingering-${mode}`,
          workspaceRoot: workspace,
          explicitDevWorkspace: true,
          dataRoot,
          securityHost: lingeringHost,
          writeCoordinator: coordinator,
        });

        const abortController = new AbortController();
        const execContext = mode === 'abort'
          ? withAbortSignal(abortController.signal, context)
          : context;
        if (mode === 'abort') {
          setTimeout(() => abortController.abort(), 30);
        }

        const execRes = await env.exec('/bin/sleep 1.2 & exit 0', { timeout: 1 }, execContext);
        assert.equal(execRes.ok, false);
        assert.equal(execRes.error.code, mode === 'abort' ? 'aborted' : 'timeout');
        assert.match(execRes.error.message, /Workspace writes remain frozen/u);
        assert.ok(trackedJobId.length > 0);

        // While the real OS grandchild (/bin/sleep 0.7) is alive:
        // 1. Workspace writes MUST be frozen and rejected.
        // 2. Real OS pollJobProcess MUST confirm activeProcessesRemaining >= 1 and retain jobId.
        assert.equal(coordinator.isFrozen(workspace), true, `${mode}: workspace must be frozen while child lives`);
        const blockedWrite = await env.writeFile(`blocked-${mode}.txt`, 'must-fail', context);
        assert.equal(blockedWrite.ok, false, `${mode}: writeFile must fail while frozen`);
        assert.match(blockedWrite.error.message, /frozen/u);
        const liveStatus = await realHost.pollJobProcess({ jobId: trackedJobId, releaseIfExited: false });
        assert.ok(liveStatus.activeProcessesRemaining >= 1, `${mode}: real OS must report active child`);

        // Wait for the real OS grandchild (/bin/sleep 0.7) to exit naturally — WITHOUT
        // calling unfreezeWorkspace manually! SecureWorkspaceExecutionEnv's real OS poller
        // must automatically unfreeze once the OS confirms 0 active processes.
        const unfreezeDeadline = Date.now() + 5_000;
        while (coordinator.isFrozen(workspace) && Date.now() < unfreezeDeadline) {
          await new Promise(r => setTimeout(r, 40));
        }
        assert.equal(
          coordinator.isFrozen(workspace),
          false,
          `${mode}: workspace must automatically unfreeze once real OS child exits`,
        );

        // Workspace writes now succeed again.
        const allowedWrite = await env.writeFile(`unfrozen-${mode}.txt`, `ok-${mode}`, context);
        assert.equal(allowedWrite.ok, true, `${mode}: writeFile must succeed after auto-unfreeze`);
        assert.equal(await readFile(join(workspace, `unfrozen-${mode}.txt`), 'utf8'), `ok-${mode}`);

        // Native Rust registry must have removed jobId ONLY after confirming 0 active processes.
        await assert.rejects(
          () => realHost.pollJobProcess({ jobId: trackedJobId, releaseIfExited: false }),
          err => (err)?.reasonCode === 'not-found',
        );
        await env.cleanup(context);
      }

      // Regression: delayed in-flight onAbort killJobProcess finishing with remaining=0 AFTER
      // waitJobProcess returned activeProcessesRemaining=1 must NOT remove jobId prematurely
      // or cause watchLingeringJobUntilDrained to hit not-found and permanently freeze.
      {
        const raceCoordinator = new WorkspaceWriteCoordinator();
        let raceJobId = '';
        let racePid = 0;
        let killCompleted = false;
        const raceHost = {
          ...realHost,
          async spawnJobProcess(input) {
            const spawned = await realHost.spawnJobProcess(input);
            raceJobId = spawned.jobId;
            racePid = spawned.pid;
            return spawned;
          },
          async killJobProcess(input) {
            // Delay real killJobProcess until AFTER waitJobProcess has already returned > 0
            // and started watchLingeringJobUntilDrained.
            await new Promise(r => setTimeout(r, 180));
            const res = await realHost.killJobProcess(input);
            killCompleted = true;
            return res;
          },
          async waitJobProcess(input) {
            await new Promise(r => setTimeout(r, 60));
            const status = await realHost.pollJobProcess({ jobId: input.jobId, releaseIfExited: false });
            return {
              pid: racePid,
              exitCode: null,
              timedOut: false,
              killed: true,
              stdoutBase64: '',
              stderrBase64: '',
              stdoutUtf8: '',
              stderrUtf8: '',
              stdoutTruncated: false,
              stderrTruncated: false,
              activeProcessesRemaining: Math.max(1, status.activeProcessesRemaining),
            };
          },
        };
        const raceEnv = new SecureWorkspaceExecutionEnv({
          sessionId: 'sess-abort-kill-poll-race',
          workspaceRoot: workspace,
          explicitDevWorkspace: true,
          dataRoot,
          securityHost: raceHost,
          writeCoordinator: raceCoordinator,
        });
        const raceAbort = new AbortController();
        setTimeout(() => raceAbort.abort(), 10);
        const raceRes = await raceEnv.exec(
          '/bin/sleep 10 & exit 0',
          { timeout: 1 },
          withAbortSignal(raceAbort.signal, context),
        );
        assert.equal(raceRes.ok, false);
        assert.equal(raceCoordinator.isFrozen(workspace), true);
        const raceDeadline = Date.now() + 5_000;
        while ((raceCoordinator.isFrozen(workspace) || !killCompleted) && Date.now() < raceDeadline) {
          await new Promise(r => setTimeout(r, 30));
        }
        assert.equal(killCompleted, true, 'delayed in-flight killJobProcess must have completed');
        assert.equal(
          raceCoordinator.isFrozen(workspace),
          false,
          'delayed onAbort killJobProcess must NOT cause permanent freeze via premature jobId removal',
        );
        const evictDeadline = Date.now() + 1_000;
        let evicted = false;
        while (Date.now() < evictDeadline) {
          try {
            await realHost.pollJobProcess({ jobId: raceJobId, releaseIfExited: false });
          } catch (err) {
            if ((err)?.reasonCode === 'not-found') {
              evicted = true;
              break;
            }
            throw err;
          }
          await new Promise(r => setTimeout(r, 15));
        }
        assert.equal(evicted, true, 'native HARNESS_JOBS entry must be evicted without leaking after delayed onAbort kill');
        await raceEnv.cleanup(context);
      }

      // Regression (abort drain race):
      // 1) onAbort killJobProcess returning 0 immediately unfreezes via confirmJobDrained AND
      //    triggers background pollJobProcess({ releaseIfExited: true }) when wait already settled.
      // 2) When waitJobProcess returns activeProcessesRemaining > 0 AFTER onAbort already confirmed 0,
      //    exec() still returns aborted ExecutionError but does NOT claim "Workspace writes remain frozen".
      {
        const polishCoordinator = new WorkspaceWriteCoordinator();
        let polishJobId = '';
        let polishPid = 0;
        let releaseWait;
        const waitGate = new Promise(resolve => { releaseWait = resolve; });
        let killConfirmed = false;
        let releasePollCount = 0;

        const polishHost = {
          ...realHost,
          async spawnJobProcess(input) {
            const spawned = await realHost.spawnJobProcess(input);
            polishJobId = spawned.jobId;
            polishPid = spawned.pid;
            return spawned;
          },
          async killJobProcess(input) {
            const res = await realHost.killJobProcess(input);
            killConfirmed = res.activeProcessesRemaining === 0;
            // Release waitJobProcess ONLY AFTER killJobProcess confirmed 0!
            setTimeout(() => releaseWait(), 20);
            return res;
          },
          async waitJobProcess() {
            await waitGate;
            return {
              pid: polishPid,
              exitCode: null,
              timedOut: false,
              killed: true,
              stdoutBase64: '',
              stderrBase64: '',
              stdoutUtf8: '',
              stderrUtf8: '',
              stdoutTruncated: false,
              stderrTruncated: false,
              activeProcessesRemaining: 1,
            };
          },
          async pollJobProcess(input) {
            if (input.releaseIfExited) releasePollCount += 1;
            return realHost.pollJobProcess(input);
          },
        };
        const polishEnv = new SecureWorkspaceExecutionEnv({
          sessionId: 'sess-abort-already-drained-msg',
          workspaceRoot: workspace,
          explicitDevWorkspace: true,
          dataRoot,
          securityHost: polishHost,
          writeCoordinator: polishCoordinator,
        });
        const polishAbort = new AbortController();
        setTimeout(() => polishAbort.abort(), 30);
        const polishRes = await polishEnv.exec(
          '/bin/sleep 10',
          { timeout: 5 },
          withAbortSignal(polishAbort.signal, context),
        );
        assert.equal(killConfirmed, true);
        assert.equal(polishRes.ok, false);
        assert.equal(polishRes.error.code, 'aborted');
        assert.doesNotMatch(
          polishRes.error.message,
          /Workspace writes remain frozen/u,
          `already-drained abort error must not falsely claim writes remain frozen: ${polishRes.error.message}`,
        );
        assert.match(polishRes.error.message, /unfrozen/u);
        assert.equal(polishCoordinator.isFrozen(workspace), false);

        const evictDeadline = Date.now() + 1_000;
        let evicted = false;
        while (Date.now() < evictDeadline) {
          try {
            await realHost.pollJobProcess({ jobId: polishJobId, releaseIfExited: false });
          } catch (err) {
            if ((err)?.reasonCode === 'not-found') {
              evicted = true;
              break;
            }
            throw err;
          }
          await new Promise(r => setTimeout(r, 15));
        }
        assert.ok(releasePollCount >= 1, 'expected background releaseIfExited poll after drained wait > 0');
        assert.equal(evicted, true, 'native HARNESS_JOBS entry must be evicted without leaking');
        await polishEnv.cleanup(context);
      }

      // Hard invariant: missing/not-found job record MUST NEVER unfreeze workspace writes!
      const notFoundCoordinator = new WorkspaceWriteCoordinator();
      const missingHost = {
        ...realHost,
        async spawnJobProcess() {
          return { jobId: 'phantom-missing-job-id', pid: 999999 };
        },
        async readJobOutput() {
          return { chunks: [], stdoutTruncated: false, stderrTruncated: false, eof: true };
        },
        async waitJobProcess() {
          return {
            pid: 999999,
            exitCode: null,
            timedOut: true,
            killed: false,
            stdoutBase64: '',
            stderrBase64: '',
            stdoutUtf8: '',
            stderrUtf8: '',
            stdoutTruncated: false,
            stderrTruncated: false,
            activeProcessesRemaining: 1,
          };
        },
        // Delegates pollJobProcess directly to real native addon -> returns real not-found error!
      };
      const notFoundEnv = new SecureWorkspaceExecutionEnv({
        sessionId: 'sess-not-found-fail-closed',
        workspaceRoot: workspace,
        explicitDevWorkspace: true,
        dataRoot,
        securityHost: missingHost,
        writeCoordinator: notFoundCoordinator,
      });
      const nfRes = await notFoundEnv.exec('echo phantom', { timeout: 1 }, context);
      assert.equal(nfRes.ok, false);
      assert.equal(notFoundCoordinator.isFrozen(workspace), true);
      // Wait past several poll intervals to prove not-found NEVER calls clearFrozen().
      await new Promise(r => setTimeout(r, 350));
      assert.equal(
        notFoundCoordinator.isFrozen(workspace),
        true,
        'missing/not-found jobId must NEVER be treated as activeProcessesRemaining === 0',
      );
      await notFoundEnv.cleanup(context);
      assert.equal(
        notFoundCoordinator.isFrozen(workspace),
        true,
        'cleanup on missing/not-found jobId must still never falsely unfreeze',
      );
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  },
);

test(
  'Native streaming exec > 5 MiB preserves trailing completion marker in both live output and spill log, and surfaces explicit truncation notice on native overflow',
  { skip: process.platform !== 'darwin' },
  async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'nimi-harness-long-log-'));
    const workspace = join(baseDir, 'repo');
    const dataRoot = join(baseDir, 'data');
    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(dataRoot, { recursive: true });

      const env = new SecureWorkspaceExecutionEnv({
        sessionId: 'sess-long-5mib',
        workspaceRoot: workspace,
        explicitDevWorkspace: true,
        dataRoot,
      });

      // Emit ~5.2 MiB (> 4,194,304 bytes) followed by an explicit completion marker.
      const marker = 'LONG_5MIB_COMPLETION_MARKER_END';
      let streamedBytes = 0;
      let sawMarkerInStream = false;
      let sawTruncationNotice = false;

      const execRes = await env.exec(
        `${JSON.stringify(process.execPath)} -e "const chunk = 'x'.repeat(65536) + '\\n'; for (let i = 0; i < 84; i++) process.stdout.write(chunk); process.stdout.write('${marker}\\n');"`,
        {
          timeout: 30,
          spill: { afterBytes: 1024, afterLines: 100 },
          onOutput: (text) => {
            streamedBytes += Buffer.byteLength(text, 'utf8');
            if (text.includes(marker)) sawMarkerInStream = true;
            if (text.includes('Output truncated')) sawTruncationNotice = true;
          },
        },
        context,
      );

      assert.equal(execRes.ok, true);
      assert.equal(execRes.value.exitCode, 0);
      assert.ok(
        streamedBytes > 4 * 1024 * 1024,
        `expected > 4 MiB streamed to onOutput, got ${streamedBytes} bytes`,
      );
      assert.equal(sawMarkerInStream, true, 'live terminal stream must preserve trailing completion marker past 4 MiB');
      assert.equal(sawTruncationNotice, false, 'active streaming reader must not trigger truncation on 5 MiB output');

      assert.ok(execRes.value.spillPath, 'expected spillPath for 5 MiB output');
      const spilled = await readFile(execRes.value.spillPath, 'utf8');
      const spilledBytes = Buffer.byteLength(spilled, 'utf8');
      assert.ok(
        spilledBytes > 4 * 1024 * 1024,
        `expected > 4 MiB in spill log file, got ${spilledBytes} bytes`,
      );
      assert.ok(
        spilled.includes(marker),
        'spill log file must contain trailing completion marker (not silently cut off at 4 MiB)',
      );
      await env.cleanup(context);

      // Verify explicit truncation notice is surfaced in BOTH terminal stream and spill log
      // whenever native unread buffer reports truncation.
      const realHost = loadCompiledNativeHarnessHost();
      let sentChunk = false;
      const truncatedHost = {
        ...realHost,
        async spawnJobProcess() {
          return { jobId: 'job-native-trunc', pid: 424242 };
        },
        async readJobOutput() {
          if (!sentChunk) {
            sentChunk = true;
            return {
              chunks: [{ stream: 'stdout', dataBase64: Buffer.from('TAIL_AFTER_OVERFLOW\n').toString('base64') }],
              stdoutTruncated: true,
              stderrTruncated: false,
              eof: true,
            };
          }
          return { chunks: [], stdoutTruncated: true, stderrTruncated: false, eof: true };
        },
        async waitJobProcess() {
          return {
            pid: 424242,
            exitCode: 0,
            timedOut: false,
            killed: false,
            stdoutBase64: '',
            stderrBase64: '',
            stdoutUtf8: '',
            stderrUtf8: '',
            stdoutTruncated: true,
            stderrTruncated: false,
            activeProcessesRemaining: 0,
          };
        },
      };
      const truncEnv = new SecureWorkspaceExecutionEnv({
        sessionId: 'sess-trunc-notice',
        workspaceRoot: workspace,
        explicitDevWorkspace: true,
        dataRoot,
        securityHost: truncatedHost,
      });
      const truncEvents = [];
      const truncRes = await truncEnv.exec(
        'echo overflow',
        {
          timeout: 5,
          spill: { afterBytes: 4 },
          onOutput: (text, _ctx, info) => truncEvents.push({ stream: info.stream, text }),
        },
        context,
      );
      assert.equal(truncRes.ok, true);
      assert.ok(
        truncEvents.some(e => e.stream === 'stderr' && e.text.includes('Output truncated')),
        `expected explicit truncation notice on stderr stream, got ${JSON.stringify(truncEvents)}`,
      );
      assert.ok(truncRes.value.spillPath);
      const truncSpilled = await readFile(truncRes.value.spillPath, 'utf8');
      assert.ok(truncSpilled.includes('TAIL_AFTER_OVERFLOW'));
      assert.ok(
        truncSpilled.includes('Output truncated'),
        'spill log file must include explicit truncation notice when native buffer overflowed',
      );
      await truncEnv.cleanup(context);
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  },
);

test(
  'cleanup() preserves lingering process watcher when child is still exiting and auto-unfreezes shared workspace once OS reports 0',
  { skip: process.platform !== 'darwin' },
  async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'nimi-harness-cleanup-watch-'));
    const workspace = join(baseDir, 'repo');
    const dataRoot = join(baseDir, 'data');
    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(dataRoot, { recursive: true });
      const realHost = loadCompiledNativeHarnessHost();
      const sharedCoordinator = new WorkspaceWriteCoordinator();

      let pollCallsAfterCleanup = 0;
      let cleanupFinished = false;
      let remaining = 1;

      const controlledHost = {
        ...realHost,
        async spawnJobProcess() {
          return { jobId: 'job-cleanup-still-exiting', pid: 515151 };
        },
        async readJobOutput() {
          return { chunks: [], stdoutTruncated: false, stderrTruncated: false, eof: true };
        },
        async waitJobProcess() {
          return {
            pid: 515151,
            exitCode: null,
            timedOut: true,
            killed: true,
            stdoutBase64: '',
            stderrBase64: '',
            stdoutUtf8: '',
            stderrUtf8: '',
            stdoutTruncated: false,
            stderrTruncated: false,
            activeProcessesRemaining: 1,
          };
        },
        async killJobProcess() {
          return { killed: true, activeProcessesRemaining: remaining };
        },
        async pollJobProcess() {
          if (cleanupFinished) {
            pollCallsAfterCleanup += 1;
            if (pollCallsAfterCleanup >= 2) {
              remaining = 0;
            }
          }
          return {
            pid: 515151,
            activeProcessesRemaining: remaining,
            exited: remaining === 0,
            exitCode: remaining === 0 ? 0 : null,
            killed: true,
          };
        },
      };

      const env = new SecureWorkspaceExecutionEnv({
        sessionId: 'sess-cleanup-lingering',
        workspaceRoot: workspace,
        explicitDevWorkspace: true,
        dataRoot,
        securityHost: controlledHost,
        writeCoordinator: sharedCoordinator,
      });

      const execRes = await env.exec('echo lingering', { timeout: 1 }, context);
      assert.equal(execRes.ok, false);
      assert.equal(sharedCoordinator.isFrozen(workspace), true);

      // Call cleanup() while activeProcessesRemaining is STILL 1.
      await env.cleanup(context);
      cleanupFinished = true;
      assert.equal(
        sharedCoordinator.isFrozen(workspace),
        true,
        'shared workspace must stay frozen immediately after cleanup() while child is still alive',
      );

      // Watcher MUST continue polling after cleanup() and auto-unfreeze once remaining drops to 0.
      const deadline = Date.now() + 2500;
      while (sharedCoordinator.isFrozen(workspace) && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 40));
      }
      assert.ok(
        pollCallsAfterCleanup >= 2,
        `expected watcher to continue polling after cleanup(), got ${pollCallsAfterCleanup} post-cleanup polls`,
      );
      assert.equal(
        sharedCoordinator.isFrozen(workspace),
        false,
        'shared workspace must automatically unfreeze once lingering process exits after cleanup()',
      );
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  },
);

test(
  'concurrent cleanup() while in-flight pollJobProcess returns 0 and evicts native record still delivers unfreeze cleanly',
  { skip: process.platform !== 'darwin' },
  async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'nimi-harness-cleanup-inflight-race-'));
    const workspace = join(baseDir, 'repo');
    const dataRoot = join(baseDir, 'data');
    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(dataRoot, { recursive: true });
      const realHost = loadCompiledNativeHarnessHost();
      const sharedCoordinator = new WorkspaceWriteCoordinator();

      let trackedJobId = '';
      let trackedPid = 0;
      let releaseZeroReply;
      const zeroReplyHeld = new Promise(resolve => {
        releaseZeroReply = resolve;
      });
      let notifyZeroPollHitNative;
      const zeroPollHitNative = new Promise(resolve => {
        notifyZeroPollHitNative = resolve;
      });
      let heldOnce = false;

      const racingHost = {
        ...realHost,
        async spawnJobProcess(input) {
          const spawned = await realHost.spawnJobProcess(input);
          trackedJobId = spawned.jobId;
          trackedPid = spawned.pid;
          return spawned;
        },
        async waitJobProcess() {
          await new Promise(r => setTimeout(r, 80));
          return {
            pid: trackedPid,
            exitCode: null,
            timedOut: true,
            killed: false,
            stdoutBase64: '',
            stderrBase64: '',
            stdoutUtf8: '',
            stderrUtf8: '',
            stdoutTruncated: false,
            stderrTruncated: false,
            activeProcessesRemaining: 1,
          };
        },
        async pollJobProcess(input) {
          // Run the REAL native poll (which evicts jobId when OS confirms 0),
          // then hold the JS promise return on the first 0 result so cleanup()
          // runs concurrently AFTER Rust already evicted the native record!
          const status = await realHost.pollJobProcess(input);
          if (!heldOnce && status.activeProcessesRemaining === 0) {
            heldOnce = true;
            notifyZeroPollHitNative();
            await zeroReplyHeld;
          }
          return status;
        },
      };

      const env = new SecureWorkspaceExecutionEnv({
        sessionId: 'sess-cleanup-inflight-zero',
        workspaceRoot: workspace,
        explicitDevWorkspace: true,
        dataRoot,
        securityHost: racingHost,
        writeCoordinator: sharedCoordinator,
      });

      const execRes = await env.exec('/bin/sleep 0.25 & exit 0', { timeout: 2 }, context);
      assert.equal(execRes.ok, false);
      assert.equal(sharedCoordinator.isFrozen(workspace), true);

      // Wait until the real native pollJobProcess({ releaseIfExited: true }) has
      // confirmed remaining=0 and evicted trackedJobId in Rust, while its JS reply is held.
      await zeroPollHitNative;

      // Start cleanup() concurrently while the zero reply is still in flight;
      // release the held zero reply right after cleanup() starts awaiting in-flight polls.
      const cleanupPromise = env.cleanup(context);
      setTimeout(() => releaseZeroReply(), 20);
      await cleanupPromise;

      assert.equal(
        sharedCoordinator.isFrozen(workspace),
        false,
        'in-flight poll confirming 0 before cleanup() must unfreeze workspace instead of getting dropped as not-found',
      );
      // Confirm native record really was evicted.
      await assert.rejects(
        () => realHost.pollJobProcess({ jobId: trackedJobId, releaseIfExited: false }),
        err => (err)?.reasonCode === 'not-found',
      );
      // Subsequent workspace write must succeed immediately.
      const writeAfter = await env.writeFile('after-race.txt', 'ok\n', context);
      assert.equal(writeAfter.ok, true);
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  },
);

test(
  'spill disk write failure (RLIMIT_FSIZE 96 KiB / EFBIG) preserves exitCode=0, keeps terminal tail, and marks both terminal and spill log incomplete',
  { skip: process.platform !== 'darwin' },
  async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'nimi-harness-fsize-'));
    const workspace = join(baseDir, 'repo');
    const dataRoot = join(baseDir, 'data');
    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(dataRoot, { recursive: true });

      const envModuleUrl = new URL('../dist-electron/secure-workspace-env.js', import.meta.url).href;
      const probeScript = [
        `import { readFile, stat } from 'node:fs/promises';`,
        `import { SecureWorkspaceExecutionEnv } from ${JSON.stringify(envModuleUrl)};`,
        `const env = new SecureWorkspaceExecutionEnv({`,
        `  sessionId: 'sess-fsize',`,
        `  workspaceRoot: ${JSON.stringify(workspace)},`,
        `  explicitDevWorkspace: true,`,
        `  dataRoot: ${JSON.stringify(dataRoot)},`,
        `});`,
        `const ctx = { get() { return undefined; } };`,
        `let termOut = '';`,
        `let termErr = '';`,
        `const res = await env.exec(`,
        `  process.execPath + " -e \\"const c='a'.repeat(4096)+'\\\\n'; for(let i=0;i<64;i++) process.stdout.write(c); process.stdout.write('FINAL_FSIZE_MARKER\\\\n');\\"",`,
        `  {`,
        `    timeout: 15,`,
        `    spill: { afterBytes: 512, afterLines: 10 },`,
        `    onOutput: (text, _c, info) => { if (info.stream === 'stdout') termOut += text; else termErr += text; },`,
        `  },`,
        `  ctx,`,
        `);`,
        `const spillSize = res.ok && res.value.spillPath ? (await stat(res.value.spillPath)).size : 0;`,
        `const spillContent = res.ok && res.value.spillPath ? await readFile(res.value.spillPath, 'utf8') : '';`,
        `await env.cleanup(ctx);`,
        `process.stdout.write(JSON.stringify({`,
        `  ok: res.ok,`,
        `  exitCode: res.ok ? res.value.exitCode : null,`,
        `  spillPath: res.ok ? res.value.spillPath : null,`,
        `  termOutBytes: Buffer.byteLength(termOut, 'utf8'),`,
        `  hasTailInTerm: termOut.includes('FINAL_FSIZE_MARKER'),`,
        `  hasNoticeInTerm: termErr.includes('Spill log incomplete'),`,
        `  spillSize,`,
        `  hasNoticeInFile: spillContent.includes('Spill log incomplete'),`,
        `}));`,
      ].join('\n');

      const { execFileSync } = await import('node:child_process');
      // On macOS /bin/sh, `ulimit -f 96` sets a 96 KiB (98,304 byte) file-size limit
      // (or 48 KiB on 512-byte-block shells — both strictly below our 256 KiB output).
      const raw = execFileSync(
        '/bin/sh',
        ['-c', 'ulimit -f 96 && exec "$0" --input-type=module -e "$1"', process.execPath, probeScript],
        { encoding: 'utf8', timeout: 20_000 },
      );
      const report = JSON.parse(raw.trim());
      assert.equal(report.ok, true);
      assert.equal(report.exitCode, 0, 'spill EFBIG must preserve command exitCode=0');
      assert.ok(report.termOutBytes > 256 * 1024, `expected >256 KiB on terminal, got ${report.termOutBytes}`);
      assert.equal(report.hasTailInTerm, true, 'terminal stream must preserve trailing marker');
      assert.equal(report.hasNoticeInTerm, true, 'terminal stderr must carry explicit Spill log incomplete warning');
      assert.ok(report.spillSize > 0 && report.spillSize <= 98_304, `expected spill size <= 96 KiB, got ${report.spillSize}`);
      assert.equal(report.hasNoticeInFile, true, 'spill log file itself must be marked incomplete under EFBIG');
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  },
);

test(
  'cleanup() starting before exec() registers watcher still unfreezes both pre-drain and post-drain late wait not-found handoffs',
  { skip: process.platform !== 'darwin' },
  async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'nimi-harness-cleanup-before-watcher-'));
    const workspace = join(baseDir, 'repo');
    const dataRoot = join(baseDir, 'data');
    try {
      await mkdir(workspace, { recursive: true });
      await mkdir(dataRoot, { recursive: true });
      const realHost = loadCompiledNativeHarnessHost();

      // Case A0 (exact unmodified native kill/poll/wait return values):
      // cleanup() starts while exec() is waiting (empty monitor snapshot), runs real
      // kill + poll (both real OS 0, evicting native record), holds poll's JS reply
      // while exec()'s real waitJobProcess hits real not-found, then releases poll.
      {
        const coordinator = new WorkspaceWriteCoordinator();
        let notifyWaitStarted;
        const waitStarted = new Promise(resolve => { notifyWaitStarted = resolve; });
        let releaseWait;
        const waitGate = new Promise(resolve => { releaseWait = resolve; });
        let releaseCleanupPoll;
        const cleanupPollGate = new Promise(resolve => { releaseCleanupPoll = resolve; });
        let trackedJobId = '';

        const host = {
          ...realHost,
          async spawnJobProcess(input) {
            const spawned = await realHost.spawnJobProcess(input);
            trackedJobId = spawned.jobId;
            return spawned;
          },
          async waitJobProcess(input) {
            notifyWaitStarted();
            await waitGate;
            return realHost.waitJobProcess(input);
          },
          async pollJobProcess(input) {
            const status = await realHost.pollJobProcess(input);
            if (status.activeProcessesRemaining === 0) {
              releaseWait();
              await cleanupPollGate;
            }
            return status;
          },
        };

        const env = new SecureWorkspaceExecutionEnv({
          sessionId: 'sess-cleanup-before-watcher-a0',
          workspaceRoot: workspace,
          explicitDevWorkspace: true,
          dataRoot,
          securityHost: host,
          writeCoordinator: coordinator,
        });

        const execPromise = env.exec('/bin/sleep 5', { timeout: 10 }, context);
        await waitStarted;
        const cleanupPromise = env.cleanup(context);

        const execRes = await execPromise;
        assert.equal(execRes.ok, false);
        releaseCleanupPoll();
        await cleanupPromise;

        assert.equal(
          coordinator.isFrozen(workspace),
          false,
          'unmodified real kill/poll=0 handoff while wait hits not-found must leave workspace unfrozen',
        );
        await assert.rejects(
          () => realHost.pollJobProcess({ jobId: trackedJobId, releaseIfExited: false }),
          err => (err)?.reasonCode === 'not-found',
        );
        const writeAfter = await env.writeFile('case-a0.txt', 'ok\n', context);
        assert.equal(writeAfter.ok, true);
      }

      // Case A: cleanup() starts with no watcher yet; kill sees real live process (>=1)
      // so state.drained is still false when pollJobProcess({ releaseIfExited: true })
      // receives the first real OS 0 and evicts the native record; exec()'s waitJobProcess
      // hits real not-found, ACTUALLY freezes workspace, and registers a watcher BEFORE
      // cleanup()'s 0 reply lands. Once cleanup()'s 0 arrives, it must unfreeze exec()'s hold.
      {
        const coordinator = new WorkspaceWriteCoordinator();
        let notifyWaitStarted;
        const waitStarted = new Promise(resolve => { notifyWaitStarted = resolve; });
        let releaseWait;
        const waitGate = new Promise(resolve => { releaseWait = resolve; });
        let releaseCleanupPoll;
        const cleanupPollGate = new Promise(resolve => { releaseCleanupPoll = resolve; });
        let trackedJobId = '';

        const host = {
          ...realHost,
          async spawnJobProcess(input) {
            const spawned = await realHost.spawnJobProcess(input);
            trackedJobId = spawned.jobId;
            return spawned;
          },
          async waitJobProcess(input) {
            notifyWaitStarted();
            await waitGate;
            return realHost.waitJobProcess(input);
          },
          async killJobProcess(input) {
            // Observe real live child status (>=1) without killing so state.drained
            // remains false until cleanup()'s pollJobProcess observes the real OS 0.
            const live = await realHost.pollJobProcess({ jobId: input.jobId, releaseIfExited: false });
            return { killed: true, activeProcessesRemaining: Math.max(1, live.activeProcessesRemaining) };
          },
          async pollJobProcess(input) {
            // Wait until the real short-lived child has naturally exited so the real native
            // poll returns activeProcessesRemaining === 0 and evicts trackedJobId.
            let status = await realHost.pollJobProcess(input);
            const deadline = Date.now() + 5_000;
            while (status.activeProcessesRemaining > 0 && Date.now() < deadline) {
              await new Promise(r => setTimeout(r, 25));
              status = await realHost.pollJobProcess(input);
            }
            if (status.activeProcessesRemaining === 0) {
              // Let exec()'s waitJobProcess hit real not-found, freeze workspace, and
              // register a lingering watcher BEFORE cleanup() receives this real 0 reply.
              releaseWait();
              await cleanupPollGate;
            }
            return status;
          },
        };

        const env = new SecureWorkspaceExecutionEnv({
          sessionId: 'sess-cleanup-before-watcher-a',
          workspaceRoot: workspace,
          explicitDevWorkspace: true,
          dataRoot,
          securityHost: host,
          writeCoordinator: coordinator,
        });

        const execPromise = env.exec('/bin/sleep 0.15', { timeout: 5 }, context);
        await waitStarted;
        const cleanupPromise = env.cleanup(context);

        const execRes = await execPromise;
        assert.equal(execRes.ok, false);
        assert.equal(
          coordinator.isFrozen(workspace),
          true,
          'exec() must freeze workspace on not-found before cleanup() delivers its real 0 reply',
        );

        releaseCleanupPoll();
        await cleanupPromise;

        assert.equal(
          coordinator.isFrozen(workspace),
          false,
          'cleanup() real 0 reply must clear freeze callback registered after cleanup() started',
        );
        await assert.rejects(
          () => realHost.pollJobProcess({ jobId: trackedJobId, releaseIfExited: false }),
          err => (err)?.reasonCode === 'not-found',
        );
        const writeAfter = await env.writeFile('case-a.txt', 'ok\n', context);
        assert.equal(writeAfter.ok, true);
      }

      // Case B: cleanup() runs real kill + poll (real 0) and finishes COMPLETELY
      // BEFORE exec()'s waitJobProcess receives real not-found. Late wait not-found
      // must observe the recorded drained state and must NOT re-freeze the workspace.
      {
        const coordinator = new WorkspaceWriteCoordinator();
        let notifyWaitStarted;
        const waitStarted = new Promise(resolve => { notifyWaitStarted = resolve; });
        let releaseWait;
        const waitGate = new Promise(resolve => { releaseWait = resolve; });

        const host = {
          ...realHost,
          async waitJobProcess(input) {
            notifyWaitStarted();
            await waitGate;
            return realHost.waitJobProcess(input);
          },
        };

        const env = new SecureWorkspaceExecutionEnv({
          sessionId: 'sess-cleanup-before-watcher-b',
          workspaceRoot: workspace,
          explicitDevWorkspace: true,
          dataRoot,
          securityHost: host,
          writeCoordinator: coordinator,
        });

        const execPromise = env.exec('/bin/sleep 5', { timeout: 10 }, context);
        await waitStarted;

        await env.cleanup(context);
        assert.equal(coordinator.isFrozen(workspace), false);

        releaseWait();
        const execRes = await execPromise;
        assert.equal(execRes.ok, false);
        assert.equal(
          coordinator.isFrozen(workspace),
          false,
          'late waitJobProcess not-found after cleanup() already confirmed real 0 must NOT freeze workspace',
        );
        const writeAfter = await env.writeFile('case-b.txt', 'ok\n', context);
        assert.equal(writeAfter.ok, true);
      }

      // Case C (symmetric): cleanup() observes real live child (>=1), freezes workspace
      // and arms a lingering watcher, then exec()'s real waitJobProcess completes with
      // real 0 (evicting the native record). exec()'s real 0 must clear cleanup()'s freeze.
      {
        const coordinator = new WorkspaceWriteCoordinator();
        let notifyWaitStarted;
        const waitStarted = new Promise(resolve => { notifyWaitStarted = resolve; });
        let releaseWait;
        const waitGate = new Promise(resolve => { releaseWait = resolve; });

        const host = {
          ...realHost,
          async killJobProcess(input) {
            const live = await realHost.pollJobProcess({ jobId: input.jobId, releaseIfExited: false });
            return { killed: true, activeProcessesRemaining: Math.max(1, live.activeProcessesRemaining) };
          },
          async waitJobProcess(input) {
            notifyWaitStarted();
            await waitGate;
            return realHost.waitJobProcess(input);
          },
        };

        const env = new SecureWorkspaceExecutionEnv({
          sessionId: 'sess-cleanup-before-watcher-c',
          workspaceRoot: workspace,
          explicitDevWorkspace: true,
          dataRoot,
          securityHost: host,
          writeCoordinator: coordinator,
        });

        const execPromise = env.exec('/bin/sleep 0.25', { timeout: 5 }, context);
        await waitStarted;

        await env.cleanup(context);
        assert.equal(
          coordinator.isFrozen(workspace),
          true,
          'cleanup() seeing real live process must freeze workspace until drained',
        );

        releaseWait();
        const execRes = await execPromise;
        assert.equal(execRes.ok, true);
        assert.equal(
          coordinator.isFrozen(workspace),
          false,
          'exec() real waitJobProcess 0 must clear cleanup() lingering freeze even though native record was evicted',
        );
        const writeAfter = await env.writeFile('case-c.txt', 'ok\n', context);
        assert.equal(writeAfter.ok, true);
      }

      // Case D (fail-closed control): genuine not-found with ZERO prior OS 0 confirmation
      // must keep workspace writes frozen across exec(), watcher poll, and cleanup().
      {
        const coordinator = new WorkspaceWriteCoordinator();
        const notFoundErr = () => Object.assign(new Error('missing job'), { reasonCode: 'not-found' });
        const host = {
          ...realHost,
          async spawnJobProcess() {
            return { jobId: 'phantom-missing-job', pid: 999999 };
          },
          async readJobOutput() {
            throw notFoundErr();
          },
          async waitJobProcess() {
            throw notFoundErr();
          },
          async killJobProcess() {
            throw notFoundErr();
          },
          async pollJobProcess() {
            throw notFoundErr();
          },
        };

        const env = new SecureWorkspaceExecutionEnv({
          sessionId: 'sess-not-found-fail-closed',
          workspaceRoot: workspace,
          explicitDevWorkspace: true,
          dataRoot,
          securityHost: host,
          writeCoordinator: coordinator,
        });

        const execRes = await env.exec('echo hi', { timeout: 5 }, context);
        assert.equal(execRes.ok, false);
        assert.equal(coordinator.isFrozen(workspace), true);

        await env.cleanup(context);
        assert.equal(
          coordinator.isFrozen(workspace),
          true,
          'not-found alone without any real 0 confirmation must NEVER unfreeze workspace',
        );
        const blockedWrite = await env.writeFile('blocked.txt', 'nope\n', context);
        assert.equal(blockedWrite.ok, false);
      }
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  },
);

test('late Tool approvals cannot create grants on a replaced lease', async () => {
  for (const [name, args] of [
    ['open_attachment', { id: crypto.randomUUID() }],
    ['share_result_file', { filename: 'report.txt' }],
    ['web_fetch', { url: 'https://example.org/' }],
  ]) {
    const grants = new Map();
    let epoch = 1;
    const symbiosis = {
      getLeaseEpoch: () => epoch,
      isReadyForProjections: () => true,
      async authorizeSideEffect() { epoch++; },
    };
    const extension = createApprovalsExtension({
      getWorkspace: tmpdir, getWorkSessionRef: () => 'ws', getPermissionMode: () => 'strict',
      sessionAllowlist: new Set(), authorizedGrants: grants, getSymbiosis: () => symbiosis,
    });
    const { beforeTool } = extension.hooks.find(hook => hook.handlers.beforeTool).handlers;
    const result = await beforeTool({ name, id: name, arguments: args }, {
      readSignal: async () => ({ value: {allow: true} }),
    }, context);
    assert.match(result.block, /connection changed/);
    assert.equal(grants.size, 0);
  }
});
