<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-appacc-002","rule.nimi.runtime.app-surface.r001"],"sources":["examples/sdk/12-storage-and-agents.ts","examples/sdk/advanced/app-access.ts","sdks/typescript/core/app/local-app-runtime-platform-assets.ts"]} -->

# 保存应用数据，控制访问范围

用户保存一条笔记后，应该能用同一账号在原应用里找回它。其他应用即使使用同一个模型，也不能因此读取这条笔记。通过 `shell.scope.client.storage` 保存数据。要向其他应用提供某项操作，可以[注册集成服务](/zh/runtime/integrations)，让用户决定谁能调用。

## 1. 在 `nimi.app.yaml` 中声明存储策略

在 `nimi.app.yaml` 中显式声明 `storage_policy`：

```yaml
storage_policy:
  kind: nimi-mediated-default
```

- **`nimi-mediated-default`** *（推荐）*：应用仅通过 `client.storage` 在 Runtime 分配的账号隔离目录内读写 JSON 文档与二进制文件。无需额外系统文件权限，也无需额外声明 `app_access` 权限域（应用私有存储是 Runtime 自动授予的基础能力），在桌面端、网页端和 Android 上行为一致。
- **`app-owned-os-storage`**：仅适用于确需读写用户选定本地目录的 `native` 桌面应用（如 Nimi Harness 操作代码工作区）。使用此策略必须补充 `os_storage_disclosure` 字段，如实披露触达的系统路径与数据删除方式。

## 2. 应用私有 JSON 存储

用 `client.storage.writeJson`、`readJson` 和 `removeJson` 操作相对路径。Runtime 会拒绝 `../` 等越界路径。只有目标记录确实不存在时才初始化空列表。对应错误为 `reasonCode === 'APP_STORAGE_ENTRY_NOT_FOUND'`，或桌面桥返回的 `code === 'not-found'` / `reasonCode === 'NOT_FOUND'`。无权限、存储不可用或 JSON 损坏时，保留错误并停止写入，避免把已有笔记清空。

<<< ../../../examples/sdk/12-storage-and-agents.ts#storage-json

实践建议：

- 仅在用户主动确认或 AI 流式输出收到终态确认后再写入，不要把未完成的流式片段自动落盘。
- 按业务拆分文件（例如 `notes/saved.json` 或 `history/<run-id>.json`），避免将大块二进制内容塞进 JSON。Runtime 对单个 JSON 文档限制为 **256 KiB**，对单个账号下该应用的 JSON 分区总配额限制为 **16 MiB**（与二进制资产配额相互独立）。
- 读取时校验数据结构，保证后续版本迭代平滑兼容。

## 3. 保存图片、音频和视频

图片、音频、视频或导出文件应使用 `client.storage.assets`（提供 `write`、`read`、`stat`、`list`、`remove`、`move`、`adoptArtifact`，以及仅限桌面原生的 `reveal`）：

<<< ../../../examples/sdk/12-storage-and-agents.ts#storage-assets

### 持久保存生成结果（`adoptArtifact`）

AI 任务生成的图片、超分视频或合成音频默认位于 Runtime 的临时产物区。如需在应用私有目录中长期保留，必须显式调用 `adoptArtifact` 完成保存：

```ts
const savedAsset = await client.storage.assets.adoptArtifact({
  artifactId: completedJob.artifacts[0]!.artifactId,
  relativePath: `outputs/${completedJob.jobId}.png`,
  overwrite: false,
});
// 持久化 Runtime 返回的规范路径 `savedAsset.relativePath`。
```

后续引用时请保存 Runtime 返回的规范化 `savedAsset.relativePath`，而不是直接假设传入路径未经规范化。

## 4. `app_access` 最小权限原则

在 `nimi.app.yaml` 的 `app_access` 中只声明应用真正调用的权限域：

| 权限域 | 对应能力范围 |
| --- | --- |
| `runtime.consume` | AI 文本生成、流式对话、向量、重排、决策、多模态任务、音色资产与实时 AI 会话 |
| `realm.data` | 读写 Realm `WorldCore` 与 `PersonaCharacter` 记录 |
| `app.activity` | 向 Nimi Home 发布结构化应用动态 / 待办卡片 |
| `remote.tunnel` | 通过 WebRTC DC2（`pc-app-tunnel`）访问本机白名单 `/api/*` 路由与远端唤醒状态 *（会触发 Tier-2 PC Home 确认）* |
| `agent.local`、`agent.acquire`、`agent.configure`、`agent.work`、`agent.session.manage`、`agent.companion` | LocalAgent 发现、伙伴对话、记忆配置、委派任务与会话管理 |
| `agent.utopia.read`、`agent.utopia.manage` | 读取与管理伙伴自主生活场景状态 |
| `agent.body.pc`、`agent.body.app` | 作为可替换的 PC 或应用执行体承接 LocalAgent 工作 |
| `integration.consume` | 发现可用目标，并在用户授予相应操作权限后调用。 |
| `integration.provide` | 通过受保护的本机宿主注册操作，接收请求并返回结果。普通远程客户端只能消费。处理每个来电请求时，应按 Runtime 签发的 `consumerRef` 隔离不同调用方的业务对象。 |
| `integration.manage` | 由 Nimi Home 管理连接与授权，第三方应用不能自行授予访问。 |

完整的操作与权限域映射表见[应用访问权限参考](/zh/reference/app-access)。

> [!TIP] 远程访问与主电脑审批
> 仅申请 `{runtime.consume, realm.data, app.activity}` 的远程来源适用 Tier-1 自动准入；申请 `remote.tunnel` 或更广 Agent / 集成权限域时会进入 Tier-2（SDK/App Shell 停留在 `'awaiting-pc-approval'`，直到用户在主电脑 **Nimi Home → 连接与接入** 中确认），详见[应用访问权限参考](/zh/reference/app-access)。

## 5. 检查作用域状态与处理权限撤销

无论前端界面如何展示，Runtime 都会在每次调用时核验 `EffectiveAppAccessSnapshot`。前端可读取 `shell.snapshot` 引导用户，并在收到 `nimi:revoked` 时第一时间清理敏感数据：

<<< ../../../examples/sdk/advanced/app-access.ts#shell-scope

开发跨载体代码时需留意两条边界：

- **通用客户端与原生客户端的区分**：`shell.scope.client`（`NimiAppRuntimeClient`）不包含 `auth`、`currentUser` 与 `host`，以保证同一份业务代码在 `managed-web`、`native`、`web`、`mobile` 上均可运行。仅原生 Electron 宿主代码拿到的 `NimiLocalAppClient` 暴露 `client.auth.status()`。
- **遇拒即止（Fail-Closed）**：收到 `principal-unauthorized` 或权限拒绝错误时，通过 `extractNimiErrorFields(error)` 展示 `reasonCode` 与 `actionHint`，不要静默重试或伪造成功状态。

## Source Basis

- [`examples/sdk/12-storage-and-agents.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/12-storage-and-agents.ts)
- [`examples/sdk/advanced/app-access.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/advanced/app-access.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-assets.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-assets.ts)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/runtime/app-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/app-surface.authority.yaml)
