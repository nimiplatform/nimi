<!-- nimi-docs: {"authority":["rule.nimi.runtime.local-compute.r067","rule.nimi.runtime.ai-provider.r064","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["config/runtime-managed-image-backend-packages.yaml","runtime/catalog/local/offers.yaml","runtime/catalog/source/local"]} -->

# 为应用准备本地模型

下载完模型后，本地请求仍然失败？在 [Nimi Home](/zh/desktop/local-ai) 依次检查三项。

1. 模型文件（`ModelAsset`）已下载或导入，并通过校验。
2. `RuntimeLocalService` 已为它找到兼容的引擎、配方与参数，组合成一套本机执行配置（**Loadout**）。为所需能力设置一个已就绪的默认 Loadout。
3. 应用对应槽位的 `AIConfig` 选择了本地执行。Runtime 会使用本机默认配置，应用无需指定文件路径或自行启动推理引擎。

## AIProfile、AIConfig 与 Loadout 怎样配合

Nimi 将分享模板、调用方路由意图与本机硬件绑定划分为三类独立对象：

| 对象 | 作用域与归属 | 保存内容 | 明确边界 |
| --- | --- | --- | --- |
| **`AIProfile`** | 便于跨设备分享与预填的便携模板 | 推荐参数、能力路由意图与模型标签 | 不保存 API Key 或设备标识；应用 `AIProfile` 只会预填可编辑表单，绝不会静默覆盖现有 `AIConfig` 或切换本机 Loadout。 |
| **`AIConfig`** | 按 App 槽位（`slotId`）或按账号所有 LocalAgent 共享的生效配置 | 乐观锁版本号（`revision`）、能力契约、路由类型（`local` / `cloud` / `external`）、必需特性与默认推理参数（如思考强度） | 不保存本机文件路径或厂商密钥；本地路由意图不携带模型 ID。 |
| **`Loadout`** | 由 `RuntimeLocalService` 管理的本机执行装配方案 | 各组件槽位绑定的已校验 `ModelAsset`、推理引擎驱动标识、配方 ID 与负载参数 | 不会作为 App 便携配置导出；同一能力下每台机器同一时刻只有一个激活默认 Loadout。 |

```text
  App 能力槽位（AIConfig）               本机 Runtime（RuntimeLocalService）
  +------------------------+            +--------------------------------------+
  | slotId: "main"         |            | 当前能力激活的默认 Loadout            |
  | capability: text.gen   +----------->|  - 引擎驱动：llama.cpp / sd.cpp / ... |
  | route: local           |   解析绑定  |  - 已绑定 ModelAsset（SHA-256 校验） |
  +------------------------+            |  - 执行配方与负载参数                 |
                                        +------------------+-------------------+
                                                           |
                                                           v
                                        +--------------------------------------+
                                        | 不可变 ResolvedAssembly 执行快照      |
                                        | （在任务或对话轮次准入时冻结）         |
                                        +--------------------------------------+
```

## Runtime 托管的本地计算引擎

Runtime 在 `<dataRoot>/environments` 与 `<dataRoot>/dependencies` 下统一监管本地执行宿主和运行依赖。启动时仅解析候选包来源，不会擅自下载大体积依赖；首次拉取引擎或运行环境必须经由 `RuntimeLocalService` 依赖任务并得到用户确认。

| 引擎 / 工作进程 | 承接能力 | 托管方式与平台说明 |
| --- | --- | --- |
| **`llama.cpp` 执行宿主** | `text.generate`、`text.embed`、视觉理解对话 | 托管二进制（`engines.llama`，默认端口 `1234`），按需冷启动并按内存策略回收。 |
| **`stable-diffusion.cpp`（`sd.cpp`）** | `image.generate`、`video.generate`、`image.upscale`、`video.upscale` | 托管归档（`config/runtime-managed-image-backend-packages.yaml`），支持 Windows amd64 NVIDIA（CUDA 12）与 macOS 26.0+ Apple Silicon（Metal）。Linux amd64 目前暂无托管图像后端包（`unsupported`）。 |
| **语音与音频驱动（`audio.cpp` / `sherpa-worker` / 语音引擎）** | `audio.transcribe`、`audio.synthesize`、`audio.voice_clone`、音轨分离、声纹提取、音色转换 | 托管语音引擎（`engines.speech`，默认端口 `8330`）、Windows CUDA 下的 GGUF `audio.cpp` 语音驱动（如 Qwen3-TTS、VoxMel、Chatterbox）、Apple Silicon MLX 变体及独立 Sherpa/ONNX 声学工作进程。 |
| **视觉、文档与 ONNX 工作进程（`ort-worker` / Sidecar 工作进程）** | `document.layout`、`document.ocr`、`vision.hand_landmarks`、`image.normal_map`、`image.face_swap`、`video.face_swap`、VAD | 在 Runtime 受管环境中隔离运行的 ONNX 与 Python/Sidecar 工作进程（如 MediaPipe 手部关键点与 Silero VAD）。 |
| **常驻 NLP 工作进程（spaCy 3.8.x）** | `text.annotate` | 托管 CPU Python 环境，通过结构校验加载 `en`、`de`、`es`、`fr`、`it`、`ru`、`zh`、`ja` 的 `md` 流水线以及 `en`、`de`、`zh` 的 curated-transformer 流水线，绝不执行模型目录中的任意 Python 入口。 |

## 本地扩散与视频模型家族（`sd.cpp`）

托管 `sd.cpp` 支持多组件 Loadout，需要在 Nimi Home 中为扩散主干、文本编码器与 VAE 分别绑定对应权重槽位：

| 模型家族 | 对应能力 | 组件绑定与使用要点 |
| --- | --- | --- |
| **SDXL + ControlNet Union ProMax** | `image.generate` | 完整 SDXL 基础权重（含编码器与 VAE）加上独立的 ControlNet Union ProMax 权重，接收预处理后的控制图（`canny`、`tile`、`depth`、`openpose`、`normal`、`scribble`、`segment`、`repaint`）。 |
| **Qwen Image / Qwen Image 2.1** | `image.generate` | 扩散主干、Qwen3-VL 文本编码器与专用 Qwen Image VAE；输出宽高须为 32 的倍数。 |
| **MiniMax-H3-Image** | `image.generate` | 独立 PDD 图像主干、组合式 MiniMax-H3 Qwen3-VL GGUF 编码器与专用图像 VAE；支持文生图与单参考图编辑（不支持遮罩与负向提示词）。 |
| **HyperFlow H3 Flash + Sol-H3-VAE** | `video.generate` | 组合 FL2VA / Ref2VA safetensors 主干、H3 编码器、视频 VAE（可选原始 H3 视频 VAE 或独立的 `Sol-H3-VAE`）与音频 VAE；采用 6 步 Euler 蒸馏调度（`CFG 1`）。 |
| **Flux / Flux 3 / Ideogram4 / Z-Image** | `image.generate` | 在 Home 中按配方声明的模型槽位完成多组件绑定（`Flux 3` 当前随 Windows CUDA 12 托管包提供）。 |
| **Wan 2.2 / MiniMax-H3** | `video.generate`、`image.generate` | Windows amd64 NVIDIA（CUDA 12）托管后端在跨平台家族之外额外包含 `Wan 2.2`、`Flux 3`、`MiniMax-H3` 与 `Qwen Image 2.1`。 |
| **RelayVSR 2x / 4x** | `image.upscale`、`video.upscale` | 需绑定与倍率严格匹配的主干与 VAE；Runtime 会校验 VAE 声明的超分倍率，2x 与 4x VAE 不可混用。 |
| **SeedVR2 3B / 7B Sharp** | `image.upscale`、`video.upscale` | 选定主干搭配 SeedVR2 VAE，支持 2x 或 4x 输出（实验性支持）。 |

兼容家族之间可在 Home 中复用已安装的共享组件（例如在 H3 Image 与 HyperFlow 之间复用 H3 编码器或音频 VAE）。Runtime 会在绑定阶段校验模型结构与角色——SHA-256 哈希只证明文件字节完整，不代表与任意配方兼容。

受管 `sd.cpp` 归档的平台差异（`config/runtime-managed-image-backend-packages.yaml`）：macOS 26.0+ Apple Silicon Metal 托管包覆盖 `Flux`、`Ideogram4`、`MiniMax-H3-Image`、`HyperFlow H3 Flash`、`Qwen Image`、`SDXL`、`RelayVSR`、`SeedVR2` 与 `Z-Image`（常规算子走 Metal 加速，INT8 ConvRot 算子回退至 CPU）；Windows amd64 NVIDIA（CUDA 12）额外支持 `Wan 2.2`、`Flux 3`、`MiniMax-H3` 与 `Qwen Image 2.1`。

## 准备、提交与本机默认 Loadout 流程

1. **导入或下载 `ModelAsset`：** 在 Nimi Home 中下载模型或导入本地文件（`InstallModelFromPlan`、`ImportModelAsset`、`ImportSelectedModelFile`）。Runtime 会校验 SHA-256 摘要并记录校验状态（`VerificationState`：`VERIFIED` 或 `UNVERIFIED`）。
2. **装配并提交 Loadout：** 为配方声明的所有必需槽位（`LoadoutModelAxis`）绑定权重并确认运行依赖（`PrepareLoadout` → `CommitLoadout`）。`LoadoutValidationState` 会以 `CONFIGURED`、`UNRESOLVED` 或 `BLOCKED` 配合明确 `ReasonCode` 反馈就绪情况。
3. **设为本机默认：** 在 Home 中调用 `SelectLoadout`，将目标 Loadout 设为当前能力的默认本地实现。
4. **在 App 中写入本地路由意图：** App 或 Nimi Center 只需保存便携的 `local` 意图，无需触碰本机路径或模型 ID：

```ts
import type { NimiPortableAppAIConfigIntent } from '@nimiplatform/sdk';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function routeSlotToLocal(
  client: NimiAppRuntimeClient,
  capabilityContract: string,
  slotId = 'main',
) {
  const current = await client.aiConfig.get({ slotId });
  const intent: NimiPortableAppAIConfigIntent = {
    capabilityContract,
    requiredFeatures: [],
    route: { oneofKind: 'local', local: {} },
  };
  return client.aiConfig.overwrite({
    slotId,
    expectedRevision: current.revision,
    capabilities: [
      ...(current.config?.capabilities ?? []).filter(
        (item) => item.capabilityContract !== capabilityContract,
      ),
      intent,
    ],
  });
}
```

## 快照不变性与完整性保障

- **执行快照冻结：** 每次对话轮次或 Scenario Job 准入时，Runtime 会立即生成不可变的 `ResolvedAssembly`，固定当时的 `AIConfig` 意图、绑定的 `ModelAsset` 内容身份、引擎驱动与运行参数。后续修改 `AIConfig` 或切换机器默认 Loadout 不会影响已排队或正在执行的任务。
- **拒绝静默回退：** 若所需权重、配方或硬件加速依赖缺失或损坏，Runtime 直接返回结构化错误码（如 `AI_LOCAL_CONFIGURATION_NOT_CONFIGURED`、`AI_LOCAL_DRIVER_UNAVAILABLE`），绝不擅自切换到其他本地模型或云端厂商。
- **加载边界完整性校验：** Runtime 在模型导入、受管替换以及每一次引擎加载或重启时校验已绑定的模型文件，直接拦截磁盘上的外部篡改。

## 相关文档

- [云端 Connector 与外部执行器](/zh/runtime/connectors-and-providers)
- [多模态能力与媒体托管](/zh/runtime/multimodal)
- [AI 配置接口（AI Config Surface）](/zh/sdk/ai-config-surface)
- [使用 Nimi Lab 体验本地模型](/zh/start/use-nimi-lab)

## Source Basis

- [`.nimi/spec/runtime/local-compute.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/local-compute.authority.yaml)
- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/desktop/ai-consumption.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/ai-consumption.authority.yaml)
- [`config/runtime-managed-image-backend-packages.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/runtime-managed-image-backend-packages.yaml)
- [`proto/runtime/v1/local_runtime.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/local_runtime.proto)
- [`proto/runtime/v1/capability_configuration.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/capability_configuration.proto)
- [`runtime/catalog/local/offers.yaml`](https://github.com/nimiplatform/nimi/blob/main/runtime/catalog/local/offers.yaml)
- [`runtime/catalog/source/local`](https://github.com/nimiplatform/nimi/blob/main/runtime/catalog/source/local)
