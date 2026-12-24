# AGENTS.md

## Scope
- Applies to `apps/lab/**`, the hand-authored capability workbench in the root workspace. Root dependency installation, lockfile, and Nimi-coding guidance apply.
- Lab source, Electron host, manifests, and tests are maintained in this repository. Do not run scaffold init/sync or create app-scaffold intent/lock state for Lab.
- The App Tools starter lives in app-tools/templates/default-starter. Keep Lab examples, diagnostics and experiments in Lab.

## Hard Boundaries
- Consume Runtime and Realm only through SDK and reusable UI through Kit; do not create app-local platform truth, private transport, provider/model constants, or admission truth.
- Do not add app-local persistence commands or modules; history, export, artifacts, and storage use admitted Kit shell capabilities.
- Nimi Lab is local-development-only and must not carry public admission, listing, release, registry, or install truth.
- The native and HTTPS Web entries share Lab business surfaces. The Web entry uses the public remote Runtime SDK and a separately admitted source; it never installs a native shell bridge or substitutes another App's identity. Keep actual unsupported carrier operations explicit. Source admission, certificate trust, official login and first Home confirmation are operator prerequisites, not test fixtures.

## Capability Coverage
- A new canonical capability or important contract behavior from a third-party App adaptation ships with its Lab entry, a focused regression, and the real Desktop-supervised Lab acceptance path in the same task; if Lab cannot host it, record the specific lifecycle or input reason. See the README section "AI capability coverage".
- Lab-only entries live in `src/lab/lab-only/**` and join navigation through `descriptor.section`; they never change App Tools scaffold admission. Extend the [inventory test](test/lab-contract/ai-config.mjs), history policy and assets instead of adding a parallel capability list or evidence store.

## Retrieval Defaults
- Start with the task on the affected Lab route. Follow its SDK/Kit or shell dependency and the matching contract test when investigating or changing the behavior they cover.

## Internationalization
- All user-visible copy in `src/lab/**` and product shell surfaces goes through `src/shell/i18n/index.js` (`useTranslation` in components, bare `t()` in pure modules); never import `react-i18next` directly.
- Keep Lab-only strings under `src/shell/i18n/locales/{en,zh}/*.json`. Shared Studio and module strings live in `src/ai-studio-core/messages/` and `src/studio-modules/*/messages/`. Register bundles in [the bootstrap](src/shell/i18n/index.ts) and mirror both locales. `test/i18n-parity.test.mjs` checks key parity and overlapping ownership.
- Static data modules store i18n keys (e.g. `labelKey`) and translate at render time; prompts/directives sent to Runtime and UI Recipes gallery copy stay English.

## Styling
- `src/styles.css` imports Tailwind with `source(none)` and adds `@source "./**/*.{ts,tsx}"` so app composition classes are generated; Kit component classes come from the `@source` rules inside Kit's own `styles.css`. Keep new app utilities inside that scan.
- App plain CSS is wrapped in `@scope (.nimi-workbench-host)`; Kit Popover/Dialog content portals to `<body>` and escapes that scope, so portal-targeted styles must live in their own `@scope (<panel-root-class>)` block (single root per block) — see the history filter popover and image preview modal blocks at the end of `src/ai-studio-core/ai-studio-core.css`.
- Kit `Button` wraps children in one inline content span with pointer events disabled; composite rows that lay out structured children dissolve that wrapper with `> span { display: contents; }` (and restore `pointer-events: auto` where nested Tooltips need hover).

## Verification Commands
- For implementation changes, run the directly affected test and `pnpm --filter @nimiplatform/lab typecheck`; locale-key or bundle-registration changes include `test/i18n-parity.test.mjs`.
- Run `pnpm --filter @nimiplatform/lab test` for app-wide behavior or shared shell/SDK/Kit integration changes.
- Run `pnpm --filter @nimiplatform/lab run validate` when `nimi.app.yaml`, its App Access declaration, submitted-input role, or the validator changes; this checks manifest declarations, not product behavior.
