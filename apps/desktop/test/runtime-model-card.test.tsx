import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { defaultSchema } from 'rehype-sanitize';
import { ModelCardMarkdown, modelCardBody, modelCardUrl } from '../src/shell/renderer/features/runtime-config/runtime-config-model-card';
import { InstallPlanPanel, ModelInstallAction } from '../src/shell/renderer/features/runtime-config/runtime-config-page-recommend';
import type { NimiRuntimeLocalInstallPlanDescriptor } from '@nimiplatform/sdk/runtime';

(globalThis as { React?: typeof React }).React = React;
const baseUrl = 'https://huggingface.co/org/model/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/';

test('the header owns the install action while the panel keeps plan details and re-review after a failed attempt', async () => {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: {} });
  const plan = {
    planId: 'previously-reviewed', modelId: 'org/model', repo: 'org/model', revision: 'revision',
    entry: 'model.gguf', files: ['model.gguf'], warnings: [], installAvailable: true,
  } as unknown as NimiRuntimeLocalInstallPlanDescriptor;
  const buttonsOf = (html: string) => [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
    .map((match) => ({ attributes: match[1]!, label: match[2]!.replace(/<[^>]*>/g, '') }));

  const headerHtml = renderToStaticMarkup(<I18nextProvider i18n={i18n}><ModelInstallAction
    installed={false} installable plan={plan} busy={false} runtimeWritesDisabled={false}
    onReview={() => {}} onInstall={() => {}} onOpenLocalAssets={() => {}}
  /></I18nextProvider>);
  assert.ok(buttonsOf(headerHtml).some((button) => button.label === 'Download and install' && !button.attributes.includes('disabled=""')));

  const panelHtml = renderToStaticMarkup(<I18nextProvider i18n={i18n}><InstallPlanPanel
    installed={false} installable plan={plan} error="Install plan expired" busy={false} onReview={() => {}}
  /></I18nextProvider>);
  assert.ok(buttonsOf(panelHtml).some((button) => button.label === 'Review install' && !button.attributes.includes('disabled=""')));
  assert.match(panelHtml, /Install plan expired/);
});

test('the header install entry stays visible before review and the panel stays hidden until there is detail', async () => {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: {} });
  const headerHtml = renderToStaticMarkup(<I18nextProvider i18n={i18n}><ModelInstallAction
    installed={false} installable plan={null} busy={false} runtimeWritesDisabled={false}
    onReview={() => {}} onInstall={() => {}} onOpenLocalAssets={() => {}}
  /></I18nextProvider>);
  assert.match(headerHtml, /Review install/);
  const panelHtml = renderToStaticMarkup(<I18nextProvider i18n={i18n}><InstallPlanPanel
    installed={false} installable plan={null} error="" busy={false} onReview={() => {}}
  /></I18nextProvider>);
  assert.equal(panelHtml, '');
});

test('an installed model offers the downloaded inventory from the header instead of the panel', async () => {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: {} });
  const headerHtml = renderToStaticMarkup(<I18nextProvider i18n={i18n}><ModelInstallAction
    installed installable plan={null} busy={false} runtimeWritesDisabled={false}
    onReview={() => {}} onInstall={() => {}} onOpenLocalAssets={() => {}}
  /></I18nextProvider>);
  assert.match(headerHtml, /Open Downloaded/);
  const panelHtml = renderToStaticMarkup(<I18nextProvider i18n={i18n}><InstallPlanPanel
    installed installable plan={null} error="" busy={false} onReview={() => {}}
  /></I18nextProvider>);
  assert.equal(panelHtml, '');
});

test('a checked component cannot present a ready plan or start a standalone installation', async () => {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: {} });
  const plan = { installAvailable: false, files: [], warnings: [], reasonCode: 'AI_LOCAL_MANIFEST_INVALID' } as unknown as NimiRuntimeLocalInstallPlanDescriptor;
  const html = renderToStaticMarkup(<I18nextProvider i18n={i18n}>
    <ModelInstallAction installed={false} installable plan={plan} busy={false} runtimeWritesDisabled={false}
      onReview={() => {}} onInstall={() => {}} onOpenLocalAssets={() => {}} />
    <InstallPlanPanel installed={false} installable={false} plan={plan} error="" busy={false}
      onReview={() => {}} onImport={() => {}} />
  </I18nextProvider>);
  assert.doesNotMatch(html, /Install plan ready|Download and install/);
  assert.match(html, /manualImportHint/);
  assert.match(html, /Open Model Library Import/);
});

