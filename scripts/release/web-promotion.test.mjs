import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  evaluatePortalReleaseAdmission,
  readCreativeWebLock,
  resolveGitAdmissionInputs,
} from './web-promotion.mjs';

test('Portal release admission resolves annotated tags on origin/main, binds securitySha, and rejects side-branch or baseline tags', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-web-promotion-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = path.join(root, 'upstream');
  const runner = path.join(root, 'runner');
  mkdirSync(upstream);
  const git = (...args) => execFileSync('git', args, { cwd: upstream, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'CI Test');
  git('config', 'user.email', 'ci@example.invalid');

  const validLock = {
    schema: 2,
    mode: 'composed',
    creative: {
      tag: 'web/v1.0.0',
      sourceRevision: 'a'.repeat(40),
      archiveUrl: 'https://github.com/nimiplatform/nimi-creative/releases/download/web/v1.0.0/web-v1.0.0.tar.gz',
      archiveSha256: 'b'.repeat(64),
      candidateTreeSha256: 'c'.repeat(64),
      routesSha256: 'e'.repeat(64),
      fileCount: 2649,
    },
  };

  function commit(file, contents = file) {
    const target = path.join(upstream, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
    git('add', file);
    git('-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.git/hooks', 'commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  }

  commit('config/creative-public-web.json', JSON.stringify(validLock, null, 2));
  const releaseSha = commit('apps/web/src/account-main.tsx');
  git('-c', 'tag.gpgsign=false', 'tag', '-a', 'portal/v1.0.1', '-m', 'Portal v1.0.1', releaseSha);

  // Side branch tag NOT on main
  git('checkout', '-qb', 'feature/unmerged');
  const sideSha = commit('apps/web/src/side.ts');
  git('-c', 'tag.gpgsign=false', 'tag', '-a', 'portal/v1.0.2', '-m', 'Portal v1.0.2', sideSha);
  git('checkout', '-q', 'main');

  git('clone', '--quiet', upstream, runner);
  execFileSync('git', ['checkout', '-q', releaseSha], { cwd: runner });

  const resolved = resolveGitAdmissionInputs({ portalTag: 'portal/v1.0.1', repoRoot: runner });
  assert.equal(resolved.headSha, releaseSha);
  assert.equal(resolved.tagSha, releaseSha);
  assert.equal(resolved.isMainAncestor, true);

  const lock = readCreativeWebLock(runner);
  const admitted = evaluatePortalReleaseAdmission({
    event: 'push',
    refType: 'tag',
    refName: 'portal/v1.0.1',
    headSha: resolved.headSha,
    tagSha: resolved.tagSha,
    securitySha: releaseSha,
    isMainAncestor: resolved.isMainAncestor,
    lock,
    productionApprovalEnabled: true,
  });
  assert.equal(admitted.mode, 'release');
  assert.equal(admitted.deployTarget, 'production');
  assert.equal(admitted.sourceSha, releaseSha);

  // Mismatched securitySha fails closed
  assert.throws(
    () =>
      evaluatePortalReleaseAdmission({
        event: 'push',
        refType: 'tag',
        refName: 'portal/v1.0.1',
        headSha: resolved.headSha,
        tagSha: resolved.tagSha,
        securitySha: sideSha,
        isMainAncestor: true,
        lock,
        productionApprovalEnabled: true,
      }),
    /Security-verified SHA/u,
  );

  // Baseline portal/v1.0.0 permanently excluded
  assert.throws(
    () =>
      evaluatePortalReleaseAdmission({
        event: 'push',
        refType: 'tag',
        refName: 'portal/v1.0.0',
        headSha: releaseSha,
        tagSha: releaseSha,
        isMainAncestor: true,
        lock,
        productionApprovalEnabled: true,
      }),
    /permanently excluded/u,
  );

  // Side-branch tag fails mainline ancestry check
  execFileSync('git', ['fetch', 'origin', '+refs/tags/portal/v1.0.2:refs/tags/portal/v1.0.2'], { cwd: runner });
  execFileSync('git', ['checkout', '-q', sideSha], { cwd: runner });
  const sideResolved = resolveGitAdmissionInputs({ portalTag: 'portal/v1.0.2', repoRoot: runner });
  assert.equal(sideResolved.isMainAncestor, false);
  assert.throws(
    () =>
      evaluatePortalReleaseAdmission({
        event: 'push',
        refType: 'tag',
        refName: 'portal/v1.0.2',
        headSha: sideResolved.headSha,
        tagSha: sideResolved.tagSha,
        isMainAncestor: sideResolved.isMainAncestor,
        lock,
        productionApprovalEnabled: true,
      }),
    /not reachable on origin\/main/u,
  );

  // Unreachable origin fails closed
  execFileSync('git', ['remote', 'set-url', 'origin', path.join(root, 'unavailable')], { cwd: runner });
  assert.throws(() => resolveGitAdmissionInputs({ portalTag: 'portal/v1.0.1', repoRoot: runner }));
});
