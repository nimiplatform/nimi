<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-scaf-004","rule.nimi.platform.app-ecosystem.p-napp-005a","rule.nimi.platform.app-ecosystem.p-napp-042a","rule.nimi.platform.app-ecosystem.p-napp-042d"],"sources":["app-tools/lib/app-manifest-v2.mjs","app-tools/lib/tunnel-reserved-paths.json","app-tools/lib/storefront-source.mjs","app-tools/lib/public-storefront.mjs","app-tools/lib/web-server.mjs","app-tools/README.md"]} -->

# App Manifest Reference (`nimi.app.yaml` v2)

An editor can ship a desktop package and a Web version from one project. List both targets under `carriers`, describe each feature in `ai_slots` and declare only the [permissions](/reference/app-access) the App uses.

Keep `schema_version: 2` at the root of `nimi.app.yaml`. Set the App version in `package.json`. [`nimi-app check`](/reference/cli) and Desktop installation reject v1 fields. Storefront metadata uses its own schema version and revision.

## Example for a desktop and Web editor

```yaml
schema_version: 2
app_id: com.example.editor
profile: standalone
manifest_role: submitted-input
carriers:
  - managed-web
  - web
public_slug: example-editor
routing_mode: spa
locales:
  en:
    display_name: Example Editor
    summary: Draft and refine documents with local or cloud Nimi AI.
  zh:
    display_name: 示例编辑器
    summary: 使用本地或云端 Nimi AI 撰写与润色文档。
surface_tone: auto
access_mode: auth-required
app_access:
  - runtime.consume
ai_slots:
  - slot_id: main
    capability_contract: text.generate
    label: Writing Model
    description: Primary model for drafting and editing.
    required: true
    local_only: false
    allowed_routes:
      - local
      - cloud
      - external
storage_policy:
  kind: nimi-mediated-default
build:
  output_dir: dist/renderer
  build_command: pnpm run build
  test_command: pnpm run test:app
metadata:
  icon: assets/app-icon.png
  author: Example Team
  homepage_url: https://example.com
  support_url: https://example.com/support
local_development:
  electron:
    renderer_origin: http://127.0.0.1:1455
  web:
    command: pnpm run dev:web-renderer
```

## Top-level fields

Only the fields below are allowed at the root of `nimi.app.yaml`; unrecognized top-level keys fail validation:

