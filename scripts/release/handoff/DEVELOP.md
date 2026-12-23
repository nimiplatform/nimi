# 从公开工具链到用户安装

## 版本怎么选

以下组合由 2026-12-23 的独立 npm 安装核对。新快照的版本以本包 version 数据为准。本轮用 Node 24.24.0、pnpm 10.34.9。遵守项目的 `>=24.24.0 <25.0.0` 和包管理器锁定。facts/toolchain.json 记录 registry 的包身份、dist-tags、发布时间、完整性、目标、peer、可选 peer 和依赖。latest、pre、maintenance 标签彼此独立。未标记 deprecated 的旧版仅标为历史组合。SDK 维护 TypeScript 实现，旧的其他语言源码和旧包名不能据此获得支持。

| 操作 | 本轮得到什么 |
| --- | --- |
| 发布版 App Tools 0.18.1 新建 | SDK ^0.27.0、App Shell ^0.27.0，实装 0.27.1 和 0.27.0。pnpm 的 ^0.27.0 不会选 0.28.0。Nimi Coding 0.7.1 供 init、sync、check 调用 |
| 明确升级 Shell | App Shell 0.28.0 要求 SDK ^0.27.1。显式 0.28.0 + 0.27.1 组合也通过 CLI 测试和构建。Hosted Shell 可以独立更新，以实际注入为准 |
| 可选能力 | Kit 0.27.0 的 SDK 依赖为 ^0.27.0。native Electron 按宿主和平台检查 Kit、保护载体、本机依赖及解包方式。Vercel AI Adapter 0.11.0 的 peer 是 SDK ^0.27.0、ai ^7、@ai-sdk/provider ^4。独立站以 ai 7.1.4 编译示例，未调用模型 |

不自动重写已有项目的范围。版本基线在 `developer/versions.json` 与 `developer/toolchain.json`。工程端导出的正式包与 npm latest 如有差异，以对应项目锁文件和实际测试说明范围。不要把 SDK Adapter、App Shell 与 SDK 推定为同号。

## 复现最小示例

在独立空目录执行，或复制 developer/hello-nimi 直接从安装开始。不要在真实项目中创建覆盖同名目录。developer/starter.json 保存实际参数。两个载体用同一份 9 文件模板，随包多提供锁文件。显式组合可将 developer/explicit 的两个文件覆盖到单独的新副本，仍在 init 之前。

```sh
pnpm dlx --package=@nimiplatform/app-tools@0.18.1 nimi-app create --dir hello-nimi --carrier managed-web,web --app-id org.example.hello --version 0.1.0 --title 'Hello Nimi' --package-name hello-nimi --author Example --json
cd hello-nimi
pnpm install
pnpm exec nimi-app init
pnpm exec nimi-app sync
pnpm exec nimi-app check
pnpm exec nimi-app test
pnpm exec nimi-app build
```

已交付的副本可用 `pnpm install --frozen-lockfile --ignore-scripts`。检查结果应包含成功的项目检查、TypeScript 检查和 dist/renderer/index.html。未验证接通真实模型。要完成真实验收，在 Home 登录并启用开发者模式，准备兼容文本模型，执行 `pnpm exec nimi-app dev` 或 `pnpm exec nimi-app dev --platform web`，在 Home 检查注册信息和来源后确认，打开命令打印的地址。选择 main 槽，发送无敏感内容的问题，观察输出、取消、断线与重连是否丢失或重复。官方 Realm HTTPS 路径另需获准的 origin、redirect URI、client、可信证书和浏览器登录。相关前提见 start/connect-web-app。Android 为 Capacitor 集成路径，需 JDK 21、Android SDK、API 31+，登录需受认可的 HTTPS App Link。没有自动生成的移动项目或通用 iOS 发行承诺。

## AI Coding Agent 和现有项目

先按 `https://docs.nimi.ai/zh/agent` 判明是只读评估、适配、已接入迭代、排障、升级还是发布准备。流程依次查项目自身要求、当前依赖与载体、对应版本的生命周期指南。`developer/skills/nimi-app-lifecycle` 是与本轮源码核对的 Skill，含完整 references。`developer/managed-block.md` 只展示 App Tools 管理段，其他工程规则不要手工搬入创作仓。由 init、sync 写入下游项目，已有自有说明留在管理块外。Nimi Coding 的托管段由其自身负责。

