import assert from 'node:assert/strict';
import fs, { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { publishBuildOutput } from './build-output-publisher.mjs';

function buildFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nimi-build-output-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const stage = path.join(root, 'staging');
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dist, 'old.js'), 'previous');
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, 'new.js'), 'current');
  return { root, dist, stage };
}

test('publishing replaces the output and enables bounded native retries for previous output cleanup', t => {
  const { root, dist, stage } = buildFixture(t);
  const cleanup = t.mock.method(fs, 'rmSync');
  publishBuildOutput(stage, dist);

  assert.deepEqual(fs.readdirSync(root), ['dist']);
  assert.deepEqual(fs.readdirSync(dist), ['new.js']);
  const [previous, options] = cleanup.mock.calls[0].arguments;
  assert.match(path.basename(previous), /^\.dist\.previous-/);
  assert.equal(options.recursive, true);
  assert.ok(Number.isInteger(options.maxRetries) && options.maxRetries > 0);
});

test('a persistent cleanup failure is reported without undoing the published output', t => {
  const { dist, stage } = buildFixture(t);
  const error = Object.assign(new Error('directory not empty'), { code: 'ENOTEMPTY' });
  t.mock.method(fs, 'rmSync', () => { throw error; });

  assert.throws(() => publishBuildOutput(stage, dist), error);
  assert.deepEqual(fs.readdirSync(dist), ['new.js']);
});

test('failure to move staging into place restores the previous output', t => {
  const { root, dist, stage } = buildFixture(t);
  rmSync(stage, { recursive: true });

  assert.throws(() => publishBuildOutput(stage, dist), { code: 'ENOENT' });
  assert.deepEqual(fs.readdirSync(root), ['dist']);
  assert.deepEqual(fs.readdirSync(dist), ['old.js']);
});
