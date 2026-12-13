<!-- nimi-docs: {"authority":["rule.nimi.runtime.local-compute.r067","rule.nimi.runtime.ai-provider.r064","rule.nimi.runtime.ai-provider.media-upscale-contract"],"sources":["apps/desktop/src/shell/renderer/features/runtime-config/runtime-capability-inventory.ts","config/runtime-managed-image-backend-packages.yaml"]} -->

# 选择在哪里运行 AI

假设笔记应用需要一个总结模型。先在 **Nimi Home → AI 能力**准备本地模型、连接云端账号，或登记自己运行的服务。再到笔记应用的 **Nimi Center** 选择兼容模型。

| 选择 | 需要准备什么 | 请求会发到哪里 |
| --- | --- | --- |
| 本地 | 电脑上的模型文件和就绪的推理引擎 | 自己的电脑。本地调用失败时不会自动改走云端。 |
| 云端 | 已连接并能正常使用的服务商账号 | 选定的服务商会收到必要上下文，可能按用量收费。 |
| 外部 | 可以访问的 Ollama、ComfyUI 等服务 | 你登记的地址。实际运行位置和数据处理方式取决于该服务的配置。 |

应用为摘要、语音合成等需要模型的功能分别留出位置，称为**槽位**。设置**账号默认配置**后，新应用中匹配的空槽位可以自动填入，已有选择会保留。

## 核心管理分区

| 分区 | 管理内容 |
| --- | --- |
| **AI 能力（AI Capabilities）** | 为各项本地能力（`text.generate`、`image.generate`、`audio.transcribe`、`audio.synthesize`、`text.embed` 等）指定本机默认 **Loadout**，并维护用于初始化空槽位的**账号默认配置（Account Defaults）**。 |
| **模型库（Model Library）** | 下载精选开源模型、导入本地权重文件（如 GGUF）、校验文件完整性哈希，并管理磁盘占用。 |
| **环境与驱动（Environment & Drivers）** | 检查 Runtime 托管的推理引擎（`llama`、图像、语音等）以及 GPU 硬件加速（Metal、CUDA、Vulkan）就绪状态。 |
| **云端服务（Connectors）** | 添加并测试云端服务商 API Key、OAuth/订阅型连接器（如 `openai_chatgpt_plan`）或自定义 OpenAI 兼容端点；凭据统一由操作系统受保护存储托管。 |
| **外部执行器（External Executors）** | 登记并管理本机或局域网的外部推理服务（如 **Ollama**、**ComfyUI**），让 App 通过统一的 `external` 路由消费。 |
| **下载管理器（Download Manager）** | 跟踪模型、推理引擎与 App 的后台下载进度及校验结果。 |

## 区分“已配置”、“已就绪”与“运行中”

Nimi 将能力准备度明确划分为三个阶段，便于快速定位为什么某个槽位还不能执行：

- **已配置（Configured）**：能力槽位或本机默认项已经指向某个本地 Loadout、云端 Connector 目标或外部执行器，但不代表权重与引擎已准备完成。
- **已就绪（Prepared）**：所需权重文件已完成下载并通过校验，多模态所需的配套组件（如 VAE、分词器）已正确绑定，且对应引擎与 GPU 驱动检查通过。
- **运行中（Running）**：目标推理引擎或模型 Worker 已加载进内存并正在处理请求。

## 配置本地 Loadout 的典型流程

1. **导入或下载权重**：在**模型库**中下载经过验证的模型或导入本地权重文件；传输完成后 Runtime 会自动校验文件哈希。
2. **创建或选择 Loadout**：将模型权重与适配场景（对话、编程、推理、图像/视频生成或语音）的推理参数组合为命名 Loadout。
3. **设为本机能力默认**：在 **AI 能力** 面板中将该 Loadout 设为对应规范能力的本机默认项。更新默认 Loadout 会对后续所有走本地路由的 App 生效，单个 App 无法越权篡改本机全局 Loadout。
4. **在 App 中消费**：如果已设置兼容的**账号默认配置**且符合该槽位的路由约束，Runtime 可在 App 首次打开时自动为未配置的 `ai_slots` 填充默认选项，不必重复选择；当没有兼容的账号默认项，或你需要为该 App 的某个槽位单独指定 `Local`、`Cloud` 或 `External` 模型时，在 App 内打开 **Nimi Center**（`@nimiplatform/app-shell`）按槽位绑定即可。

为单个槽位选择 `Local` 仅表示该能力在本机执行，不会影响同一 App 的其他云端槽位或在线 Realm 功能。如果本地请求失败，Runtime 绝不会静默降级为云端调用。

## 云端 Connector、外部执行器与账号默认配置

- **Connector**：云端凭据仅通过桌面端 Home 的受保护 Runtime 通道写入，绝不暴露给 App 或普通 CLI。云端模型可从内置精选目录选取、通过 Connector 按需拉取发现列表，或手动指定目标模型。
- **外部执行器**：Ollama、ComfyUI 等外部服务由 Runtime 统一封装在 `external` 路由后方，App 依然面向标准能力契约开发，无需硬编码本机端口。
- **账号默认配置与 `local_only` 约束**：当 App 启动且某些 `ai_slots` 为空时，Runtime 可从 `AIConfigAccountDefaultOwner` 自动填充默认配置，且不会覆盖用户已手动修改过的槽位。如果清单为某个槽位声明了 `local_only: true`，Nimi Home 与 Nimi Center 会将该槽位严格锁定为本地执行。

## 完整性校验与多模态引擎

- **加载边界校验**：Runtime 会在导入、替换以及每次实际加载或重启引擎的边界（冷启动、切换模型、空闲重载、崩溃恢复）校验完整模型文件哈希，而不会在每次热对话轮次重复计算常驻权重的哈希；如果磁盘文件被手动改动，会在下一次加载时触发告警并提示重新导入或修复。
- **图像、视频与超分模型**：从 **AI 能力** 中对应的多模态能力入口下载缺失组件并绑定配套文件，图片超分与视频超分各自维护独立默认项。具体引擎规格、硬件要求与本地推理细节请参阅 [本地模型与 Loadout](/zh/runtime/local-models) 以及 [Connector 与服务商](/zh/runtime/connectors-and-providers)。

## Source Basis

- [`.nimi/spec/desktop/ai-consumption.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/ai-consumption.authority.yaml)
- [`.nimi/spec/runtime/local-compute.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/local-compute.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`apps/desktop/src/shell/renderer/features/runtime-config/runtime-capability-inventory.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/src/shell/renderer/features/runtime-config/runtime-capability-inventory.ts)
- [`config/runtime-managed-image-backend-packages.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/runtime-managed-image-backend-packages.yaml)
