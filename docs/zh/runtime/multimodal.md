<!-- nimi-docs: {"authority":["rule.nimi.runtime.remote-access.operation-carrier","rule.nimi.runtime.remote-access.asset-write-stream","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["runtime/internal/grpcserver/remote_transport.go","sdks/typescript/runtime/remote-data-channel.ts","examples/sdk/09-media-jobs.ts","sdks/typescript/core/app/local-app-runtime-platform-ai.ts","apps/lab/src/lab/lab-only/upscale.ts"]} -->

# 提交媒体任务并保留结果

以图像编辑器为例。先把参考图交给模型，生成期间可能断线，最后还要将用户选中的版本保存到项目里。

1. 用 `client.ai.artifacts.uploadStream` 上传输入文件的字节，并按任务类型将返回的 `artifactId` 传入 `inputs[]` 或该任务专用的顶层产物字段。不能使用本机 `file://` 路径。
2. 调用 `client.ai.scenarioJobs.submit` 前，先保存唯一的 `clientSubmissionId`。收到 `jobId` 后一并保存，用来[跟踪或找回任务](/zh/runtime/streaming)。
3. 任务完成后，使用 `client.storage.assets.adoptArtifact` 将用户想保留的二进制结果存入[应用私有存储](/zh/build/storage-and-access)。

## 全部 24 类异步 Scenario Job（`client.ai.scenarioJobs.submit`）

所有异步 Scenario Job 按输入形态分为三类：**统一 `inputs[]` 数组（`NimiMediaInputItem`）**、**专用顶层产物字段**，以及**纯文本/提示词输入**。包含 4 类同步 `scenario.execute` 和实时会话在内的完整 29 项能力清单见[能力目录参考](/zh/reference/capabilities)。

| 模态 | `spec.type` | 输入结构 | 主要输出 |
| --- | --- | --- | --- |
| **图像与视觉** | `image-generate` | `prompt` + 可选 `inputs[]`（`control`、`reference`、`mask`） | 图像 `artifacts[]` |
| | `image-upscale` | `inputs[]`（`role: 'source'`、`mediaKind: 'image'`），`scale: 2 \| 4` | 超分 PNG `artifacts[]` |
| | `image-face-swap` | 专用字段：`referenceImageArtifactId`、`targetImageArtifactId` | 换脸图像 `artifacts[]` |
| | `image-normal-map` | 专用字段：`imageArtifactId`、`convention?`、`strength?` | 法线贴图 `artifacts[]` |
| | `vision-hand-landmarks` | 专用字段：`imageArtifactId` | 结构化手部关键点 |
| | `vision-locate` | 专用字段：`imageArtifactId`、`query`、`geometry: 'box' \| 'point'` | 结构化目标框 / 点位 |
| **视频** | `video-generate` | `prompt`、`mode`（`t2v` / `i2v-*`）、`inputs[]`、`options` | 视频 `artifacts[]` |
| | `video-upscale` | `inputs[]`（`role: 'source'`、`mediaKind: 'video'`），本地用 `scale`，云端用 `targetResolution` | 超分 MP4 `artifacts[]` |
| | `video-transform` | `transformKind`、`inputs[]`，可选 `instruction` / `text` / `voiceRef` | 变换后视频 `artifacts[]` |
| | `video-portrait-animate` | `inputs[]`，可选 `text` / `resolution` / `timeline` | 人像驱动视频 `artifacts[]` |
| | `video-face-swap` | 专用字段：`referenceImageArtifactId`、`targetVideoArtifactId`、`noFacePolicy` | 换脸视频 `artifacts[]` + 帧统计摘要 |
| **语音与音频** | `speech-synthesize` | `text`、`language`、`audioFormat`、`voiceRef`、`timingMode`，可选 `inputs[]` | 音频 `artifacts[]` + 可选 `speechAlignment` |
| | `speech-transcribe` | `mimeType`、`language`、`inputs[]`（`role: 'source'`、`mediaKind: 'audio'`） | 结构化转写文本与时间戳 |
| | `voice-create` | `creationSource: 'reference-audio'`（`inputs[]`）或 `'text-description'`（`instructionText`、`previewText`） | 托管自定义音色 ID |
| | `audio-speaker-embed` | `mimeType`、`inputs[]` | 说话人声纹向量 |
| | `audio-separate` | `mimeType`、`inputs[]`、`includeInstrumentParts?` | 分离音轨 `artifacts[]` |
| | `audio-voice-convert` | 专用字段：`sourceVocal: { artifactId, range? }`、`sourceKind`、`targetVoice`、`semitoneShift?` | `voiceConversion.vocalArtifactId` |
| | `sound-effect-generate` | 纯文本：`prompt`，可选 `durationSeconds`、`loop`、`timingCues` | 音效音频 `artifacts[]` |
| **音乐** | `music-generate` | 专用字段：`prompt`、`lyrics`，可选 `audioReference`、`videoReference`、`score` | `musicGeneration.mixArtifactId`（+ 可选乐谱） |
| | `music-transcribe` | 专用字段：`sourceAudio: { artifactId, range? }`、`requestedFormats`、`requestedParts` | `musicTranscription.scores` / `timelineArtifactId` |
| **文档** | `document-layout` | 专用字段：`imageArtifactId` | 结构化版面区块 |
| | `document-ocr` | 专用字段：`imageArtifactId`、`languages` | 结构化 OCR 文本与区域 |
| **世界与文本** | `world-generate` | 专用字段：`displayName`，可选 `prompt`、`image?: { artifactId, projection }` | 3D 世界产物 |
| | `text-annotate` | 纯文本：`language`、`texts` | `textAnnotation.documents` |

## 统一 `inputs[]` 媒体输入契约

上表中标注使用 `inputs[]` 的 11 类媒体 Scenario Job 统一采用 `NimiMediaInputItem` 有序数组（定义见 `sdks/typescript/core/ai/capability-profile.ts`）：

```ts
type NimiMediaInputItem = {
  readonly role:
    | 'source'
    | 'reference'
    | 'mask'
    | 'markup'
    | 'control'
    | 'identity'
    | 'performance'
    | 'first_frame'
    | 'last_frame'
    | 'score';
  readonly mediaKind?: 'image' | 'video' | 'audio' | 'document' | 'score';
  readonly ref:
    | { readonly artifactId: string; readonly displayName?: string }
    | { readonly httpsUrl: string; readonly displayName?: string };
  readonly attributes?: {
    readonly controlType?: 'openpose' | 'depth' | 'scribble' | 'canny' | 'normal' | 'segment' | 'tile' | 'repaint';
    readonly strength?: number;
    readonly audioRange?: { readonly startFrame: string; readonly endFrame: string };
    readonly transcriptText?: string;
    readonly worldProjection?: 'ordinary' | 'equirectangular-360';
    readonly azimuthDegrees?: number;
    readonly scoreFormat?: 'abc' | 'midi';
  };
};
```

具体支持哪些 `role`、`mediaKind` 与 `attributes` 组合，由当前选定的模型、Loadout 或云端协议方言决定；不被目标支持的组合会在派发前直接报错拦截。

## 文生图（`image-generate`）

常规文生图只需提交 `type: 'image-generate'` 且不附带 `inputs`。未启用的标准字符串字段（`negativePrompt`、`aspectRatio`、`quality`、`style`）保持空字符串 `''` 即可。

<<< ../../../examples/sdk/09-media-jobs.ts#image-generate

## 控制图引导（`role: 'control'`）与参考图编辑（`role: 'reference'`）

ControlNet 引导与单参考图编辑都复用了 `image-generate` 与统一 `inputs[]` 结构，无需引入额外的能力契约。

### 预处理控制图（SDXL ControlNet Union ProMax）

在 `inputs` 中传入一项 `role: 'control'`、`mediaKind: 'image'`、`ref: { artifactId }` 以及 `attributes: { controlType, strength? }`：

- **支持的 `controlType` 取值：** `'openpose'`、`'depth'`、`'scribble'`、`'canny'`、`'normal'`、`'segment'`、`'tile'`、`'repaint'`。
- **`strength`：** 可选数值，范围 `0..2`（默认为 `1`）。
- **需提前生成控制图：** Runtime 不会自动对原始照片做边缘检测、姿态估计或深度提取。请先准备与目标输出画布尺寸一致的控制图再上传。

<<< ../../../examples/sdk/09-media-jobs.ts#control

### 单参考图编辑

对于支持参考图编辑的模型（如 MiniMax-H3-Image 或对应云端模型），传入一项 `role: 'reference'`、`mediaKind: 'image'` 与 `ref: { artifactId }`。除非目标模型显式声明支持，否则不要把 `role: 'reference'` 或 `role: 'mask'` 与 `role: 'control'` 混用在同一请求中。

<<< ../../../examples/sdk/09-media-jobs.ts#reference

## 图像与视频超分放大（`image-upscale`、`video-upscale`）

`image.upscale` 与 `video.upscale` 是独立的能力契约，对应任务类型为 `image-upscale` 与 `video-upscale`。两者均不接受提示词，且只允许传入一项 `role: 'source'` 且 `mediaKind` 匹配的媒体输入。

- **本地超分路径（`image.upscale` 与本地 `video.upscale`）：** 传入 `scale: 2 | 4` 以及可选整数 `seed`（范围 `0..2147483647`；省略时默认 `42`，`0` 为有效固定种子）。本地 Loadout（RelayVSR 2x/4x 或实验性 SeedVR2 3B/7B Sharp）会直接检查媒体流本身，而不轻信文件扩展名或 MIME 标签：

| 本地能力路径 | 接受的源文件 | 本地输出与校验限制 |
| --- | --- | --- |
| **`image.upscale`** *（仅本地）* | 单张 PNG 或 JPEG，上限 32 MiB | 输出单张精确放大 2 倍或 4 倍的 PNG，单边上限 4096 像素 |
| **`video.upscale`** *（本地 Loadout 路径）* | 单个完整 MP4，上限 32 MiB；单路 H.264 视频流，标称帧率 24、25 或 30 FPS；最长 10 秒且不超过 300 帧；0 或 1 路 AAC 音轨；时间戳自 0 起严格递增 | 输出单个 MP4，完整保留帧数、顺序、时间戳与原始音轨；单边上限 4096 像素，解码后全部输出 RGB 帧总计不超过 512 MiB |

- **云端视频超分路径（`video.upscale` 独立云端路径）：** `image.upscale` 目前仅通过本地 Loadout 执行，而 `video.upscale` 另有一条独立的云端协议路径（例如 Vidu 视觉任务方言），使用 **`targetResolution`** 替代 `scale` / `seed`，并要求单路 `source` 视频以可访问的 HTTPS URL 传入。请勿将本地路径的 `scale` 参数、本地 MP4 体积/帧数限制或本地驱动选择规则套用到云端 `video.upscale` 上。

<<< ../../../examples/sdk/09-media-jobs.ts#upscale

## 语音合成与转写（`speech-synthesize`、`speech-transcribe`）

语音合成接收预置音色或自定义音色引用（`voiceRef`），返回音频产物以及可选的词级/字级时间对齐信息；语音转写通过 `uploadStream` 上传音频并以 `inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId } }]` 提交，返回结构化文本及时间戳。

<<< ../../../examples/sdk/09-media-jobs.ts#speech

如需通过文本描述或参考音频创建自定义音色，请参阅[音色资产全生命周期](/zh/runtime/voice-asset-lifecycle)。

## 专用字段类视觉与文档任务（`document-ocr`、`vision-locate`、`image-face-swap` 等）

面向固定具名输入的任务直接传入顶层产物 ID 字段，而不使用 `inputs[]`。流程同样是先通过 `uploadStream` 上传字节、持久化 `clientSubmissionId`、提交任务，最后通过 `get(jobId)` 读取结构化结果：

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { createNimiClientId } from '@nimiplatform/sdk/types';

export async function runDocumentOcr(
  client: NimiAppRuntimeClient,
  pagePng: Uint8Array,
  languages: readonly string[] = ['zh', 'en'],
) {
  const uploaded = await client.ai.artifacts.uploadStream({
    body: pagePng,
    mimeType: 'image/png',
  });
  const clientSubmissionId = createNimiClientId('job');
  // 提交前先持久化 clientSubmissionId，断线后可用 lookupSubmission() 找回原任务。
  const { job } = await client.ai.scenarioJobs.submit(
    {
      type: 'document-ocr',
      imageArtifactId: uploaded.artifactId,
      languages,
    },
    { clientSubmissionId },
  );
  return job.jobId;
}
```

## 观测任务与保存媒体产物

生成产物最初保存在 Runtime 托管的临时产物区中，带有经校验的 MIME 类型、SHA-256 摘要以及严格的 App 隔离。若要把最终图片、视频或音频长期保存到 App 项目存储中，建议在任务进入 `completed` 后调用 `client.storage.assets.adoptArtifact` 直接保存，避免把大体积二进制完整读入渲染进程内存：

<<< ../../../examples/sdk/09-media-jobs.ts#result

## 远程网页端与 Android 媒体传输规则

当 App 通过 WebRTC 直连（`nimi-runtime-v1`）访问主 PC Runtime 时：

- **媒体输入引用：** 优先使用内联字节或上传得到的 `artifactId`。`MediaInputItem.ref.httpsUrl` **仅限**纯云端直通方言，且须通过严格的纯语法校验（仅允许 `https://`，拒绝 userinfo、`localhost`、单标签主机名、`.local`/`.internal` 后缀、回环、RFC1918 内网、链路本地、ULA 及元数据地址）——主 PC Runtime 绝不会代远程客户端抓取 URL 或在本地/外部路由中发起 DNS 查询。
- **基于信用的分片上传：** 资产写入流（`CLIENT_STREAM_OPEN` / `DATA` / `END`）每次发送不超过 1 MiB 数据块并切分为 16 KiB 传输帧，同时最多持有 4 个在途消息信用。若中途取消或断连，上传会干净失败，既不会落盘半成品文件，也不会自动续传。
- **断连后恢复任务：** 断线重连后应使用 `get(jobId)` 或 `lookupSubmission(clientSubmissionId)` 核对已提交的持久化任务，切勿重复提交（详见[流式与异步任务](/zh/runtime/streaming)）。

## 相关文档

- [本地模型、Loadout 与 AIProfile 执行机制](/zh/runtime/local-models)
- [流式输出、Scenario Job 与实时会话](/zh/runtime/streaming)
- [音色资产全生命周期](/zh/runtime/voice-asset-lifecycle)
- [应用存储与权限访问](/zh/build/storage-and-access)

## Source Basis

- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/runtime/model-catalog.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/model-catalog.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`examples/sdk/09-media-jobs.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/09-media-jobs.ts)
- [`sdks/typescript/core/ai/capability-profile.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/capability-profile.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai.ts)
- [`runtime/internal/nimillm/dialect_vidu_visual_jobs.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/nimillm/dialect_vidu_visual_jobs.go)
