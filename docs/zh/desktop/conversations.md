<!-- nimi-docs: {"authority":["definition.nimi.platform.product-lifecycle.home-surface","rule.nimi.platform.core-protocol.p-arch-001a"],"sources":["apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx","sdks/typescript/core/app/local-app-runtime-platform-conversation.ts","apps/zhiyu/src/shell/app/App.tsx"]} -->

# 继续聊天，或把想法交给工作区应用

临时想问个问题，可以在 **Home** 首页直接提问。想以后接着聊，在 Home 或**织羽**里打开伙伴对话。要发消息给好友，选择与对方的直聊。

## 和同一位伙伴接着聊

1. 在 Home 里打开伙伴对话，发一条消息，等回复完成。
2. 在织羽中打开同一位伙伴，就能回到这段对话。也可以打开 [Avatar](/zh/avatar/)，让伙伴出现在桌面上。各应用分别通过自己的权限访问电脑上的同一段对话。
3. 在 Home 或织羽内置的伙伴聊天输入框里讨论文档时，请直接粘贴相关段落；如果模型支持视觉，每轮最多附一张图片。该聊天输入框不接受 PDF、Markdown 或源码文件附件（文档或工作区类专用应用可通过各自的界面处理文件上传）。

**选择云端模型时**，服务商会收到本次请求需要的上下文，其中可能包括相关的记忆片段。每位伙伴的长期记忆分别保存在自己的电脑上。[查看模型设置](/zh/desktop/local-ai)。

## 把想法交给工作区应用

先在桌面端 Home 选择一款已安装、能接收任务的电脑工作区应用，例如单独发行的 **Harness**。在 Home 里，可以把一次简短问答转成工作区任务。在织羽里，看到交接入口后，可以勾选要点、编辑任务简报，核对接收应用再确认。

接收方只拿到你确认的简报，私人聊天记录留在对话里。需要修改文件时，到接收应用中审阅操作。之后改选其他接收应用，只会影响新提交的任务。

## 停止回复或断线重连

- **AI 正在回复**　选择**停止**可以中断当前回复。之前完成的对话仍然保留。已经执行的外部操作无法通过停止回复来撤销。
- **重新打开窗口**　刷新或重连后，应用从 Runtime 读取已完成的对话。未发送的草稿和中断的片段只留在当前界面。想纠正一处细节，可以再发一条消息。
- **和好友直聊**　Realm 负责成员关系、送达和已读状态。发送失败时，**停止重试**只会结束后续尝试，无法撤回已送达的消息。

## 口述消息和朗读回复

点击麦克风，按提示授权后开始口述。再次点击停止录音，停顿不会自动发送。录音结束后才会转写。如果你没有改动草稿，文字会自动追加到输入框。检查后再点**发送**。

在支持朗读的回复上点播放，就能听到这一条消息。Avatar 会根据最终音频及其时间信息同步口型。播放失败不影响文字记录。需要连续的双向语音时，请在支持实时会话的应用里使用对应入口。

正在开发对话应用？参阅[对话与权限](/zh/platform/agents)及 [Runtime 流式输出](/zh/runtime/streaming)。

## Source Basis

- [`.nimi/spec/desktop/product-surfaces.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/product-surfaces.authority.yaml)
- [`.nimi/spec/desktop/agent-projection.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/agent-projection.authority.yaml)
- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`.nimi/spec/zhiyu/local-partner-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/zhiyu/local-partner-surface.authority.yaml)
- [`sdks/typescript/core/app/local-app-runtime-platform-conversation.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-conversation.ts)
- [`kit/features/chat/src/components/canonical-message-actions.tsx`](https://github.com/nimiplatform/nimi/blob/main/kit/features/chat/src/components/canonical-message-actions.tsx)
- [`apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx)
- [`apps/zhiyu/src/shell/app/App.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/shell/app/App.tsx)
