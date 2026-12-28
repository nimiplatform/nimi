import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

for (const [filename, token] of [
  ['deploy-web.yml', 'CLOUDFLARE_PAGES_API_TOKEN'],
  ['deploy-install-gateway.yml', 'CLOUDFLARE_WORKERS_API_TOKEN'],
]) {
  const text = readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), 'utf8');
  const workflow = parse(text);
  test(`${filename}: build has no production secret and deploy consumes its immutable artifact on another runner`, () => {
    assert.doesNotMatch(JSON.stringify(workflow.env ?? {}), /secrets\./u);
    assert.doesNotMatch(JSON.stringify(workflow.jobs.build), /secrets\./u);
    if (workflow.jobs.admit) {
      assert.doesNotMatch(JSON.stringify(workflow.jobs.admit), /secrets\./u);
    }
    const deployJobs = filename === 'deploy-web.yml'
      ? [workflow.jobs.preview, workflow.jobs['deploy-production']]
      : [workflow.jobs.deploy];
    const uploaded = workflow.jobs.build.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    assert.ok(uploaded);
    assert.equal(workflow.jobs.build.outputs.artifact_id, `\${{ steps.${uploaded.id}.outputs.artifact-id }}`);
    for (const deployJob of deployJobs) {
      assert.ok(deployJob);
      assert.ok([deployJob.needs].flat().includes('build'));
      const downloaded = deployJob.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
      assert.ok(downloaded);
      assert.equal(downloaded.with['artifact-ids'], '${{ needs.build.outputs.artifact_id }}');
      assert.equal(downloaded.with['run-id'], undefined);
      assert.equal(downloaded.with.repository, undefined);
    }
    const pnpm = workflow.jobs.build.steps.find(step => step.uses?.startsWith('pnpm/action-setup@'));
    assert.ok(pnpm);
    assert.equal(pnpm.with?.version, undefined, 'Use the selected source packageManager pin, including historical releases');
  });

  test(`${filename}: credentials exist only on upload/verification steps, after CLI preparation`, () => {
    assert.doesNotMatch(text, /secrets\.CLOUDFLARE_API_TOKEN\b/u);
    for (const [name, job] of Object.entries(workflow.jobs)) {
      assert.doesNotMatch(JSON.stringify(job.env ?? {}), /secrets\./u);
      if (job.uses) {
        assert.equal(job.uses, './.github/workflows/security.yml');
        assert.equal(job.secrets, undefined);
        continue;
      }
      if (name === 'build' || name === 'admit') {
        assert.doesNotMatch(JSON.stringify(job), /secrets\./u);
        continue;
      }
      const preparation = job.steps.findIndex(step => /npm install --prefix.*wrangler@4\.127\.1/u.test(step.run || ''));
      for (const [index, step] of job.steps.entries()) {
        if (!JSON.stringify(step).includes('secrets.')) continue;
        assert.equal(step.uses, undefined, 'Actions must not receive a deployment token');
        assert.equal(step.env.CLOUDFLARE_API_TOKEN, `\${{ secrets.${token} }}`);
        assert.doesNotMatch(step.run, /\b(?:npm|pnpm|npx)\b|\b(?:install|test|build)\s*&&/u);
        if (name !== 'rollback') {
          assert.ok(preparation >= 0 && preparation < index, 'Prepare the pinned CLI before injecting a token');
          assert.match(step.run, /cloudflare-cli\/node_modules\/\.bin\/wrangler/u);
        }
      }
      assert.ok(!job.steps.some(step => /pnpm install|pnpm (?:test|build)|with-workspace-surfaces/u.test(step.run || '')));
    }
  });
}

test('Web decouples main pushes from deployment, gates portal/v* tags through protected portal-production, and keeps rollback separate', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/deploy-web.yml', import.meta.url), 'utf8'));
  const ci = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  const security = parse(readFileSync(new URL('../.github/workflows/security.yml', import.meta.url), 'utf8'));
  assert.deepEqual(ci.on.push.branches, ['main']);
  assert.equal(ci.jobs['deploy-web'], undefined, 'ci.yml must never deploy main pushes or PRs');
  assert.equal(workflow.on.workflow_call, undefined, 'deploy-web.yml must not expose workflow_call');
  assert.equal(workflow.on.pull_request, undefined);
  assert.equal(workflow.on.push?.branches, undefined);
  assert.deepEqual(workflow.on.push?.tags, ['portal/v*']);
  assert.equal(security.on.push, undefined);
  assert.equal(ci.jobs['main-security'].with.source_sha, '${{ github.sha }}');
  assert.equal(workflow.jobs.security.with.source_sha, '${{ needs.admit.outputs.source_sha }}');

  assert.deepEqual(workflow.jobs.preview.needs, ['admit', 'build']);
  assert.equal(workflow.jobs['deploy-production'].environment, 'portal-production');
  assert.deepEqual(workflow.jobs['deploy-production'].needs, ['admit', 'build']);
  assert.match(workflow.jobs['deploy-production'].if, /vars\.PORTAL_PRODUCTION_ENABLED == 'true'/u);

  const postApproval = workflow.jobs['deploy-production'].steps.find(step => step.name === 'Re-verify admission after approval');
  assert.ok(postApproval);
  assert.equal(postApproval.run, 'node scripts/release/web-promotion.mjs');

  assert.equal(workflow.jobs.rollback.environment, 'portal-production');
  assert.match(workflow.jobs.rollback.if, /needs\.admit\.outputs\.mode == 'rollback'/u);
  assert.match(workflow.jobs.rollback.if, /vars\.PORTAL_PRODUCTION_ENABLED == 'true'/u);
  assert.doesNotMatch(JSON.stringify(workflow.jobs.rollback), /pnpm|npm install|setup-go|download-artifact|upload-artifact/u);

  for (const jobName of ['preview', 'deploy-production']) {
    for (const step of workflow.jobs[jobName].steps.filter(step => step.env?.CLOUDFLARE_API_TOKEN && /wrangler/u.test(step.run || ''))) {
      assert.match(step.run, /--no-bundle/u);
    }
  }
});

test('Worker publishes the exact uploaded version without reconciling Routes or Custom Domains', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/deploy-install-gateway.yml', import.meta.url), 'utf8'));
  assert.equal(workflow.jobs.build.if, "github.ref == 'refs/heads/main'");
  assert.equal(workflow.jobs.deploy.environment, 'install-gateway-production');
  for (const job of [workflow.jobs.build, workflow.jobs.deploy]) {
    const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout.with.ref, '${{ inputs.commit_sha }}');
  }
  const publication = workflow.jobs.deploy.steps.find(step => step.name === 'Deploy install gateway worker');
  assert.match(publication.run, /versions upload .*--no-bundle --keep-vars/u);
  assert.match(publication.run, /versions deploy "\$VERSION_ID@100%"/u);
  assert.doesNotMatch(publication.run, /\.bin\/wrangler" deploy /u);
});
