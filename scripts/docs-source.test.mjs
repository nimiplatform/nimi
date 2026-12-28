import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { detectCiScope } from './detect-ci-scope.mjs';
import { checkDocsSources, selectDocsReview } from './lib/docs-source.mjs';
import { selectCiScope } from './lib/ci-scope.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nimi-doc-sources-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
  write('.nimi/spec/runtime/sample.authority.yaml', 'format: nimicoding.authority/v2\nunits:\n  - id: rule.example.active\n    kind: rule\n  - id: rule.example.retired\n    kind: rule\n    lifecycle: removed\n');
  write('sdks/package.json', '{}');
  write('kit/auth/android/Plugin.java', '// native owner');
  const metadata = { authority: ['rule.example.active'], sources: ['sdks/package.json', 'kit/auth/android'] };
  const page = meta => `<!-- nimi-docs: ${JSON.stringify(meta)} -->\n# Guide\n\n## Source Basis\n\n- [Source](https://github.com/nimiplatform/nimi/blob/main/sdks/package.json)\n`;
  write('docs/start/web.md', page(metadata)); write('docs/zh/start/web.md', page(metadata));
  return { root, write, page, metadata };
}

test('deleted Source Basis target reports the reader page even without metadata', t => {
  const f = fixture(t);
  f.write('docs/voice.md', '# Voice\n\n## Source Basis\n\n- [Source](https://github.com/nimiplatform/nimi/blob/main/deleted/voice.tsx)\n');
  assert.deepEqual(checkDocsSources(f.root).errors, ['docs/voice.md:5: missing source deleted/voice.tsx']);
});
test('missing and retired authority links fail with an exact page and ID', t => {
  const f = fixture(t);
  for (const id of ['rule.example.missing', 'rule.example.retired']) {
    f.write('docs/start/web.md', f.page({ ...f.metadata, authority: [id] }));
    assert.throws(() => checkDocsSources(f.root), error => error.message.includes('docs/start/web.md') && error.message.includes(id));
  }
});
test('public export, native source and authority-only changes select both languages, unrelated code does not', t => {
  const f = fixture(t);
  for (const file of ['sdks/package.json', 'kit/auth/android/Plugin.java', '.nimi/spec/runtime/sample.authority.yaml']) {
    const targets = selectDocsReview(f.root, [file]);
    assert.deepEqual(targets, ['docs/start/web.md', 'docs/zh/start/web.md']);
    assert.equal(selectCiScope([file], { docsReviewTargets: targets }).docs_changed, true);
  }
  assert.deepEqual(selectDocsReview(f.root, ['runtime/internal/unrelated.go']), []);
});
test('locale mapping drift is visible without enforcing literal translation', t => {
  const f = fixture(t); f.write('docs/zh/start/web.md', f.page({ ...f.metadata, sources: ['sdks/package.json'] }));
  assert.match(checkDocsSources(f.root).errors.join('\n'), /Chinese counterpart/);
});
test('repository escape and malformed metadata fail closed', t => {
  const f = fixture(t); f.write('docs/start/web.md', f.page({ ...f.metadata, sources: ['../outside'] }));
  assert.throws(() => checkDocsSources(f.root), /path leaves repository/);
  f.write('docs/start/web.md', f.page({ authority: 'rule.example.active', sources: [] }));
  assert.throws(() => checkDocsSources(f.root), /string array/);
});
test('external sources are not declared broken and missing included code is detected', t => {
  const f = fixture(t);
  f.write('docs/code.md', '# Code\n\n<<< ../examples/missing.ts\n\n## Source Basis\n\n- [Realm](https://github.com/example/realm/blob/main/spec.md)\n');
  assert.deepEqual(checkDocsSources(f.root).errors, ['docs/code.md:3: missing source examples/missing.ts']);
});

test('the CI detector selects docs for a source-only commit using page bindings', t => {
  const f = fixture(t);
  const git = args => execFileSync('git', args, { cwd: f.root, encoding: 'utf8' }).trim();
  git(['init', '-q']);
  const commit = message => {
    git(['add', '.']);
    git(['-c', 'user.name=Docs Test', '-c', 'user.email=docs@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.git/hooks', 'commit', '-qm', message]);
    return git(['rev-parse', 'HEAD']);
  };
  const baseSha = commit('baseline');
  f.write('sdks/package.json', '{"exports":{"./remote":"./remote.js"}}');
  const headSha = commit('public entry');
  const result = detectCiScope({ repoRoot: f.root, eventName: 'push', baseSha, headSha });
  assert.equal(result.docs_changed, true);
  assert.deepEqual(selectDocsReview(f.root, ['sdks/package.json']), ['docs/start/web.md', 'docs/zh/start/web.md']);
});

