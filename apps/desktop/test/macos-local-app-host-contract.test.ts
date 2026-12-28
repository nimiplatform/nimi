import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MACOS_LOCAL_APP_HOST_EXECUTABLE,
  describeMacOSLocalAppHostFailure,
  resolveMacOSLocalAppHostLaunch,
} from '../macos/local-app-host/contract.mjs';

test('installed Host failure diagnostics identify the phase without copying App text or paths', () => {
  assert.equal(describeMacOSLocalAppHostFailure({ code: 'ERR_MODULE_NOT_FOUND', message: 'private path' }, 'app-import', 6, false),
    'local-app-host-launch-untrusted stage=app-import code=ERR_MODULE_NOT_FOUND argc=6 ready=false error=Error boundary=unclassified location=unavailable');
  const diagnostic = describeMacOSLocalAppHostFailure({ code: 'private-secret', message: 'private path' }, 'private phase', 99, true);
  assert.equal(diagnostic, 'local-app-host-launch-untrusted stage=launch-contract code=unclassified argc=invalid ready=true error=Error boundary=unclassified location=unavailable');
  const bounded = describeMacOSLocalAppHostFailure({ name: 'TypeError', stack: 'private message\n at load (/private/account/module.js:12:4)' }, 'app-import', 6, false);
  assert.ok(bounded.endsWith('error=TypeError boundary=unclassified location=module.js:12:4'));
  assert.ok(!bounded.includes('/private/') && !bounded.includes('private message'));
  assert.match(describeMacOSLocalAppHostFailure(new Error('managed-web-payload-digest-mismatch'), 'managed-web-carrier', 3, false),
    /boundary=managed-web-payload-digest-mismatch/u);
});

