import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stageMacSourceSupervisor } from '../lib/mac-source-supervisor.mjs';

test(
  'macOS Home preserves the running supervisor and stages changed bytes after exit',
  { skip: process.platform !== 'darwin' },
  async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-supervisor-stage-'));
    const target = path.join(root, 'supervisor');
    const built = path.join(root, 'built');
    let child;
    try {
      copyFileSync('/bin/sleep', built);
      stageMacSourceSupervisor(pathToFileURL(built), pathToFileURL(target));
      const identity = statSync(target).ino;
      child = spawn(target, ['45']);
      await once(child, 'spawn');
      stageMacSourceSupervisor(pathToFileURL(built), pathToFileURL(target));
      assert.equal(statSync(target).ino, identity);
      copyFileSync('/bin/echo', built);
      assert.throws(
        () =>
          stageMacSourceSupervisor(pathToFileURL(built), pathToFileURL(target)),
        /Stop the running source Nimi Home/,
      );
      assert.equal(statSync(target).ino, identity);
      const exited = once(child, 'exit');
      child.kill();
      await exited;
      child = undefined;
      stageMacSourceSupervisor(pathToFileURL(built), pathToFileURL(target));
      assert.ok(readFileSync(target).equals(readFileSync(built)));
      assert.notEqual(statSync(target).ino, identity);
    } finally {
      child?.kill();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  'building the App native package leaves the Home deployment alone',
  { skip: process.platform !== 'darwin' || process.arch !== 'arm64' },
  () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-app-native-owner-'));
    try {
      const crate = path.join(root, 'kit/shell/protected-local-node');
      const release = path.join(crate, 'target/release');
      const target = path.join(
        root,
        '.nimi/local/imp3/runtime-local-development/nimi-app-supervisor',
      );
      const script = path.join(crate, 'scripts/build-darwin-arm64-package.mjs');
      const modules = path.join(root, 'apps/desktop/node_modules/electron');
      for (const dir of [
        release,
        path.dirname(target),
        path.dirname(script),
        modules,
        path.join(crate, 'npm/darwin-arm64'),
      ])
        mkdirSync(dir, { recursive: true });
      copyFileSync(
        new URL(
          '../../../../kit/shell/protected-local-node/scripts/build-darwin-arm64-package.mjs',
          import.meta.url,
        ),
        script,
      );
      writeFileSync(
        path.join(modules, 'index.js'),
        'module.exports = process.execPath;',
      );
      writeFileSync(target, 'active supervisor');
      const original = statSync(target).ino;
      writeFileSync(
        path.join(release, 'nimi-app-supervisor'),
        'new supervisor',
      );
      const dylib = path.join(
        release,
        'libnimi_shell_protected_local_node.dylib',
      );
      const compiled = spawnSync(
        '/usr/bin/cc',
        ['-dynamiclib', '-x', 'c', '-', '-o', dylib],
        { input: 'int fixture(void){return 1;}', encoding: 'utf8' },
      );
      assert.equal(compiled.status, 0, compiled.stderr);
      // The fixture already has both Cargo outputs. Exercise the actual package
      // entry and OS install-name tool without rebuilding the Rust dependency tree.
      const cargo = path.join(root, 'cargo');
      writeFileSync(cargo, '#!/bin/sh\nexit 0\n');
      chmodSync(cargo, 0o755);
      const packaged = spawnSync(
        process.execPath,
        [script, '--source-local-development'],
        {
          env: {
            ...process.env,
            PATH: root + path.delimiter + process.env.PATH,
          },
          encoding: 'utf8',
        },
      );
      assert.equal(packaged.status, 0, packaged.stderr);
      assert.equal(readFileSync(target, 'utf8'), 'active supervisor');
      assert.equal(statSync(target).ino, original);
      assert.ok(
        existsSync(
          path.join(crate, 'npm/darwin-arm64/nimi_shell_protected_local.node'),
        ),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
