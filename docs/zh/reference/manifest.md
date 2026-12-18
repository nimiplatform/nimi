<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-scaf-004","rule.nimi.platform.app-ecosystem.p-napp-005a","rule.nimi.platform.app-ecosystem.p-napp-042a","rule.nimi.platform.app-ecosystem.p-napp-042d"],"sources":["app-tools/lib/app-manifest-v2.mjs","app-tools/lib/tunnel-reserved-paths.json","app-tools/lib/storefront-source.mjs","app-tools/lib/public-storefront.mjs","app-tools/lib/web-server.mjs","app-tools/README.md"]} -->

# App 清单参考（`nimi.app.yaml` v2）

同一个编辑器项目可以同时发布桌面包和网页版。在 `carriers` 声明两个目标，用 `ai_slots` 描述需要模型的功能，只申请应用用到的[权限](/zh/reference/app-access)。

将 `schema_version: 2` 写在 `nimi.app.yaml` 顶层，应用版本号写在 `package.json` 里。[`nimi-app check`](/zh/reference/cli) 和桌面安装都会拒绝 v1 字段。商店展示数据另有自己的结构版本和修订号。

## 示例：同一款编辑器发布桌面版与网页版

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

## 顶层字段表

`nimi.app.yaml` 顶层仅允许出现下表列出的字段，未知顶层字段会直接报错：

