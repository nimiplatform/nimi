import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

test('an ordinary Avatar Runtime consumer bundles with the RTC SDK unavailable', async () => {
  const kit = JSON.parse(await readFile(new URL('../../../kit/package.json', import.meta.url), 'utf8'));
  assert.equal(kit.dependencies['aliyun-rtc-sdk'], undefined);
  assert.equal(kit.peerDependenciesMeta['aliyun-rtc-sdk'].optional, true);
  const result = await build({
    stdin: {
      contents: "export * from '@nimiplatform/kit/features/avatar/runtime';",
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    metafile: true,
    external: ['@nimiplatform/sdk', '@nimiplatform/sdk/*'],
    plugins: [{
      name: 'rtc-unavailable',
      setup(builder) {
        builder.onResolve({ filter: /^aliyun-rtc-sdk(?:\/|$)/ }, () => ({
          errors: [{ text: 'The consumer has not installed the optional RTC SDK' }],
        }));
      },
    }],
  });
  assert.ok(result.outputFiles[0].text.length > 0);
  assert.ok(!Object.keys(result.metafile.inputs).some(path => path.includes('visual-presentation')));
});
