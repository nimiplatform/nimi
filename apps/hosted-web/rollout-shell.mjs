import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  clearCanaryPlatformShell,
  cloudflareStore,
  promoteCanaryPlatformShell,
  publishPlatformShell,
  rollbackPlatformShell,
} from './publish.mjs';

// Serialized by the hosted-web-shell production concurrency group.
export async function rolloutShell(store, { action, expected, version, slugs = '', bundleDir }) {
  const { results: [state] } = await store.query('SELECT * FROM platform_shell_state WHERE singleton=1');
  if (!state || state.active_version !== expected || version === expected) {
    throw new Error('Unexpected active Shell or unchanged target');
  }
  if (action === 'promote' || action === 'clear') {
    if (state.canary_version !== version) throw new Error('Staged Shell does not match target');
    return action === 'promote'
      ? promoteCanaryPlatformShell(store, { expectedVersion: version })
      : clearCanaryPlatformShell(store);
  }
  if (state.canary_version !== null) throw new Error('Resolve the existing canary first');
  switch (action) {
    case 'upgrade-legacy':
      if (state.active_agent_digest !== null) throw new Error('Expected a migrated two-script Shell');
      return publishPlatformShell(bundleDir, version, store);
    case 'canary': {
      const canarySlugs = slugs.split(',').map((slug) => slug.trim());
      for (const slug of canarySlugs) {
        const { results } = await store.query(
          'SELECT slug FROM products WHERE slug=? AND source_active=1 AND blocked=0 AND active_version IS NOT NULL',
          slug,
        );
        if (!results.length) throw new Error('Expected an active hosted App for canary');
      }
      return publishPlatformShell(bundleDir, version, store, { canary: true, canarySlugs });
    }
    case 'rollback':
      return rollbackPlatformShell(version, store, { bundleDir, expectedActiveVersion: expected });
    default:
      throw new Error('Unknown Shell rollout action');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ACTION, EXPECTED, VERSION, SLUGS, RUNNER_TEMP } = process.env;
  await rolloutShell(cloudflareStore(process.env), {
    action: ACTION, expected: EXPECTED, version: VERSION, slugs: SLUGS,
    bundleDir: path.join(RUNNER_TEMP, 'package/dist/browser'),
  });
}