test('install plan panel discloses host recipe compatibility warnings before download', async () => {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: {} });
  const sd1Plan = {
    installAvailable: true,
    entry: 'DreamShaper_8_pruned.safetensors',
    repo: 'Lykon/DreamShaper',
    revision: 'a'.repeat(40),
    files: ['DreamShaper_8_pruned.safetensors'],
    totalSizeBytes: 2132625894,
    warnings: ['WARN_NO_HOST_RECIPE_SD1'],
  } as unknown as NimiRuntimeLocalInstallPlanDescriptor;
  const sd1Html = renderToStaticMarkup(<I18nextProvider i18n={i18n}>
    <InstallPlanPanel installed={false} installable plan={sd1Plan} error="" busy={false} onReview={() => {}} />
  </I18nextProvider>);
  assert.match(sd1Html, /No SD 1\.x recipe on this host/);
  assert.match(sd1Html, /cannot generate images in Lab/);

  const communityPlan = {
    source: 'huggingface',
    installAvailable: true,
    entry: 'Qwen3-ASR-0.6B-Q8_0.gguf',
    repo: 'ggml-org/Qwen3-ASR-0.6B-GGUF',
    revision: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: ['Qwen3-ASR-0.6B-Q8_0.gguf'],
    totalSizeBytes: 700000000,
    warnings: ['WARN_COMMUNITY_RECIPE_COMPATIBILITY_UNVERIFIED'],
  } as unknown as NimiRuntimeLocalInstallPlanDescriptor;
  const communityHtml = renderToStaticMarkup(<I18nextProvider i18n={i18n}>
    <InstallPlanPanel installed={false} installable plan={communityPlan} error="" busy={false} onReview={() => {}} />
  </I18nextProvider>);
  assert.match(communityHtml, /Checked when creating a configuration/);
  assert.match(communityHtml, /verifies the download with SHA-256/);
  assert.match(communityHtml, /publisher, model templates, and outputs are unreviewed/);
  assert.match(communityHtml, /suggested system command/);
  const indexPlan = { ...communityPlan, source: 'model-index', warnings: [] };
  const renderIndexed = (matched?: boolean) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>
    <InstallPlanPanel installed={false} installable plan={indexPlan} hostRecipeMatched={matched} error="" busy={false} onReview={() => {}} />
  </I18nextProvider>);
  assert.match(renderIndexed(), /Compatibility has not been checked/);
  assert.match(renderIndexed(true), /Supported by the selected recipe/);
  assert.match(renderIndexed(true), /publisher, model templates, and outputs are unreviewed/);
  assert.doesNotMatch(sd1Html, /community publisher/);
});

test('model card preserves document content while hiding metadata and resolving repository assets', () => {
  const markdown = '---\nlicense: apache-2.0\n---\n# Model\n\n![Diagram](./assets/model.png)\n\n[Instructions](docs/usage.md)\n\n| Model | Score |\n| --- | --- |\n| A | 42 |\n\n<details><summary>Example</summary><p>Content</p><img src="./chart.png" /></details>\n\n```python\nprint("hello")\n```';
  const html = renderToStaticMarkup(<ModelCardMarkdown markdown={markdown} baseUrl={baseUrl} />);
  assert.ok(!html.includes('license: apache'));
  assert.ok(html.includes('<h1 id="user-content-model">Model</h1>'));
  assert.ok(html.includes(baseUrl + 'assets/model.png'));
  assert.ok(html.includes(baseUrl + 'chart.png'));
  assert.ok(html.includes('/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/docs/usage.md'));
  assert.ok(html.includes('<table'));
  assert.ok(html.includes('<details>'));
  assert.ok(html.includes('<summary>Example</summary>'));
  assert.ok(html.includes('language-python'));
  assert.equal(modelCardBody('---\r\nlicense: mit\r\n---\r\nIntro'), 'Intro');
});

