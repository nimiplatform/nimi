import { nimiAppVitePlugin } from '../lib/vite-plugin.mjs';

export async function webPluginConfig({ root, env, serve = true, release = false, credentialMode }) {
  const plugin = nimiAppVitePlugin({ root, env: { ...env, NIMI_APP_CARRIER: 'web' }, release, credentialMode });
  const command = serve ? 'serve' : 'build';
  const config = await plugin.config({ root, server: { middlewareMode: serve } }, { command, mode: release ? 'web-release' : 'web' });
  return { ...config, plugins: [plugin] };
}