| 字段 | 必填 | 类型与合法值 | 说明 |
| --- | :---: | --- | --- |
| `schema_version` | 是 | `2` | 固定为整数 `2`。 |
| `app_id` | 是 | 点分小写标识 | 规范的唯一 App ID（如 `com.example.editor`）。 |
| `profile` | 否 | `'standalone'` | 默认为 `'standalone'`。 |
| `manifest_role` | 否 | `'submitted-input'` | 默认为 `'submitted-input'`。 |
| `carriers` | 是 | `'managed-web' \| 'native' \| 'web' \| 'mobile'` 的非空去重数组 | 声明 App 支持的全部目标 Carrier。 |
| `locales` | 是 | 语言映射（`1..16` 项，必须含 `en`） | 每项仅允许 `display_name`（最多 120 字）与 `summary`（单行，最多 280 字；分发时非空）。 |
| `surface_tone` | 否 | `'light' \| 'dark' \| 'auto'` | 默认为 `'auto'`；`nimi-app check` 会核对样式主题与该声明的一致性。 |
| `access_mode` | 否 | `'auth-required' \| 'guest-preview'` | 默认为 `'auth-required'`。 |
| `public_slug` | 否 | Hosted Web 短链标识 | 发布到 Hosted Web（`https://<slug>.nimi.xyz`）时必填。 |
| `routing_mode` | 否 | `'spa' \| 'static-pages'` | 控制 Hosted Web 的静态路由模式。 |
| `app_access` | 是 | 去重字符串数组（每项上限 128 字节） | 声明所需权限域（仅使用基础 App 私有存储时可填 `[]`）。详见 [App 权限参考](/zh/reference/app-access)。 |
| `embodiment_formats` | 否 | `string[]` | 声明实际支持的形象格式。需要桌面载体和 `agent.embodiment`。可填 `self`（应用自绘）、`vrm`、`vrma`（须同时支持 `vrm`）、`glb`（自包含动态作品）、`live2d` 或 `image`。 |
| `accepts_pc_work_handoff` | 否 | `boolean` | 为 `true` 时，必须同时在 `carriers` 中包含 `native` 或 `managed-web`，并在 `app_access` 中声明 `agent.body.pc`。 |
| `ai_slots` | 否 | 数组（最多 32 项） | 声明呈现在 Nimi Center 中的语义化 AI 槽位。 |
| `remote_access` | 否 | 对象（`mode`、`routes?`） | 配置 `direct` 或 `pc-app-tunnel` 远程接入模式。 |
| `storage_policy` | 是 | 对象（`kind`、`os_storage_disclosure?`） | 声明 Runtime 托管存储或原生操作系统存储策略。 |
| `build` | 否 | 对象 | 声明 `output_dir`（默认 `dist/renderer`）、`build_command`、`test_command` 与可选 `targets`。 |
| `desktop` | 否 | 对象 | 桌面端窗口配置（`desktop.window`，如 `title_bar_style`、默认与最小窗口尺寸）。 |
| `metadata` | 否 | 对象 | 允许键：`icon`、`release_notes`、`author`、`homepage_url`、`support_url`、`storefront`（`schema_version: 2`，见 [`metadata.storefront`](#storefront-v2)）。 |
| `safety_profile` | 否 | 对象 | 可选安全披露配置，说明适用人群、AI 交互/输出以及数据使用与分享边界（由 `app-safety-profile.mjs` 校验）。 |
| `local_development` | 按条件必填 | 对象 | 本地开发地址或命令（`electron.renderer_origin`、`web.command`、`mobile.command`）。**当 `carriers` 包含桌面载体（`managed-web` 或 `native`）时 `local_development.electron.renderer_origin` 必填；包含 `web` 时 `local_development.web` 必填**。 |

## 关键分区规则

### `ai_slots`（最多 32 个槽位）

每个槽位提供一个稳定标识符，供业务代码调用模型以及 `<nimi-model-pill slot-id="...">` / Nimi Center 绑定用户选择：

| 字段 | 必填 | 约束说明 |
| --- | :---: | --- |
| `slot_id` | 是 | 唯一标识，匹配 `^[a-z][a-z0-9_-]{0,31}$`（模板默认为 `main`）。 |
| `capability_contract` | 是 | [29 项规范能力目录](/zh/reference/capabilities) 中的精确 ID。 |
| `label` | 否 | 展示在 Nimi Center 中的单行标签（最多 80 字）。 |
| `description` | 否 | 单行用途说明（最多 200 字）。 |
| `required` | 否 | `boolean` — 标记该槽位是否为核心流程必需。 |
| `local_only` | 否 | `boolean` — 在 Runtime 强制执行 `ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY`。开启时 `allowed_routes` 不得包含 `'cloud'` 或 `'external'`。 |
| `allowed_routes` | 否 | `['local', 'cloud', 'external']` 的非空去重子集。 |

### `storage_policy`

- **`kind: nimi-mediated-default`**：使用 Runtime 提供的 App 私有 JSON 与二进制资产存储。仅包含 `managed-web` 的 App 必须使用该策略。
- **`kind: app-owned-os-storage`**：仅当 `carriers` 包含 `native` 时允许使用，且必须填写 `os_storage_disclosure`（`1..40` 条，每条含 `path_pattern`、`purpose` 和 `expected_size_band`，单项上限 500 字）。

### `remote_access`（`direct` 与 `pc-app-tunnel`）

- **`mode: direct`**（默认）：不得声明 `routes`。远程客户端通过 WebRTC DC1（`nimi-runtime-v1`）直连 Runtime。
- **`mode: pc-app-tunnel`**：必须在 `app_access` 中声明 `remote.tunnel`，并提供非空 `routes` 白名单（最多 128 条）。每条路由包含：
  - `path`：显式路径或带命名参数的资源路径（允许 `/api/items/:id` 这类 `:param` 路径段）。禁止 `/api/*` 通配、泛化前缀（`/api`、`/api/:param`、`/v1`、`/v1/:param`）以及所有保留前缀（`/__nimi`、`/.well-known`、`/admin`、`/system`、`/mcp`、`/mcp-servers`、`/internal`、`/_internal`、`/debug`、`/agent-skills`、`/community-hub`、`/experimental`、`/api/runtime-access`、`/api/v1`、`/api/mcp`、`/api/agent-skills`、`/api/community-hub`、`/api/experimental`，以及任意包含 `admin`、`system`、`mcp-servers`、`internal`、`_internal`、`debug`、`upload-link` 的路径段）。
  - `kind`：`'http'`（默认）或 `'websocket'`。
  - `methods`：`http` 路由必填，为 `['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']` 的非空去重子集；`websocket` 路由禁止填写。

### `build` 与 `build.targets`

- `output_dir`：规范相对路径（默认 `dist/renderer`）。
- `build_command` / `test_command`：单行命令，不能递归调用 `nimi-app build` 或 `nimi-app test`。
- `targets`：按已声明的 `carriers` 限定合法目标名：
  - `managed-web` -> `desktop-universal`（`os: any`、`arch: any`，默认 `runtime_entry: payload/index.html`）
  - `native` -> `windows-x86_64`、`macos-aarch64`
  - `web` -> `web`
  - 每个目标支持 `payload_path`、`runtime_entry`（必须以 `payload/` 开头）以及可选 `build_command`。

### `metadata.storefront`（Storefront v2） {#storefront-v2}

要通过 `nimi-app check --storefront` 与 `nimi-app pack --storefront --rev <int>`，需在顶层 `locales` 中至少声明 `en` 和 `zh`（含非空 `summary`，且商店展示的 `display_name` 不超过 80 字符），在仓库根目录提供对应的 `NIMI_APP.md`（英文）与 `NIMI_APP.zh.md`（中文），设置 `metadata.icon`（桌面载体须为 512x512 PNG，上限 512 KiB），并补齐 `metadata.storefront`：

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
      surface_tone: light # light | dark | vivid（区别于顶层壳层 surface_tone）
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

`compilePublicStorefront`（见 `app-tools/lib/storefront-source.mjs` 与 `public-storefront.mjs`）强制校验以下规则：

- **`metadata.storefront` 必填字段**：`schema_version`（`2`）、`default_locale`（固定为 `en`）、`primary_genre`（小写 slug）、`brand`（`accent_color` 六位十六进制色值 + `surface_tone`：`'light' | 'dark' | 'vivid'`）、`locales`（至少包含 `en` 与 `zh`）以及 `media`（`capsule_wide` 与 `showcase`）。可选字段包括 `secondary_genres`（最多 2 个且不可与 `primary_genre` 重复）与 `tag_ids`（最多 6 个去重 slug）。
- **禁止重复声明 `display_name` / `summary`**：名称与摘要统一写在顶层 `locales.<lang>`；`metadata.storefront.locales.<lang>` 中只填写 `tagline`（必填，上限 90 字）以及可选的 `highlights`（最多 4 条，每条包含 `id`、`title`、`description` 及可选 `showcase_id`）。
- **媒体素材规范**：仅接受静态 PNG 或 WebP（桌面载体图标须为 PNG）；`capsule_wide` 与 `showcase` 展示图（1–6 张）均须为 16:9（`1280x720` 至 `2560x1440`，单张上限 2 MiB）；可选槽位包括 `hero_banner`（16:9 或 21:9，可配 `focal_point`）、`capsule_portrait`（3:4）、`logo_mark`（透明背景字标，上限 1 MiB）以及 `icon`（默认复用 `metadata.icon`，显式声明时路径必须一致）。全部素材打包后不得超过 32 MiB。

## 应用说明文件（`NIMI_APP.md`）

每个 App 根目录必须提供面向用户的规范英文说明 **`NIMI_APP.md`**（展示在 Nimi Home 中）。其他语言翻译使用 **`NIMI_APP.<lang>.md`**（`lang !== 'en'`，例如 `NIMI_APP.zh.md`）。严禁创建 `NIMI_APP.en.md`、声明 `metadata.readme` 或回退读取 `README.md`。

## 已退役的 v1 字段、文件与导入（校验直接失败） {#v1-migration}

`nimi-app check` 与桌面端 Home 会直接拒绝以下已退役的 v1 清单字段、旧脚手架文件及旧版 Kit/SDK 导入：

| 已退役项 | v2 替代方案 |
| --- | --- |
| `platform` | `carriers: [...]` |
| `storage` | `storage_policy` |
| `version` | 统一使用 `package.json` 的 `version` |
| 顶层 `display_name`、`summary` 或 `metadata.summary` | `locales.en.display_name` 与 `locales.en.summary` |
| `metadata.readme` | 根目录 `NIMI_APP.md`（及 `NIMI_APP.<lang>.md`） |
| `required_standardized_feature_refs`、`capability_contract_refs`、随机 32 位十六进制 AIConfig ID | 语义化 `ai_slots`（如 `slot_id: main`）+ Nimi Center |
| `ai_config_ui` | 在 `ai_slots` 单项中声明 `allowed_routes` / `local_only` |
| `remote_access.wake_on_demand` | 由 PC Home 按已安装 App 单独开关控制 |
| `metadata.storefront.schema_version: 1` | `metadata.storefront.schema_version: 2` |
| `.nimi/config/build-profile.yaml`、`.nimi/config/app-identity.yaml`、`.nimi/scaffold.lock.json`、`.nimi/app-scaffold/intent.json`、`.nimi/admission/submission.yaml`、`.nimi/contracts/scaffold-boundary.yaml` | 单一 `nimi.app.yaml` v2（内联 `build:`）+ `.nimi/app-scaffold/lock.json` |
| `@nimiplatform/kit/auth/app`、`@nimiplatform/kit/core/app-session`、`@nimiplatform/kit/core/remote-app-session` | `@nimiplatform/app-shell`（`<nimi-shell>`、`waitForNimiShell()`、`shell.scope`） |
| 普通 App 内使用 `ModelConfigAIConfigSurface`、`AppModelConfigSurface`、`ModelConfigPanel`、`AIConfigRecordControls` | Nimi Center（`<nimi-model-pill slot-id="...">`、`shell.openCenter({ section: 'models', slotId })`） |
| `@nimiplatform/sdk/ai-runner`、`generateLocalAppTextCandidate`、`createPlatformClient` | `shell.scope.client.ai.*` 与 `@nimiplatform/sdk/ai` 中的 `createNimiLocalAppTextModel` |
| `@nimiplatform/kit/ui/themes/nimi-accent.css`、`<app>-accent.css` | App Shell 使用 `--nimi-shell-accent`；可选 Kit UI 引入 `styles.css` 与 `light.css` / `dark.css` |

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/lib/app-manifest-v2.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-manifest-v2.mjs)
- [`app-tools/lib/tunnel-reserved-paths.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/tunnel-reserved-paths.json)
- [`app-tools/lib/storefront-source.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/storefront-source.mjs)
- [`app-tools/lib/public-storefront.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/public-storefront.mjs)
- [`app-tools/lib/web-server.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/web-server.mjs)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
