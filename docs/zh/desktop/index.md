<!-- nimi-docs: {"authority":["definition.nimi.platform.product-lifecycle.home-surface","rule.nimi.platform.product-lifecycle.p-web-005a","rule.nimi.platform.product-lifecycle.remote-runtime-management"],"sources":["apps/web/src/auth/account-center-model.ts","apps/web/README.md","apps/desktop/README.md"]} -->

# 首次使用 Nimi Home

在 Home 里，你可以准备模型、打开应用，也能决定哪些设备和应用可以连接自己的电脑。先从运行 AI 的那台电脑开始。

## 收到第一条回复

1. [下载桌面 Beta](https://nimi.ai/download)。支持 Apple Silicon Mac（macOS 26 及以上）与 Windows x64（10.0.19041 起）。
2. 打开 **Nimi Home**，选择**登录**。在系统浏览器里完成登录和必要的二次验证，随后回到 Home。密码只在浏览器中输入，本机 Runtime 使用系统受保护存储保管凭据。
3. 进入 **AI 能力**，[准备一个本地文本模型或连接云服务](/zh/desktop/local-ai)。使用云服务时，请求所需的上下文会发给服务商，可能产生费用。
4. 在 Home 首页试着问一个简短的问题。想和特定伙伴持续交流，可以打开[伙伴对话](/zh/desktop/conversations)。在 Home 里就能聊天，其他聊天应用和桌面形象应用均可按需选择。

## 在电脑上可以做什么？

| 位置 | 可以做的事 |
| --- | --- |
| **首页与动态** | 在**首页**继续任务、查看服务与硬件状态，从**动态**通知回到来源应用。 |
| **聊天与联系人** | 与已连接的个人 AI 伙伴持续交流，或与 Realm 好友私聊（两者彻底隔离）。 |
| **应用** | 从目录安装审核通过的版本，或导入本地 `.nimiapp`。安装前先看应用请求的权限与能力。 |
| **AI 能力** | 管理本地模型、推理引擎与外部执行器（Ollama、ComfyUI）；在应用内打开 Nimi Center 即可单独切换该应用的模型。 |
| **云服务** | 独立顶栏入口，统一添加并测试云端服务商连接器与凭据（密钥由系统受保护存储保管）。 |
| **连接与接入** | 查看其他设备的接入请求，暂停或撤销访问，或允许某款已安装的隧道应用被远程唤醒。 |
| **集成** | 决定外部服务或应用提供方的哪些操作可以由哪些应用调用；收回一款应用的权限不影响其他应用。 |
| **设置** | 管理账号偏好、在 **设置 → 开发者模式** 开启本地项目调试，以及查看排障诊断信息。 |

## 在浏览器里可以做什么？

登录[网页版 Nimi Home](https://nimi.ai/account)，可以管理个人资料、好友、隐私、安全、会话和账号数据，也可以探索世界与角色，或[打开已发布的网页应用](https://nimi.ai/account/apps)。首次主电脑绑定需在桌面端 Nimi Home 发起，再前往 [Runtime 页面](https://nimi.ai/account/runtime) 完成确认与管理。

如果已配置远程管理，并在桌面端 Home 确认过接入，可以在 [Runtime 页面](https://nimi.ai/account/runtime)查看服务状态、暂停或恢复已批准的来源、修改已有应用的模型设置，或停止 Runtime。关闭网页只会断开本次连接。**如果你选择停止 Runtime，需要回到电脑上重新启动。**

独立网页应用有自己的网址。要使用电脑上的 AI，需要主电脑在线且网络支持[直连](/zh/platform/protocol)。允许网页应用接入，并不会把 Home 的管理权限交给它。

> 正在为 Nimi Home 开发或适配应用？请前往[准备开发环境](/zh/start/install)或[接入已有项目](/zh/build/#adopt)。

## Source Basis

- [`.nimi/spec/platform/product-lifecycle.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/product-lifecycle.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/desktop/shell-ui.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/shell-ui.authority.yaml)
- [`apps/web/src/auth/account-center-model.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/web/src/auth/account-center-model.ts)
- [`apps/web/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/web/README.md)
- [`apps/desktop/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/README.md)
