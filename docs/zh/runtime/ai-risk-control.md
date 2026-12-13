<!-- nimi-docs: {"authority":["rule.nimi.runtime.ai-provider.text-content-rules","rule.nimi.runtime.ai-provider.text-content-boundaries","rule.nimi.runtime.ai-provider.text-content-history"],"sources":["runtime/internal/riskcontrol/detector.go","runtime/internal/services/ai/text_risk_checks.go","runtime/internal/services/ai/local_text_execution.go","runtime/internal/services/ai/external_sync_stream.go"]} -->

# 处理被拦截的出站文本请求

用户把配置文件粘贴到编辑器里，请求生成摘要。如果 `text.generate` 会将已识别的凭据发出本机，Runtime 可以拦截请求并返回 `AI_CONTENT_FILTER_BLOCKED`。保留原稿，方便用户移除敏感内容后再试。

检查在本机完成，无需接入外部扫描服务或逐个应用配置。规则只覆盖特定类型的凭据，提交前仍要让用户知道文本将发到哪里。

## 作用域划分：`ScopeLocal` 与 `ScopeOutbound`

是否触发 PEM / PAT 硬拦截，严格取决于请求文本是否离开当前本机（见 `runtime/internal/riskcontrol/detector.go`、`runtime/internal/services/ai/local_text_execution.go` 与 `external_sync_stream.go`）：

| 执行路径 | 风控作用域 | PEM / PAT 拦截行为 |
| --- | --- | --- |
| **本地托管 Loadout**（本机 `llama.cpp`） | `ScopeLocal` | **豁免** — 开发者在纯本地模型中分析密钥或令牌不会被硬拦截。 |
| **同机外部执行器**（`EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST`，如本机 `127.0.0.1` 上的 Ollama） | `ScopeLocal` | **豁免** — 流量不离开本机。 |
| **云端 Connector**（任意远端云厂商） | `ScopeOutbound` | **硬拦截** — 返回 gRPC `FailedPrecondition` / `AI_CONTENT_FILTER_BLOCKED`。 |
| **局域网或云端外部执行器**（`LOCALITY_LAN` / `LOCALITY_CLOUD`） | `ScopeOutbound` | **硬拦截** — 返回 gRPC `FailedPrecondition` / `AI_CONTENT_FILTER_BLOCKED`。 |

`ScopeLocal` 豁免仅针对 Runtime 的出站 PEM/PAT 文本规则，不会放宽 App 权限校验、身份认证、存储隔离或 Cognition 的入库过滤。

## 支持检查的凭据规则

出站 `text.generate` 检查覆盖 `SYNC` 与 `STREAM` 路径（包含经由出站 `text.generate` 执行的 `RuntimeAgent` 轮次），当前包含两条确定性解析规则：

| `rule_id` | 精确匹配条件 | 检测模式 |
| --- | --- | --- |
| `pem-private-key` | 完整且未加密的 PEM 块（`PRIVATE KEY`、`RSA PRIVATE KEY` 或 `EC PRIVATE KEY`），且载荷可分别由 `x509.ParsePKCS8PrivateKey`、`ParsePKCS1PrivateKey` 或 `ParseECPrivateKey` 解析 | 仅检查自然完整值（流式输出不会为解析整把私钥而整段缓存） |
| `github-classic-pat` | 严格以 `ghp_` 开头后接 36 位 ASCII 字母或数字（`[A-Za-z0-9]`），两侧必须为值边界或非标识符字节（ASCII 字母、数字、`_` 及非 ASCII 字节均视为延续标识符） | 完整值与有界 40 字节流式增量状态机 |

当输出格式为 `JSON_OBJECT` 或 `JSON_SCHEMA` 且最终输出构成合法 JSON 文档时，Runtime 还会按文档顺序对每个解码后的字符串值执行同样检查（包括重复对象键对应的值），且跳过对象字段名本身。

以下内容**不会**单独触发拒绝：孤立 PEM 标头、公钥、证书、加密私钥或 OpenSSH 私钥、占位符（如 `password: <redacted>`）、哈希、凭据 ID、泛化 `Bearer` 字样、高熵字符串启发式判断或提示词注入话术。命中只代表文本符合特定格式，不证明密钥真实有效或具备权限。图像、音频、视频原始字节以及 `text.generate` 以外的能力不在检查范围内。

## 检查阶段与流式边界

| `failure_stage` | 覆盖字段（`content_part`） | 命中后的行为 |
| --- | --- | --- |
| `input` | `system`、`message`、`message_part`（含可见媒体 URL 与产物展示名）、`history`、`tool_name`、`tool_arguments`、`tool_result`、`tool_definition`、`tool_schema`、`text_options`、`response_schema` | 在向上游派发、媒体物化、请求体落盘或创建 Job **之前**直接拒绝，抛出调用错误，不创建 Job 也不发送流式 `failed` 事件。 |
| `output` | `text`、`text_item`（模型输出增量与可见思考摘要）、`tool_name`、`tool_arguments`（解码后的 JSON 字符串） | 立即中断尚未送达的后续输出，不刷出缓冲块，并沿现有流/Job 失败路径报告终态失败；此前已送达前端的流式分片无法撤回。 |

检查不引入额外等待、整步缓冲、重试或静默切换路由。真实的用户取消、超时、权限失效、Runtime 关闭与传输错误仍保持各自的错误码与优先级。