test('model card sanitizes executable repository HTML and resolves anchors', () => {
  const html = renderToStaticMarkup(<ModelCardMarkdown markdown={'<script>alert(1)</script>\n\n<img src="./chart.png" onerror="alert(1)" />\n\n[Unsafe](javascript:alert%281%29)'} baseUrl={baseUrl} />);
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('onerror'));
  assert.ok(!html.includes('javascript:'));
  assert.equal(modelCardUrl('#model', baseUrl, false), '#user-content-model');
  assert.equal(
    modelCardUrl('https://huggingface.co/org/model/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/chart.png', baseUrl, true),
    'https://huggingface.co/org/model/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/chart.png',
  );
  assert.equal(modelCardUrl('https://huggingface.co/org/model/blob/main/chart.png', baseUrl, true), '');
});

test('model card blocks picture/source srcSet bypasses and non-pinned or external image URLs without mutating defaultSchema', () => {
  const markdown = [
    '<picture><source srcSet="https://attacker.example/pic.png"><img src=""></picture>',
    '',
    '![ext](https://attacker.example/ext.png)',
    '',
    '![other](https://huggingface.co/other/repo/resolve/main/a.png)',
    '',
    '<img src="./assets/model.png" srcSet="https://attacker.example/2x.png 2x" longDesc="https://attacker.example/desc" alt="Pinned Diagram" />',
  ].join('\n');
  const html = renderToStaticMarkup(<ModelCardMarkdown markdown={markdown} baseUrl={baseUrl} />);

  // (a) <picture>, <source>, srcSet, and longDesc are completely stripped; no external img leaks.
  assert.doesNotMatch(html, /<picture\b/i);
  assert.doesNotMatch(html, /<source\b/i);
  assert.doesNotMatch(html, /\bsrcset=/i);
  assert.doesNotMatch(html, /\blongdesc=/i);
  assert.ok(!html.includes('attacker.example'));
  assert.ok(!html.includes('other/repo'));

  // (b) Third-party and cross-repo images degrade to alt text without rendering <img>.
  const imgTags = [...html.matchAll(/<img\b[^>]*>/gi)].map((match) => match[0]);
  assert.equal(imgTags.length, 1);
  assert.ok(imgTags[0]!.includes(baseUrl + 'assets/model.png'));
  assert.ok(html.includes('<span>ext</span>'));
  assert.ok(html.includes('<span>other</span>'));

  // Direct modelCardUrl checks for traversal, cross-repo, unpinned revision, HTTP, and empty targets.
  assert.equal(modelCardUrl('./assets/model.png', baseUrl, true), baseUrl + 'assets/model.png');
  assert.equal(modelCardUrl('https://attacker.example/ext.png', baseUrl, true), '');
  assert.equal(modelCardUrl('https://huggingface.co/other/repo/resolve/main/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('https://huggingface.co/other/repo/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('https://huggingface.co/org/model/resolve/main/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('http://huggingface.co/org/model/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('https://user@huggingface.co/org/model/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('../../../../other/repo/resolve/main/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('../main/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('./%2e%2e/%2e%2e/other/repo/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('./assets/%2f..%2fsecret.png', baseUrl, true), '');
  assert.equal(modelCardUrl('./assets/..%5csecret.png', baseUrl, true), '');
  assert.equal(modelCardUrl('', baseUrl, true), '');
  assert.equal(modelCardUrl('./', baseUrl, true), '');
  assert.equal(modelCardUrl('./chart.png', 'https://huggingface.co/org/model/resolve/main/', true), '');
  assert.equal(modelCardUrl('./assets/model.png', 'https://attacker.example/org/model/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/', true), '');

  // Imported rehype-sanitize defaultSchema remains unmutated.
  assert.ok(defaultSchema.tagNames?.includes('picture'));
  assert.ok(defaultSchema.tagNames?.includes('source'));
  assert.ok(defaultSchema.attributes?.source?.includes('srcSet'));
  assert.ok(defaultSchema.attributes?.img?.includes('longDesc'));
});

test('model card allows safe HTTPS cdn-uploads.huggingface.co images while rejecting unsafe variants', () => {
  const cdnImage = 'https://cdn-uploads.huggingface.co/production/uploads/6502a0d5/benchmark.png';
  assert.equal(modelCardUrl(cdnImage, baseUrl, true), cdnImage);

  const html = renderToStaticMarkup(<ModelCardMarkdown markdown={`![Benchmark](${cdnImage})`} baseUrl={baseUrl} />);
  const imgTags = [...html.matchAll(/<img\b[^>]*>/gi)].map((match) => match[0]);
  assert.equal(imgTags.length, 1);
  assert.ok(imgTags[0]!.includes(`src="${cdnImage}"`));

  // Unsafe cdn-uploads variants remain rejected.
  assert.equal(modelCardUrl('http://cdn-uploads.huggingface.co/production/uploads/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('https://user@cdn-uploads.huggingface.co/production/uploads/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl('https://cdn-uploads.huggingface.co/', baseUrl, true), '');
  assert.equal(modelCardUrl('https://cdn-uploads.huggingface.co/production/uploads/%2e%2e/secret.png', baseUrl, true), '');
  assert.equal(modelCardUrl('https://cdn-uploads.huggingface.co.attacker.example/production/uploads/a.png', baseUrl, true), '');
  assert.equal(modelCardUrl(cdnImage, 'https://huggingface.co/org/model/resolve/main/', true), '');
});

test('HF tables immediately after a list render as tables without changing code examples', () => {
  const table = '| Model | Score |\n| --- | --- |\n| A | 42 |';
  const markdown = '- View the notebooks.\n' + table;
  const html = renderToStaticMarkup(<ModelCardMarkdown markdown={markdown} baseUrl={baseUrl} />);
  assert.ok(html.includes('<table'));
  assert.ok(html.includes('</ul>'));
  const fenced = '```markdown\n' + markdown + '\n```';
  assert.equal(modelCardBody(fenced), fenced);
});

test('market filters and user ordering preserve exact candidates and source order', async () => {
  const { filterModelMarketRows } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-recommend');
  const rows = [
    { offerRef: 'offer-z', title: 'Zulu', author: 'One', license: 'MIT', downloads: 50, totalSizeBytes: 300 },
    { offerRef: 'offer-a', title: 'Alpha', author: 'Two', license: 'MIT', downloads: 100, totalSizeBytes: 200 },
    { offerRef: 'offer-b', title: 'Beta', author: 'One', license: 'Apache-2.0', downloads: 10 },
  ];
  assert.deepEqual(filterModelMarketRows(rows, 'author:One', 'license:MIT', 'default'), [rows[0]]);
  assert.deepEqual(filterModelMarketRows(rows, 'all', 'all', 'downloads').map((row) => row.offerRef), ['offer-a', 'offer-z', 'offer-b']);
  assert.deepEqual(filterModelMarketRows(rows, 'all', 'all', 'size').map((row) => row.offerRef), ['offer-a', 'offer-z', 'offer-b']);
  assert.deepEqual(rows.map((row) => row.offerRef), ['offer-z', 'offer-a', 'offer-b']);
});

test('market logos credit a quantization to its base model maker and keep a monogram for unknown makers', async () => {
  const { ModelMakerLogo, modelMakerOrg } = await import('../src/shell/renderer/features/runtime-config/runtime-config-model-market-detail');
  const quantizedTags = ['gguf', 'base_model:Qwen/Qwen3-Coder-30B-A3B-Instruct', 'base_model:quantized:Qwen/Qwen3-Coder-30B-A3B-Instruct'];
  assert.equal(modelMakerOrg('unsloth', quantizedTags), 'Qwen');
  assert.equal(modelMakerOrg('RunDiffusion', ['base_model:finetune:stabilityai/stable-diffusion-xl-base-1.0']), 'RunDiffusion');
  assert.equal(modelMakerOrg(' ornith-ai ', []), 'ornith-ai');
  assert.equal(modelMakerOrg(undefined), '');

  const logo = renderToStaticMarkup(<ModelMakerLogo author="unsloth" tags={quantizedTags} />);
  assert.match(logo, /aria-label="Qwen"/);
  assert.doesNotMatch(logo, /title="Qwen"/);
  assert.match(logo, /data-model-maker-logo="qwen-color"/);
  assert.match(logo, /<svg /);
  const monogram = renderToStaticMarkup(<ModelMakerLogo author="ornith-ai" tags={[]} />);
  assert.doesNotMatch(monogram, /data-model-maker-logo|<svg/);
  assert.match(monogram, />OA<\/span>/);
  assert.equal(renderToStaticMarkup(<ModelMakerLogo />), '');
});