test('layout: home pages are exempt from mandatory Source Basis while still checking includes and metadata', t => {
  const f = fixture(t);
  f.write('examples/sample.ts', '// #region hello\nexport const ok = true;\n// #endregion hello\n');
  f.write('docs/index.md', '---\nlayout: home\nhero:\n  name: Nimi\n---\n\n<<< ../examples/sample.ts#hello\n');
  f.write('docs/zh/index.md', '---\nlayout: "home"\nhero:\n  name: Nimi\n---\n\nWelcome.\n');
  assert.deepEqual(checkDocsSources(f.root).errors, []);

  // Still checks nimi-docs sources and <<< includes on a layout: home page.
  f.write('docs/index.md', '---\nlayout: home\n---\n\n<!-- nimi-docs: {"authority":["rule.example.active"],"sources":["missing/file.ts"]} -->\n<<< ../examples/missing.ts\n');
  f.write('docs/zh/index.md', '---\nlayout: home\n---\n\n<!-- nimi-docs: {"authority":["rule.example.active"],"sources":["missing/file.ts"]} -->\n');
  assert.deepEqual(checkDocsSources(f.root).errors, [
    'docs/index.md:1: missing source missing/file.ts',
    'docs/index.md:6: missing source examples/missing.ts',
    'docs/zh/index.md:1: missing source missing/file.ts',
  ]);
});

test('non-home pages missing Source Basis fail even if layout: home appears in body prose', t => {
  const f = fixture(t);
  f.write('docs/guide.md', '# Guide\n\nlayout: home\n');
  assert.deepEqual(checkDocsSources(f.root).errors, ['docs/guide.md: missing Source Basis']);
});

test('VitePress snippet #region includes verify matching start and end region markers', t => {
  const f = fixture(t);
  f.write('examples/sdk/demo.ts', [
    '// #region control',
    'export const control = 1;',
    '// #endregion control',
    '// #region unclosed',
    'export const unclosed = 2;',
  ].join('\n') + '\n');
  f.write('examples/sdk/demo.py', '# region py-demo\nVALUE = 1\n# endregion py-demo\n');
  f.write('docs/ok.md', [
    '# OK',
    '',
    '<<< ../examples/sdk/demo.ts#control{1} [Control]',
    '<<< ../examples/sdk/demo.py#py-demo',
    '',
    '## Source Basis',
    '',
    '- [Demo](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/demo.ts)',
  ].join('\n') + '\n');
  assert.deepEqual(checkDocsSources(f.root).errors, []);

  f.write('docs/bad.md', [
    '# Bad',
    '',
    '<<< ../examples/sdk/demo.ts#nonexistent',
    '<<< ../examples/sdk/demo.ts#unclosed',
    '<<< ../examples/sdk/missing.ts#control',
    '',
    '## Source Basis',
    '',
    '- [Demo](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/demo.ts)',
  ].join('\n') + '\n');
  assert.deepEqual(checkDocsSources(f.root).errors, [
    'docs/bad.md:3: missing snippet region #nonexistent in examples/sdk/demo.ts',
    'docs/bad.md:4: missing snippet region #unclosed in examples/sdk/demo.ts',
    'docs/bad.md:5: missing source examples/sdk/missing.ts',
  ]);
});

test('snippet checks follow rendered includes, ignoring fenced examples and rejecting directories', t => {
  const f = fixture(t);
  f.write('docs/demo.ts', '// #region ok\nconst demo = 1;\n// #endregion ok\n');
  f.write('docs/guide.md', [
    '# Snippets',
    '```md',
    '<<< ./not-included.ts#demo',
    '```',
    '<<< @/demo.ts#ok',
    '  <<< ./demo.ts#missing',
    '<<< ../sdks',
    '## Source Basis',
    '',
    '- [SDK](https://github.com/nimiplatform/nimi/blob/main/sdks/package.json)',
  ].join('\n'));
  assert.deepEqual(checkDocsSources(f.root).errors, [
    'docs/guide.md:6: missing snippet region #missing in docs/demo.ts',
    'docs/guide.md:7: snippet source is not a file sdks',
  ]);
});

test('unrendered LaTeX math in prose fails while currency, shell variables and code blocks pass', t => {
  const f = fixture(t);
  f.write('docs/allowed.md', [
    '# Pricing and Shell',
    '',
    'Plans start at $100 or range from $10 to $20 ($10/$20, $10-$20).',
    'Config lives under $HOME, $HOME/$USER, and ${HOME}/${USER}.',
    'Inline code allows `$N \\times N$` and ``$$E = mc^2$$``.',
    'Escaped dollars \\$N \\times N\\$ are literal prose.',
    '',
    '```tex',
    '$N \\times N$',
    '$$',
    'E = mc^2',
    '$$',
    '```',
    '',
    '## Source Basis',
    '',
    '- [SDK](https://github.com/nimiplatform/nimi/blob/main/sdks/package.json)',
  ].join('\n') + '\n');
  assert.deepEqual(checkDocsSources(f.root).errors, []);

  f.write('docs/math.md', [
    '# Matrix',
    '',
    'Avoid an $N \\times N$ integration matrix in prose.',
    'Also avoid display blocks:',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    'Costs $10 for $O(N^2)$ work.',
    '',
    '## Source Basis',
    '',
    '- [SDK](https://github.com/nimiplatform/nimi/blob/main/sdks/package.json)',
  ].join('\n') + '\n');
  assert.deepEqual(checkDocsSources(f.root).errors, [
    'docs/math.md:3: unrendered LaTeX math $N \\times N$',
    'docs/math.md:6: unrendered LaTeX math $$ E = mc^2 $$',
    'docs/math.md:10: unrendered LaTeX math $O(N^2)$',
  ]);
});

