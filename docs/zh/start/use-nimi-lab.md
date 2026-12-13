<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.lab-web-carrier","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["apps/lab/README.md","apps/lab/NIMI_APP.md","apps/lab/package.json","apps/lab/src/lab/lab-ai-slots.ts","apps/lab/src/lab/lab-only/upscale.ts","apps/lab/src/studio-modules/studio-media/parameter-panel.tsx"]} -->

# 用 Nimi Lab 单独测试模型和功能

你的编辑器里图片放大失败了？可以在同一台电脑的 Lab 中选相同的模型，用同一张测试图复现。两处都失败时，先查模型和 Runtime。只有编辑器失败时，检查应用的输入、权限和结果处理。

Lab（`apps/lab`）是主仓开发工作台，覆盖模型调用、伙伴对话、多模态任务与私有存储。它不随安装包提供，也不在应用商店上架。开发独立应用可直接[运行默认模板](/zh/start/create-an-app)，无需先准备 Lab。工作区里的 Lab 不使用 `nimi-app init` 或 `sync`。

## 1. 启动 Nimi Lab

先按 [`LOCAL_DEVELOPMENT.md`](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md) 配好主仓库环境，启动配套的 **Nimi Home** 与 Runtime，登录账号并开启**开发者模式**。

### 原生桌面工作台

在仓库根目录执行：

```bash
pnpm dev:lab
```

### 浏览器工作台（`dev:web`）

Lab 同时提供浏览器入口（`vite --mode web`），可通过远程 WebRTC 直连主 PC Runtime：

```bash
pnpm --filter @nimiplatform/lab dev:web
```

如需基于已准入的 Registry 来源演练完整远程登录，将 `apps/lab/.env.web.example` 复制为 `apps/lab/.env.web.local`，为配置的 HTTPS origin（默认 `https://lab.localhost:4468`）准备受浏览器信任的 TLS 证书，在 Nimi Home 中开启远程访问，并确认一次该 Lab 来源。

### 常用开发脚本

在 `apps/lab` 目录或通过 `pnpm --filter @nimiplatform/lab <script>` 执行：

```bash
pnpm typecheck       # 使用已准备好的工作区包进行类型检查
pnpm test            # 运行 Lab 单元测试与契约测试
pnpm validate        # 校验 Lab 清单及规范能力覆盖完整性
pnpm check           # 依次执行 test 与 validate
pnpm build           # 类型检查并构建原生与浏览器渲染层
pnpm build:electron  # 构建受托管的 Electron 宿主
```

只要有任何一项规范能力缺少对应的 Lab 入口，`pnpm validate` 就会报错提醒。

## 2. Lab 如何管理模型槽位（`lab-ai-slots.ts` 与 Nimi Center）

