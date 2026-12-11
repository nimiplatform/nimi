# 在 Nimi App 中完成第一次 AI 调用

欢迎开发你的第一个 AI 原生 Nimi App！本指南将带你用几行代码发起一次真实的文本生成请求。

在这个过程中，你将直观体会到 Nimi 的核心设计理念：**应用代码无需接触 API Key、内部 gRPC 端口或厂商特定的路由逻辑——只需声明你想要完成的任务。**

---

## 1. 准备 App

运行脚手架提供的 `pnpm dev`。通过 App Shell 的状态控件登录并连接 Runtime，再为已声明的 `main` 槽位选择模型，即可发送提示词。

## 2. 接收流式文本回复

脚手架的 `src/main.ts` 已包含提示词表单和发送逻辑。表单提交时读取 App Shell 的当前 scope。以下函数使用相同的调用方式，通过回调逐段接收文本。

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

export async function streamReply(prompt: string, append: (text: string) => void) {
  const shell = await waitForNimiShell();
  const scope = shell.scope;
  if (!scope) throw new Error('Sign in and connect to your Nimi Runtime.');

  const stream = await scope.client.ai.text.streamTurn({
    messages: [{ role: 'user', text: prompt }],
  });
  for await (const event of stream) {
    if (scope.signal.aborted) return;
    if (event.type === 'delta') append(event.text);
    if (event.type === 'failed') throw new Error(event.actionHint || event.reasonCode);
  }
}
```

---

## 3. 常见问题快速诊断

排查时请先区分请求是“仍在生成中”还是“已失败”，并在失败时保留完整的错误详情。下表中的 `principal-unauthorized` 与 `runtime-unavailable` 是 Lab 界面的展示分类，并非所有 SDK 调用都会直接返回这两个原始错误码：

| 异常提示 | 可能原因 | 解决办法 |
| :--- | :--- | :--- |
| `AI_CONFIG_NOT_FOUND` | 该能力尚未配置模型 | 打开 `main` 槽位的模型控件，选择可用的执行方式。 |
| `principal-unauthorized` | 当前会话或调用主体未获准执行该操作。 | 检查 Nimi Home 的登录与该应用的 Nimi Access 状态，并核对 `nimi.app.yaml` 中所需的访问声明；AI 调用需要 `runtime.consume`。 |
| `runtime-unavailable` | 本地 Runtime 服务未启动 | 打开或重启 Nimi Home 并确认 Runtime 已就绪（源码仓库贡献者也可检查终端中的 `pnpm dev:runtime`）。 |
| 模型无响应 / 超时 | 本地显存不足或远端网络延迟 | 查看 Runtime 终端输出，切换至更轻量的模型或检查网络连接。 |

---

## 接下来

- [探索完整 SDK 功能索引](/zh/sdk/) — 了解流式输出、Agent 编排与 Realm 资源
- [AI 能力配置规范](/zh/sdk/ai-config-surface) — 深入了解多模型路由分发与用户控制权
- [使用 Nimi Kit 打造丰富界面](/zh/platform/kit/use-kit-in-app) — 快速集成开箱即用的跨端 UI 组件

## Source Basis

- [`app-tools/templates/default-starter/src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/src/main.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
