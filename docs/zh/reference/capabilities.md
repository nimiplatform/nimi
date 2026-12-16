<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-capcat-001a","rule.nimi.platform.app-ecosystem.p-napp-005a"],"sources":["config/platform-canonical-capability-catalog.yaml"]} -->

# 为槽位选择 AI 能力

先明确用户想做什么。以播客编辑器为例，`audio.transcribe` 将录音转为文字，`text.generate` 再概括文字内容。在 [`nimi.app.yaml`](/zh/reference/manifest) 中分别为两项功能声明槽位，填写各自的 `ai_slots[].capability_contract`。

能力 ID 采用 `config/platform-canonical-capability-catalog.yaml` 中的准确拼写。Runtime 使用用户配置的[本机模型](/zh/runtime/local-models)、[云服务或外部执行器](/zh/runtime/connectors-and-providers)。可用模型、支持的输入和数据去向取决于用户选择的执行路径。

## 能力 ID 与执行方式

| 能力 ID | 分类 | 常见输入 | 预期输出 | 执行模式 | 默认数据流向 | 相关指南 |
| --- | --- | --- | --- | --- | --- | --- |
| `text.generate` | 文本（`chat`） | 对话消息、系统提示、可选工具定义、图片与推理参数 | 流式或完整文本 / 工具调用 | 对话轮次（`streamTurn` / `scenario.execute`） | 本地或云端 | [第一次 AI 调用](/zh/sdk/first-ai-call)、[工具与结构化输出](/zh/sdk/tools-and-structured) |
| `text.annotate` | 文本（`chat`） | 原始文本与标注结构/任务说明 | 结构化文本标注或标签 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [Runtime 客户端](/zh/sdk/runtime-client) |
| `text.decide` | 文本（`chat`） | 上下文与有限决策选项/判定准则 | 结构化分类或路由决策 | 同步 Scenario（仅 `ai.scenario.execute`，`scenarioJobs` 会拒绝） | 本地或云端 | [工具与结构化输出](/zh/sdk/tools-and-structured) |
| `text.embed` | 向量（`embed`） | 一条或多条文本输入（受支持模型亦接受 `imageArtifactIds`） | 稠密浮点向量数组 | 同步 Scenario（仅 `ai.scenario.execute`，`scenarioJobs` 会拒绝） | 本地或云端 | [工具与结构化输出](/zh/sdk/tools-and-structured) |
| `text.rerank` | 向量（`embed`） | 查询语句与候选文本片段 | 按相关性重排的候选与打分 | 同步 Scenario（仅 `ai.scenario.execute`，`scenarioJobs` 会拒绝） | 本地或云端 | [工具与结构化输出](/zh/sdk/tools-and-structured) |
| `audio.synthesize` | 语音（`tts`） | 文本、预设或自定义音色资产 ID、语速/格式 | 合成后的音频资产 | 异步任务（`scenarioJobs`） | 本地或云端 | [语音资产生命周期](/zh/runtime/voice-asset-lifecycle) |
| `voice.create` | 语音（`tts`） | 参考音频资产或目标音色文字描述 | 可复用的持久化自定义音色资产 | 异步任务（`scenarioJobs`） | 本地或云端 | [语音资产生命周期](/zh/runtime/voice-asset-lifecycle) |
| `audio.transcribe` | 语音（`stt`） | 音频资产（`ref`）及可选语言提示 | 转写文本与分段时间戳 | 异步任务（`scenarioJobs`） | 本地或云端 | [多模态](/zh/runtime/multimodal) |
| `audio.speaker.embed` | 语音（`stt`） | 人声音频资产 | 说话人声纹向量 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `audio.separate` | 音乐与音频（`music`） | 混合音轨音频资产 | 分离后的分轨音频（人声、伴奏等） | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `music.generate` | 音乐与音频（`music`） | 提示词、可选歌词/风格/时长参数 | 生成的音乐音频资产 | 异步任务（`scenarioJobs`） | 本地或云端 | [多模态](/zh/runtime/multimodal) |
| `music.transcribe` | 音乐与音频（`music`） | 音乐音频资产 | 结构化乐谱 / MIDI 转谱结果 | 异步任务（`scenarioJobs`） | 仅本地 | [多模态](/zh/runtime/multimodal) |
| `audio.voice.convert` | 音乐与音频（`music`） | 源人声音频与目标音色参考 | 音色转换后的音频资产 | 异步任务（`scenarioJobs`） | 仅本地 | [多模态](/zh/runtime/multimodal) |
| `audio.sound_effect.generate` | 音乐与音频（`music`） | 文本提示词与时长参数 | 生成的音效音频资产 | 异步任务（`scenarioJobs`） | 按所选路由云端执行 | [多模态](/zh/runtime/multimodal) |
| `image.generate` | 图像（`image`） | 提示词、可选 `inputs[]`（`reference` / `control` 资产）、尺寸与种子 | 生成或编辑后的图像资产 | 异步任务（`scenarioJobs`） | 本地或云端 | [多模态](/zh/runtime/multimodal) |
| `image.upscale` | 图像（`image`） | 源图像资产与倍率（`2x` / `4x`） | 超分放大后的图像资产 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [本地模型](/zh/runtime/local-models) |
| `image.face_swap` | 图像（`image`） | 源人脸图像与目标图像资产 | 换脸后的图像资产 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `image.normal_map` | 图像（`image`） | 输入图像资产 | 表面法线贴图资产 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `document.layout` | 文档与视觉（`image`） | 文档页面图像资产 | 版面区域边框与结构分类 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `document.ocr` | 文档与视觉（`image`） | 文档或场景图像资产 | 识别出的文本块与坐标 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `vision.locate` | 文档与视觉（`image`） | 图像资产与目标对象提示 | 目标检测边框与空间坐标 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `vision.hand_landmarks` | 文档与视觉（`image`） | 图像资产 | 手部关键点坐标 | 异步任务（`scenarioJobs`） | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `video.generate` | 视频（`video`） | 提示词、可选首尾帧/参考输入、时长与画幅 | 生成的视频资产 | 异步任务（`scenarioJobs`） | 本地或云端 | [多模态](/zh/runtime/multimodal) |
| `video.transform` | 视频（`video`） | 源视频/帧与风格或变换提示 | 变换后的视频资产或会话帧流 | 任务与视频会话 | 按所选路由云端执行 | [多模态](/zh/runtime/multimodal) |
| `video.portrait.animate` | 视频（`video`） | 人像图片与驱动动作/音频输入 | 驱动后的人像视频或会话帧流 | 任务与视频会话 | 按所选路由云端执行 | [多模态](/zh/runtime/multimodal) |
| `video.face_swap` | 视频（`video`） | 源人脸图像与目标视频/帧 | 换脸后的视频资产或会话帧流 | 任务与视频会话 | 按所选路由本地执行 | [多模态](/zh/runtime/multimodal) |
| `video.upscale` | 视频（`video`） | 源视频资产与 `scale`（本地 `2x` / `4x`），或 HTTPS 视频 URL 与 `targetResolution`（云端） | 超分放大后的视频资产 | 异步任务（`scenarioJobs`） | 本地或云端 | [多模态](/zh/runtime/multimodal)、[本地模型](/zh/runtime/local-models) |
| `world.generate` | 世界（`world`） | 场景提示词或空间参考输入 | 生成的 3D / 世界资产 | 异步任务（`scenarioJobs`） | 本地或云端 | [多模态](/zh/runtime/multimodal) |
| `realtime.interact` | 实时交互（`realtime`） | 双向实时音频/文本/控制会话事件 | 低延迟流式音频或文本回复（`ai.realtime`） | 实时会话 | 本地或云端 | [流式与会话](/zh/runtime/streaming) |

