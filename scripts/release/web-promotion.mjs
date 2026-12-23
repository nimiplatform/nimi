import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OFFICIAL_PORTAL_REPOSITORY = 'nimiplatform/nimi';
export const PORTAL_TAG_PATTERN = /^portal\/v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
export const DEPLOYMENT_UUID_PATTERN = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;

// Initial cutover markers permanently excluded from automated or manual re-deployment.
export const EXCLUDED_HISTORICAL_PORTAL_TAGS = new Set(['portal/v1.0.0']);
export const EXCLUDED_HISTORICAL_COMMIT_PREFIXES = ['c2ed680d38b9', '4ac87f17b46d']; // pragma: allowlist secret

export function parsePortalTag(tag) {
  const match = PORTAL_TAG_PATTERN.exec(String(tag ?? '').trim());
  if (!match) {
    throw new Error(`Invalid portal release tag "${String(tag ?? '')}". Expected exact portal/vX.Y.Z SemVer.`);
  }
  return {
    tag: match[0],
    version: `${match[1]}.${match[2]}.${match[3]}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function comparePortalSemver(leftVersion, rightVersion) {
  const parseVer = (v) => {
    const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(String(v).trim());
    if (!m) throw new Error(`Invalid SemVer "${String(v)}"`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const [la, lb, lc] = parseVer(leftVersion);
  const [ra, rb, rc] = parseVer(rightVersion);
  if (la !== ra) return la - ra;
  if (lb !== rb) return lb - rb;
  return lc - rc;
}

export function readCreativeWebLock(repoRoot = process.cwd()) {
  const lockFile = path.join(repoRoot, 'config/creative-public-web.json');
  if (!existsSync(lockFile)) return null;
  return JSON.parse(readFileSync(lockFile, 'utf8'));
}

export function assertComposedProductionLock(lock, { creativeArchiveOverride = '' } = {}) {
  if (creativeArchiveOverride) {
    throw new Error('Production Web promotion cannot use an unpinned creative_archive_url override');
  }
  if (!lock || Number(lock.schema ?? 0) < 2 || lock.mode !== 'composed') {
    throw new Error(
      `Portal release requires config/creative-public-web.json schema>=2 and mode="composed" (current: schema=${String(lock?.schema ?? 'missing')}, mode=${String(lock?.mode ?? 'missing')}) so legacy Landing or unpinned builds are never deployed`,
    );
  }
  const url = lock.creative?.archiveUrl;
  if (
    typeof url !== 'string' ||
    !/^https:\/\/github\.com\/nimiplatform\/nimi-creative\/releases\/download\/(?:web\/v\d+\.\d+\.\d+|web%2Fv\d+\.\d+\.\d+)\/web-v\d+\.\d+\.\d+\.tar\.gz$/u.test(
      url,
    )
  ) {
    throw new Error(
      `Portal release requires an immutable Creative GitHub Release asset URL (.../releases/download/web/vX.Y.Z/web-vX.Y.Z.tar.gz), got: ${String(url ?? 'null')}`,
    );
  }
  if (/\/releases\/latest(?:\/|$)/iu.test(url)) {
    throw new Error('Portal release must never consume mutable /releases/latest/ URLs');
  }
  if (typeof lock.creative?.archiveSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(lock.creative.archiveSha256)) {
    throw new Error('Portal release requires a 64-hex creative.archiveSha256 in config/creative-public-web.json');
  }
  if (lock.schema !== undefined && Number(lock.schema) >= 2) {
    if (typeof lock.creative?.candidateTreeSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(lock.creative.candidateTreeSha256)) {
      throw new Error('Portal release (schema >= 2) requires a 64-hex creative.candidateTreeSha256');
    }
    if (typeof lock.creative?.sourceRevision !== 'string' || !/^[0-9a-f]{40}$/u.test(lock.creative.sourceRevision)) {
      throw new Error('Portal release (schema >= 2) requires a 40-hex creative.sourceRevision');
    }
    if (typeof lock.creative?.routesSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(lock.creative.routesSha256)) {
      throw new Error('Portal release (schema >= 2) requires a 64-hex creative.routesSha256');
    }
  }
}

export function evaluatePortalReleaseAdmission({
  repository = OFFICIAL_PORTAL_REPOSITORY,
  event,
  refType = '',
  refName = '',
  dispatchTag = '',
  deployTarget = 'verify-only',
  rollbackDeploymentId = '',
  headSha,
  tagSha,
  securitySha = '',
  isMainAncestor = false,
  lock,
  productionApprovalEnabled = false,
  previewEnabled = false,
}) {
  if (repository !== OFFICIAL_PORTAL_REPOSITORY) {
    throw new Error(`Portal deployment is restricted to ${OFFICIAL_PORTAL_REPOSITORY} (got ${String(repository)})`);
  }
  if (!['push', 'workflow_dispatch'].includes(event)) {
    throw new Error(`Unsupported portal workflow event "${String(event)}". Routine branch pushes, PRs, and release events must not deploy.`);
  }

  const trimmedRollback = String(rollbackDeploymentId ?? '').trim();
  const trimmedDispatchTag = String(dispatchTag ?? '').trim();

  if (trimmedRollback) {
    if (event !== 'workflow_dispatch') {
      throw new Error('Portal rollback is permitted only via explicit workflow_dispatch');
    }
    if (trimmedDispatchTag) {
      throw new Error('Specify either portal_tag or rollback_deployment_id, never both');
    }
    if (!DEPLOYMENT_UUID_PATTERN.test(trimmedRollback)) {
      throw new Error(`Invalid rollback_deployment_id "${trimmedRollback}"; exact Cloudflare Pages production UUID required`);
    }
    if (!productionApprovalEnabled) {
      throw new Error('Portal production rollback is blocked until protected environment variable PORTAL_PRODUCTION_ENABLED=true is configured');
    }
    return {
      mode: 'rollback',
      deployTarget: 'rollback',
      rollbackDeploymentId: trimmedRollback,
      portalTag: null,
      portalVersion: null,
      sourceSha: headSha || null,
    };
  }

  let effectiveTag = '';
  let effectiveTarget = deployTarget;
  if (event === 'push') {
    if (refType && refType !== 'tag') {
      throw new Error('Ordinary branch pushes must never run the portal deployment workflow');
    }
    effectiveTag = String(refName ?? '').trim();
    effectiveTarget = 'production';
  } else {
    if (!['verify-only', 'preview', 'production'].includes(deployTarget)) {
      throw new Error(`Invalid deploy_target "${String(deployTarget)}"`);
    }
    effectiveTag = trimmedDispatchTag;
  }

  const parsed = parsePortalTag(effectiveTag);
  if (EXCLUDED_HISTORICAL_PORTAL_TAGS.has(parsed.tag) || comparePortalSemver(parsed.version, '1.0.0') <= 0) {
    throw new Error(
      `Tag ${parsed.tag} marks the already-live baseline deployment and is permanently excluded from automated or manual deployment`,
    );
  }

  if (!/^[0-9a-f]{40}$/u.test(headSha ?? '') || !/^[0-9a-f]{40}$/u.test(tagSha ?? '')) {
    throw new Error('Resolved HEAD SHA and annotated tag target SHA must be exact 40-hex commits');
  }
  if (headSha !== tagSha) {
    throw new Error(`Checked-out HEAD (${headSha}) does not match tag ${parsed.tag} target (${tagSha})`);
  }
  if (EXCLUDED_HISTORICAL_COMMIT_PREFIXES.some((prefix) => headSha.startsWith(prefix))) {
    throw new Error(`Historical pre-guard commit ${headSha} is permanently excluded from portal deployment`);
  }
  if (securitySha && securitySha !== headSha) {
    throw new Error(`Security-verified SHA (${securitySha}) does not match portal release SHA (${headSha})`);
  }
  if (!isMainAncestor) {
    throw new Error(`Tag ${parsed.tag} commit ${headSha} is not reachable on origin/main`);
  }

  assertComposedProductionLock(lock);

  if (effectiveTarget === 'production' && !productionApprovalEnabled) {
    throw new Error(
      'Portal production deployment is blocked until protected environment portal-production has required reviewers and PORTAL_PRODUCTION_ENABLED=true',
    );
  }
  if (effectiveTarget === 'preview' && !previewEnabled) {
    throw new Error('Portal preview upload is disabled (set PORTAL_PREVIEW_ENABLED=true when cloud preview is authorized)');
  }

  return {
    mode: 'release',
    deployTarget: effectiveTarget,
    portalTag: parsed.tag,
    portalVersion: parsed.version,
    sourceSha: headSha,
    rollbackDeploymentId: null,
  };
}

export function resolveGitAdmissionInputs({ portalTag, repoRoot = process.cwd() }) {
  const git = (args) =>
    execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    }).trim();
  git(['fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  git(['fetch', 'origin', `+refs/tags/${portalTag}:refs/tags/${portalTag}`]);
  const headSha = git(['rev-parse', '--verify', 'HEAD']);
  const tagSha = git(['rev-parse', '--verify', `refs/tags/${portalTag}^{commit}`]);
  let isMainAncestor = false;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', tagSha, 'refs/remotes/origin/main'], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
    isMainAncestor = true;
  } catch {
    isMainAncestor = false;
  }
  return { headSha, tagSha, isMainAncestor };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rollbackDeploymentId = (process.env.ROLLBACK_DEPLOYMENT_ID || '').trim();
  const event = process.env.GITHUB_EVENT_NAME || '';
  const refName = process.env.GITHUB_REF_NAME || '';
  const dispatchTag = (process.env.INPUT_PORTAL_TAG || '').trim();
  const candidateTag = event === 'push' ? refName : dispatchTag;
  const repoRoot = process.cwd();

  let headSha = process.env.SOURCE_SHA || '';
  let tagSha = process.env.TAG_SHA || '';
  let isMainAncestor = process.env.IS_MAIN_ANCESTOR === 'true';

  if (!rollbackDeploymentId && candidateTag) {
    // Fail fast on malformed or excluded baseline tags before running git fetch
    const parsed = parsePortalTag(candidateTag);
    if (EXCLUDED_HISTORICAL_PORTAL_TAGS.has(parsed.tag) || comparePortalSemver(parsed.version, '1.0.0') <= 0) {
      throw new Error(
        `Tag ${parsed.tag} marks the already-live baseline deployment and is permanently excluded from automated or manual deployment`,
      );
    }
    if (!headSha || !tagSha) {
      const resolved = resolveGitAdmissionInputs({ portalTag: parsed.tag, repoRoot });
      headSha = resolved.headSha;
      tagSha = resolved.tagSha;
      isMainAncestor = resolved.isMainAncestor;
    }
  }

  const decision = evaluatePortalReleaseAdmission({
    repository: process.env.GITHUB_REPOSITORY || OFFICIAL_PORTAL_REPOSITORY,
    event,
    refType: process.env.GITHUB_REF_TYPE || '',
    refName,
    dispatchTag,
    deployTarget: process.env.INPUT_DEPLOY_TARGET || 'verify-only',
    rollbackDeploymentId,
    headSha,
    tagSha,
    securitySha: process.env.SECURITY_SHA || '',
    isMainAncestor,
    lock: readCreativeWebLock(repoRoot),
    productionApprovalEnabled: process.env.PORTAL_PRODUCTION_ENABLED === 'true',
    previewEnabled: process.env.PORTAL_PREVIEW_ENABLED === 'true',
  });

  console.log(JSON.stringify(decision, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      [
        `mode=${decision.mode}`,
        `deploy_target=${decision.deployTarget}`,
        `portal_tag=${decision.portalTag || ''}`,
        `portal_version=${decision.portalVersion || ''}`,
        `source_sha=${decision.sourceSha || ''}`,
      ].join('\n') + '\n',
    );
  }
}