- 验证适配价值时先看核心任务、原有数据与离线体验、载体、模型输入输出、授权和外部服务。只读请求不装包、不改代码。列出原交互能否保留、缺口、验证成本、数据迁移和上游同步成本。不要把所有 AI 都迁移作为默认。
- 已授权接入时先选相同载体的参考工程，审查现有版本和许可证。已有项目可先 `pnpm exec nimi-app init --dry-run --json`。采纳后 init、sync、check，保留 App 自身 Host、业务账号、数据和已有工具。上游同步与 Nimi 依赖升级分开测试。doctor、update、publish 不是当前 nimi-app 子命令。
- `nimi.app.yaml` 使用 schema_version 2，package.json 独占版本。developer/manifest-v2.json 从发布版验证器导出载体、声明字段、枚举和目标。它不是完整的 JSON Schema。跨字段、路径和 AST 约束由安装包的 lib/app-manifest-v2.mjs 与 `nimi-app check` 执行。旧 platform、顶层 version/display_name/summary、required_standardized_feature_refs、capability_contract_refs 和旧 UI 配置按 references/upgrade-platform.md 迁移。
- Web 和 managed-web 以空的 `<nimi-shell>` 兄弟元素、waitForNimiShell 和 Vite 插件初始化。native、mobile 分别使用适配的入口。模型按钮用 slot-id，用户请求需要 AI 时再 requireNimiRuntime。direct 可声明 guest-preview 并自己定义草稿，pc-app-tunnel 必须 auth-required，禁把未登录草稿自动灌入其他账号。不要把 Native bridge、私有请求、供应商密钥或 Nimi 鉴权状态注入第三方前端。
- 参考实例见 `developer/examples/apps/hello-nimi-app` 的流式笔记、取消和存储，`pc-app-tunnel` 的本地 API 交接，`developer/examples/sdk` 与 `developer/examples/integrations` 的代码片段（片段锚点索引见 `developer/examples-manifest.json`）。真实产品可从 App 索引和详情 repository 回溯源仓。所有外部项目复核对应发布版本和 LICENSE，再决定是否采用。

## 平台能力

facts/models.json 的 contracts 是 29 个可引用能力 ID，cloud 和 local 是 Runtime 发布源码所带的目录切片，不代表逐项支持证明。model_type、capabilities、上下文长度、更新时间和安装引擎只在源有值时给出。providers 来自 Runtime 提供方能力映射，按 provider 关联静态模型。能力调用形态见 runtimeEvidenceClass，产品接口可引用、驱动声明、单个模型适配和实测是四种不同证据。本轮有 50 行提供方配置（含 local），49 个云端目录文件中两个没有静态模型，另有 334 个云模型行和 249 个本地模型行。行数不能作为可调用模型数量。目录提供商可能依赖动态发现、部署、地区、凭据和用户授权，没有静态行也不能断言不支持。文本生成、结构化结果、语音、图像、视频、检索和文件任务应分别核对输入、路由、异步任务 ID、可恢复性、结果形态和下游能否读取。按顺序核实规范 ID、SDK/Runtime 调用、驱动与模型、已就绪配置、用户实际操作。调试时记录版本、平台、非敏感错误码与复现条件，移除私密内容。另在公开 SDK 0.27.1 的 dist/core/app/portable-client.d.ts 中确认 getLocalIntegrationProvider 声明，Docs 提及 0.26.0 是旧版缺口。不能据此推断任意安装包完成文件传输。模型执行覆盖在本包为 NOT-VERIFIED。

## 准备发行

```sh
pnpm exec nimi-app sync
pnpm exec nimi-app check --production
pnpm exec nimi-app test
pnpm exec nimi-app build --target desktop-universal --production
pnpm exec nimi-app pack --target desktop-universal --production
```

此例是 managed-web 的发行前步骤，只用于资料和权限声明已齐备的项目。上面的开发模板直接 pack 时因 locales.en.summary 为空失败。需补齐用户介绍、图标、作者与许可证、权限、存储、受众、AI 输出和数据处理说明，并验安装包。根 NIMI_APP.md 是英文产品介绍，其他语言如 NIMI_APP.zh.md。README 不能替代。生产检查、构建、商店和 Web 发行使用 registry 依赖与冻结锁，不能把本地 tarball 测试当作生产通过。

1. 桌面使用受保护的 v*，Web 使用 web-v*，Storefront 资料独立用 storefront-<slug>-v<rev>。三者分别由同步出的托管 GitHub 工作流处理。Web 还需 public_slug、web 载体、web-release 构建、归档、来源注册和逐版本审核。商店资料参照 references/storefront.md，先 check --storefront --production，再 pack --storefront --rev 加整数并按生产要求核验。
2. 不可变 GitHub Release 与构建证明只证明产物发布。按 [Registry](https://github.com/nimiplatform/nimi-app-registry) 的当前提交指南提交候选。人工审核决定准入。Storefront 的展示修订与载体、版本切换独立。托管方核对来源和归档后再部署 Hosted Web，Shell 有独立发布节奏。新版本使用新标签，不覆盖原件。
3. 复核目录、详情、截图、主机版本、PC 安装/启动/更新/卸载或 Hosted App 匿名和已登录状态。用实际账号授权、主机、设备和一次真实业务结果验收。失败时分清 App 自身、权限、网络、模型选择、数据范围、发行目标和平台缺口。没有发布授权时到此为止，不推送或代替审核。
