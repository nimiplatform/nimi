import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runAppAstChecks } from '../lib/app-ast-checks.mjs';
import { validateAppProjectInputs } from '../lib/app-doctor-update.mjs';
import { parseAppManifestV2 } from '../lib/app-manifest-v2.mjs';

function makeProject(files = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'nimi-ast-check-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return dir;
}

function baseManifest(overrides = {}) {
  return parseAppManifestV2({
    schema_version: 2,
    app_id: 'acme.demo',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['managed-web'],
    locales: { en: { display_name: 'Acme Demo', summary: 'Demo app' } },
    surface_tone: 'auto',
    app_access: ['runtime.consume'],
    ai_slots: [
      { slot_id: 'main', capability_contract: 'text.generate', label: 'Main Model', required: true },
    ],
    storage_policy: { kind: 'nimi-mediated-default' },
    ...overrides,
  });
}

test('passes clean @nimiplatform/app-shell starter with third-party relative /api/* fetches (ZERO false positives)', () => {
  const dir = makeProject({
    'index.html': '<!doctype html><html><body><nimi-shell></nimi-shell><nimi-model-pill slot-id="main"></nimi-model-pill></body></html>',
    'src/main.ts': [
      "import { waitForNimiShell } from '@nimiplatform/app-shell';",
      'export async function run() {',
      '  const shell = await waitForNimiShell();',
      "  const res = await fetch('/api/workspaces');",
      "  const events = new EventSource('/api/events');",
      "  const ws = new WebSocket('/api/agent-invocation/123');",
      '  return { shell, res, events, ws };',
      '}',
    ].join('\n'),
  });
  try {
    const result = runAppAstChecks(dir, baseManifest());
    assert.equal(result.ok, true, `unexpected errors: ${result.errors.join('; ')}`);
    assert.equal(result.errors.length, 0);
    assert.equal(result.warnings.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects retired status pills in markup, templates and static element creation with migration guidance', (t) => {
  const files = {
    'index.html': '<NIMI-STATUS-PILL title="A > B"></NIMI-STATUS-PILL>',
    'src/App.vue': '<template><nimi-status-pill :[attrName]="value" @click="open()" /></template>',
    'src/Header.tsx': 'export const Header = () => <nimi-status-pill variant="compact" />;',
    'src/Mixed.tsx': 'export const Header = () => <nimi-status-PILL />;',
    'src/App.jsx': 'export const App = () => <nimi-status-pill></nimi-status-pill>;',
    'src/template.ts': 'export const html = `<nimi-status-pill variant="${variant}"></nimi-status-pill>`;',
    'src/render.js': "el.innerHTML = '<nimi-status-pill></nimi-status-pill>';",
    'src/open.js': "el.innerHTML = '<nimi-status-pill>';",
    'src/fragment.js': "el.innerHTML = 'Status <nimi-status-pill variant=\"compact\">';",
    'src/dom.ts': "document.createElement('nimi-status-pill');",
    'src/dom-key.ts': "window.document['createElement']('nimi-status-pill');",
    'src/react.js': 'React.createElement(`nimi-status-pill`);',
    'src/register.js': "customElements.define('nimi-status-pill', LocalShim);",
    'src/view.d.ts': "declare namespace JSX { interface IntrinsicElements { 'nimi-status-pill': {}; } }",
  };
  const dir = makeProject(files);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { errors } = runAppAstChecks(dir, baseManifest());
  assert.equal(errors.length, Object.keys(files).length, errors.join('\n'));
  for (const file of Object.keys(files)) {
    const error = errors.find(message => message.startsWith(file + ':'));
    assert.match(error, /retired <nimi-status-pill>.*<nimi-shell>.*Nimi Center/u, file);
  }
});

test('rejects retired App Shell status pill exports including aliases and type imports', (t) => {
  const dir = makeProject({
    'src/nimi-app-shell.d.ts': "import type { NimiStatusPillIntrinsicProps as Props } from '@nimiplatform/app-shell';",
    'src/types.ts': "export type { NimiStatusPillVariant } from '@nimiplatform/app-shell';",
    'src/refs.ts': "import type * as api from '@nimiplatform/app-shell'; type Ref = api.NimiStatusPillElement;",
    'src/inline.ts': "type Status = import('@nimiplatform/app-shell').NimiStatusPillElement;",
    'src/main.ts': "const { NimiStatusPillCustomElement: Pill } = await import('@nimiplatform/app-shell/runtime');",
    'src/require.cjs': "const Pill = require('@nimiplatform/app-shell/runtime')['NimiStatusPillCustomElement'];",
    'src/dynamic.ts': "const Pill = (await import('@nimiplatform/app-shell/runtime')).NimiStatusPillCustomElement;",
    'index.html': `<script type="module">import { NimiStatusPillCustomElement } from '@nimiplatform/app-shell/runtime';</script>`,
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { errors } = runAppAstChecks(dir, baseManifest({ carriers: ['native'] }));
  assert.ok(errors.some(message => message.startsWith('src/inline.ts:') && message.includes('NimiStatusPillElement')));
  assert.ok(errors.some(message => message.startsWith('src/refs.ts:') && message.includes('NimiStatusPillElement')));
  for (const file of ['index.html', 'src/main.ts', 'src/require.cjs', 'src/dynamic.ts']) {
    assert.ok(errors.some(message => message.startsWith(file + ':') && message.includes('NimiStatusPillCustomElement')), file);
  }
  for (const suffix of ['IntrinsicProps', 'Variant', 'Element', 'CustomElement']) {
    assert.ok(errors.some(message => message.includes('NimiStatusPill' + suffix) && message.includes('Nimi Center')), errors.join('\n'));
  }
});

test('rejects inline HTML, Vue and aliased React status pill creation', (t) => {
  const files = {
    'index.html': `<script type="module">document.body.append(document.createElement('nimi-status-pill'))</script>`,
    'other.htm': `<script>document.createElement('nimi-status-pill');</script>`,
    'register.html': `<script>customElements.define('nimi-status-pill', LegacyShim);</script>`,
    'src/App.vue': `<script setup>import { h } from 'vue'; const view = h('nimi-status-pill');</script>`,
    'src/view.ts': "import { h as render } from 'vue'; export const view = () => render('nimi-status-pill');",
    'src/namespace.ts': "import * as Vue from 'vue'; Vue.h('nimi-status-pill');",
    'src/react.js': "import { createElement as el } from 'react'; el('nimi-status-pill');",
    'src/common.cjs': "const React = require('react'); React.createElement('nimi-status-pill');",
    'src/destructure.cjs': "const { createElement: h } = require('react'); h('nimi-status-pill');",
    'src/alias.js': "import React from 'react'; const make = React.createElement; make('nimi-status-pill');",
    'src/loop.js': "import { h } from 'vue'; for (const h of list) h('business'); h('nimi-status-pill');",
  };
  const dir = makeProject(files);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { errors } = runAppAstChecks(dir, baseManifest());
  assert.equal(errors.length, Object.keys(files).length, errors.join('\n'));
  for (const file of Object.keys(files)) {
    assert.ok(errors.some(message => message.startsWith(file + ': retired <nimi-status-pill>')), file);
  }
});

test('ignores inactive scripts, prose, and business functions with the same names as element factories', (t) => {
  const dir = makeProject({
    'index.html': [
      "<!-- <script>document.createElement('nimi-status-pill')</script> -->",
      "<textarea>Remove <nimi-status-pill>.</textarea>",
      "<style>.example::before { content: '<nimi-status-pill>'; }</style>",
      `<script type="application/json">{"example":"document.createElement('nimi-status-pill')"}</script>`,
      `<script type="text/plain">document.createElement('nimi-status-pill')</script>`,
      `<script src="./main.js">document.createElement('nimi-status-pill')</script>`,
      `<script>const example = "document.createElement('nimi-status-pill')"; // <nimi-status-pill />\n</script>`,
    ].join('\n'),
    'src/business.ts': "import { h, createElement } from './business'; h('nimi-status-pill'); createElement('nimi-status-pill');",
    'src/comment.vue': "<!-- <script>document.createElement('nimi-status-pill')</script> --><template><main /></template>",
    'src/local.js': "function document() {} document.createElement('nimi-status-pill');",
    'src/registry.js': "function register(customElements) { customElements.define('nimi-status-pill', Widget); }",
    'src/loop.js': "import { h } from 'vue'; for (const h of list) h('nimi-status-pill');",
    'src/alias.ts': "import { createElement as el } from 'react'; function run(el) { el('nimi-status-pill'); }",
    'src/widgets.ts': "import { h } from 'vue'; { const h = describe; h('nimi-status-pill'); } h('nimi-model-pill');",
    'src/helpers.ts': "import { h } from 'vue'; function run() { h('nimi-status-pill'); function h(name) { return name; } }",
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(runAppAstChecks(dir, baseManifest()).errors, []);
});

test('allows Nimi Center, model pills, status pill prose, comments and unrelated components', (t) => {
  const dir = makeProject({
    'index.html': '<!-- <nimi-status-pill /> --><nimi-shell></nimi-shell><nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/View.tsx': [
      "import { NimiStatusPillElement } from './business';",
      '// <nimi-status-pill variant="compact" />',
      "const note = 'Remove the <nimi-status-pill> element';",
      "const example = 'Remove <nimi-status-pill variant=\"compact\"> from the header';",
      "const help = '<nimi-status-pill> is retired.';",
      "const hint = 'Remove <nimi-status-pill /> before upgrading.';",
      "const business = require('./business').NimiStatusPillCustomElement;",
      'const view = <nimi-status-pill-preview />;',
      "document.createElement('business-status-pill');",
      "shell.openCenter({ section: 'account' });",
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(runAppAstChecks(dir, baseManifest()).errors, []);
});

test('hard error on <nimi-model-pill slot=...> in HTML, JSX, template string, and setAttribute', () => {
  const cases = [
    { file: 'index.html', content: '<nimi-model-pill slot="main"></nimi-model-pill>' },
    { file: 'src/App.tsx', content: 'export const App = () => <nimi-model-pill slot="main" />;' },
    { file: 'src/render.ts', content: 'export const html = `<nimi-model-pill slot="main"></nimi-model-pill>`;' },
    { file: 'src/dom.ts', content: "document.querySelector('nimi-model-pill')?.setAttribute('slot', 'main');" },
  ];
  for (const item of cases) {
    const dir = makeProject({ [item.file]: item.content });
    try {
      const result = runAppAstChecks(dir, baseManifest());
      assert.equal(result.ok, false, `expected hard error for ${item.file}`);
      assert.ok(result.errors.some((err) => err.includes('slot-id')), `expected slot-id guidance for ${item.file}: ${result.errors.join('; ')}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('allows standard HTML slot="..." on non-pill elements while enforcing slot-id on <nimi-model-pill>', () => {
  const dir = makeProject({
    'index.html': '<div><span slot="header">Title</span><nimi-model-pill slot-id="main"></nimi-model-pill></div>',
  });
  try {
    const result = runAppAstChecks(dir, baseManifest());
    assert.equal(result.ok, true, result.errors.join('; '));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks importing @nimiplatform/app-shell/runtime in web/managed-web carriers, allows in native', () => {
  const dir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/main.ts': "import '@nimiplatform/app-shell/runtime';\n",
  });
  try {
    for (const carriers of [['web'], ['managed-web'], ['managed-web', 'web']]) {
      const blocked = runAppAstChecks(dir, baseManifest({ carriers }));
      assert.equal(blocked.ok, false, `expected runtime import blocked for ${carriers.join(',')}`);
      assert.ok(blocked.errors.some((err) => err.includes('@nimiplatform/app-shell/runtime')));
    }
    const allowed = runAppAstChecks(dir, baseManifest({ carriers: ['native'] }));
    assert.equal(allowed.ok, true, allowed.errors.join('; '));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks importing @nimiplatform/app-shell/mobile unless carriers includes mobile', () => {
  const dir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/mobile.ts': "import { createMobileNimiAppSession } from '@nimiplatform/app-shell/mobile';\nvoid createMobileNimiAppSession;\n",
  });
  try {
    const blocked = runAppAstChecks(dir, baseManifest({ carriers: ['web'] }));
    assert.equal(blocked.ok, false);
    assert.ok(blocked.errors.some((err) => err.includes('@nimiplatform/app-shell/mobile')));

    const allowed = runAppAstChecks(dir, baseManifest({ carriers: ['mobile'] }));
    assert.equal(allowed.ok, true, allowed.errors.join('; '));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('directs ordinary Apps from Kit management components to the matching Nimi Center section', (t) => {
  const dir = makeProject({
    'src/settings.ts': [
      "import { AppAgentCenterEntry as Entry } from '@nimiplatform/kit/features/agent-center';",
      "export { mountEmbeddedAgentCenter } from '@nimiplatform/kit/features/agent-center/ui';",
      "import { ModelConfigAIConfigSurface } from '@nimiplatform/kit/features/model-config';",
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = baseManifest({ app_access: ['runtime.consume', 'agent.local', 'agent.configure'] });
  const { errors } = runAppAstChecks(dir, manifest);
  assert.equal(errors.length, 3, errors.join('\n'));
  for (const symbol of ['AppAgentCenterEntry', 'mountEmbeddedAgentCenter', 'ModelConfigAIConfigSurface']) {
    const message = errors.find(error => error.includes(symbol));
    assert.ok(message, symbol);
    assert.doesNotMatch(message, /retired/iu);
    const section = symbol === 'ModelConfigAIConfigSurface' ? 'models' : 'agents';
    assert.ok(message.includes(`shell.openCenter({ section: '${section}'`), message);
  }

  writeFileSync(path.join(dir, 'src/settings.ts'), [
    "import { waitForNimiShell } from '@nimiplatform/app-shell';",
    'const shell = await waitForNimiShell();',
    "export const partners = () => shell.openCenter({ section: 'agents' });",
    "export const models = () => shell.openCenter({ section: 'models', slotId: 'main' });",
  ].join('\n'));
  assert.deepEqual(runAppAstChecks(dir, manifest).errors, []);
});

test('keeps the source of Kit namespaces when checking partner management imports', (t) => {
  const blocked = {
    'src/view.tsx': "import * as Kit from '@nimiplatform/kit/features/agent-center'; const view = <Kit.AppAgentCenterEntry />;",
    'src/destructure.ts': "import * as Kit from '@nimiplatform/kit/features/agent-center/ui'; const { mountEmbeddedAgentCenter: mount } = Kit;",
    'src/lazy.ts': "const Kit = await import('@nimiplatform/kit/features/agent-center'); Kit['AppAgentCenterEntry'];",
    'src/async.ts': "import('@nimiplatform/kit/features/agent-center').then(kit => kit.mountEmbeddedAgentCenter);",
    'src/callback.ts': "import('@nimiplatform/kit/features/agent-center').then(({ AppAgentCenterEntry: Entry }) => Entry);",
    'src/load.cjs': "const Kit = require('@nimiplatform/kit/features/agent-center'); Kit.mountEmbeddedAgentCenter;",
    'src/shadow.ts': [
      "import * as Kit from '@nimiplatform/kit/features/agent-center';",
      "async function load() { const Kit = await import('./business'); Kit.mountEmbeddedAgentCenter(); }",
      'const Entry = Kit.AppAgentCenterEntry;',
    ].join('\n'),
  };
  const dir = makeProject({
    ...blocked,
    'src/allowed.ts': [
      "import * as Kit from '@nimiplatform/kit/features/agent-center';",
      "import * as Shell from '@nimiplatform/app-shell';",
      "import * as business from './business';",
      'const { agentCenterLocaleResources } = Kit;',
      'const { AppAgentCenterEntry } = business;',
      'business.mountEmbeddedAgentCenter();',
      'function render(Kit) { return Kit.AppAgentCenterEntry; }',
      "import('@nimiplatform/kit/features/agent-center').then(mod => mod.agentCenterLocaleResources);",
      "import('./business').then(mod => mod.AppAgentCenterEntry);",
      "Shell.waitForNimiShell().then(shell => shell.openCenter({ section: 'agents' }));",
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { errors } = runAppAstChecks(dir, baseManifest());
  assert.equal(errors.length, Object.keys(blocked).length, errors.join('\n'));
  for (const file of Object.keys(blocked)) {
    assert.ok(errors.some(error => error.startsWith(file + ':') && error.includes("section: 'agents'")), file);
  }
  assert.match(errors.find(error => error.startsWith('src/shadow.ts:')), /AppAgentCenterEntry/u);
});

test('blocks all retired legacy Kit/SDK modules, symbols, and nimi-ui-module--lab', () => {
  const retiredSnippets = [
    "import { NimiAppAccessGate } from '@nimiplatform/kit/auth/app';",
    "import { createWebNimiAppSession } from '@nimiplatform/kit/auth/app/web';",
    "import type { NimiAppScope } from '@nimiplatform/kit/core/app-session';",
    "import { x } from '@nimiplatform/sdk/ai-runner';",
    "import { AppModelConfigSurface } from '@nimiplatform/kit/ui';",
    "import { ModelConfigPanel } from '@nimiplatform/kit/features/model-picker';",
    "import { AIConfigRecordControls } from '@nimiplatform/kit/features/model-picker';",
    "import { NimiAppClient, createNimiRuntimePlatformClient } from '@nimiplatform/sdk/app';",
    "import { createNimiVercelProvider } from '@nimiplatform/sdk-adapter-vercel-ai';",
    "const mod = await import('@nimiplatform/kit/auth/app/desktop');",
    "import * as kit from '@nimiplatform/kit/ui'; export const C = kit.ModelConfigPanel;",
    "document.body.classList.add('nimi-ui-module--lab');",
  ];
  for (const snippet of retiredSnippets) {
    const dir = makeProject({
      'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
      'src/legacy.ts': snippet,
    });
    try {
      const result = runAppAstChecks(dir, baseManifest());
      assert.equal(result.ok, false, `expected hard error for retired snippet: ${snippet}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('cross-checks declared ai_slots against optional <nimi-model-pill slot-id="..."> without warning on hub-managed slots', () => {
  const undeclaredDir = makeProject({
    'index.html': '<nimi-model-pill slot-id="vision"></nimi-model-pill>',
  });
  try {
    const res = runAppAstChecks(undeclaredDir, baseManifest());
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((err) => err.includes('undeclared ai_slots entry "vision"')));
  } finally {
    rmSync(undeclaredDir, { recursive: true, force: true });
  }

  // Declared ai_slots without inline <nimi-model-pill> are served automatically by <nimi-shell>'s Nimi Center
  const hubManagedDir = makeProject({
    'index.html': '<nimi-shell></nimi-shell>',
  });
  try {
    const res = runAppAstChecks(hubManagedDir, baseManifest({
      ai_slots: [
        { slot_id: 'main', capability_contract: 'text.generate' },
        { slot_id: 'embed', capability_contract: 'text.embed' },
      ],
    }));
    assert.equal(res.ok, true, res.errors.join('; '));
    assert.equal(res.warnings.some((w) => w.code === 'unused_ai_slot'), false);
  } finally {
    rmSync(hubManagedDir, { recursive: true, force: true });
  }
});

test('warns on surface_tone: dark mismatch with light-only HTML/CSS', () => {
  const dir = makeProject({
    'index.html': '<html data-theme="light"><body><nimi-model-pill slot-id="main"></nimi-model-pill></body></html>',
    'src/styles.css': 'body { color-scheme: light; background: #ffffff; }\n',
  });
  try {
    const res = runAppAstChecks(dir, baseManifest({ surface_tone: 'dark' }));
    assert.equal(res.ok, true, res.errors.join('; '));
    assert.ok(res.warnings.some((w) => w.code === 'surface_tone_mismatch'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validates remote_access.routes allowlist safety (blocks all * wildcards and privileged prefixes; allows same-path HTTP + WS)', () => {
  const forbiddenRoutes = [
    { path: '/*' },
    { path: '/api/*' },
    { path: '/api/chat/*' },
    { path: '/api/*/messages' },
    { path: '/api/chat/**' },
    { path: '/api/chat/a*b' },
    { path: '/api/admin/users' },
    { path: '/api/system/env' },
    { path: '/api/mcp-servers/list' },
    { path: '/api/internal/health' },
    { path: '/__nimi/shell/v1/shell.js' },
    { path: '/api/workspace/:slug/upload-link', methods: ['POST'] },
  ];
  for (const route of forbiddenRoutes) {
    assert.throws(
      () => baseManifest({
        app_access: ['runtime.consume', 'remote.tunnel'],
        remote_access: { mode: 'pc-app-tunnel', routes: [route] },
      }),
      /forbidden|wildcard/iu,
      `expected route rejection for ${route.path}`,
    );
  }

  const valid = baseManifest({
    app_access: ['runtime.consume', 'remote.tunnel'],
    remote_access: {
      mode: 'pc-app-tunnel',
      routes: [
        { path: '/api/workspaces', methods: ['GET', 'POST'] },
        { path: '/api/workspace/:slug/stream-chat', methods: ['POST'] },
        { path: '/api/agent-invocation/:uuid', methods: ['GET'], kind: 'http' },
        { path: '/api/agent-invocation/:uuid', kind: 'websocket' },
      ],
    },
  });
  assert.equal(valid.remote_access.mode, 'pc-app-tunnel');
  assert.equal(valid.remote_access.routes.length, 4);
});

test('hybrid Web follows static Vite aliases independently of replacement casing', (t) => {
  const dir = makeProject({
    'src/main.web.ts': "import '@/session';",
    'src/session.ts': "import '@nimiplatform/app-shell/runtime';",
    'src/browser/session.ts': "import { waitForNimiShell } from '@nimiplatform/app-shell';",
    'vite.web.config.ts': [
      "import path from 'node:path';",
      "const target = path.resolve(import.meta.dirname, 'src', 'browser', 'session.ts');",
      "export default { resolve: { alias: [{ replacement: target, find: '@/session' }] } };",
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = baseManifest({ carriers: ['native', 'web'] });
  assert.deepEqual(runAppAstChecks(dir, manifest).errors, []);
  const aliasMap = "export default { resolve: { alias: { '@/session': './src/browser/session.ts' } } };";
  const config = new Map([['vite.web.config.ts', aliasMap]]);
  assert.deepEqual(runAppAstChecks(dir, manifest, { plannedSources: config }).errors, []);
  const changes = new Map([
    ['src/session.ts', 'export {};'],
    ['src/browser/session.ts', "import '@nimiplatform/app-shell/runtime';"],
    ['vite.web.config.ts', "export default { resolve: { alias: [{ find: /^@\\/session$/, replacement: './src/browser/session.ts' }] } };"],
  ]);
  assert.match(runAppAstChecks(dir, manifest, { plannedSources: changes }).errors.join('\n'), /src\/main\.web\.ts -> src\/browser\/session\.ts/u);
  changes.set('vite.web.config.ts', aliasMap);
  assert.match(runAppAstChecks(dir, manifest, { plannedSources: changes }).errors.join('\n'), /src\/main\.web\.ts -> src\/browser\/session\.ts/u);
});

test('hybrid Web matches Vite directory aliases in declaration order at path boundaries', (t) => {
  const dir = makeProject({
    'src/session.ts': "import '@nimiplatform/app-shell/runtime';",
    'src/browser/index.ts': "import '@nimiplatform/app-shell/runtime';",
    'src/browser/session.ts': 'export {};',
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = baseManifest({ carriers: ['native', 'web'] });
  const check = (entries, specifier = '@/session') => {
    const plannedSources = new Map([
      ['src/main.web.ts', `import '${specifier}';`],
      ['vite.web.config.ts', [
        "import path from 'node:path';",
        "const browser = path.resolve(import.meta.dirname, 'src/browser');",
        `export default { resolve: { alias: { ${entries} } } };`,
      ].join('\n')],
    ]);
    return runAppAstChecks(dir, manifest, { plannedSources }).errors.join('\n');
  };
  assert.equal(check("'@': browser"), '');
  assert.equal(check("'@': browser, '@/session': './src/session.ts'"), '');
  assert.match(check("'@/session': './src/session.ts', '@': browser"), /src\/main\.web\.ts -> src\/session\.ts/u);
  assert.match(check("'@': browser, '@scope': './src'", '@scope/session'), /src\/main\.web\.ts -> src\/session\.ts/u);
});

test('hybrid native+web apps block @nimiplatform/app-shell/runtime in web-only files, shared main.ts when main.desktop.ts exists, and dist-web JS chunks', () => {
  // 1. Clean hybrid layout passes (main.desktop.ts imports /runtime, main.ts & dist-web do not)
  const cleanHybrid = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/main.ts': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
    'src/main.desktop.ts': "import '@nimiplatform/app-shell/runtime';\nimport './main';\n",
    'dist-web/assets/index-abc.js': 'export const ok = true;\n',
  });
  try {
    const res = runAppAstChecks(cleanHybrid, baseManifest({ carriers: ['native', 'web'] }));
    assert.equal(res.ok, true, res.errors.join('; '));
  } finally {
    rmSync(cleanHybrid, { recursive: true, force: true });
  }

  // 2. Explicit web-only entries importing /runtime are blocked on native,web and native,managed-web
  for (const webFile of ['src/main.web.ts', 'src/entry.web.tsx', 'src-web/main.ts', 'src/web/main.tsx', 'web/app.ts']) {
    const dir = makeProject({
      'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
      [webFile]: "import '@nimiplatform/app-shell/runtime';\n",
    });
    try {
      for (const carriers of [['native', 'web'], ['native', 'managed-web']]) {
        const res = runAppAstChecks(dir, baseManifest({ carriers }));
        assert.equal(res.ok, false, `expected /runtime leak blocked in ${webFile} for ${carriers.join(',')}`);
        assert.ok(res.errors.some((err) => err.includes(webFile) && err.includes('@nimiplatform/app-shell/runtime')));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 3. Shared src/main.ts importing /runtime is blocked when src/main.desktop.ts exists
  const splitLeak = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/main.ts': "import '@nimiplatform/app-shell/runtime';\n",
    'src/main.desktop.ts': "import './main';\n",
  });
  try {
    const res = runAppAstChecks(splitLeak, baseManifest({ carriers: ['native', 'web'] }));
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((err) => err.includes('src/main.ts') && err.includes('@nimiplatform/app-shell/runtime')));
  } finally {
    rmSync(splitLeak, { recursive: true, force: true });
  }

  // 4. Leaked shell runtime markers inside dist-web/ JS chunks are blocked
  for (const leakedChunk of [
    "customElements.define('nimi-shell', class extends HTMLElement {});",
    'export class NimiShellCustomElement extends HTMLElement {}',
    "Symbol.for('@nimiplatform/app-shell/runtime-loaded');",
  ]) {
    const dir = makeProject({
      'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
      'src/main.ts': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
      'dist-web/assets/app.js': leakedChunk,
    });
    try {
      const res = runAppAstChecks(dir, baseManifest({ carriers: ['native', 'web'] }));
      assert.equal(res.ok, false, `expected dist-web leak blocked for: ${leakedChunk}`);
      assert.ok(res.errors.some((err) => err.includes('dist-web/assets/app.js')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('ignores nested build artifact directories (Capacitor android assets, .nuxt, .output, apps/*/out, src/dist)', () => {
  const forbiddenCode = "import '@nimiplatform/app-shell/runtime';\nimport { ModelConfigPanel } from '@nimiplatform/kit/ui';\nvoid ModelConfigPanel;\n";
  const dir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/main.ts': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
    'android/app/src/main/assets/public/assets/index.js': forbiddenCode,
    'frontend/.nuxt/dist/server.mjs': forbiddenCode,
    'frontend/.output/public/app.js': forbiddenCode,
    'apps/desktop/out/renderer/index.js': forbiddenCode,
    'packages/ui/src/dist/bundle.js': forbiddenCode,
  });
  try {
    const res = runAppAstChecks(dir, baseManifest({ carriers: ['web'] }));
    assert.equal(res.ok, true, `nested build artifacts caused false positives: ${res.errors.join('; ')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('source checks distinguish handwritten paths from nested build and virtual environment outputs', (t) => {
  const forbidden = "import '@nimiplatform/app-shell/runtime';";
  const sourcePaths = [
    'src/apps/checkout/out/mapper.ts',
    'src/android/feature/build/helper.ts',
    'src/feature/src/dist/model.ts',
    'src/.next/client.ts',
    'src/.nuxt/client.ts',
    'src/sub/client.ts',
  ];
  const dir = makeProject({
    ...Object.fromEntries(sourcePaths.map(file => [file, forbidden])),
    'src/sub/pyvenv.cfg': '',
    'src/sub/bin/.keep': '',
    'android/app/build/bundle.js': forbidden,
    'frontend/.next/build-manifest.json': '{}',
    'frontend/.next/routes-manifest.json': '{}',
    'frontend/.next/server/generated.js': forbidden,
    'frontend/.next/static/generated.js': forbidden,
    'tools/.venv/pyvenv.cfg': 'home = /usr/bin\n',
    'tools/.venv/bin/python': '',
    'tools/.venv/lib/bundle.js': forbidden,
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = baseManifest({ carriers: ['web'] });
  const seen = [];
  for (const inspectText of [undefined, ({ relativePath }) => seen.push(relativePath)]) {
    const { errors } = runAppAstChecks(dir, manifest, { inspectText });
    assert.deepEqual(errors.map(error => error.split(':')[0]).sort(), sourcePaths.toSorted());
  }
  assert.deepEqual(seen.sort(), sourcePaths.toSorted());
});

test('inspects <nimi-model-pill> inside template literals with substitutions cleanly in .ts and .tsx', () => {
  const validDir = makeProject({
    'src/render.tsx': [
      'export function render(title: string, dynSlot: string) {',
      '  const a = `<nimi-model-pill slot-id="main">${title}</nimi-model-pill>`;',
      '  const b = `<nimi-model-pill slot-id="${dynSlot}"></nimi-model-pill>`;',
      '  return a + b;',
      '}',
    ].join('\n'),
  });
  try {
    const res = runAppAstChecks(validDir, baseManifest());
    assert.equal(res.ok, true, res.errors.join('; '));
    assert.equal(res.warnings.length, 0, 'slot-id="main" inside template expression must count as used');
  } finally {
    rmSync(validDir, { recursive: true, force: true });
  }

  const badSlotAttrDir = makeProject({
    'src/bad-attr.tsx': 'export const render = (t: string) => `<nimi-model-pill slot="main">${t}</nimi-model-pill>`;\n',
  });
  try {
    const res = runAppAstChecks(badSlotAttrDir, baseManifest());
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((err) => err.includes('slot-id')));
  } finally {
    rmSync(badSlotAttrDir, { recursive: true, force: true });
  }

  const undeclaredDir = makeProject({
    'src/bad-slot.ts': 'export const render = (t: string) => `<nimi-model-pill slot-id="vision">${t}</nimi-model-pill>`;\n',
  });
  try {
    const res = runAppAstChecks(undeclaredDir, baseManifest());
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((err) => err.includes('undeclared ai_slots entry "vision"')));
  } finally {
    rmSync(undeclaredDir, { recursive: true, force: true });
  }
});

test('hybrid apps allow explicit *.desktop.* / *Desktop.* entries under apps/web or src/web and doctor scanner skips nested build dirs', () => {
  const rawManifest = {
    schema_version: 2,
    app_id: 'acme.demo',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['native', 'web'],
    locales: { en: { display_name: 'Demo', summary: 'Demo app' } },
    surface_tone: 'auto',
    access_mode: 'auth-required',
    app_access: ['runtime.consume'],
    ai_slots: [{ slot_id: 'main', capability_contract: 'text.generate', label: 'Main', required: true }],
    storage_policy: { kind: 'nimi-mediated-default' },
    local_development: {
      electron: { renderer_origin: 'http://127.0.0.1:1420' },
      web: { command: 'pnpm run dev:web' },
    },
  };
  const hybridManifest = parseAppManifestV2(rawManifest);
  const dir = makeProject({
    'NIMI_APP.md': '# Demo\n\nEnglish user guide for Demo.\n',
    'src/web/shell/desktop.tsx': "import '@nimiplatform/app-shell/runtime';\nexport const ui = '<nimi-model-pill slot-id=\"main\"></nimi-model-pill>';\n",
    'apps/web/src/nimi/main.desktop.tsx': "import '@nimiplatform/app-shell/runtime';\n",
    'apps/web/src/mainDesktop.ts': "import '@nimiplatform/app-shell/runtime';\n",
    'src/web/shell/web.tsx': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nexport { waitForNimiShell };\n",
    'android/app/src/main/assets/public/assets/remote-abc.js': 'const launchNonce = 1; const releaseDescriptorRef = 2;\n',
    'src/dist/assets/remote-abc.js': 'const launchNonce = 1; const releaseDescriptorRef = 2;\n',
    'frontend/.output/public/assets/remote-abc.js': 'const launchNonce = 1; const releaseDescriptorRef = 2;\n',
  });
  try {
    const ast = runAppAstChecks(dir, hybridManifest);
    assert.equal(ast.ok, true, `unexpected AST errors: ${ast.errors.join('; ')}`);
    const result = validateAppProjectInputs(
      dir,
      rawManifest,
      {
        name: 'demo',
        version: '0.1.0',
        scripts: {
          dev: 'nimi-app dev --shell electron',
          'dev:shell': 'nimi-app dev',
          'dev:renderer': 'vite --mode desktop --host 127.0.0.1 --port 1420 --strictPort',
          'build:electron': 'tsc -p tsconfig.electron.json',
          'dev:web': 'vite --config vite.web.config.ts',
        },
      },
      false,
    );
    assert.equal(result.manifest.app_id, 'acme.demo');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Hybrid native+web must reject @nimiplatform/app-shell/runtime in shared files and *.mobile.* files,
  // and must reject any file transitively imported by a Web entry while permitting isolated desktop entries.
  for (const badFile of ['src/shared-shell.ts', 'src/mobile.tsx', 'src/AppMobile.ts']) {
    const badDir = makeProject({
      [badFile]: "import '@nimiplatform/app-shell/runtime';\n",
    });
    try {
      const res = runAppAstChecks(badDir, hybridManifest);
      assert.equal(res.ok, false, `expected ${badFile} importing /runtime to fail`);
      assert.ok(res.errors.some((err) => err.includes(badFile) && err.includes('@nimiplatform/app-shell/runtime')));
    } finally {
      rmSync(badDir, { recursive: true, force: true });
    }
  }

  // Transitive reachability: src/main.web.tsx -> src/shared.ts -> @nimiplatform/app-shell/runtime MUST fail!
  const transitiveLeakDir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/main.tsx': "import '@nimiplatform/app-shell/runtime';\n",
    'src/main.web.tsx': "import { helper } from './shared.js';\nvoid helper;\n",
    'src/shared.ts': "import '@nimiplatform/app-shell/runtime';\nexport const helper = 1;\n",
  });
  try {
    const res = runAppAstChecks(transitiveLeakDir, hybridManifest);
    assert.equal(res.ok, false, 'expected transitive Web -> shared -> /runtime import to fail');
    assert.ok(res.errors.some((err) => err.includes('src/shared.ts') && err.includes('src/main.web.tsx')));
  } finally {
    rmSync(transitiveLeakDir, { recursive: true, force: true });
  }

  // Separate entries: src/main.tsx (Desktop) importing /runtime while src/main.web.tsx (Web) does NOT reach it MUST pass!
  const cleanSeparateEntriesDir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/main.tsx': "import '@nimiplatform/app-shell/runtime';\n",
    'src/main.web.tsx': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
  });
  try {
    const res = runAppAstChecks(cleanSeparateEntriesDir, hybridManifest);
    assert.equal(res.ok, true, `isolated desktop main.tsx should pass when main.web.tsx does not reach it: ${res.errors.join('; ')}`);
  } finally {
    rmSync(cleanSeparateEntriesDir, { recursive: true, force: true });
  }

  // Regression: native+mobile (without web) MUST still reject /runtime in mobile entries.
  const nativeMobileDir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/main.mobile.ts': "import '@nimiplatform/app-shell/runtime';\n",
  });
  try {
    const res = runAppAstChecks(nativeMobileDir, baseManifest({ carriers: ['native', 'mobile'] }));
    assert.equal(res.ok, false, 'expected native+mobile main.mobile.ts importing /runtime to fail');
    assert.ok(res.errors.some((err) => err.includes('src/main.mobile.ts')));
  } finally {
    rmSync(nativeMobileDir, { recursive: true, force: true });
  }

  // Regression: build.targets.web.payload_path custom output directory is scanned for runtime leaks.
  const customWebPayloadDir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'custom-web-out/assets/app.js': "customElements.define('nimi-shell', class extends HTMLElement {});\n",
  });
  try {
    const customManifest = parseAppManifestV2({
      ...rawManifest,
      build: {
        targets: {
          web: {
            payload_path: 'custom-web-out',
            runtime_entry: 'payload/index.html',
          },
        },
      },
    });
    const res = runAppAstChecks(customWebPayloadDir, customManifest);
    assert.equal(res.ok, false, 'expected build.targets.web.payload_path runtime leak to fail');
    assert.ok(res.errors.some((err) => err.includes('custom-web-out/assets/app.js')));
  } finally {
    rmSync(customWebPayloadDir, { recursive: true, force: true });
  }

  // Regression: official native,web starter (index.html -> src/main.ts, desktop transformIndexHtml -> main.desktop.ts):
  // (a) desktop-private helper src/session.ts imported ONLY by src/main.desktop.ts MUST pass;
  // (b) src/main.ts importing /runtime MUST fail even if an unrelated src/web/helper.ts exists.
  const starterDesktopHelperDir = makeProject({
    'index.html': '<!doctype html><html><body><nimi-model-pill slot-id="main"></nimi-model-pill><script type="module" src="/src/main.ts"></script></body></html>',
    'vite.config.ts': "export default { plugins: [{ transformIndexHtml: { order: 'pre', handler: (h: string) => h.replace('/src/main.ts', '/src/main.desktop.ts') } }] };\n",
    'src/main.ts': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
    'src/main.desktop.ts': "import { initDesktop } from './session.js';\ninitDesktop();\n",
    'src/session.ts': "import '@nimiplatform/app-shell/runtime';\nexport function initDesktop() {}\n",
  });
  try {
    const res = runAppAstChecks(starterDesktopHelperDir, hybridManifest);
    assert.equal(res.ok, true, `desktop-private src/session.ts should pass: ${res.errors.join('; ')}`);
  } finally {
    rmSync(starterDesktopHelperDir, { recursive: true, force: true });
  }

  const starterWebMainLeakDir = makeProject({
    'index.html': '<!doctype html><html><body><nimi-model-pill slot-id="main"></nimi-model-pill><script type="module" src="/src/main.ts"></script></body></html>',
    'vite.config.ts': "export default { plugins: [{ transformIndexHtml: { order: 'pre', handler: (h: string) => h.replace('/src/main.ts', '/src/main.desktop.ts') } }] };\n",
    'src/web/helper.ts': 'export const ok = true;\n',
    'src/main.ts': "import '@nimiplatform/app-shell/runtime';\n",
  });
  try {
    const res = runAppAstChecks(starterWebMainLeakDir, hybridManifest);
    assert.equal(res.ok, false, 'expected index.html -> src/main.ts -> /runtime to fail even with src/web/helper.ts');
    assert.ok(res.errors.some((err) => err.includes('src/main.ts') && err.includes('index.html')));
  } finally {
    rmSync(starterWebMainLeakDir, { recursive: true, force: true });
  }

  // Regression: vite.web.config.ts subRoot resolves /src/main.tsx under subRoot, NOT repo root.
  const subRootDir = makeProject({
    'vite.web.config.ts': "import path from 'node:path';\nexport default { root: path.join(import.meta.dirname, 'apps/web/nimi') };\n",
    'src/main.tsx': "import '@nimiplatform/app-shell/runtime';\n",
    'apps/web/nimi/index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill><script type="module" src="/src/main.tsx"></script>',
    'apps/web/nimi/src/main.tsx': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
  });
  try {
    const cleanRes = runAppAstChecks(subRootDir, hybridManifest);
    assert.equal(cleanRes.ok, true, `subRoot web app must not falsely resolve repo root desktop src/main.tsx: ${cleanRes.errors.join('; ')}`);
    const leakedRes = runAppAstChecks(subRootDir, hybridManifest, {
      plannedSources: new Map([['apps/web/nimi/src/main.tsx', "import '@nimiplatform/app-shell/runtime';\n"]]),
    });
    assert.equal(leakedRes.ok, false, 'expected leak inside subRoot apps/web/nimi/src/main.tsx to fail');
    assert.ok(leakedRes.errors.some((err) => err.includes('apps/web/nimi/src/main.tsx')));
  } finally {
    rmSync(subRootDir, { recursive: true, force: true });
  }

  // Regression: plain string literal `root: 'frontend'` in vite.web.config.ts resolves frontend/index.html + frontend/src/main.tsx.
  const plainStringSubRootDir = makeProject({
    'vite.web.config.ts': "export default { root: 'frontend' };\n",
    'src/main.tsx': "import '@nimiplatform/app-shell/runtime';\n",
    'frontend/index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill><script type="module" src="/src/main.tsx"></script>',
    'frontend/src/main.tsx': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
  });
  try {
    const cleanRes = runAppAstChecks(plainStringSubRootDir, hybridManifest);
    assert.equal(cleanRes.ok, true, `plain string root: 'frontend' must resolve frontend/index.html cleanly: ${cleanRes.errors.join('; ')}`);
    const leakedRes = runAppAstChecks(plainStringSubRootDir, hybridManifest, {
      plannedSources: new Map([['frontend/src/main.tsx', "import '@nimiplatform/app-shell/runtime';\n"]]),
    });
    assert.equal(leakedRes.ok, false, 'expected leak inside frontend/src/main.tsx to fail');
    assert.ok(leakedRes.errors.some((err) => err.includes('frontend/src/main.tsx')));
  } finally {
    rmSync(plainStringSubRootDir, { recursive: true, force: true });
  }

  // Regression: pure static constant resolution for Vite `root` (named identifier & ES object shorthand)
  // while ensuring desktop repo-root index.html -> src/main.tsx is NOT mistakenly traced!
  for (const [label, configSource] of [
    [
      'named-const-resolve',
      "import path from 'node:path';\nconst spaRoot = path.resolve(__dirname, 'frontend');\nexport default { root: spaRoot };\n",
    ],
    [
      'shorthand-root-literal',
      "const root = 'frontend';\nexport default { root };\n",
    ],
    [
      'shorthand-let-join',
      "import path from 'node:path';\nlet root = path.join(import.meta.dirname, 'frontend');\nexport default defineConfig({ root });\n",
    ],
  ]) {
    const constSubRootDir = makeProject({
      'vite.web.config.ts': configSource,
      'index.html': '<!doctype html><html><body><script type="module" src="/src/main.tsx"></script></body></html>',
      'src/main.tsx': "import '@nimiplatform/app-shell/runtime';\n",
      'frontend/index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill><script type="module" src="/src/main.tsx"></script>',
      'frontend/src/main.tsx': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
    });
    try {
      const cleanRes = runAppAstChecks(constSubRootDir, hybridManifest);
      assert.equal(
        cleanRes.ok,
        true,
        `${label}: static Vite root must resolve frontend/index.html and skip desktop root index.html: ${cleanRes.errors.join('; ')}`,
      );
      const leakedRes = runAppAstChecks(constSubRootDir, hybridManifest, {
        plannedSources: new Map([['frontend/src/main.tsx', "import '@nimiplatform/app-shell/runtime';\n"]]),
      });
      assert.equal(leakedRes.ok, false, `${label}: expected leak inside frontend/src/main.tsx to fail`);
      assert.ok(leakedRes.errors.some((err) => err.includes('frontend/src/main.tsx')));
    } finally {
      rmSync(constSubRootDir, { recursive: true, force: true });
    }
  }

  // Regression: multi-mode vite.config.ts with mobile transformIndexHtml swap must NOT pollute Web extraSeeds/htmlReplacements!
  const multiModeMobileSwapDir = makeProject({
    'index.html': '<!doctype html><html><body><nimi-model-pill slot-id="main"></nimi-model-pill><script type="module" src="/src/main.tsx"></script></body></html>',
    'vite.config.ts': [
      'export default ({ mode }: { mode: string }) => ({',
      '  plugins: [',
      "    mode === 'mobile' && {",
      "      name: 'mobile-entry',",
      "      transformIndexHtml: (html: string) => html.replace('/src/main.tsx', '/src/mobile/main.tsx'),",
      '    },',
      "    mode === 'web-release' && { name: 'web-release-marker' },",
      '  ].filter(Boolean),',
      '});',
    ].join('\n'),
    'src/main.tsx': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
    'src/mobile/main.tsx': "import { createMobileNimiAppSession } from '@nimiplatform/app-shell/mobile';\nvoid createMobileNimiAppSession;\n",
  });
  try {
    const multiCarrierManifest = parseAppManifestV2({
      ...rawManifest,
      carriers: ['native', 'web', 'mobile'],
    });
    const cleanRes = runAppAstChecks(multiModeMobileSwapDir, multiCarrierManifest);
    assert.equal(cleanRes.ok, true, `multi-mode mobile swap must not pollute Web checks: ${cleanRes.errors.join('; ')}`);

    // Proves mobile swap did NOT set hasWebHtmlSwap=true or shadow index.html -> src/main.tsx!
    const webLeakRes = runAppAstChecks(multiModeMobileSwapDir, multiCarrierManifest, {
      plannedSources: new Map([['src/main.tsx', "import '@nimiplatform/app-shell/runtime';\n"]]),
    });
    assert.equal(webLeakRes.ok, false, 'expected Web entry index.html -> src/main.tsx importing /runtime to still be caught');
    assert.ok(webLeakRes.errors.some((err) => err.includes('src/main.tsx') && err.includes('index.html')));
  } finally {
    rmSync(multiModeMobileSwapDir, { recursive: true, force: true });
  }

  // Pure web/managed-web apps also scan dist/renderer for runtime leaks.
  const webManifest = parseAppManifestV2({
    schema_version: 2,
    app_id: 'acme.webonly',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['managed-web'],
    locales: { en: { display_name: 'WebOnly', summary: 'Web only app' } },
    surface_tone: 'auto',
    access_mode: 'auth-required',
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
  });
  const leakDir = makeProject({
    'dist/renderer/assets/index.js': "const s = Symbol.for('@nimiplatform/app-shell/runtime-loaded');\n",
  });
  try {
    const res = runAppAstChecks(leakDir, webManifest);
    assert.equal(res.ok, false, 'expected dist/renderer runtime leak to be caught for managed-web');
    assert.ok(res.errors.some((err) => err.includes('dist/renderer/assets/index.js')));
  } finally {
    rmSync(leakDir, { recursive: true, force: true });
  }

  // Standalone Web (!public_slug) allows emitted dist-web/__nimi/shell/standalone/shell.js while still catching app chunk leaks;
  // Hosted Web (with public_slug) still rejects __nimi/shell/standalone/shell.js as a leak.
  const standaloneShellDir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/main.ts': "import { waitForNimiShell } from '@nimiplatform/app-shell';\nvoid waitForNimiShell;\n",
    'dist-web/__nimi/shell/standalone/shell.js': "customElements.define('nimi-shell', class extends HTMLElement {});\n",
    'dist-web/assets/index.js': 'export const ok = true;\n',
  });
  try {
    const standaloneRes = runAppAstChecks(standaloneShellDir, baseManifest({ carriers: ['native', 'web'] }));
    assert.equal(standaloneRes.ok, true, `standalone dist-web shell.js should pass: ${standaloneRes.errors.join('; ')}`);

    const hostedWithSlugRes = runAppAstChecks(standaloneShellDir, baseManifest({ carriers: ['native', 'web'], public_slug: 'demo' }));
    assert.equal(hostedWithSlugRes.ok, false, 'hosted web (public_slug) must still reject __nimi/shell/standalone/shell.js');

    const appChunkLeakRes = runAppAstChecks(standaloneShellDir, baseManifest({ carriers: ['native', 'web'] }), {
      plannedSources: new Map([['dist-web/assets/index.js', "Symbol.for('@nimiplatform/app-shell/runtime-loaded');\n"]]),
    });
    assert.equal(appChunkLeakRes.ok, false, 'standalone app chunk leak must still be rejected');
    assert.ok(appChunkLeakRes.errors.some((err) => err.includes('dist-web/assets/index.js')));
  } finally {
    rmSync(standaloneShellDir, { recursive: true, force: true });
  }

  // HTTP tunnel routes require non-empty methods and reject ASCII control chars / %5c.
  assert.throws(
    () => parseAppManifestV2({
      ...rawManifest,
      app_access: ['runtime.consume', 'remote.tunnel'],
      remote_access: { mode: 'pc-app-tunnel', routes: [{ path: '/api/items', kind: 'http' }] },
    }),
    /methods is required/,
  );
  assert.throws(
    () => parseAppManifestV2({
      ...rawManifest,
      app_access: ['runtime.consume', 'remote.tunnel'],
      remote_access: { mode: 'pc-app-tunnel', routes: [{ path: '/api/items\x01', methods: ['GET'], kind: 'http' }] },
    }),
    /clean absolute path/,
  );
});

test('AST model-pill scanner strips HTML comments, handles quoted > and slot= inside values, ignores prose, scopes retired model calls to shell receivers, and ignores child selectors in setAttribute', () => {
  const cleanDir = makeProject({
    'index.html': [
      '<!doctype html><html><body>',
      '<!-- <nimi-model-pill slot="main"></nimi-model-pill> -->',
      '<nimi-model-pill title="Width > Height" data-note="avoid slot=bad" slot-id="main"></nimi-model-pill>',
      '</body></html>',
    ].join('\n'),
    'src/app.ts': [
      "export const docHelp = 'Render a <nimi-model-pill> component or <nimi-model-pill ...> in HTML';",
      "export function wire(cadViewport: { openModelDrawer(id: string): void }) {",
      "  cadViewport.openModelDrawer('mesh-01');",
      "  document.querySelector('nimi-model-pill > span')?.setAttribute('slot', 'icon');",
      "  document.querySelector('nimi-model-pill span')?.setAttribute('slot', 'badge');",
      "  document.querySelector('nimi-model-pill + div')?.setAttribute('slot', 'after');",
      "  document.querySelector('nimi-model-pill ~ button')?.setAttribute('slot', 'action');",
      '}',
    ].join('\n'),
  });
  try {
    const res = runAppAstChecks(cleanDir, baseManifest());
    assert.equal(res.ok, true, `unexpected false positives: ${res.errors.join('; ')}`);
    assert.equal(res.warnings.length, 0, 'slot-id="main" after quoted > must count as used');
  } finally {
    rmSync(cleanDir, { recursive: true, force: true });
  }

  const retired = runAppAstChecks(cleanDir, baseManifest(), {
    plannedSources: new Map([['src/legacy.ts', "shell.openModelDrawer('main'); shell.closeModelDrawer(); statusPill.toggleMenu();"]]),
  });
  assert.equal(retired.errors.length, 3);

  // Validate literal Center slots, leaving dynamic choices to the shell.
  const shellDrawerValidDir = makeProject({
    'src/drawer.ts': [
      'export function open(shellRef: { current: { openCenter(target: { slotId: string }): void } | null }) {',
      "  shellRef.current?.openCenter({section:'models', slotId:'main'});",
      '}',
    ].join('\n'),
  });
  try {
    const res = runAppAstChecks(shellDrawerValidDir, baseManifest());
    assert.equal(res.ok, true, res.errors.join('; '));
    assert.equal(res.warnings.length, 0);
  } finally {
    rmSync(shellDrawerValidDir, { recursive: true, force: true });
  }

  const shellDrawerUndeclaredDir = makeProject({
    'src/drawer.ts': "export function open(getNimiShell: () => any) { getNimiShell()?.openCenter({section:'models',slotId:'vision'}); }\n",
  });
  try {
    const res = runAppAstChecks(shellDrawerUndeclaredDir, baseManifest());
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((err) => err.includes('undeclared ai_slots entry "vision"')));
  } finally {
    rmSync(shellDrawerUndeclaredDir, { recursive: true, force: true });
  }

  // Ancestor selector targeting nimi-model-pill itself on setAttribute('slot', ...) still fails
  const ancestorPillSetAttrDir = makeProject({
    'index.html': '<nimi-model-pill slot-id="main"></nimi-model-pill>',
    'src/dom.ts': "document.querySelector('.toolbar > nimi-model-pill')?.setAttribute('slot', 'main');\n",
  });
  try {
    const res = runAppAstChecks(ancestorPillSetAttrDir, baseManifest());
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((err) => err.includes('slot-id')));
  } finally {
    rmSync(ancestorPillSetAttrDir, { recursive: true, force: true });
  }
});

test('retired drawer calls follow Shell references and method aliases in their lexical scope', (t) => {
  const dir = makeProject({
    'src/controllers.ts': [
      "import { waitForNimiShell as connect } from '@nimiplatform/app-shell';",
      'const active = await connect();',
      'const current = active;',
      "current?.openModelDrawer('main');",
      'const { closeModelDrawer: close } = current;',
      'close?.();',
      'function open(shellRef) {',
      '  const { current: ref } = shellRef;',
      '  const show = ref?.openModelDrawer;',
      "  show?.('main');",
      '}',
      "const { closeModelDrawer } = document.querySelector('nimi-shell')!;",
      'closeModelDrawer();',
      'function fromRef(shellRef) {',
      '  const current = shellRef.current;',
      "  current?.openModelDrawer('main');",
      '}',
      'function fromTypedRef(owner: NimiShellElement | null) {',
      '  const current = owner ?? getNimiShell();',
      '  current?.closeModelDrawer();',
      '}',
      'function useBusinessObject(current, close) {',
      "  current?.openModelDrawer('mesh');",
      '  close();',
      '}',
      '{',
      '  const current = cadViewport;',
      '  const { closeModelDrawer: close } = current;',
      "  current?.openModelDrawer('mesh');",
      '  close();',
      '}',
      "const cadShell = document.querySelector('nimi-shell > .viewport');",
      "cadShell?.openModelDrawer('mesh');",
      'cad.getShell()?.closeModelDrawer();',
      'function render(view: { owner: NimiShellElement; closeModelDrawer(): void }) {',
      '  view.closeModelDrawer();',
      '}',
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = runAppAstChecks(dir, baseManifest());
  assert.deepEqual(result.errors, [
    'openModelDrawer', 'closeModelDrawer', 'openModelDrawer', 'closeModelDrawer', 'openModelDrawer', 'closeModelDrawer',
  ].map(method => `src/controllers.ts: retired ${method} call. Use openCenter or closeCenter.`));
});

test('retired drawer checks follow getNimiShell imports, React refs and bound methods', (t) => {
  const dir = makeProject({
    'src/panel.tsx': [
      "import { getNimiShell as getShell } from '@nimiplatform/app-shell';",
      "import * as api from '@nimiplatform/app-shell';",
      "import React, { useRef } from 'react';",
      'const owner = getShell();',
      'const show = owner?.openModelDrawer.bind(owner);',
      "show?.('main');",
      'const shellRef = useRef(null);',
      'const current = shellRef.current;',
      "current?.openModelDrawer('main');",
      'const ref = React.useRef(owner);',
      'const { closeModelDrawer: close } = ref.current!;',
      'close();',
      'const typed = React.createRef<NimiShellElement>();',
      'typed.current?.closeModelDrawer();',
      'const later = useRef(null);',
      'later.current = getShell();',
      "later.current?.openModelDrawer('main');",
      'api.getNimiShell()?.closeModelDrawer();',
      'function closeFrom(getNimiShell) { getNimiShell()?.closeModelDrawer(); }',
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = runAppAstChecks(dir, baseManifest());
  assert.deepEqual(result.errors, [
    'openModelDrawer', 'openModelDrawer', 'closeModelDrawer', 'closeModelDrawer',
    'openModelDrawer', 'closeModelDrawer', 'closeModelDrawer',
  ].map(method => `src/panel.tsx: retired ${method} call. Use openCenter or closeCenter.`));
});

test('business shell properties, unrelated getters, generics and refs do not identify a Nimi Shell', (t) => {
  const dir = makeProject({
    'src/cad.ts': [
      "import { editor as shellElement } from './cad-viewport';",
      'shellElement.openModelDrawer();',
      'function draw(shell: CadShell) { shell.closeModelDrawer(); }',
      'const { shell } = viewport;',
      'shell.closeModelDrawer();',
      "viewport.shell.openModelDrawer('mesh');",
      'const current = getShell();',
      'current?.closeModelDrawer();',
      'const cache = createCache<NimiShellElement>();',
      "cache.openModelDrawer('mesh');",
      'const shellRef = useRef(viewport);',
      'const close = shellRef.current.closeModelDrawer.bind(viewport);',
      'close();',
      'const ref = useRef(null);',
      'ref.current = viewport;',
      "ref.current?.openModelDrawer('mesh');",
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(runAppAstChecks(dir, baseManifest()).errors, []);
});

test('retired drawer checks follow @nimiplatform/app-shell/runtime and /mobile named and namespace imports', (t) => {
  const dir = makeProject({
    'src/native-panel.ts': [
      "import { getNimiShell } from '@nimiplatform/app-shell/runtime';",
      "import * as shellRuntime from '@nimiplatform/app-shell/runtime';",
      'const shell = getNimiShell();',
      "shell?.openModelDrawer('main');",
      'shellRuntime.getNimiShell()?.closeModelDrawer();',
    ].join('\n'),
    'src/mobile-panel.ts': [
      "import { getNimiShell, waitForNimiShell as waitShell } from '@nimiplatform/app-shell/mobile';",
      "import * as shellMobile from '@nimiplatform/app-shell/mobile';",
      "getNimiShell()?.openModelDrawer('main');",
      'async function closePanel() {',
      '  const s = await waitShell();',
      '  s.closeModelDrawer();',
      '  shellMobile.getNimiShell()?.openModelDrawer();',
      '}',
    ].join('\n'),
    'src/unrelated-drawer.ts': [
      'class ModelInspector {',
      '  openModelDrawer(_id?: string) {}',
      '  closeModelDrawer() {}',
      '}',
      'const inspector = new ModelInspector();',
      "inspector.openModelDrawer('main');",
      'inspector.closeModelDrawer();',
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = runAppAstChecks(dir, { ...baseManifest(), carriers: ['native', 'mobile'] });
  assert.deepEqual(result.errors, [
    'src/mobile-panel.ts: retired openModelDrawer call. Use openCenter or closeCenter.',
    'src/mobile-panel.ts: retired closeModelDrawer call. Use openCenter or closeCenter.',
    'src/mobile-panel.ts: retired openModelDrawer call. Use openCenter or closeCenter.',
    'src/native-panel.ts: retired openModelDrawer call. Use openCenter or closeCenter.',
    'src/native-panel.ts: retired closeModelDrawer call. Use openCenter or closeCenter.',
  ]);
});

test('Vue @event and #slot shorthand attributes do not bypass <nimi-model-pill> AST validation', () => {
  const undeclaredVueDir = makeProject({
    'src/App.vue': '<template><nimi-model-pill slot-id="undeclared" @click="open()" /></template>\n',
  });
  try {
    const res = runAppAstChecks(undeclaredVueDir, baseManifest());
    assert.equal(res.ok, false, 'undeclared slot-id with @click must be rejected');
    assert.ok(res.errors.some((err) => err.includes('undeclared ai_slots entry "undeclared"')));
  } finally {
    rmSync(undeclaredVueDir, { recursive: true, force: true });
  }

  const undeclaredSlotModifierDir = makeProject({
    'src/App.vue': '<template><nimi-model-pill #default @click.prevent="open()" slot-id="undeclared" /></template>\n',
  });
  try {
    const res = runAppAstChecks(undeclaredSlotModifierDir, baseManifest());
    assert.equal(res.ok, false, 'undeclared slot-id with #default and @click.prevent must be rejected');
    assert.ok(res.errors.some((err) => err.includes('undeclared ai_slots entry "undeclared"')));
  } finally {
    rmSync(undeclaredSlotModifierDir, { recursive: true, force: true });
  }

  const validVueDir = makeProject({
    'src/App.vue': '<template><nimi-model-pill slot-id="main" @click="open()" #default /></template>\n',
  });
  try {
    const res = runAppAstChecks(validVueDir, baseManifest());
    assert.equal(res.ok, true, `valid Vue <nimi-model-pill> should pass: ${res.errors.join('; ')}`);
    assert.equal(res.warnings.length, 0);
  } finally {
    rmSync(validVueDir, { recursive: true, force: true });
  }
});

test('checks Nimi call options without rejecting imported model history or other account providers', (t) => {
  const dir = makeProject({
    'src/main.ts': [
      'import { createNimiLocalAppTextModel as bind } from "@nimiplatform/sdk/ai";',
      '// refreshTokenProvider and model are fields in imported history.',
      'const history = [{ provider: "openai", model: "llama" }];',
      'identity.configure({ refreshTokenProvider: getOtherToken });',
      'bind(client.ai, { slotId: "main" });',
    ].join('\n'),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(runAppAstChecks(dir, baseManifest()).errors, []);
  writeFileSync(path.join(dir, 'src/main.ts'), [
    'import { createNimiLocalAppTextModel as bind } from "@nimiplatform/sdk/ai";',
    'bind(client.ai, { provider: "custom-id", refreshTokenProvider: getToken });',
    'scope.client.ai.text.streamTurn({ model: "my-model" });',
  ].join('\n'));
  const { errors } = runAppAstChecks(dir, baseManifest());
  assert.ok(errors.some(error => error.includes('provider/model hardcoding')));
  assert.ok(errors.some(error => error.includes('app-owned refresh token provider')));
});

test('doctor scanner permits generic third-party gRPC API clients and Nuxt 4 .nuxt dirs while blocking Nimi Runtime gRPC bypasses', () => {
  const rawManifest = {
    schema_version: 2,
    app_id: 'acme.grpc-studio',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['native'],
    locales: { en: { display_name: 'gRPC Studio', summary: 'Generic API client' } },
    surface_tone: 'auto',
    access_mode: 'guest-preview',
    app_access: ['runtime.consume'],
    ai_slots: [{ slot_id: 'main', capability_contract: 'text.generate', label: 'Main', required: true }],
    storage_policy: { kind: 'nimi-mediated-default' },
    local_development: {
      electron: { renderer_origin: 'http://127.0.0.1:4424' },
    },
  };
  const pkg = {
    name: 'grpc-studio',
    version: '0.1.0',
    scripts: {
      dev: 'nimi-app dev --shell electron',
      'dev:shell': 'nimi-app dev',
      'dev:renderer': 'vite --host 127.0.0.1 --port 4424 --strictPort',
      'build:electron': 'tsc -p tsconfig.electron.json',
    },
  };

  // Legitimate third-party gRPC API testing client + Nuxt 4 generated .nuxt directory (nuxt.d.ts + types/, no nuxt.json)
  const genericGrpcDir = makeProject({
    'NIMI_APP.md': '# gRPC Studio\n\nInspect arbitrary user gRPC endpoints.\n',
    'packages/requests/package.json': JSON.stringify({ name: 'requests', dependencies: { '@grpc/grpc-js': '1.14.6' } }),
    'packages/requests/rollup.config.js': "export default { plugins: [{ dedupe: ['@grpc/grpc-js'] }] };\n",
    'packages/requests/src/grpc-client.js': [
      "import { makeGenericClientConstructor, credentials } from '@grpc/grpc-js';",
      'export function dialUserEndpoint(target) {',
      '  const Service = makeGenericClientConstructor({}, "UserEchoService");',
      '  return new Service(target, credentials.createInsecure());',
      '}',
    ].join('\n'),
    'frontend/.nuxt/nuxt.d.ts': 'export {};\n',
    'packages/web/.vite/deps/chunk.js': 'export const url = process.env.NIMI_RUNTIME_ENDPOINT;',
    'packages/web/.turbo/cache/task.js': 'export const url = process.env.NIMI_RUNTIME_ENDPOINT;',
    'packages/web/.tmp/entry.js': 'export const url = process.env.NIMI_RUNTIME_ENDPOINT;',
    'packages/web/.svelte-kit/output/server.js': 'export const url = process.env.NIMI_RUNTIME_ENDPOINT;',
    'frontend/.nuxt/types/nitro-imports.d.ts': "export * from 'nitropack/dist/runtime/internal/app';\n",
    'src/client.ts': [
      "import { raw } from 'third-party-http';",
      "// Old example: realm.raw.request('/api/human/me/permission-grants')",
      "/* const runtimeEndpoint = process.env.NIMI_RUNTIME_ENDPOINT; */",
      "raw.request('/api/workspaces');",
    ].join('\n'),
    'src/page.vue': '<!-- runtimeEndpoint --><script setup lang="ts">// NIMI_RUNTIME_ENDPOINT\nexport {}</script>',
  });
  try {
    const result = validateAppProjectInputs(genericGrpcDir, rawManifest, pkg, false);
    assert.equal(result.manifest.app_id, 'acme.grpc-studio');
    for (const managed of [true, false]) {
      const check = source => validateAppProjectInputs(genericGrpcDir, rawManifest, pkg, managed,
        new Map([['src/client.ts', source]]));
      assert.doesNotThrow(() => check("const raw = { request: fetch }; raw.request('/api/notes');"));
      assert.throws(() => check("client.realm.raw.request<string>('/profile');"), /Realm raw request/u);
      assert.throws(() => check("realm.unsafeRaw.request('/profile');"), /Realm raw request/u);
      assert.throws(() => check("const raw = client.realm.raw; raw.request('/profile');"), /Realm raw request/u);
      assert.throws(() => check("const { raw } = client.realm; raw.request('/profile');"), /Realm raw request/u);
      assert.throws(() => check("const { unsafeRaw: api } = realmClient; api['request']('/profile');"), /Realm raw request/u);
      assert.throws(() => check("client['realm']['raw'].request('/profile');"), /Realm raw request/u);
      assert.doesNotThrow(() => check("const { raw } = client.http; raw.request('/api/notes');"));
      assert.doesNotThrow(() => check("const { raw } = client.realm; function business(raw) { raw.request('/api/notes'); }"));
      assert.doesNotThrow(() => check("client.realm[raw].request('/api/notes');"));
      assert.throws(() => check("import { raw } from '@nimiplatform/sdk/realm'; raw.request('/profile');"), /Realm raw request/u);
      assert.doesNotThrow(() => check("import { raw } from '@nimiplatform/sdk/realm'; function business(raw) { raw.request('/api/notes'); }"));
      assert.throws(() => check("fetch('/api/human/me/permission-grants');"), /permission grant REST/u);
      assert.throws(() => check('const runtimeEndpoint = process.env.NIMI_RUNTIME_ENDPOINT;'), /Runtime endpoint custody/u);
      assert.doesNotThrow(() => check(null));
    }
  } finally {
    rmSync(genericGrpcDir, { recursive: true, force: true });
  }

  // Genuine protected Nimi Runtime gRPC bypasses MUST still fail closed
  const bypassCases = [
    [
      'default loopback Runtime gRPC port',
      "import * as grpc from '@grpc/grpc-js';\nexport const client = new grpc.Client('127.0.0.1:46371', grpc.credentials.createInsecure());\n",
    ],
    [
      'Nimi Runtime protobuf namespace',
      "import { credentials } from '@grpc/grpc-js';\nconst svc = 'nimi.runtime.v1.RuntimeAiService';\nexport { svc, credentials };\n",
    ],
    [
      'Nimi Runtime gRPC metadata header',
      "import { Metadata } from '@grpc/grpc-js';\nconst meta = new Metadata();\nmeta.set('x-nimi-app-id', 'acme.grpc-studio');\n",
    ],
  ];
  for (const [label, source] of bypassCases) {
    const bypassDir = makeProject({
      'NIMI_APP.md': '# gRPC Studio\n\nBypass fixture.\n',
      'src/bypass.ts': source,
    });
    try {
      assert.throws(
        () => validateAppProjectInputs(bypassDir, rawManifest, pkg, false),
        /app-owned protected Runtime gRPC client/u,
        `expected ${label} bypass to be rejected`,
      );
    } finally {
      rmSync(bypassDir, { recursive: true, force: true });
    }
  }
});

test('doctor and AST scanners skip verified nested Cargo build outputs while still scanning hand-authored directories', () => {
  const rawManifest = {
    schema_version: 2,
    app_id: 'acme.cargo-sidecar',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['native'],
    locales: { en: { display_name: 'Cargo Sidecar', summary: 'Native app with Rust sidecar' } },
    surface_tone: 'auto',
    access_mode: 'guest-preview',
    app_access: ['runtime.consume'],
    ai_slots: [{ slot_id: 'main', capability_contract: 'text.generate', label: 'Main', required: true }],
    storage_policy: { kind: 'nimi-mediated-default' },
    local_development: {
      electron: { renderer_origin: 'http://127.0.0.1:4425' },
    },
  };
  const pkg = {
    name: 'cargo-sidecar',
    version: '0.1.0',
    scripts: {
      dev: 'nimi-app dev --shell electron',
      'dev:shell': 'nimi-app dev',
      'dev:renderer': 'vite --host 127.0.0.1 --port 4425 --strictPort',
      'build:electron': 'tsc -p tsconfig.electron.json',
    },
  };
  const cargoCacheTag = 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by cargo.\n';
  const generatedProst = 'pub const CALLER_MODE: &str = "ACCOUNT_CALLER_MODE_EXTERNAL_PRINCIPAL";\npub const ENDPOINT: &str = "NIMI_RUNTIME_ENDPOINT";\n';
  const retiredAstSource = "import { NimiAppClient } from '@nimiplatform/kit/auth/app';\nexport const leak = NimiAppClient;\n";
  const baseFiles = {
    'NIMI_APP.md': '# Cargo Sidecar\n\nUses a Rust sidecar.\n',
    'src-tauri/Cargo.toml': '[package]\nname = "sidecar"\nversion = "0.1.0"\n',
    'src-tauri/src/lib.rs': 'pub fn ok() {}\n',
  };

  // 1. Clean source without Cargo target passes.
  const withoutCache = makeProject(baseFiles);
  try {
    const res = validateAppProjectInputs(withoutCache, rawManifest, pkg, false);
    assert.equal(res.manifest.app_id, 'acme.cargo-sidecar');
  } finally {
    rmSync(withoutCache, { recursive: true, force: true });
  }

  // 2. Identical source WITH genuine Cargo build output (Cargo.toml + Cargo CACHEDIR.TAG + .rustc_info.json) passes identically.
  const withRealCargoCache = makeProject({
    ...baseFiles,
    'src-tauri/target/CACHEDIR.TAG': cargoCacheTag,
    'src-tauri/target/.rustc_info.json': '{"rustc_fingerprint":1}\n',
    'src-tauri/target/debug/build/nimi-shell-protected-local-abc/out/nimi.runtime.v1.rs': generatedProst,
    'src-tauri/target/debug/build/sidecar-abc/out/generated.js': retiredAstSource,
  });
  try {
    const res = validateAppProjectInputs(withRealCargoCache, rawManifest, pkg, false);
    assert.equal(res.manifest.app_id, 'acme.cargo-sidecar');
    const resManaged = validateAppProjectInputs(withRealCargoCache, rawManifest, pkg, true);
    assert.equal(resManaged.manifest.app_id, 'acme.cargo-sidecar');
  } finally {
    rmSync(withRealCargoCache, { recursive: true, force: true });
  }

  // 3. Cross-target profile layout (.cargo-lock + deps/, no .rustc_info.json) also passes.
  const withCrossCargoCache = makeProject({
    ...baseFiles,
    'src-tauri/target/CACHEDIR.TAG': cargoCacheTag,
    'src-tauri/target/x86_64-pc-windows-msvc/release/.cargo-lock': '',
    'src-tauri/target/x86_64-pc-windows-msvc/release/deps/keep.txt': '',
    'src-tauri/target/x86_64-pc-windows-msvc/release/build/out/nimi.runtime.v1.rs': generatedProst,
  });
  try {
    const res = validateAppProjectInputs(withCrossCargoCache, rawManifest, pkg, false);
    assert.equal(res.manifest.app_id, 'acme.cargo-sidecar');
  } finally {
    rmSync(withCrossCargoCache, { recursive: true, force: true });
  }

  // 4. Hand-authored directories named target (or with only a single marker) MUST still be scanned and fail closed.
  const negativeCases = [
    [
      'same-named target dir without Cargo markers',
      {
        ...baseFiles,
        'src-tauri/target/handwritten.rs': generatedProst,
      },
    ],
    [
      'target dir with CACHEDIR.TAG only (single marker, no Cargo output metadata)',
      {
        ...baseFiles,
        'src-tauri/target/CACHEDIR.TAG': cargoCacheTag,
        'src-tauri/target/handwritten.rs': generatedProst,
      },
    ],
    [
      'non-Cargo dir with CACHEDIR.TAG and .rustc_info.json but no sibling Cargo.toml',
      {
        'NIMI_APP.md': '# Cargo Sidecar\n\nUses a Rust sidecar.\n',
        'src/target/CACHEDIR.TAG': cargoCacheTag,
        'src/target/.rustc_info.json': '{"rustc_fingerprint":1}\n',
        'src/target/handwritten.rs': generatedProst,
      },
    ],
    [
      'non-Cargo CACHEDIR.TAG inside Cargo project',
      {
        ...baseFiles,
        'src-tauri/target/CACHEDIR.TAG': 'Signature: 8a477f597d28d172789f06886806bc55\n# Created by custom tool.\n',
        'src-tauri/target/.rustc_info.json': '{"rustc_fingerprint":1}\n',
        'src-tauri/target/handwritten.rs': generatedProst,
      },
    ],
  ];
  for (const [label, files] of negativeCases) {
    const dir = makeProject(files);
    try {
      assert.throws(
        () => validateAppProjectInputs(dir, rawManifest, pkg, false),
        /app-owned Runtime endpoint custody/u,
        `expected ${label} to remain scanned (submitted mode) and fail closed`,
      );
      assert.throws(
        () => validateAppProjectInputs(dir, rawManifest, pkg, true),
        /external principal installed-app posture/u,
        `expected ${label} to remain scanned (managed mode) and fail closed`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