Lab 不再维护独立的应用内模型设置弹窗，而是通过 [`apps/lab/src/lab/lab-ai-slots.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-ai-slots.ts) 中的 `buildLabShellAiSlots()` 在运行期生成 `NimiDeclaredAiSlot[]`，并调用 `shell.setDeclaredSlots(...)` 注册到 `<nimi-shell>`：

- 每项能力契约（如 `text.generate`、`image.generate`、`image.upscale`、`video.upscale`）在 Nimi Center 中显示为独立条目，底层共享同一条 Runtime AIConfig 记录（`recordSlotId: 'main'`）。
- 仅支持本地运行的能力会标记 `localOnly: true`，确保 Nimi Center 只列出兼容的本地候选模型。
- 点击模型设置时，`openLabModelSettings(capabilityContract)` 直接调用 `shell.openCenter({ section: 'models', slotId })`。

## 3. 运行本地图像、视频与多模态实验

1. 在 PC 端打开 **Nimi Home → AI 能力**，进入对应能力（如**图像生成**、**视频生成**、**图像超分**或**视频超分**），下载所需组件并等待准备完成。仅下载权重文件并不代表 Loadout 已就绪。
2. 在 Lab 中打开对应实验页，通过 **Nimi Center** 为该能力选定已就绪的**本地**（或**云端**）模型并确认当前生效配置。图像超分与视频超分使用各自独立的槽位条目。
3. 按能力边界准备输入参数：

| 实验类型 | 输入要求与主要上限 |
| --- | --- |
| 文生图 / 单图参考编辑 | 文生图仅需提示词；参考编辑上传一张普通参考图并描述修改要求，不要同时混填 ControlNet 或蒙版字段。ControlNet 与普通参考编辑互斥，切换前请重置参数。 |
| ControlNet | 上传已预处理的控制图并选择对应控制类型，画布尺寸需与控制图匹配，默认强度为 `1`。 |
| 图像与视频超分（`2×` / `4×`） | 图像支持 PNG/JPEG；视频支持 24/25/30 FPS 的 H.264 MP4，最长 10 秒（300 帧），可选含单路 AAC 音轨。单文件上限 **32 MiB**，输出单边上限 **4096 px**。 |
| 视频生成 | 支持文本提示词或受支持的首帧 / 参考图模式，需在 Home 中备妥对应的视频 VAE 组件。 |
| 应用文件传输测试 | 在 `lab-transfer-tests/` 下执行 `storage.assets.write` / `storage.assets.read` 并逐字节校验回读结果。 |

4. 发起任务并观察实时状态。如需中止推理，请点击任务自身的**取消（Cancel）**按钮；离开页面仅停止监听，不会取消后台推理。受支持的持久化任务会在提交前保存 `clientSubmissionId`，重开历史页即可查询真实状态而不会自动重放。完整参数契约见[多模态能力](/zh/runtime/multimodal)与[本地模型](/zh/runtime/local-models)。

## 4. 桌面版与浏览器版能力差异

- **原生与浏览器均支持**：文本、向量、重排、决策、多模态持久化任务、Nimi Center 槽位配置、应用私有 JSON 历史记录（单条上限 16 MiB）、托管二进制资源读写与保存生成结果、Agent Center 以及 LocalAgent 对话。
- **仅原生桌面版支持**：原生 App Access 诊断页、集成（Integration）与动态（Activity）面板、双工实时音视频会话、World Tour Electron 视图以及在宿主机文件管理器中定位文件（浏览器版通过普通下载导出）。

## 5. 核心代码索引

| 关注领域 | 源码路径 |
| --- | --- |
| 工作区脚本与校验 | `apps/lab/package.json` |
| 运行期槽位声明与 Nimi Center 唤起 | `apps/lab/src/lab/lab-ai-slots.ts` |
| AIConfig 存储与私有数据持久化 | `apps/lab/src/lab/lab-ai-config-store.ts` |
| 基于能力槽位的 Runtime AI 调用 | `apps/lab/src/lab/lab-runtime.ts` |
| 结构化错误与非成功态映射 | `apps/lab/src/lab/lab-non-success.ts` |
| 契约合规测试套件 | `apps/lab/test/lab-contract/` |

## 6. 常见状态码速查

| 状态码 | 原因 | 排查建议 |
| --- | --- | --- |
| `runtime-unavailable` | 本地 Runtime 未响应或远程对等连接不可用 | 检查 Nimi Home 运行态、Runtime 日志或远程 WebRTC 网络可达性。 |
| `principal-unauthorized` | 当前会话未获该操作授权 | 检查 Home 登录与 Nimi Access 状态，核对 `nimi.app.yaml` 中的 `app_access`（如 `runtime.consume`、`agent.local`）。 |
| `input-invalid` | 提示词或能力参数缺失/格式不合法 | 核对必填字段、文件体积/格式限制及互斥参数。 |
| `sdk-method-unavailable` | 当前工作区 SDK 构建缺少被调用的方法 | 重新执行 `pnpm dev:prepare` 并重启 Lab。 |
| `runtime-call-failed` | 模型推理或服务商调用返回错误 | 查看结构化 `reasonCode`、`actionHint` 与 Runtime 终端日志。 |

## Source Basis

- [`apps/lab/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/README.md)
- [`apps/lab/NIMI_APP.md`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/NIMI_APP.md)
- [`apps/lab/package.json`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/package.json)
- [`apps/lab/src/lab/lab-ai-slots.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-ai-slots.ts)
- [`apps/lab/src/lab/lab-ai-config-store.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-ai-config-store.ts)
- [`apps/lab/src/lab/lab-runtime.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-runtime.ts)
- [`apps/lab/src/lab/lab-non-success.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-non-success.ts)
- [`apps/lab/src/lab/lab-only/upscale.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-only/upscale.ts)
- [`apps/lab/src/studio-modules/studio-media/parameter-panel.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/studio-modules/studio-media/parameter-panel.tsx)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
