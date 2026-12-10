<!-- nimi-docs: {"authority":["rule.nimi.runtime.local-compute.r067","rule.nimi.runtime.ai-provider.r064","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["config/runtime-managed-image-backend-packages.yaml","runtime/catalog/local/offers.yaml","runtime/catalog/source/local"]} -->

# 本地模型管理与运行方案（Loadout）

在 Nimi 的本地计算架构中，模型权重文件只是保存在本地磁盘上的静态资产。要将模型转化为可用的计算能力，需要将其与推理引擎驱动、执行配方和运行参数组装为一个完整的「运行方案（Loadout）」。Runtime 为每项能力维护一个全局默认 Loadout，供所有声明 Local 意图的应用调用。

## 本地模型配置的推荐流程

1. **查看可用能力**：在 Nimi Home 的「AI 能力」中浏览系统支持的各项能力与运行参数。
2. **准备模型资源**：进入所选模型的配置流程，下载缺少的权重，或选择本机已有且已校验的文件。配方支持的格式包括 GGUF、safetensors 等，下载时会校验声明的 SHA-256。
3. **组装 Loadout**：绑定全部必需组件，并检查适用于当前任务的设置。图像和视频模型可能分别需要主模型、编码器与 VAE；聊天模型的上下文窗口等参数并不适用于所有能力。
4. **指定全局默认项**：将该方案设为本机该能力的默认运行方案。该设置会自动应用于所有路由至本地执行的应用。
5. **发起推理验证**：在应用的 AIConfig 中配置 Local 意图，发起真实请求验证端到端推理效果。

## 本地图像与视频模型

Home 为 Windows amd64 NVIDIA 和 macOS 26.0 及以上的 Apple Silicon 分别准备由 Runtime 管理的 sd.cpp `master-1147-3b0426f` 引擎包。已有权重可从 Home 导入，再逐个绑定模型槽位。官方 Mac 包使用 Metal 执行常规算子，INT8 ConvRot 使用 CPU。H3 Image 的 1024×1024 文生图超时记录来自上一版官方 `master-1088-32d516c` 包。原生开发环境可显式选择单独登记的 `master-1147-3b0426f` 本地包，由 Home 校验和准备。该包以 `SD_METAL=ON` 和 `SD_USE_UPSTREAM_GGML=OFF` 构建。具体入口见 [Lab 开发说明](https://github.com/nimiplatform/nimi/blob/main/apps/lab/README.md)。

| 模型或组件 | 能力 | 组件与使用方式 |
| --- | --- | --- |
| Qwen Image 2.1 | `image.generate` | 在 Windows NVIDIA 主机上绑定扩散模型、Qwen3-VL 8B 文本编码器和 Qwen Image 2.1 专用 VAE。每次根据文本生成一张 PNG，宽和高都必须是 32 的倍数。 |
| MiniMax-H3-Image | `image.generate` | 独立的 PDD 图像主模型、MiniMax-H3 Qwen3-VL 合并编码器 GGUF，以及专用图像 VAE；支持文生图或单参考图编辑，每次一张，不接受蒙版和负向提示词 |
| HyperFlow H3 Flash | `video.generate` | FL2VA、Ref2VA 合并 safetensors 主模型，H3 合并编码器、视频 VAE 和音频 VAE；当前采用六步 Euler、CFG 1 的蒸馏采样方案 |
| Sol-H3-VAE | `video.generate` 组件 | 可在 H3 视频路径中独立选择的视频 VAE，包括 HyperFlow；它不是独立生成能力，也不能替代 H3 Image 的专用图像 VAE |
| RelayVSR 2x / 4x | `image.upscale`、`video.upscale` | 选择与倍率对应的主模型和 VAE；2x 与 4x 的 VAE 不能互换 |
| SeedVR2 3B / 7B Sharp | `image.upscale`、`video.upscale` | 所选主模型加 SeedVR2 VAE，可选 2× 或 4×，仍属实验性支持 |
| SDXL ControlNet Union ProMax | `image.generate` | 包含编码器和 VAE 的完整 SDXL Base checkpoint，加独立的 Union ProMax checkpoint；使用一张与输出画布同尺寸的预处理控制图 |

H3 Image 可以复用已安装且兼容的 H3 编码器。HyperFlow 可以复用兼容的 H3 编码器、音频 VAE，并选择原版视频 VAE 或 Sol-H3-VAE。请在 Home 中逐个选择组件；文件名相似、下载来源相同都不能证明兼容。Runtime 会检查模型结构，RelayVSR 还会检查 VAE 声明的放大倍率。哈希校验通过表示文件完整，不代表它适用于所有配方。

2026-11-11 的 Windows RTX 5090 开发环境实测使用 H3 Image INT8 ConvRot、固定版本的 BennyDaBall HyperFlow 合并 INT8 转换权重、RelayVSR/SeedVR2 INT8 ConvRot，以及 SDXL/ProMax F16。原生 Lab 已实际完成 H3 文生图和单参考图编辑、HyperFlow FL2VA 与搭配 Sol 的 Ref2VA、四种超分模型及 ControlNet Canny/Tile。HyperFlow 四步/八步配置、另外六种 ControlNet 类型、其他量化版本、Windows 安装版，以及下文所列 macOS 安装候选包之外的一般发行包仍为 **NOT-VERIFIED**。这些结果只覆盖相应样例，不代表通用重建质量或音频质量评测。

媒体限制及类型化字段见[多模态指南](/zh/runtime/multimodal)，首次操作可按 [Lab 步骤](/zh/start/use-nimi-lab#实测本地图像与视频模型)进行。使用这些源码新增能力需要配套构建的 SDK、Kit 和 Runtime；不能据此认定此前发布的包已经包含相同实现。

在 Apple M4 Max 原生开发环境中，ControlNet Canny 和 Tile 均生成了 1024×1024 PNG。RelayVSR 2x 和 4x 均完成图像和视频超分，两条视频保留原片全部 22 帧时间戳和 AAC 包内容。显式选用 Metal INT8 开发包后，H3 Image 完成 1024×1024 文生图和单参考图编辑。HyperFlow 六步路径也完成了两条 256×256、5 帧视频，均包含 32 kHz 双声道 AAC。FL2VA 使用原版 H3 视频 VAE，Ref2VA 使用 Sol-H3-VAE。SeedVR2 3B 和 7B Sharp 完成了小图、短视频样例，仍属实验性支持。已记录的 Apple Silicon macOS 安装候选包也通过了 ControlNet Canny/Tile（1024×1024）、H3 文生图（512×512）、RelayVSR 2x/4x 与 SeedVR2 3B/7B 图像/视频超分，以及 HyperFlow FL2VA/Ref2VA（含 2026-11-29 基于 `master-1147-3b0426f` 的 Ref2VA），但 256×256 的 H3 单参考图编辑在官方 CPU INT8 ConvRot 路径上达到 20 分钟执行上限超时失败。按需执行的实时一致性验证通过 `//go:build liveprobe` 套件（[`runtime/internal/services/ai/liveprobe_test.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/ai/liveprobe_test.go)）运行，并将 JSON 与 Markdown 报告写入 `.nimi/local/live-conformance/`；受管引擎包版本清单见 [`config/runtime-managed-image-backend-packages.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/runtime-managed-image-backend-packages.yaml)。

在 M4 Max 开发机上，原生 Lab 通过官方 `master-1147-3b0426f` 包复用已有权重，分别用文本提示和 Canny 控制图生成了 512×512 的 SDXL 图像。HyperFlow 的文生视频和参考图生视频各生成了一段 256×256、5 帧的立体声短片。同一版本的 Runtime 原生测试还验证了 RelayVSR 和 SeedVR2 对灰度 PNG 和 JPEG 的处理。

## 状态指标与诊断排查

为了便于系统监控与故障排查，各项状态指标对应了不同的生命周期阶段：

| 状态指标 | 代表含义 | 可能的状态值 |
| --- | --- | --- |
| **文件校验状态** | 本地文件字节哈希是否与已注册的哈希一致 | `verified` / `corrupted` / `unchecked` |
| **资源绑定状态** | 某个 Loadout 所需的模型权重、适配器与分词器资产是否齐全 | `complete` / `missing_assets` |
| **运行环境就绪度** | 本机 GPU 驱动、CUDA / Metal 运行时及依赖库是否满足要求 | `ready` / `missing_dependency` |
| **默认配置标记** | 当前方案是否已被指定为本机默认运行方案 | `active_default` / `inactive` |

Runtime 会为各个阶段提供具体的诊断反馈，让开发者和高级用户对本地推理栈的运行状态一目了然。

## 任务执行的稳定性保障

当应用提交推理任务时：
- **原子性参数固化**：Runtime 会记录包含当前 Loadout 参数、驱动选项与确切模型哈希的原子快照。
- **执行环境受控**：排队与执行中的任务严格基于该快照运行，提交后发生的配置变更不会影响正在执行的任务。
- **资源生命周期调度**：若在冷启动阶段检测到推理宿主进程未就绪，Runtime 会按需拉起进程，并根据本地内存策略管理其常驻生命周期。
- **Windows `llama` 加载与重启边界字节校验**：在 Windows 本地 NTFS 的受管 `llama` `text.generate` 路径上，Runtime 的 `ExecutionHost` 会在模型导入、受管替换以及每次实际加载或重新打开权重文件的边界（包括新进程启动、切换模型、空闲释放后重新加载、Supervisor 崩溃自动重启等）校验完整模型文件集合（声明文件、入口与内容哈希），绝不因路径、PID、健康端口或进程键相同而跳过校验。当同一个经校验的 `llama` 引擎实例持续常驻并服务同一套已校验模型时，后续热推理轮次可跳过重复的全量磁盘哈希读取，同时完整保留准入快照捕获、独立依赖校验、受管变更失效与取消语义。若常驻权重在磁盘上被手动篡改，会在下一次实际加载或重开时被拦截并提示重新导入或修复；非 Windows 平台、非 `llama` 驱动以及无法区分重开与同实例复用的路径保持全量重校验。

## Source Basis

- [`.nimi/spec/runtime/local-compute.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/local-compute.authority.yaml)
- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/desktop/ai-consumption.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/ai-consumption.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`config/runtime-managed-image-backend-packages.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/runtime-managed-image-backend-packages.yaml)
- [`runtime/catalog/local/offers.yaml`](https://github.com/nimiplatform/nimi/blob/main/runtime/catalog/local/offers.yaml)
- [`runtime/catalog/source/local`](https://github.com/nimiplatform/nimi/blob/main/runtime/catalog/source/local)
