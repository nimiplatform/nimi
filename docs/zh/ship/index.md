<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-042d","rule.nimi.platform.app-ecosystem.p-napp-029a","rule.nimi.platform.app-ecosystem.storefront-publication"],"sources":["app-tools/README.md","app-tools/lib/app-safety-profile.mjs","app-tools/lib/storefront-source.mjs","app-tools/lib/public-storefront.mjs"]} -->

# 把应用交给用户

应用和发布包保留在你的 GitHub 仓库中。Nimi App Registry 审核具体版本并记录准入信息。Nimi Home 和官网负责展示已上线的产品。先选你准备交付的内容。

::: tip 让 AI 协助准备验收清单与发布材料
可以使用[验收、打包与发布提示词](/zh/start/develop-with-ai#ship)，让 AI Coding Agent 核对 `NIMI_APP.md`、`safety_profile`、清单权限、Storefront v2 素材并完成本地 `.nimiapp` 构建；推送发布标签与提交 Registry 前仍由你亲自审阅并确认授权。
:::

| 目标 | 应准备的内容 | 怎样确认 |
| --- | --- | --- |
| 在本机试用桌面包 | [构建并导入 `.nimiapp`](/zh/ship/desktop#local) | 从 Home 打开安装后的应用并完成一次核心任务。无需先申请公开上架。 |
| 公开发布桌面应用 | [桌面发行包](/zh/ship/desktop#release)、来源证明和 Registry 提交 | 检查获准版本能否在目标电脑上安装和运行。下一版获准后再验证更新。 |
| 给用户一个可访问的网址 | [Hosted Web 或自有 HTTPS 站点](/zh/ship/web-and-mobile#hosted) | 用正式地址测试登录、主电脑连接和一次真实操作。 |
| 更新公开商店介绍 | [Storefront 展示包](#storefront) | 检查用户看到的文案、图片和版本。展示内容可单独修订。 |
| 发布 Android 应用 | [正式 App Link 和签名包](/zh/ship/web-and-mobile#android) | 在真机验证登录回调和连接。应用作者负责商店分发。 |

进入公开目录的应用需要 GitHub 开源仓库、相符的开源许可和不可变 GitHub Release。

## 1. 写好 Home 里的应用介绍

用户会在 Home 中看到根目录下的英文 `NIMI_APP.md`。其他语言使用同级文件，如 `NIMI_APP.zh.md`。使用 `NIMI_APP.en.md` 或清单字段 `metadata.readme` 会导致检查失败。开发、构建和贡献步骤留在 `README.md` 中。

让用户在操作前能回答这几个问题。

- 我能做什么？第一次打开从哪里开始？
- 需要哪些模型或设置？哪些操作可能产生费用？
- 什么数据会保留在设备上，什么会发给服务商，如何删除？
- 有哪些设备、文件大小或功能限制？遇到问题怎样求助，同时避免泄露凭证和私人内容？

## 2. 核对数据、权限与安全披露

逐项复查 `nimi.app.yaml`（`schema_version: 2`），确保声明与真实代码一致：

- **`app_access`**：只保留应用实际调用的权限域。多余权限会增加审核负担，还可能让远程 Web 应用从 Tier-1 升级为需要 PC 审批的 Tier-2。
- **`ai_slots`**：准确填写 `capability_contract`、`label`、`required` 以及 `local_only` / `allowed_routes` 约束。
- **`storage_policy`**：优先使用 `kind: nimi-mediated-default`。如果 `native` 应用确实读写 Runtime 托管目录之外的系统路径（`kind: app-owned-os-storage`），必须提供清晰的 `os_storage_disclosure`。
- **`safety_profile`**。按[声明指南](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/safety-declaration.md)核对这个版本的适用人群、AI 交互和输出、数据使用及分享方式。本地开发和导入时可以省略，省略表示“尚未声明”。公开提交前查看 Registry 的要求，需要时填写完整声明。
- **`remote_access`** *（使用 `pc-app-tunnel` 时）*：逐条声明允许穿透的 `/api/*` 路径与方法，确认不含通配符或保留前缀。
- **`package.json`**：确认 `version` 为本次发布的准确版本号（切勿在 `nimi.app.yaml` 中重复声明 `version`），并将所有本地 `.tgz` 覆盖或 `workspace:*` 依赖替换为已发布的 npm 版本范围。

## 3. 在发布前检查项目

打标签前运行检查和测试。如果同步时有文件变更，确认后提交，再对将要发布的提交重新检查。

```bash
pnpm install --frozen-lockfile
pnpm exec nimi-app sync
pnpm exec nimi-app check --production
pnpm exec nimi-app test
```

`nimi-app check --production` 会统一核验：

- `nimi.app.yaml` v2 结构合法性，且无残留的已退役 v1 字段或旧配置文件。
- AST 契约规则（`<nimi-model-pill slot-id>`、载体导入边界、已退役 Kit/SDK 禁令、`remote_access.routes` 白名单安全、`surface_tone` 一致性）。
- `node_modules` 与 `pnpm-lock.yaml` 精确对齐，并硬性拦截本地 `.tgz` 覆盖或 `workspace:*` 链接。
- 根目录规范 `NIMI_APP.md` 以及图标/媒体声明有效性。

## 4. 准备公开商店页面 {#storefront}

如需发布公开商店页面（`https://nimi.ai/apps/<slug>` 与 Nimi Home 应用商店），请在顶层 `locales.<lang>` 中同时声明 `en` 和 `zh`，提供根目录 `NIMI_APP.md` 与 `NIMI_APP.zh.md`，并在 `nimi.app.yaml` 中补齐完整的 `metadata.storefront`（`schema_version: 2`、`default_locale: en`），包含 `primary_genre`、`brand`（`accent_color`、`surface_tone`）、多语言 `tagline` / `highlights` 以及 `media`（`capsule_wide` 与 1–6 张 `showcase` 展示图）。

可直接参照[App 清单参考 —— `metadata.storefront`](/zh/reference/manifest#storefront-v2) 中的最小通过示例与字段约束，运行 `pnpm exec nimi-app sync` 生成 `.github/workflows/nimi-storefront-release.yml`，随后在本地执行 Storefront 生产校验与打包：

```bash
pnpm exec nimi-app check --storefront --production --json
pnpm exec nimi-app pack --storefront --rev 1 --production --json
```

Storefront 修订号（`--rev <int>`）可以独立于桌面端或 Web 端代码版本单独递增发布；推送受保护标签（如 `storefront-<slug>-v1`）即可触发 `.github/workflows/nimi-storefront-release.yml`。

## 5. 从 GitHub 发布到用户安装

1. **提交**。先运行 `pnpm exec nimi-app sync` 确保托管 GitHub Actions 工作流处于最新状态，再从受保护的标签发布不可变的 GitHub Release 和构建来源证明：桌面包用 `v*`（`.github/workflows/nimi-app-release.yml`），Hosted Web 用 `web-v*`（`.github/workflows/nimi-web-release.yml`），商店展示包用 `storefront-<slug>-v<rev>`（`.github/workflows/nimi-storefront-release.yml`）。随后按 [Registry 指南](https://github.com/nimiplatform/nimi-app-registry)提交该版本的审核请求。
2. **审核**。自动检查核对来源、版本和产物。维护者审查权限、存储与安全声明、应用内容及展示材料，记录是否准入。
3. **上线**。确认所选版本与商店修订已生效，再从官网或 Home 打开应用详情页。检查下载或打开按钮是否对应本次发布。
4. **实际使用**。用户决定是否安装或打开应用。Home 展示清单所需的权限域，Runtime 根据注册身份、声明和会话核验操作。高权限远程来源和具体集成操作需另行授权。用用户选择的模型完成一次真实任务。

## Source Basis

- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`app-tools/lib/app-safety-profile.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-safety-profile.mjs)
- [`app-tools/skills/nimi-app-lifecycle/references/safety-declaration.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/safety-declaration.md)
- [`app-tools/lib/storefront-source.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/storefront-source.mjs)
- [`app-tools/lib/public-storefront.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/public-storefront.mjs)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/hosted-web.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/hosted-web.authority.yaml)
