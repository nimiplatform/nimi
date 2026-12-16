<!-- nimi-docs: {"authority":["rule.nimi.sdks.feature-clients.local-app-text-behaviors"],"sources":["examples/sdk/10-tools-and-structured.ts","examples/sdk/11-embeddings-rerank-decide.ts","sdks/typescript/core/ai/local-app-model.ts","sdks/typescript/core/app/local-app-runtime-platform-ai.ts"]} -->

# 获取结构化结果与调用工具

阅读器有时要从文章提取关键词，有时要找出最相关的段落，或请模型建议保存一条笔记。按下一步操作选择接口。

| 目标 | 用什么 |
| --- | --- |
| 填充表单或提取一条记录 | 提供 JSON Schema，在应用内校验返回值 |
| 让模型请求执行操作 | 声明函数工具，由应用核验权限、执行并返回实际结果 |
| 找到文章段落并排序 | 用 `text-embed` 建索引，用 `text-rerank` 重排候选段落 |
| 从给定选项中选择 | 用 `text-decide` 做限定范围的判定 |

示例使用[应用客户端](/zh/sdk/first-ai-call)。若需要在用户授权后调用外部服务或另一个应用，请看[集成](/zh/runtime/integrations)。

## JSON Schema 结构化输出

通过 `@nimiplatform/sdk/ai` 的 `createNimiLocalAppTextModel` 发起请求时，可传入 `responseFormat: { type: 'json-schema', name, strict: true, schema }` 约束模型返回指定结构的 JSON。

Runtime 会在调度前校验所选模型是否满足结构化输出能力，不支持时直接失败返回。在应用侧拿到响应文本后，仍应完成 JSON 解析与字段校验再写入业务状态：

<<< ../../../examples/sdk/10-tools-and-structured.ts#structured-output

`NimiGenerateTextRequest['responseFormat']['type']` 支持 `'text'`、`'json-object'` 与 `'json-schema'` 三种模式。

## 调用方自管的多步工具循环与推理连续性

Runtime 不会代为执行 App 自身的业务工具。当请求通过 `tools` 传入函数声明（`NimiFunctionTool[]`）后，若模型决定调用工具，Runtime 会返回 `finishReason: 'tool-calls'` 以及结构化的 `tool-call` 项。

工具执行链路中的三项职责由 App 自行掌控：

- **本地执行与审批控制**：在 App 内运行对应回调、按需向用户确认敏感操作，并设置最大步数上限（`maxSteps`）防止死循环。
- **按原顺序回放完整上下文**：在向 `messages` 追加 `role: 'tool'` 的工具结果前，必须先把上一轮助手返回的有序 `result.outputItems` 完整写入助手消息的 `turnItems` 中——其中包括推理模型产出的不透明 `reasoning-continuity` 载体。如果丢弃该载体，依赖签名思考链回放的模型会在多步调用中失败。
- **如实回传工具异常**：遇到未知工具或回调抛错时，以 `isError: true` 的 `tool-result` 告知模型，不要伪造成功结果。

<<< ../../../examples/sdk/10-tools-and-structured.ts#tool-loop

> [!NOTE]
> `createNimiLocalAppTextModel` 在 SDK 边界即会拒绝供应商托管工具（`tool.type === 'provider'`）和内部可见性元数据（`visibility === 'internal'`）。如果希望由外部框架编排工具步进循环、同时保留 Nimi 的模型路由与权限边界，请参考[框架适配器](/zh/sdk/adapters)。

## 检索、重排与判定

对于检索索引、候选重排或离散分类等不涉及多轮聊天的任务，直接调用 `client.ai.scenario.execute` 更为轻便。每项操作都对应独立的能力契约（`text.embed`、`text.rerank`、`text.generate` / `text.decide`），可通过 `selection: { slotId }` 路由到各自专属的 AI 槽位。

### 向量嵌入（`text-embed`）

批量生成文档或查询向量（支持图像嵌入的模型还可传入 `imageArtifactIds` 替代文本 `inputs`）。持久化向量时请一并保存返回的 `spaceId`，避免把来自不同向量空间的结果混在一起检索：

<<< ../../../examples/sdk/11-embeddings-rerank-decide.ts#embed

### 相关性重排（`text-rerank`）

针对用户查询为候选文本打分并按相关性排序：

<<< ../../../examples/sdk/11-embeddings-rerank-decide.ts#rerank

### 结构化判定（`text-decide`）

在一个请求中对输入状态评估多项结构化问题（单选 `choice`、布尔 `boolean` 或校准评分 `score`），无需依赖易碎的自由文本正则解析：

<<< ../../../examples/sdk/11-embeddings-rerank-decide.ts#decide

## 接口选型对照

| 场景 | 推荐接口 | 原因 |
| --- | --- | --- |
| 流式对话、多步工具循环、JSON Schema 输出 | `createNimiLocalAppTextModel(client.ai, { slotId })` | 统一 `NimiMessage` / `turnItems` 结构，自动处理 `AbortSignal` 与流清理，并完整保留有序 `outputItems` 与 `reasoning-continuity`。 |
| 简单单轮非流式问答 | `client.ai.scenario.execute({ type: 'text-generate', ... })` | 请求与响应形态最直接，一步拿到 `traceId`、`usage` 与 `finishReason`。 |
| 嵌入、重排、结构化分类判定 | `client.ai.scenario.execute({ type: 'text-embed' \| 'text-rerank' \| 'text-decide', ... })` | 独立强类型入参与结果联合体，无需套用聊天消息结构。 |
| 耗时文本标注或音视频/图像生成 | `client.ai.scenarioJobs.submit(...)` | 具备持久化 `jobId`、`clientSubmissionId` 恢复、进度订阅与显式取消语义，见[Runtime 与远程客户端](/zh/sdk/runtime-client)。 |

## Source Basis

- [`examples/sdk/10-tools-and-structured.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/10-tools-and-structured.ts)
- [`examples/sdk/11-embeddings-rerank-decide.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/11-embeddings-rerank-decide.ts)
- [`sdks/typescript/core/ai/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/index.ts)
- [`sdks/typescript/core/ai/local-app-model.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/local-app-model.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai.ts)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
