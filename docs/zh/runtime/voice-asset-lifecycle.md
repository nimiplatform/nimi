# 创建音色并用它朗读文本

朗读一段文字时，如果用内置音色，直接把预置 ID 交给 `speech-synthesize` 任务（`audio.synthesize`）。如果要自定义旁白，先用文字描述或参考录音调用 `voice.create`。保存返回的 `voiceAssetId`，再次使用前确认音色仍有效且与语音合成模型兼容。

## 两种音色创建来源

线协议（`proto/runtime/v1/voice.proto`）通过 `VoiceCreationSource` 定义了两种创建模式：

| 协议枚举（`VoiceCreationSource`） | SDK `creationSource` | 必需输入 | 典型场景 |
| --- | --- | --- | --- |
| `VOICE_CREATION_SOURCE_TEXT_DESCRIPTION` | `'text-description'` | `instructionText`、`previewText`、`language`、`preferredName` | 通过自然语言描述设计全新音色 |
| `VOICE_CREATION_SOURCE_REFERENCE_AUDIO` | `'reference-audio'` | 已上传的参考音频产物（`inputs`）、`preferredName`、`languageHints`、`text`（无转写文本时传 `""`） | 基于参考录音复刻音色 |

创建完成的 `VoiceAsset` 会记录持久化类型 `persistence`（`PROVIDER_PERSISTENT` 或 `SESSION_EPHEMERAL`）、状态 `status`（`ACTIVE`、`EXPIRED`、`DELETED` 或 `FAILED`）以及模型兼容信息（`model_id`、`target_model_id`）。厂商内部的原始句柄（`provider_voice_ref`）仅限 Runtime 内部保管，普通 App 只能传入 `preset` 或 `voice-asset` 引用。

## 第一步：提交 `voice-create` 任务

提交前先在 App 本地存储持久化唯一的 `clientSubmissionId`，确保遇到中断时能够通过 `client.ai.scenarioJobs.lookupSubmission(clientSubmissionId)` 找回原始任务。

<<< ../../../examples/sdk/07-voice-create.ts#submit

## 第二步：轮询终态并提取 `voiceAssetId`

当 `job.status === 'completed'` 时，从任务响应中读取 `voiceReference` 与 `asset`：

| 结果字段 | 结构与含义 |
| --- | --- |
| `asset.voiceAssetId` | Runtime 托管的自定义音色全局唯一 ID |
| `asset.creationSource` | 创建来源（`'text-description'` 或 `'reference-audio'`） |
| `asset.status` | 资产状态（`'active'`、`'expired'`、`'deleted'` 或 `'failed'`） |
| `voiceReference` | 任务结果句柄 `{ kind: 'voice_asset_id', voiceAssetId }` |

<<< ../../../examples/sdk/07-voice-create.ts#poll-result

## 第三步：查询与删除自定义音色资产

使用 `client.ai.voiceAssets` 管理归属于当前 App 的自定义音色；若需获取当前 `audio.synthesize` 目标内置的预置音色，调用 `client.aiConfig.listOptions({ kind: 'preset-voices' })`。

<<< ../../../examples/sdk/07-voice-create.ts#manage-assets

## 第四步：在语音合成中绑定 `voiceRef`

`voiceReference` 是音色创建任务返回的结果结构，而 `speech-synthesize` 要求的输入字段是 `voiceRef`，格式为 `{ type: 'voice-asset', id }` 或 `{ type: 'preset', id }`。切勿直接透传 `voiceReference` 对象。

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function synthesizeWithVoiceAsset(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  voiceAssetId: string,
  text: string,
  slotId?: string,
) {
  return client.ai.scenarioJobs.submit(
    {
      type: 'speech-synthesize',
      text,
      language: 'zh',
      audioFormat: 'wav',
      emotion: '',
      voiceRef: { type: 'voice-asset', id: voiceAssetId },
      timingMode: 'word',
      voiceRenderHints: null,
    },
    {
      clientSubmissionId,
      ...(slotId ? { selection: { slotId } } : {}),
    },
  );
}
```

Runtime 会校验所选 `voiceRef` 是否与当前配置的 `audio.synthesize` 目标兼容，并在任务完成后返回音频产物。请注意：`voiceAssetId` 仅用于指定合成音色，不是通用音频文件下载句柄。

在流式语音与 LocalAgent 语音编排场景下，`proto/runtime/v1/voice.proto` 还通过 `VoiceOutputMode` 显式区分 `NATIVE_STREAM`、`SIMULATED_STREAM`、`BATCH_FINAL_ARTIFACT` 与 `TEXT_ONLY`，调用方应直接读取该字段而非根据事件形状猜测。

## 相关文档

- [多模态能力与媒体托管](/zh/runtime/multimodal)
- [流式输出、Scenario Job 与实时会话](/zh/runtime/streaming)
- [LocalAgent、形象表现与 Cognition 记忆](/zh/runtime/agents-and-memory)

## Source Basis

- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/runtime/model-catalog.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/model-catalog.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`proto/runtime/v1/voice.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/voice.proto)
- [`examples/sdk/07-voice-create.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/07-voice-create.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai.ts)
