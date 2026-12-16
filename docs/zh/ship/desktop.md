<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-029a","rule.nimi.platform.app-ecosystem.p-napp-035a"],"sources":["app-tools/README.md","app-tools/lib/app-pack.mjs"]} -->

# 打包并发布桌面应用

先在 Home 中导入自己的 `.nimiapp` 文件，确认能完成用户日常的操作。只想在本机试用，可以在[导入后](#local)停下。想让其他人在目录里找到它，再[发布到 GitHub](#release) 并提交审核。

## 1. 选择目标并打包

根据清单中的载体选择构建目标。

| 载体 | 构建 / 打包目标 | 产物形态 | 构建机要求 |
| --- | --- | --- | --- |
| **`managed-web`** | `desktop-universal` | 单一跨平台 `.nimiapp` 包，同时运行于 macOS arm64 与 Windows x64 | 安装[配套 Node.js 和 pnpm](/zh/start/install) 的系统 |
| **`native`** | `macos-aarch64`、`windows-x86_64` | 分平台 `.nimiapp` 包（可配合 `--aggregate` 聚合元数据） | 需在对应操作系统/架构上构建（并匹配对应平台的 Kit protected-local 原生包） |

### `managed-web`（通用桌面包）

```bash
pnpm exec nimi-app build --target desktop-universal --production
pnpm exec nimi-app pack --target desktop-universal --production
```

### `native`（分平台 Electron 包）

在对应的目标宿主机上执行（Apple Silicon macOS 使用 `macos-aarch64`，Windows x64 使用 `windows-x86_64`）：

```bash
# macOS Apple Silicon
pnpm exec nimi-app build --target macos-aarch64 --production
pnpm exec nimi-app pack --target macos-aarch64 --production

# Windows x64
pnpm exec nimi-app build --target windows-x86_64 --production
pnpm exec nimi-app pack --target windows-x86_64 --production
```

生成的 `.nimiapp` 包与发布元数据位于 `dist/nimi-app/` 目录下。

> [!NOTE] 本地 `.tgz` 覆盖的适用边界
> `pnpm-workspace.yaml` 中的本地 `.tgz` 归档覆盖仅允许在本地试打 `pack --target <t> --production` 时使用，`check --production` 与 `build --production` 会直接拦截本地归档。正式发布必须使用已发布到 npm 的包版本。

## 2. 在 Home 中导入并试用 {#local}

推送到 GitHub Releases 之前，请先用已安装的 **Nimi Home** 对真实 `.nimiapp` 包做端到端验收（不依赖开发者模式）：

1. 打开 **Nimi Home → 应用 → 添加应用 → 导入本地包（Import local package）**。
2. 选择 `dist/nimi-app/` 下的 `.nimiapp` 归档。
3. 从 Home 启动已安装的应用并走完核心路径：
   - 打开 Nimi Center，为所有必填槽位绑定模型并发起真实 AI 调用。
   - 关闭并重新打开应用，确认应用私有存储中的数据正常持久化。
   - 检查 Home 应用详情页中的 `NIMI_APP.md` 展示是否准确完整。

本地导入的包在安装后保持不可变；验证新改动时请重新打包并再次导入。

## 3. 从自己的 GitHub 仓库发布 {#release}

进入公共目录的 Nimi App 必须托管在公开 GitHub 仓库中，并启用不可变发布与标签保护：

1. 在 GitHub 仓库 **Settings → General → Releases** 中开启 **Release immutability**。
2. 在 **Settings → Rules → Rulesets** 中为 `v*`（若同步发布 Storefront 包则一并保护 `storefront-*-v*`）创建启用状态的标签规则集，勾选 **Restrict updates** 与 **Restrict deletions**。
3. 创建一个仅授权给当前仓库、权限为 **Administration: Read-only** 的 fine-grained PAT，保存为 Actions Secret `NIMI_REPOSITORY_ADMIN_TOKEN`。
4. 运行 `pnpm exec nimi-app sync` 并提交生成的 `.github/workflows/nimi-app-release.yml`，确认 `package.json` 中的 `version` 与本次发布版本一致，再在默认分支推送附注标签：

```bash
git tag -a v0.1.0 -m "Release 0.1.0"
git push origin v0.1.0
```

`.github/workflows/nimi-app-release.yml` 会自动构建对应目标的 `.nimiapp` 包、执行生产校验，并发布带校验摘要的不可变 GitHub Release 资产。

## 4. 提交版本，核对用户入口

1. 按 [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry) 的流程提交 App ID、源码仓库、发布标签与产物摘要。首次公开展示还要准备[商店介绍和素材](/zh/ship/#storefront)。
2. 维护者审核清单、来源、版本不可变性、安全披露和产物摘要。确认版本获准、商店介绍已生效后，从 Home 目录安装该版本，重复刚才的核心操作。
3. 发布更新时使用新版本和新标签。桌面包、[Hosted Web](/zh/ship/web-and-mobile) 和商店介绍可以各自更新。第二个版本获准后，从旧版实际升级，检查原有用户数据是否还能正常打开。

## Source Basis

- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`app-tools/lib/app-pack.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-pack.mjs)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
