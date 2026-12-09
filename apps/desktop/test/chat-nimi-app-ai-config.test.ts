import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { desktopNimiAppAIConfigQueryKey } from '../src/shell/renderer/features/chat/chat-nimi-app-ai-config.js';

test('Desktop App AIConfig cache identity preserves one exact appId', () => {
  assert.deepEqual(desktopNimiAppAIConfigQueryKey('acme.widget'), [
    'app-ai-config',
    'acme.widget',
  ]);
  assert.throws(() => desktopNimiAppAIConfigQueryKey(''));
  assert.throws(() => desktopNimiAppAIConfigQueryKey(' acme.widget '));
});

test('Desktop App AIConfig hooks resolve the exact App through the first-party semantic client', async () => {
  const source = await readFile(new URL(
    '../src/shell/renderer/features/chat/chat-nimi-app-ai-config.ts',
    import.meta.url,
  ), 'utf8');

  assert.match(source, /accountProduct\(\)\.appAIConfig\(appId\)/u);
  assert.doesNotMatch(source, /accountProduct\(\)\.aiConfig/u);
  assert.match(source, /Mutation results acknowledge committed\/current config/u);
  assert.match(source, /staleTime:\s*0/u);
  assert.match(source, /refetchOnMount:\s*'always'/u);
  assert.match(source, /refetchOnWindowFocus:\s*'always'/u);
  assert.doesNotMatch(source, /result\.outcome === 'committed'[\s\S]*invalidateQueries/u);
});