> [!NOTE] 外部执行器路由（`external`）
> 上表“默认数据流向”列描述的是内置本地 Loadout 与云端 Connector 路径。若槽位的 `allowed_routes` 允许 `external`，且用户选择了已登记的[外部执行器](/zh/runtime/connectors-and-providers)（如本机或局域网中的 Ollama、ComfyUI），请求数据会直接发往该外部执行器端点。

## 在 `nimi.app.yaml` 中声明槽位

在 `app_access` 中加入 `runtime.consume`，并将所需规范能力 ID 绑定到语义化 `ai_slots`：

```yaml
app_access:
  - runtime.consume
ai_slots:
  - slot_id: main
    capability_contract: text.generate
    label: 主对话模型
    required: true
  - slot_id: illustration
    capability_contract: image.generate
    label: 场景配图
    allowed_routes:
      - local
      - cloud
```

若槽位声明了 `local_only: true`，即使底层能力本身同时支持云端与本地，Runtime 也会拒绝任何非本地路由；标注为“仅本地”或“云端”的能力也仅在对应支持的路由上运行。

## 相关文档

- [App 清单参考（`nimi.app.yaml` v2）](/zh/reference/manifest)
- [AI 配置界面与槽位](/zh/sdk/ai-config-surface)
- [本地模型与 Loadout](/zh/runtime/local-models)
- [Connector 与服务商](/zh/runtime/connectors-and-providers)

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`config/platform-canonical-capability-catalog.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-canonical-capability-catalog.yaml)
- [`app-tools/lib/canonical-capability-ids.generated.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/canonical-capability-ids.generated.mjs)
