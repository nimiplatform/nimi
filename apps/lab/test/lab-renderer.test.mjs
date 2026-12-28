import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';
import { labRendererOrigin } from '../src-electron/lab-renderer.ts';

test('Lab accepts the one supervised loopback origin declared for its native development entry', () => {
  const manifest = parse(readFileSync(new URL('../nimi.app.yaml', import.meta.url), 'utf8'));
  const origin = manifest.local_development.electron.renderer_origin;
  const flag = '--nimi-dev-renderer-url';
  const argument = flag + '=' + origin;
  assert.equal(labRendererOrigin(['--remote-debugging-port=9335', argument]), origin);
  for (const args of [[], [flag], [flag, argument], [argument, argument]]) {
    assert.throws(() => labRendererOrigin(args));
  }
  for (const value of ['', 'file:///index.html', 'https://example.invalid', 'http://example.invalid:1468',
    'http://localhost', 'http://127.0.0.1:0', 'http://user@127.0.0.1:1468',
    origin + '/other', origin + '?next', origin + '#route']) {
    assert.throws(() => labRendererOrigin([flag + '=' + value]));
  }
});