| Field | Required | Type & Allowed Values | Notes |
| --- | :---: | --- | --- |
| `schema_version` | Yes | `2` | Fixed integer `2`. |
| `app_id` | Yes | Dotted string | Canonical lowercase dotted App ID (e.g. `com.example.editor`). |
| `profile` | No | `'standalone'` | Defaults to `'standalone'`. |
| `manifest_role` | No | `'submitted-input'` | Defaults to `'submitted-input'`. |
| `carriers` | Yes | Non-empty unique array of `'managed-web' \| 'native' \| 'web' \| 'mobile'` | Declares every carrier the App targets. |
| `locales` | Yes | Map (`1..16` locale keys, must contain `en`) | Each entry allows only `display_name` (max 120 chars) and `summary` (single line, max 280 chars; non-empty for distribution). |
| `surface_tone` | No | `'light' \| 'dark' \| 'auto'` | Defaults to `'auto'`. Checked for consistency against app CSS/shell theme by `nimi-app check`. |
| `access_mode` | No | `'auth-required' \| 'guest-preview'` | Defaults to `'auth-required'`. |
| `public_slug` | No | Hosted Web slug | Required for Hosted Web publishing (`https://<slug>.nimi.xyz`). |
| `routing_mode` | No | `'spa' \| 'static-pages'` | Controls Hosted Web static routing behavior. |
| `app_access` | Yes | Array of unique strings (max 128 bytes each) | Declares requested permission domains (may be `[]` if only base App-private storage is needed). See [App Access Reference](/reference/app-access). |
| `embodiment_formats` | No | `string[]` | List of supported display formats. Declare `agent.embodiment` and a desktop carrier. Use `self` for an App-provided appearance, `vrm`, `vrma` (requires `vrm`), `glb` for self-contained animated works, `live2d` or `image` only for formats the App actually handles. |
| `accepts_pc_work_handoff` | No | `boolean` | When `true`, requires `native` or `managed-web` in `carriers` AND `agent.body.pc` in `app_access`. |
| `ai_slots` | No | Array (max 32 entries) | Declares semantic AI slots exposed in Nimi Center. |
| `remote_access` | No | Object (`mode`, `routes?`) | Configures `direct` or `pc-app-tunnel` remote access. |
| `storage_policy` | Yes | Object (`kind`, `os_storage_disclosure?`) | Declares Runtime-mediated or OS-owned storage policy. |
| `build` | No | Object | Declares `output_dir` (default `dist/renderer`), `build_command`, `test_command`, and optional `targets`. |
| `desktop` | No | Object | Optional desktop window configuration (`desktop.window`, such as `title_bar_style` and initial/minimum dimensions) for desktop carriers. |
| `metadata` | No | Object | Allowed keys: `icon`, `release_notes`, `author`, `homepage_url`, `support_url`, `storefront` (`schema_version: 2`; see [`metadata.storefront`](#storefront-v2)). |
| `safety_profile` | No | Object | Optional safety disclosure covering target audience, AI interaction/output behavior, and data/sharing posture (validated by `app-safety-profile.mjs`). |
| `local_development` | Conditional | Object | Local dev origin/command config (`electron.renderer_origin`, `web.command`, `mobile.command`). **Required (`local_development.electron.renderer_origin`) when `carriers` includes a desktop carrier (`managed-web` or `native`), and required (`local_development.web`) when `carriers` includes `web`**. |

## Detailed section contracts

### `ai_slots` (Max 32 Slots)

Each slot declares a stable slug that your code passes when invoking AI capabilities and that `<nimi-model-pill slot-id="...">` / Nimi Center binds to user model choices:

| Field | Required | Contract |
| --- | :---: | --- |
| `slot_id` | Yes | Unique slug matching `^[a-z][a-z0-9_-]{0,31}$` (starter default: `main`). |
| `capability_contract` | Yes | Exact canonical ID from the [29 Canonical Capabilities](/reference/capabilities). |
| `label` | No | Single-line label (max 80 chars) displayed in Nimi Center. |
| `description` | No | Single-line description (max 200 chars). |
| `required` | No | `boolean` — indicates whether the App needs this slot configured to run its core flow. |
| `local_only` | No | `boolean` — enforces `ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY` in Runtime. Cannot combine `local_only: true` with `'cloud'` or `'external'` in `allowed_routes`. |
| `allowed_routes` | No | Non-empty unique subset of `['local', 'cloud', 'external']`. |

### `storage_policy`

- **`kind: nimi-mediated-default`**: Uses Runtime's App-private JSON and binary asset storage. Mandatory for `managed-web`-only Apps (they cannot request `app-owned-os-storage`).
- **`kind: app-owned-os-storage`**: Allowed only when `carriers` includes `native`. Requires `os_storage_disclosure` (`1..40` entries, each with `path_pattern`, `purpose`, and `expected_size_band`, max 500 chars each).

### `remote_access` (`direct` vs. `pc-app-tunnel`)

- **`mode: direct`** *(default)*: Must not declare `routes`. Remote clients talk directly to Runtime over WebRTC DC1 (`nimi-runtime-v1`).
- **`mode: pc-app-tunnel`**: Requires `remote.tunnel` in `app_access` and a non-empty `routes` allowlist (max 128 routes). Each route specifies:
  - `path`: Explicit path or parameterized resource pattern (named `:param` segments such as `/api/items/:id` are allowed). Wildcards like `/api/*`, blanket prefixes (`/api`, `/api/:param`, `/v1`, `/v1/:param`), and reserved prefixes (`/__nimi`, `/.well-known`, `/admin`, `/system`, `/mcp`, `/mcp-servers`, `/internal`, `/_internal`, `/debug`, `/agent-skills`, `/community-hub`, `/experimental`, `/api/runtime-access`, `/api/v1`, `/api/mcp`, `/api/agent-skills`, `/api/community-hub`, `/api/experimental`, or any path segment matching `admin`, `system`, `mcp-servers`, `internal`, `_internal`, `debug`, `upload-link`) are rejected fail-closed.
  - `kind`: `'http'` *(default)* or `'websocket'`.
  - `methods`: Required non-empty unique subset of `['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']` for `http` routes; forbidden on `websocket` routes.

### `build` and `build.targets`

- `output_dir`: Canonical relative path (defaults to `dist/renderer`).
- `build_command` / `test_command`: Single-line shell commands; must not recursively call `nimi-app build` or `nimi-app test`.
- `targets`: Optional map restricted to targets matching your declared `carriers`:
  - `managed-web` -> `desktop-universal` (`os: any`, `arch: any`, default `runtime_entry: payload/index.html`)
  - `native` -> `windows-x86_64`, `macos-aarch64`
  - `web` -> `web`
  - Each target supports `payload_path`, `runtime_entry` (must start with `payload/`), and optional `build_command`.

### `metadata.storefront` (Storefront v2) {#storefront-v2}

To pass `nimi-app check --storefront` and `nimi-app pack --storefront --rev <int>`, declare both `en` and `zh` in top-level `locales` (with non-empty `summary` and `display_name` up to 80 characters), place matching `NIMI_APP.md` (`en`) and `NIMI_APP.zh.md` (`zh`) files at the repository root, set `metadata.icon` (512x512 PNG for desktop carriers, up to 512 KiB), and populate `metadata.storefront`:

```yaml
locales:
  en:
    display_name: Example Editor
    summary: Draft and refine documents with local or cloud Nimi AI.
  zh:
    display_name: 示例编辑器
    summary: 使用本地或云端 Nimi AI 撰写与润色文档。
metadata:
  icon: assets/app-icon.png
  storefront:
    schema_version: 2
    default_locale: en
    primary_genre: productivity
    secondary_genres: []
    tag_ids:
      - writing
    brand:
      accent_color: '#1476D4'
      surface_tone: light # light | dark | vivid (distinct from top-level shell surface_tone)
    locales:
      en:
        tagline: Local-first AI writing workspace.
        highlights:
          - id: live-drafting
            title: Streaming drafts
            description: Draft and revise documents with any local or cloud model bound in Nimi Center.
            showcase_id: workspace-view
      zh:
        tagline: 本地优先的 AI 文档写作工作台。
        highlights:
          - id: live-drafting
            title: 流式起草与润色
            description: 通过 Nimi Center 绑定的本地或云端模型流式生成与修改文档。
            showcase_id: workspace-view
    media:
      capsule_wide:
        default: assets/storefront/capsule-wide.png
        alt:
          en: Example Editor banner
          zh: 示例编辑器横幅
      showcase:
        - id: workspace-view
          kind: poster
          target_carrier: all # all | desktop | hosted-web | bundled
          is_fictional_sample: false
          default: assets/storefront/showcase-workspace.png
          title:
            en: Clean writing workspace
            zh: 简洁的写作工作区
          caption:
            en: Stream summaries and edits without managing provider API keys.
            zh: 无需管理服务商 API Key 即可流式生成与改写文档。
          alt:
            en: Screenshot of Example Editor writing workspace
            zh: 示例编辑器写作工作区界面截图
```

Key validation rules enforced by `compilePublicStorefront` (`app-tools/lib/storefront-source.mjs` and `public-storefront.mjs`):

- **Required keys under `metadata.storefront`**: `schema_version` (`2`), `default_locale` (`en`), `primary_genre` (lowercase slug), `brand` (`accent_color` `#RRGGBB` + `surface_tone`: `'light' | 'dark' | 'vivid'`), `locales` (must cover at least `en` and `zh`), and `media` (`capsule_wide` + `showcase`). Optional keys: `secondary_genres` (up to 2 unique slugs distinct from `primary_genre`) and `tag_ids` (up to 6 unique slugs).
- **No duplicate `display_name` / `summary`**: Keep `display_name` and `summary` solely under top-level `locales.<lang>`. Each `metadata.storefront.locales.<lang>` entry supplies `tagline` (required, max 90 chars) and optional `highlights` (up to 4 items with `id`, `title`, `description`, optional `showcase_id`).
- **Media constraints**: Static PNG or WebP images only (PNG required for desktop `icon`); `capsule_wide` and `showcase` posters (1–6 items) must be 16:9 (`1280x720` to `2560x1440`, up to 2 MiB each); optional slots include `hero_banner` (16:9 or 21:9 with optional `focal_point`), `capsule_portrait` (3:4), `logo_mark` (transparent wordmark, up to 1 MiB), and `icon` (defaults to `metadata.icon` and must share its path if set). Total archive size is capped at 32 MiB.

## App introduction (`NIMI_APP.md`)

Every App repository must place its canonical English user-facing introduction in **`NIMI_APP.md`** at the project root (displayed inside Nimi Home). Translations use **`NIMI_APP.<lang>.md`** (`lang !== 'en'`, e.g. `NIMI_APP.zh.md`). `NIMI_APP.en.md`, `metadata.readme`, and falling back to `README.md` are forbidden.

## Retired v1 fields, files, and imports (fail closed) {#v1-migration}

`nimi-app check` and Desktop Home immediately reject retired v1 manifest fields, scaffold files, and legacy Kit/SDK imports:

| Retired v1 Item | Replacement in v2 |
| --- | --- |
| `platform` | `carriers: [...]` |
| `storage` | `storage_policy` |
| `version` | `package.json` `version` (sole version source) |
| Top-level `display_name`, `summary`, or `metadata.summary` | `locales.en.display_name` and `locales.en.summary` |
| `metadata.readme` | Root `NIMI_APP.md` (and `NIMI_APP.<lang>.md`) |
| `required_standardized_feature_refs`, `capability_contract_refs`, random 32-hex AIConfig IDs | Semantic `ai_slots` slugs (`slot_id: main`, etc.) + Nimi Center |
| `ai_config_ui` | `allowed_routes` / `local_only` on `ai_slots` entries |
| `remote_access.wake_on_demand` | Per-installation remote wake toggle owned by PC Home |
| `metadata.storefront.schema_version: 1` | `metadata.storefront.schema_version: 2` |
| `.nimi/config/build-profile.yaml`, `.nimi/config/app-identity.yaml`, `.nimi/scaffold.lock.json`, `.nimi/app-scaffold/intent.json`, `.nimi/admission/submission.yaml`, `.nimi/contracts/scaffold-boundary.yaml` | Single `nimi.app.yaml` v2 (inline `build:`) + `.nimi/app-scaffold/lock.json` |
| `@nimiplatform/kit/auth/app`, `@nimiplatform/kit/core/app-session`, `@nimiplatform/kit/core/remote-app-session` | `@nimiplatform/app-shell` (`<nimi-shell>`, `waitForNimiShell()`, `shell.scope`) |
| `ModelConfigAIConfigSurface`, `AppModelConfigSurface`, `ModelConfigPanel`, `AIConfigRecordControls` in ordinary Apps | Nimi Center (`<nimi-model-pill slot-id="...">`, `shell.openCenter({ section: 'models', slotId })`) |
| `@nimiplatform/sdk/ai-runner`, `generateLocalAppTextCandidate`, `createPlatformClient` | `shell.scope.client.ai.*` and `createNimiLocalAppTextModel` from `@nimiplatform/sdk/ai` |
| `@nimiplatform/kit/ui/themes/nimi-accent.css`, `<app>-accent.css` | `--nimi-shell-accent` for App Shell; `styles.css` + `light.css` / `dark.css` for optional Kit UI |

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/lib/app-manifest-v2.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-manifest-v2.mjs)
- [`app-tools/lib/tunnel-reserved-paths.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/tunnel-reserved-paths.json)
- [`app-tools/lib/storefront-source.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/storefront-source.mjs)
- [`app-tools/lib/public-storefront.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/public-storefront.mjs)
- [`app-tools/lib/web-server.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/web-server.mjs)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
