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
    assert.ok([workflow.jobs.deploy.needs].flat().includes('build'));
    const uploaded = workflow.jobs.build.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    assert.ok(uploaded);
    const downloaded = workflow.jobs.deploy.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
    assert.equal(downloaded.with['artifact-ids'], '${{ needs.build.outputs.artifact_id }}');
    assert.equal(downloaded.with['run-id'], undefined);
    assert.equal(downloaded.with.repository, undefined);
    assert.equal(workflow.jobs.build.outputs.artifact_id, `\${{ steps.${uploaded.id}.outputs.artifact-id }}`);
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
      if (name === 'build') continue;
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

test('Web previews main pushes, requires manual production promotion and keeps rollback separate', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/deploy-web.yml', import.meta.url), 'utf8'));
  const ci = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  const security = parse(readFileSync(new URL('../.github/workflows/security.yml', import.meta.url), 'utf8'));
  const web = ci.jobs['deploy-web'];
  assert.deepEqual(ci.on.push.branches, ['main']);
  assert.equal(workflow.on.push, undefined);
  assert.equal(security.on.push, undefined);
  assert.deepEqual(web.needs, ['changes', 'main-security']);
  assert.equal(web.with.security_sha, '${{ needs.main-security.outputs.verified_sha }}');
  assert.equal(ci.jobs['main-security'].with.source_sha, '${{ github.sha }}');
  assert.ok(workflow.on.workflow_call.inputs.security_sha.required);
  assert.equal(workflow.jobs['manual-security'].with.source_sha, '${{ needs.build.outputs.source_sha }}');
  const steps = workflow.jobs.deploy.steps;
  const preview = steps.find(step => step.name === 'Deploy and verify preview');
  const admission = steps.find(step => step.id === 'admission');
  const promote = steps.find(step => step.name === 'Deploy the same build to production');
  assert.ok(preview && steps.indexOf(preview) < steps.indexOf(admission));
  assert.ok(steps.indexOf(admission) < steps.indexOf(promote));
  assert.equal(admission.if, "github.event_name == 'workflow_dispatch' && inputs.publish");
  assert.equal(admission.run, 'node scripts/release/web-promotion.mjs');
  assert.equal(admission.env.SOURCE_SHA, '${{ needs.build.outputs.source_sha }}');
  assert.equal(admission.env.SECURITY_SHA, '${{ inputs.security_sha || needs.manual-security.outputs.verified_sha }}');
  assert.equal(promote.if, "steps.admission.outputs.current == 'true'");
  assert.match(workflow.jobs.build.if, /rollback_deployment_id == ''/u);
  assert.match(workflow.jobs.rollback.if, /rollback_deployment_id != ''/u);
  assert.doesNotMatch(JSON.stringify(workflow.jobs.rollback), /pnpm|npm install|setup-go|download-artifact|upload-artifact/u);
  for (const step of workflow.jobs.deploy.steps.filter(step => step.env?.CLOUDFLARE_API_TOKEN)) {
    assert.match(step.run, /--no-bundle/u);
  }
});

test('Worker publishes the exact uploaded version without reconciling Routes or Custom Domains', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/deploy-install-gateway.yml', import.meta.url), 'utf8'));
  const publication = workflow.jobs.deploy.steps.find(step => step.name === 'Deploy install gateway worker');
  assert.match(publication.run, /versions upload .*--no-bundle --keep-vars/u);
  assert.match(publication.run, /versions deploy "\$VERSION_ID@100%"/u);
  assert.doesNotMatch(publication.run, /\.bin\/wrangler" deploy /u);
});