test('macOS local-app host accepts only the exact supervised production launch shape', {
  skip: process.platform !== 'darwin',
}, async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nimi-local-app-host-contract-')));
  try {
    const project = path.join(root, 'project');
    const mainEntry = path.join(project, 'dist-electron', 'main.js');
    const executable = path.join(root, 'Nimi Local App Host');
    const appHosts = path.join(root, 'nimi_data', 'app-hosts');
    const hostProfile = path.join(appHosts, 'a'.repeat(32), 'apps', 'b'.repeat(32));
    const profile = path.join(hostProfile, 'user-data');
    await mkdir(path.dirname(mainEntry), { recursive: true, mode: 0o700 });
    await writeFile(mainEntry, 'export {};\n');
    await writeFile(executable, 'fixture');
    await mkdir(appHosts, { recursive: true, mode: 0o755 });
    await mkdir(profile, { recursive: true, mode: 0o700 });
    for (const directory of [path.join(appHosts, 'a'.repeat(32)), path.dirname(hostProfile), hostProfile]) {
      await chmod(directory, 0o700);
    }
    const launchInput = {
      contractTestExpectedExecutable: executable,
      executable,
      hostProfileDirectory: hostProfile,
      uid: process.getuid?.() ?? 0,
      workingDirectory: project,
    };
    const workbench = { ...launchInput, workingDirectory: path.dirname(executable), argv: [executable, '--nimi-home-harness'] };
    assert.equal(resolveMacOSLocalAppHostLaunch(workbench).mode, 'home-harness');
    assert.throws(() => resolveMacOSLocalAppHostLaunch({ ...workbench, workingDirectory: project }));
    assert.throws(() => resolveMacOSLocalAppHostLaunch({ ...workbench, argv: [...workbench.argv, mainEntry] }));
    const baseArguments = [
      executable,
      `--user-data-dir=${profile}`,
      `--nimi-local-app-main=${mainEntry}`,
      '--nimi-dev-renderer-url=http://127.0.0.1:1472',
    ];
    const resolved = resolveMacOSLocalAppHostLaunch({ ...launchInput, argv: baseArguments });
    assert.equal(resolved.mainEntry, mainEntry);
    assert.equal(resolved.userDataDirectory, profile);
    assert.equal(resolved.rendererOrigin, 'http://127.0.0.1:1472');

    const sourceEntry = fileURLToPath(new URL('../macos/local-app-host/main.mjs', import.meta.url));
    const otherEntry = path.join(project, 'main.mjs');
    await writeFile(otherEntry, 'export {};\n');
    for (const modeArguments of [
      [`--user-data-dir=${profile}`, '--nimi-managed-web-dev', '--nimi-dev-renderer-url=http://127.0.0.1:1472'],
      ['--nimi-managed-web-app', `--nimi-payload-digest=sha256:${'a'.repeat(64)}`],
    ]) {
      const sourceLaunch = (entry: string[]) => resolveMacOSLocalAppHostLaunch({
        ...launchInput, allowLeadingScriptArgument: true, argv: [executable, ...entry, ...modeArguments],
      });
      assert.ok(sourceLaunch([sourceEntry]).mode.startsWith('managed-web-'));
      assert.throws(() => sourceLaunch([otherEntry]), /local-app-host-launch-untrusted/u);
      assert.throws(() => sourceLaunch([]), /local-app-host-launch-untrusted/u);
    }

    const cdpResolved = resolveMacOSLocalAppHostLaunch({
      ...launchInput,
      argv: [
        ...baseArguments.slice(0, 2),
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=19481',
        ...baseArguments.slice(2),
      ],
    });
    assert.equal(cdpResolved.cdpPort, 19481);
    const autoCdpResolved = resolveMacOSLocalAppHostLaunch({
      ...launchInput,
      argv: [
        ...baseArguments.slice(0, 2),
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        ...baseArguments.slice(2),
      ],
    });
    assert.equal(autoCdpResolved.cdpPort, 0);
    assert.equal(MACOS_LOCAL_APP_HOST_EXECUTABLE.endsWith('/Contents/MacOS/Nimi Local App Host'), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('macOS local-app host rejects incomplete or non-loopback CDP launch arguments on every platform', () => {
  const input = {
    executable: MACOS_LOCAL_APP_HOST_EXECUTABLE,
    hostProfileDirectory: '/tmp/nimi_data/app-hosts/scope/apps/subject',
    workingDirectory: '/tmp',
  };
  const baseArguments = [
    MACOS_LOCAL_APP_HOST_EXECUTABLE,
    '--user-data-dir=/tmp/nimi-profile',
    '--nimi-local-app-main=/tmp/main.js',
    '--nimi-dev-renderer-url=http://127.0.0.1:1472',
  ];
  assert.throws(() => resolveMacOSLocalAppHostLaunch({
    ...input,
    argv: [...baseArguments, '--remote-debugging-port=9222'],
  }), /local-app-host-launch-untrusted/u);
  assert.throws(() => resolveMacOSLocalAppHostLaunch({
    ...input,
    argv: [
      ...baseArguments,
      '--remote-debugging-address=0.0.0.0',
      '--remote-debugging-port=9222',
    ],
  }), /local-app-host-launch-untrusted/u);
});

test('macOS local-app host rejects copied main and replaced profile ancestry', {
  skip: process.platform !== 'darwin',
}, async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nimi-local-app-host-link-')));
  try {
    const project = path.join(root, 'project');
    const mainEntry = path.join(project, 'dist-electron', 'main.js');
    const copiedMain = path.join(project, 'copied-main.js');
    const executable = path.join(root, 'Nimi Local App Host');
    const hostProfile = path.join(root, 'nimi_data', 'app-hosts', 'a'.repeat(32), 'apps', 'b'.repeat(32));
    const profile = path.join(hostProfile, 'user-data');
    await mkdir(path.dirname(mainEntry), { recursive: true, mode: 0o700 });
    await mkdir(profile, { recursive: true, mode: 0o700 });
    await writeFile(mainEntry, 'export {};\n');
    await writeFile(copiedMain, 'export {};\n');
    await writeFile(executable, 'fixture');
    const fixture = {
      argv: [
        executable,
        `--user-data-dir=${profile}`,
        `--nimi-local-app-main=${mainEntry}`,
        '--nimi-dev-renderer-url=http://127.0.0.1:1472',
      ],
      contractTestExpectedExecutable: executable,
      executable,
      hostProfileDirectory: hostProfile,
      uid: process.getuid?.() ?? 0,
      workingDirectory: project,
    };
    assert.throws(() => resolveMacOSLocalAppHostLaunch({
      ...fixture,
      argv: fixture.argv.map((value) => value.startsWith('--nimi-local-app-main=')
        ? `--nimi-local-app-main=${copiedMain}`
        : value),
    }), /local-app-host-launch-untrusted/u);
    await rm(profile, { recursive: true, force: true });
    await symlink(root, profile);
    assert.throws(() => resolveMacOSLocalAppHostLaunch(fixture), /local-app-host-launch-untrusted/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
