import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Official Cubism Web Framework 5-r.5. Core and the WebGL shaders already
// ship in Avatar's public assets. Only the matching Framework source is needed.
const frameworkRevision = '198a3769c26ca3d7b600e932590433badd392edd'; // pragma: allowlist secret -- public Live2D release commit
const frameworkRepository = 'https://github.com/Live2D/CubismWebFramework.git';
const cacheParent = fileURLToPath(new URL('../.cache/cubism-web-framework/', import.meta.url));
const entry = 'live2dcubismframework.ts';

export const CUBISM_WEB_FRAMEWORK_CACHE_ROOT = path.join(cacheParent, frameworkRevision);

export async function ensureCubismFrameworkCache(): Promise<void> {
  const installedEntry = path.join(CUBISM_WEB_FRAMEWORK_CACHE_ROOT, entry);
  if (existsSync(installedEntry)) return;

  await mkdir(cacheParent, { recursive: true });
  const staging = await mkdtemp(path.join(cacheParent, '.prepare-'));
  try {
    const options = { cwd: staging, stdio: 'inherit' } as const;
    execFileSync('git', ['init', '--quiet'], options);
    execFileSync('git', ['fetch', '--quiet', '--depth=1', '--no-tags', frameworkRepository, frameworkRevision], options);
    execFileSync('git', ['checkout', '--quiet', frameworkRevision, '--', 'src'], options);
    const source = path.join(staging, 'src');
    await access(path.join(source, entry));
    try {
      await rename(source, CUBISM_WEB_FRAMEWORK_CACHE_ROOT);
    } catch (error) {
      // A concurrent test or renderer build can publish the same revision.
      if (!existsSync(installedEntry)) throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
