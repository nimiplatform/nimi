# 从公开工具链到用户安装

## 版本怎么选

从 `developer/toolchain.json` 读取 Node 版本范围、pnpm 版本、各 npm 包的目标版本、发布记录、完整性、依赖和 peer 约束。以 `developer/manifest.json` 的 `publicVersionsVerified` 和每个包的 `status` 判断目标是否已在 npm 核实。工作区目标、latest、预发布和维护标签可能不同。不要自动重写现有依赖范围，或假设 SDK、App Shell、Kit、Vercel AI Adapter 同号。

`developer/versions.json` 给出工程目标。若 `starterVerified` 为真，检查 `developer/starter.json` 的 `command` 参数数组、`baseline` 实装版本和 `explicit` 显式指定的组合。Hosted Shell 按实际注入版本另行核对。native Electron 还要核对宿主、Kit、保护载体、本机依赖及解包方式。

## 复现最小示例

仅在快照包含 `developer/hello-nimi` 时，复制该目录到独立临时位置。进入副本后执行下列命令。若要复现实测的显式组合，先把 `developer/explicit` 的包声明和锁文件复制到另一份未初始化的副本。不要就地修改快照。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec nimi-app init
pnpm exec nimi-app sync
pnpm exec nimi-app check
pnpm exec nimi-app test
pnpm exec nimi-app build
```

检查结果应包含成功的项目检查、TypeScript 检查和 dist/renderer/index.html。这些命令不验证真实模型。要完成真实验收，在 Home 登录并启用开发者模式，准备兼容文本模型，执行 `pnpm exec nimi-app dev` 或 `pnpm exec nimi-app dev --platform web`，在 Home 检查注册信息和来源后确认，打开命令打印的地址。选择 main 槽，发送无敏感内容的问题，观察输出、取消、断线与重连是否丢失或重复。官方 Realm HTTPS 路径另需获准的 origin、redirect URI、client、可信证书和浏览器登录。相关前提见 [Web 接入](https://docs.nimi.ai/zh/start/connect-web-app)。Android 为 Capacitor 集成路径，需 JDK 21、Android SDK、API 31+，登录需受认可的 HTTPS App Link。没有自动生成的移动项目或通用 iOS 发行承诺。

## AI Coding Agent 和现有项目

先按 [Agent 引导](https://docs.nimi.ai/zh/agent) 判明是只读评估、适配、已接入迭代、排障、升级还是发布准备。流程依次查项目自身要求、当前依赖与载体、对应版本的生命周期指南。`developer/skills/nimi-app-lifecycle` 是工作区的 Skill 与 references。只有 `skillSource` 为 `workspace-and-published` 时才已核对包内文件和字节。通过脚手架验证后，`developer/managed-block.md` 只展示 App Tools 管理段，其他工程规则不要手工搬入创作仓。由 init、sync 写入下游项目，已有自有说明留在管理块外。Nimi Coding 的托管段由其自身负责。

- 验证适配价值时先看核心任务、原有数据与离线体验、载体、模型输入输出、授权和外部服务。只读请求不装包、不改代码。列出原交互能否保留、缺口、验证成本、数据迁移和上游同步成本。不要把所有 AI 都迁移作为默认。
- 已授权接入时先选相同载体的参考工程，审查现有版本和许可证。首次接入已有项目时，在项目中安装 App Tools，准备 v2 清单、应用介绍和脚本。运行 `pnpm exec nimi-app init --adopt --dry-run --json` 预览，检查变更并按项目声明或 `ownerSteps` 在项目内安装 Nimi Coding。再执行 `pnpm exec nimi-app init --adopt`、`pnpm install`、`pnpm exec nimi-app sync`、`pnpm exec nimi-app check`。已初始化项目先读本地指令、核对已安装版本，缺少依赖时按锁文件恢复并执行 check。仅在需要刷新托管内容时执行 sync。保留 App 自身 Host、业务账号、数据和已有工具。上游同步与 Nimi 依赖升级分开测试。doctor、update、publish 不是当前 nimi-app 子命令。
- `nimi.app.yaml` 使用 schema_version 2，package.json 独占版本。`developer/manifest-v2.json` 提取验证器的载体、声明字段、枚举和目标。按 `source` 区分工作区和发布包。它不是完整的 JSON Schema。跨字段、路径和 AST 约束由安装包的 lib/app-manifest-v2.mjs 与 `nimi-app check` 执行。旧 platform、顶层 version/display_name/summary、required_standardized_feature_refs、capability_contract_refs 和旧 UI 配置按 references/upgrade-platform.md 迁移。
- Web 和 managed-web 以空的 `<nimi-shell>` 兄弟元素、waitForNimiShell 和 Vite 插件初始化。native、mobile 分别使用适配的入口。模型按钮用 slot-id，用户请求需要 AI 时再 requireNimiRuntime。direct 可声明 guest-preview 并自己定义草稿，pc-app-tunnel 必须 auth-required，禁把未登录草稿自动灌入其他账号。不要把 Native bridge、私有请求、供应商密钥或 Nimi 鉴权状态注入第三方前端。
- 参考实例见 `developer/examples/apps/hello-nimi-app` 的流式笔记、取消和存储，`pc-app-tunnel` 的本地 API 交接，`developer/examples/sdk` 与 `developer/examples/integrations` 的代码片段（片段锚点索引见 `developer/examples-manifest.json`）。真实产品可从 App 索引和详情 repository 回溯源仓。所有外部项目复核对应发布版本和 LICENSE，再决定是否采用。

## 平台能力

`developer/models.json` 的 contracts 列出可引用能力 ID，cloud 和 local 是 Runtime 工作区目录切片，不代表逐项支持证明。model_type、capabilities、上下文长度、更新时间和安装引擎只在源有值时给出。providers 来自 Runtime 提供方能力映射，按 provider 关联静态模型。能力调用形态见 runtimeEvidenceClass，产品接口可引用、驱动声明、单个模型适配和实测是四种不同证据。行数不能作为可调用模型数量。目录提供商可能依赖动态发现、部署、地区、凭据和用户授权，没有静态行也不能断言不支持。文本生成、结构化结果、语音、图像、视频、检索和文件任务应分别核对输入、路由、异步任务 ID、可恢复性、结果形态和下游能否读取。按顺序核实规范 ID、SDK/Runtime 调用、驱动与模型、已就绪配置、用户实际操作。调试时记录版本、平台、非敏感错误码与复现条件，移除私密内容。SDK 接口要对照目标版本发布包的类型声明和真实调用验证。模型执行状态见 `providerExecution`。

## 准备发行

```sh
pnpm exec nimi-app sync
pnpm exec nimi-app check --production
pnpm exec nimi-app test
pnpm exec nimi-app build --target desktop-universal --production
pnpm exec nimi-app pack --target desktop-universal --production
```

此例是 managed-web 的发行前步骤，只用于资料和权限声明已齐备的项目。开发模板可能仍缺少生产元数据，请根据生产检查结果完善清单。需补齐用户介绍、图标、作者与许可证、权限、存储、受众、AI 输出和数据处理说明，并验安装包。根 NIMI_APP.md 是英文产品介绍，其他语言如 NIMI_APP.zh.md。README 不能替代。生产检查、构建、商店和 Web 发行使用 registry 依赖与冻结锁，不能把本地 tarball 测试当作生产通过。

1. 桌面使用受保护的 `v*`，Web 使用 `web-v*`，Storefront 资料独立用 `storefront-<slug>-v<rev>`。三者分别由同步出的托管 GitHub 工作流处理。Web 还需 public_slug、web 载体、web-release 构建、归档、来源注册和逐版本审核。商店资料参照 references/storefront.md，先 check --storefront --production，再 pack --storefront --rev 加整数并按生产要求核验。
2. 不可变 GitHub Release 与构建证明只证明产物发布。按 [Registry](https://github.com/nimiplatform/nimi-app-registry) 的当前提交指南提交候选。人工审核决定准入。Storefront 的展示修订与载体、版本切换独立。托管方核对来源和归档后再部署 Hosted Web，Shell 有独立发布节奏。新版本使用新标签，不覆盖原件。
3. 复核目录、详情、截图、主机版本、PC 安装/启动/更新/卸载或 Hosted App 匿名和已登录状态。用实际账号授权、主机、设备和一次真实业务结果验收。失败时分清 App 自身、权限、网络、模型选择、数据范围、发行目标和平台缺口。没有发布授权时到此为止，不推送或代替审核。
