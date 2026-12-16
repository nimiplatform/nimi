<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-042d","rule.nimi.platform.app-ecosystem.p-napp-029a","rule.nimi.platform.app-ecosystem.storefront-publication"],"sources":["app-tools/README.md","app-tools/lib/app-safety-profile.mjs","app-tools/lib/storefront-source.mjs","app-tools/lib/public-storefront.mjs"]} -->

# Get your app to users

You keep the code and release files in your GitHub repository. The Nimi App Registry reviews and records each version it admits. Nimi Home and the website show published products. Start with the outcome you want.

::: tip Prepare verification and release materials with AI
Your AI coding agent can audit `NIMI_APP.md`, `safety_profile`, manifest permissions, Storefront v2 assets, and local `.nimiapp` builds using the [Verify, package & ship prompt](/start/develop-with-ai#ship). Keep explicit human review and approval before pushing release tags or submitting to the Registry.
:::

| Goal | Prepare | Verify |
| --- | --- | --- |
| Try a desktop package locally | [Build and import a `.nimiapp`](/ship/desktop#local) | Open the installed copy in Home and finish a core task. No public listing is required. |
| Publish a desktop app | [Desktop release](/ship/desktop#release), provenance and Registry submission | Test the admitted version on a target computer. Check updates when the next version is admitted. |
| Share an app URL | [Hosted Web or your HTTPS site](/ship/web-and-mobile#hosted) | Test sign-in, the PC connection and a real action from the published URL. |
| Update a public listing | [Storefront package](#storefront) | Check the copy, artwork and version users see. You can revise the listing separately. |
| Distribute an Android app | [Release App Link and signed package](/ship/web-and-mobile#android) | Test sign-in and connection on a device. You publish to the store. |

The public catalog requires an open-source GitHub repository, a matching open-source license and immutable GitHub Releases.

## 1. Write the introduction users see in Home

Put the English introduction in `NIMI_APP.md` at the project root. Add translations alongside it, for example `NIMI_APP.zh.md`. The check rejects `NIMI_APP.en.md` and `metadata.readme`. Keep build and contributor instructions in `README.md`.

Answer the questions a user has before trying the app.

- What can I do, and where should I start?
- Which models and settings do I need? What might cost money?
- Which data stays on my device, what reaches a provider, and how do I delete it?
- What platform or file limits apply? How can I get help without sharing credentials or private content?

## 2. Verify data, permissions, and safety disclosures

Review `nimi.app.yaml` (`schema_version: 2`) to confirm every declaration matches real code behavior:

- **`app_access`**: Declare only the domains your App actually invokes. Unnecessary domains slow review and can bump remote Web Apps from Tier-1 to Tier-2 approval.
- **`ai_slots`**: Declare accurate `capability_contract`, `label`, `required`, and `local_only` / `allowed_routes` constraints.
- **`storage_policy`**: Prefer `kind: nimi-mediated-default`. If a `native` App writes outside Runtime-managed storage (`kind: app-owned-os-storage`), supply a clear `os_storage_disclosure`.
- **`safety_profile`**. Follow the [declaration guide](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/safety-declaration.md) for this version’s audience, AI interactions and outputs, data use and sharing. You may omit it for local development and import. Omission means “undeclared.” Check the current Registry policy and supply the full declaration when required.
- **`remote_access`** *(when using `pc-app-tunnel`)*: List exact allowlisted `/api/*` paths and HTTP methods; confirm no wildcards or reserved prefixes remain.
- **`package.json`**: Confirm `version` is the exact release version (never duplicate `version` inside `nimi.app.yaml`), and replace any local `.tgz` overrides or `workspace:*` references with published npm version ranges.

## 3. Check the project before tagging

Run these checks before creating a tag. If sync changes files, review and commit them, then check the exact commit you plan to release.

```bash
pnpm install --frozen-lockfile
pnpm exec nimi-app sync
pnpm exec nimi-app check --production
pnpm exec nimi-app test
```

`nimi-app check --production` verifies:

- `nimi.app.yaml` v2 schema validity and zero retired v1 keys/files.
- AST contract gates (`<nimi-model-pill slot-id>`, carrier import rules, retired Kit/SDK bans, `remote_access.routes` allowlist safety, `surface_tone` consistency).
- `node_modules` alignment with `pnpm-lock.yaml`, with hard failure on local `.tgz` overrides or `workspace:*` links.
- Canonical `NIMI_APP.md` presence and valid icon/media declarations.

## 4. Prepare a public listing {#storefront}

To publish a public Storefront listing (`https://nimi.ai/apps/<slug>` and the Nimi Home Storefront), declare `en` and `zh` entries under top-level `locales.<lang>`, provide both root `NIMI_APP.md` and `NIMI_APP.zh.md`, and add a complete `metadata.storefront` (`schema_version: 2`, `default_locale: en`) block with `primary_genre`, `brand` (`accent_color`, `surface_tone`), localized `tagline` / `highlights`, and `media` (`capsule_wide` and 1–6 `showcase` posters).

Copy the minimal passing YAML block and field constraints from [App Manifest Reference — `metadata.storefront`](/reference/manifest#storefront-v2), run `pnpm exec nimi-app sync` to generate `.github/workflows/nimi-storefront-release.yml`, and validate/pack the Storefront bundle locally:

```bash
pnpm exec nimi-app check --storefront --production --json
pnpm exec nimi-app pack --storefront --rev 1 --production --json
```

Storefront revisions (`--rev <int>`) can advance independently of desktop or web code releases; pushing a protected tag such as `storefront-<slug>-v1` triggers `.github/workflows/nimi-storefront-release.yml`.

## 5. Follow the release through to first use

1. **Submit.** Run `pnpm exec nimi-app sync` so your managed GitHub Actions workflows are up to date, then publish an immutable GitHub Release with build attestations from a protected tag: `v*` (`.github/workflows/nimi-app-release.yml`) for desktop, `web-v*` (`.github/workflows/nimi-web-release.yml`) for Hosted Web, and `storefront-<slug>-v<rev>` (`.github/workflows/nimi-storefront-release.yml`) for listings. Follow the [Registry submission guide](https://github.com/nimiplatform/nimi-app-registry) for that version.
2. **Review.** Automated checks verify the source, version and artifacts. Maintainers review access, storage and safety declarations, app behavior and listing materials before recording admission.
3. **Go live.** Confirm that the selected version and listing revision are active. Open the app details in Home or on the website and verify the install or launch button points to the expected release.
4. **Use the app.** Users decide whether to install or open it. Home shows declared access. Runtime checks the app's registered identity, declarations and session on each operation. Privileged remote sources and specific integration operations require separate authorization. Complete a real task with a user-selected model.

## Source Basis

- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`app-tools/lib/app-safety-profile.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-safety-profile.mjs)
- [`app-tools/skills/nimi-app-lifecycle/references/safety-declaration.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/safety-declaration.md)
- [`app-tools/lib/storefront-source.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/storefront-source.mjs)
- [`app-tools/lib/public-storefront.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/public-storefront.mjs)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/hosted-web.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/hosted-web.authority.yaml)