## 拒绝契约与 App 侧错误处理

命中出站规则时，Runtime 返回 gRPC `FailedPrecondition`：

- **错误码：** `AI_CONTENT_FILTER_BLOCKED`（在受保护 App 载体与流事件中对应 `'ai-content-filter-blocked'`）。
- **处理提示：** `provide_redacted_content_or_change_context`（`retryable: false`）。
- **固定诊断元数据：** `rule_id`、`failure_stage`、`content_part`（均为 Runtime 常量，绝不在日志或错误中回显命中的敏感内容）。

App 应按类型化错误码分支处理，向用户展示可见的非模态提示，保留用户草稿以便修改，并**严禁**执行来自失败批次的任何工具调用，也不得自动重试或静默切换模型/路由：

```ts
import type { NimiAppRuntimeClient, NimiLocalAppToolCall } from '@nimiplatform/sdk/app';
import { createNimiError, extractNimiErrorFields } from '@nimiplatform/sdk/types';

function isContentFilterBlocked(reasonCode: string | undefined): boolean {
  return (
    reasonCode === 'AI_CONTENT_FILTER_BLOCKED' ||
    reasonCode === 'ai-content-filter-blocked'
  );
}

export async function runOutboundTextTurn(
  client: NimiAppRuntimeClient,
  prompt: string,
  onDelta: (text: string) => void,
  onNotice: (message: string) => void,
): Promise<{ readonly blocked: true } | { readonly blocked: false; readonly pendingTools: readonly NimiLocalAppToolCall[] }> {
  try {
    const stream = await client.ai.text.streamTurn({
      messages: [{ role: 'user', text: prompt }],
    });

    const pendingTools: NimiLocalAppToolCall[] = [];
    try {
      for await (const event of stream) {
        if (event.type === 'delta') {
          onDelta(event.text);
        } else if (event.type === 'tool-call') {
          // 先暂存工具调用，未收到 completed 前绝不执行失败批次里的工具。
          pendingTools.push(event.toolCall);
        } else if (event.type === 'failed') {
          pendingTools.length = 0;
          if (isContentFilterBlocked(event.reasonCode)) {
            onNotice(
              '出站内容检查拦截了本次响应，请检查并脱敏输入或上下文中的私钥/令牌后重试。',
            );
            return { blocked: true };
          }
          throw createNimiError({
            message: `Text turn failed: ${event.reasonCode}`,
            code: event.reasonCode,
            reasonCode: event.reasonCode,
            actionHint: event.actionHint,
            traceId: event.traceId,
            source: 'runtime',
            interruption: event.interruption,
            retryable: event.interruption?.resubmitDisposition === 'caller-may-resubmit',
          });
        } else if (event.type === 'completed') {
          return { blocked: false, pendingTools };
        }
      }
      pendingTools.length = 0;
      throw new Error('Text turn ended without a completed event.');
    } finally {
      await stream.cancel();
    }
  } catch (error) {
    const { reasonCode } = extractNimiErrorFields(error);
    if (isContentFilterBlocked(reasonCode)) {
      // 保留用户草稿，切勿自动重试或悄悄切换本地/云端路由。
      onNotice(
        '出站内容检查在发送前拦截了本次请求，请脱敏命中的私钥或令牌后重新提交。',
      );
      return { blocked: true };
    }
    throw error;
  }
}
```

在 Nimi Home 以及 `@nimiplatform/app-shell` / Kit 宿主中，被拦截的请求会显示一条非模态提示，同时完整保留 App 原始失败结果和用户当前可编辑的草稿。

## 历史保留与对话上下文恢复

触发拦截后，Runtime 绝不会静默改写、删除或截断已存储的历史记录：

- 既有聊天记录仍由其所有者完整保留并可读。
- 由于后续出站请求会重新携带选中的历史和摘要，只要受限密钥仍留在上下文窗口内，后续看似无害的新提问仍会被出站规则拒绝。
- **App 自管历史：** 引导用户通过 App 现有控件编辑或裁剪历史后再提交。
- **`LocalAgent` 持久对话：** 重新打开对话会复用同一锚点，不会清空旧记录。持有 `agent.configure` 权限的用户（或在 Agent Center 中）可通过 `client.agentConfigure.conversationContext.update` 前移 `firstTurnSequence` 并按需开启 `omitSupplementalContext: true`——既让完整记录保持可读，又将旧轮次排除在后续出站提示之外。修改上下文时必须传入最新 `expectedContextRevision`，且 Agent 忙碌时会被拒绝。

## 相关文档

- [云端 Connector、厂商目录与外部执行器](/zh/runtime/connectors-and-providers)
- [LocalAgent、形象表现与 Cognition 记忆](/zh/runtime/agents-and-memory)
- [传输、重试与错误处理](/zh/sdk/transport-and-error)

## Source Basis

- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/runtime/security-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/security-core.authority.yaml)
- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`runtime/internal/riskcontrol/detector.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/riskcontrol/detector.go)
- [`runtime/internal/services/ai/text_risk_checks.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/ai/text_risk_checks.go)
- [`runtime/internal/services/ai/local_text_execution.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/ai/local_text_execution.go)
- [`runtime/internal/services/ai/external_sync_stream.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/ai/external_sync_stream.go)
