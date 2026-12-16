<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","definition.nimi.platform.core-protocol.cognition-domain"],"sources":["runtime/README.md","nimi-cognition/README.md","packages/app-shell/README.md"]} -->

# 独立应用怎样一起工作

设想一款阅读器把选中的段落交给跟读工具。阅读器知道你读到哪里，跟读工具知道怎样出练习。你可以允许阅读器调用这项操作，同时保留书库里其他内容的隐私。

Nimi 是由用户自主掌控的跨终端 AI 底座，现阶段从个人电脑出发，以开源、本地优先的个人 AI 系统与开放应用生态形态交付。模型、算力位置、持续演进的伙伴与专业软件可以各自独立演进。设计应用时，先看这次合作需要共享什么。

## 按任务选择接入方式

| 你的目标 | 该用什么 | 哪些事情仍然分开 |
| --- | --- | --- |
| 用上用户配好的多模态模型 | 在 [AI 槽位](/zh/sdk/ai-config-surface)声明所需能力（涵盖文本、图像超清、OCR、视频、语音与音乐等 [29 项统一能力](/zh/reference/capabilities)） | 各应用保留独立设置。Runtime 保管凭据并落实 `local_only` 等路由限制。 |
| 调用外部服务，或向其他应用提供操作 | [集成接口](/zh/runtime/integrations)将应用提供的专业操作、外部 MCP 工具及微信/飞书等消息服务纳入统一发现与授权体系 | 提供方负责自己的业务对象并按 `consumerRef` 隔离调用方数据，实际调用需要其在线。 |
| 请熟悉的伙伴参与一项工作 | 通过 [Agent Work](/zh/platform/agents) 向选定的伙伴提供指令、材料和工具 | 应用仍然负责工作流程。参与工作这一权限本身不允许读取私聊记录。 |
| 回到另一款应用查看原件 | 发布带有对象引用的[应用活动](/zh/runtime/integrations)，由来源应用确认能否打开 | 收到通知不会获得来源应用的私有存储权限，打开对象也不会自动重启任务。 |

以 [Harness](https://github.com/nimiplatform/nimi/tree/main/apps/harness) 为例。它在处理项目时可以查找已授权的工具，也可以向其他客户端提供提交任务、查看进度和取回结果的操作。两个方向分别授权。

## 一次请求经过哪些地方

1. **应用**决定界面、业务账号、工具、流程和交付结果。作者通过[清单](/zh/reference/manifest)声明权限和运行方式，可以保留已有项目，从自己的仓库发布。
2. **App Shell 和 SDK** 连接当前会话。App Shell 提供 Nimi Center，TypeScript SDK 负责传递请求和结果。Kit 提供可选的 React 界面组件，以及自带 Electron 主进程时需要的宿主工具。
3. **Runtime** 在主电脑上核对会话和权限。AI 请求可以交给准备好的本地模型、云端连接器，或兼容的 Ollama、ComfyUI 等外部执行器。Runtime 还负责运行伙伴、管理对话及提供应用私有存储。
4. **Cognition** 随 Runtime 在同一进程内运行，按伙伴分别保存长期记忆和有类型约束的 Agent 来源材料。应用通过 Runtime 使用已授权的记忆操作。
5. **Realm** 是外部私有服务，负责账号、社交关系、角色、世界、主电脑绑定和连接信令。应用通过 SDK 访问已授权的 Realm 数据。本地推理无需把提示词交给 Realm。

架构资料中的**大脑（Brain）**指 Runtime 中负责决策的 LocalAgent。**神经（Nerves）**指公共客户端与经过验证的连接。**可替换义体（Replaceable Cyberware）**描述应用可以承担的角色，例如呈现伙伴形象、执行电脑任务。改选接收应用会影响今后的任务，已交接的任务仍交给当时确认的接收者。

## 应用在哪里运行

[Nimi Home](/zh/desktop/) 提供管理界面。桌面端在主电脑运行，登录后的网页版可管理账号和支持的远程操作。开发者可以另外发布自己的 [Hosted Web 应用](/zh/ship/web-and-mobile)。

桌面应用可以选择 Nimi 提供的沙箱宿主（`managed-web`，支持 Windows x64 和 Apple Silicon Mac），也可以自带 Electron 宿主（`native`）。两者都使用本机受保护会话。已授权的网页端（`web`）和 Android 客户端（`mobile`）直连账号绑定的主电脑，不经过中继，也不用再运行一套 Runtime。[比较运行方式](/zh/start/)或[追踪一次连接](/zh/platform/protocol)。

如果应用涉及好友、角色或共同世界，请继续阅读 [Realm 与世界](/zh/platform/worlds-and-realm)。想了解背后的核心原则与长期愿景，可阅读 [Nimi 的哲学](/zh/philosophy) 与 [Nimi 的愿景](https://github.com/nimiplatform/nimi/blob/main/VISION.zh-CN.md)。

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/product-lifecycle.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/product-lifecycle.authority.yaml)
- [`.nimi/spec/cognition/memory.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/cognition/memory.authority.yaml)
- [`runtime/README.md`](https://github.com/nimiplatform/nimi/blob/main/runtime/README.md)
- [`nimi-cognition/README.md`](https://github.com/nimiplatform/nimi/blob/main/nimi-cognition/README.md)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
