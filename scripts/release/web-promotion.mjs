import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webBuildInputsChanged } from '../lib/ci-scope.mjs';

export function readCreativeWebLock(repoRoot = process.cwd()) {
  const lockFile = path.join(repoRoot, 'config/creative-public-web.json');
  if (!existsSync(lockFile)) return null;
  return JSON.parse(readFileSync(lockFile, 'utf8'));
}

export function assertComposedProductionLock(lock, { creativeArchiveOverride = '' } = {}) {
  if (creativeArchiveOverride) {
    throw new Error('Production Web promotion cannot use an unpinned creative_archive_url override');
  }
  if (!lock || lock.mode !== 'composed') {
    throw new Error(
      `Production Web promotion requires config/creative-public-web.json mode="composed" (current: ${String(lock?.mode ?? 'missing')}) so legacy Landing is never promoted`,
    );
  }
  if (typeof lock.creative?.archiveUrl !== 'string' || !/^https:\/\/.+/iu.test(lock.creative.archiveUrl)) {
    throw new Error('Production Web promotion requires a pinned https:// creative.archiveUrl in config/creative-public-web.json');
  }
  if (typeof lock.creative?.archiveSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(lock.creative.archiveSha256)) {
    throw new Error('Production Web promotion requires a 64-hex creative.archiveSha256 in config/creative-public-web.json');
  }
}

export function canPromoteWebBuild({
  event,
  sourceSha,
  securitySha,
  stage = 'production',
  creativeArchiveOverride = '',
  repoRoot = process.cwd(),
}) {
  if (!['push', 'workflow_dispatch'].includes(event)) throw new Error('Unsupported Web promotion event');
  if (!/^[a-f0-9]{40}$/u.test(sourceSha ?? '') || sourceSha !== securitySha) {
    throw new Error('Web build and successful security checks must identify the same commit');
  }
  if (stage === 'production') {
    assertComposedProductionLock(readCreativeWebLock(repoRoot), { creativeArchiveOverride });
  }
  const git = args => execFileSync('git', args, {
    cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  });
  git(['fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  const main = git(['rev-parse', '--verify', 'refs/remotes/origin/main']).trim();
  git(['merge-base', '--is-ancestor', sourceSha, main]);
  if (event === 'workflow_dispatch') return true;
  const paths = git(['diff', '--name-only', '--no-renames', '-z', sourceSha, main]).split('\0').filter(Boolean);
  return !webBuildInputsChanged(paths);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const current = canPromoteWebBuild({
    event: process.env.GITHUB_EVENT_NAME,
    sourceSha: process.env.SOURCE_SHA,
    securitySha: process.env.SECURITY_SHA,
    stage: process.env.PROMOTION_STAGE || 'production',
    creativeArchiveOverride: process.env.CREATIVE_ARCHIVE_URL || '',
  });
  if (!current) console.log('A newer main revision changed the Web build inputs. Skipping deployment promotion.');
  appendFileSync(process.env.GITHUB_OUTPUT, `current=${current}\n`);
}
