import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT_UPDATE_POLICY } from '../../config/product-update-policy.mjs';
import { validateProductReleaseAdmission } from '../lib/product-release-assets.mjs';
import { readProductPublishSource } from '../lib/product-release-publish.mjs';

const producers = {
  windows: ['build-windows-production.yml', 'nimi-windows-amd64', 'production-'],
  macos: ['build-macos-production.yml', 'nimi-macos-arm64', 'production-'],
  ready: ['release-product.yml', 'nimi-product-ready', ''],
};

// An artifact ID pins the accepted bytes. Only a successful run of the
// corresponding main workflow can supply them to a signing or publishing job.
function producerRun(kind, id, source, read) {
  if (!/^[1-9]\d*$/u.test(id)) throw Error(`Missing or invalid ${kind} artifact ID`);
  const [workflow, prefix, realm] = producers[kind];
  const artifact = read(`artifacts/${id}`);
  const runId = artifact.workflow_run?.id;
  const attempt = artifact.name?.match(/-(\d+)-(?:production-)?[0-9a-f]{40}$/u)?.[1];
  if (String(artifact.id) !== id || artifact.expired !== false || !/^sha256:[a-f0-9]{64}$/u.test(artifact.digest)
    || !Number.isSafeInteger(runId) || !attempt || artifact.name !== `${prefix}-${runId}-${attempt}-${realm}${source}`) {
    throw Error(`Invalid or expired ${kind} artifact for ${source}`);
  }
  const run = read(`runs/${runId}/attempts/${attempt}`);
  if (run.head_repository?.full_name !== PRODUCT_UPDATE_POLICY.repository || run.head_branch !== 'main'
    || run.path !== `.github/workflows/${workflow}` || run.event !== 'workflow_dispatch'
    || run.head_sha !== artifact.workflow_run.head_sha || run.conclusion !== 'success') {
    throw Error(`Unexpected ${kind} producer for artifact ${id}`);
  }
  return runId;
}

export function resolveProductArtifacts(inputs, version, read) {
  const { source_sha: source, windows_artifact_id: windows, macos_artifact_id: macos,
    ready_artifact_id: ready, release_admission: admission, publish } = inputs;
  if (publish) {
    if (windows || macos || admission) throw Error('Publish only the reviewed ready artifact without new inputs');
    return { ready: producerRun('ready', ready, source, read) };
  }
  if (ready || !admission || !windows || !macos) throw Error('Preparation requires both installer artifacts and one admission');
  validateProductReleaseAdmission(JSON.parse(admission), { version, sourceRevision: source });
  return { windows: producerRun('windows', windows, source, read), macos: producerRun('macos', macos, source, read) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.GITHUB_REF !== 'refs/heads/main' || process.env.GITHUB_REPOSITORY !== PRODUCT_UPDATE_POLICY.repository) {
    throw Error('Use the product release workflow on the main branch of the platform repository');
  }
  const inputs = JSON.parse(process.env.RELEASE_INPUTS);
  const { version } = readProductPublishSource(inputs.source_sha);
  const runs = resolveProductArtifacts(inputs, version, resource => JSON.parse(execFileSync(
    'gh', ['api', `repos/${PRODUCT_UPDATE_POLICY.repository}/actions/${resource}`], { encoding: 'utf8' },
  )));
  for (const [kind, runId] of Object.entries(runs)) appendFileSync(process.env.GITHUB_OUTPUT, `${kind}=${runId}\n`);
}