test('repository CLI refuses a missing engineering basis even with no local Docs pages', t => {
  const f = fixture(t);
  fs.rmSync(path.join(f.root, 'docs'), { recursive: true, force: true });
  for (const name of ['check-docs-source.mjs', 'lib/docs-source.mjs']) {
    f.write('scripts/' + name, fs.readFileSync(new URL(name, import.meta.url)));
  }
  const command = () => execFileSync(process.execPath, ['scripts/check-docs-source.mjs'], {
    cwd: f.root, stdio: 'pipe', encoding: 'utf8',
  });
  assert.throws(command, (error) => error.status === 1 && error.stderr.includes('Missing config/docs-engineering-basis.json'));
  f.write('config/docs-engineering-basis.json', JSON.stringify({ schemaVersion: 1, topics: [] }));
  assert.throws(command, /invalid engineering docs basis manifest/u);
  f.write('config/docs-engineering-basis.json', JSON.stringify({
    schemaVersion: 1,
    topics: [{ topic: 'sdk', authority: ['rule.example.active'], sources: ['sdks/package.json'] }],
  }));
  assert.match(command(), /1 topics, 1 authority-mapped/u);
});

test('topic-level engineering docs basis validates authority, sources, examples and selects review topics without docs/', t => {
  const f = fixture(t);
  fs.rmSync(path.join(f.root, 'docs'), { recursive: true, force: true });
  f.write('PHILOSOPHY.md', '# Philosophy\n\n## Core {#thesis}\n');
  f.write('examples/sdk/sample.ts', '// #region init\nexport const ok = true;\n// #endregion init\n');
  f.write('config/docs-engineering-basis.json', JSON.stringify({
    schemaVersion: 1,
    motherTexts: ['PHILOSOPHY.md'],
    topics: [
      {
        topic: 'sdk/runtime-client',
        mapped: true,
        authority: ['rule.example.active'],
        sources: ['sdks/package.json', 'kit/auth/android'],
        examples: [{ file: 'examples/sdk/sample.ts', regions: ['init'] }],
      },
      { topic: 'source-only', mapped: true, sources: ['PHILOSOPHY.md'], legacyDocsPaths: ['docs/legacy.md'] },
    ],
  }, null, 2));

  const valid = checkDocsSources(f.root);
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.topics, 2);
  assert.equal(valid.mappedTopics, 1);
  assert.deepEqual(selectDocsReview(f.root, ['PHILOSOPHY.md']), ['source-only']);
  assert.deepEqual(selectDocsReview(f.root, ['docs/legacy.md']), ['source-only']);
  assert.deepEqual(selectDocsReview(f.root, ['kit/auth/android/Plugin.java']), ['sdk/runtime-client']);
  assert.deepEqual(selectDocsReview(f.root, ['examples/sdk/sample.ts']), ['sdk/runtime-client']);
  assert.equal(selectCiScope(['.nimi/spec/runtime/sample.authority.yaml'], { docsReviewTargets: ['sdk/runtime-client'] }).remote_clients_changed, true);

  // An untracked document from the retired workspace must not change the gate or CI scope.
  f.write('docs/orphan.md', '# Retired page without source bindings');
  assert.deepEqual(checkDocsSources(f.root), valid);
  assert.deepEqual(selectDocsReview(f.root, ['examples/sdk/sample.ts']), ['sdk/runtime-client']);

  // Missing snippet region in basis fails closed
  f.write('config/docs-engineering-basis.json', JSON.stringify({
    schemaVersion: 1,
    motherTexts: ['PHILOSOPHY.md'],
    topics: [
      {
        topic: 'sdk/runtime-client',
        mapped: true,
        authority: ['rule.example.active'],
        sources: ['sdks/package.json'],
        examples: [{ file: 'examples/sdk/sample.ts', regions: ['missing-region'] }],
      },
    ],
  }, null, 2));
  assert.deepEqual(checkDocsSources(f.root).errors, [
    'config/docs-engineering-basis.json#sdk/runtime-client: missing snippet region #missing-region in examples/sdk/sample.ts',
  ]);
});
