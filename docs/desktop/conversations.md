<!-- nimi-docs: {"authority":["definition.nimi.platform.product-lifecycle.home-surface","rule.nimi.platform.core-protocol.p-arch-001a"],"sources":["apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx","sdks/typescript/core/app/local-app-runtime-platform-conversation.ts","apps/zhiyu/src/shell/app/App.tsx"]} -->

# Continue a conversation or hand off a task

Use **Home** for a quick question. Open a **companion** in Home or **Zhiyu** to return to the same conversation later. To send a message to a friend, choose their direct chat.

## Continue with the same companion

1. Open a conversation with a companion in Home. Send a message and wait for the reply to finish.
2. Open the same companion in Zhiyu to pick up the conversation. You can also open [Avatar](/avatar/) for a floating desktop character. Each app uses its own access to the same conversation on your PC.
3. To discuss a document in the built-in companion chat composer (Home or Zhiyu), paste the relevant text. If the model supports images, you can attach one image per turn; this chat composer does not accept PDF, Markdown or source files as attachments (dedicated document or workspace Apps handle file uploads through their own UI).

**If you use a cloud model**, the provider receives the context needed for that request. This can include relevant memory excerpts. Each companion’s long-term memory stays in its own store on your PC. [Review the model settings](/desktop/local-ai).

## Send a task to a workspace app

In Desktop Home, select an installed PC workspace app that accepts handoffs, such as **Harness**, which is distributed separately. In Home you can turn a quick question into a workspace task. In Zhiyu, when handoff is available, choose the points to share, edit the brief and check the destination before confirming.

The receiving app gets the confirmed brief. Private chat history stays in the conversation. Review proposed file changes in the receiving app. Choosing a different receiver later affects new tasks only.

## Stop a reply or recover after a disconnect

- **AI replies** — Select **Stop** to interrupt the current reply. Prior completed turns remain. Stopping cannot undo an external action that has already run.
- **Reopening the conversation** — After a refresh or reconnect, the app reads completed turns from Runtime. Unsent drafts and interrupted fragments are local to that view. Send a follow-up to correct a detail.
- **Direct messages to people** — Realm handles membership, delivery and read receipts. **Stop retrying** ends retries of a failed send. It cannot recall a delivered message.

## Dictate a message or play a reply

Select the microphone, grant permission if prompted and speak. Select it again to stop. Pausing does not send a message. Transcription finishes after recording stops and appends to your draft if it hasn’t changed. Check the text before selecting **Send**.

Use **Play** on a supported reply to hear that message. Avatar uses the final audio and its timing for lip sync. A playback failure leaves the text intact. Continuous two-way voice is a separate feature in apps that support realtime sessions.

Building a chat app? See [conversation handles and permissions](/platform/agents) and [Runtime streaming](/runtime/streaming).

## Source Basis

- [`.nimi/spec/desktop/product-surfaces.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/product-surfaces.authority.yaml)
- [`.nimi/spec/desktop/agent-projection.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/agent-projection.authority.yaml)
- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`.nimi/spec/zhiyu/local-partner-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/zhiyu/local-partner-surface.authority.yaml)
- [`sdks/typescript/core/app/local-app-runtime-platform-conversation.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-conversation.ts)
- [`kit/features/chat/src/components/canonical-message-actions.tsx`](https://github.com/nimiplatform/nimi/blob/main/kit/features/chat/src/components/canonical-message-actions.tsx)
- [`apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx)
- [`apps/zhiyu/src/shell/app/App.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/shell/app/App.tsx)
