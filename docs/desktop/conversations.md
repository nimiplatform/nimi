<!-- nimi-docs: {"authority":["definition.nimi.platform.product-lifecycle.home-surface","rule.nimi.platform.core-protocol.p-arch-001a"],"sources":["apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx","sdks/typescript/core/app/local-app-runtime-platform-conversation.ts"]} -->

# Continue a conversation or hand off a task

Use **Home** for a quick question. Open a **companion** in Home to return to the same conversation later. To send a message to a friend, choose their direct chat.

## Continue with the same companion

1. Open a conversation with a companion in Home. Send a message and wait for the reply to finish.
2. Reopen the same companion to continue. If your version of Home lets you select a default chat app, you can also choose an installed, authorized app. A draft you bring along stays editable until you send it. On a compatible Home, choose an optional [desktop display app](/avatar/).
3. To discuss a document in Home, paste the relevant text. If the model supports images, you can attach one image per turn. For PDF, Markdown or source files, use a document or workspace app that supports file uploads.

**If you use a cloud model**, the provider receives the context needed for that request. This can include relevant memory excerpts. Each companion’s long-term memory stays in its own store on your PC. [Review the model settings](/desktop/local-ai).

## Send a task to a workspace app

In Desktop Home, select an installed PC workspace app that accepts handoffs, such as **Harness**, which is distributed separately. In Home you can turn a quick question into a workspace task. In a chat app that supports handoff, choose the points to share, edit the brief and check the destination before confirming.

The receiving app gets the confirmed brief. Private chat history stays in the conversation. Review proposed file changes in the receiving app. Choosing a different receiver later affects new tasks only.

## Stop a reply or recover after a disconnect

- **AI replies** — Select **Stop** to interrupt the current reply. Prior completed turns remain. Stopping cannot undo an external action that has already run.
- **Reopening the conversation** — After a refresh or reconnect, the app reads completed turns from Runtime. Drafts stay in that view unless you choose to share one with a chat app. Interrupted fragments stay local. Send a follow-up to correct a detail.
- **Direct messages to people** — Realm handles membership, delivery and read receipts. **Stop retrying** ends retries of a failed send. It cannot recall a delivered message.

## Dictate a message or play a reply

Select the microphone, grant permission if prompted and speak. Select it again to stop. Pausing does not send a message. Transcription finishes after recording stops and appends to your draft if it hasn’t changed. Check the text before selecting **Send**.

Use **Play** on a supported reply to hear that message. Manual playback stays in the app where you pressed Play. A playback failure leaves the text intact. Continuous two-way voice is a separate feature in apps that support realtime sessions.

Building a chat app? See [conversation handles and permissions](/platform/agents) and [Runtime streaming](/runtime/streaming).

## Source Basis

- [`.nimi/spec/desktop/product-surfaces.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/product-surfaces.authority.yaml)
- [`.nimi/spec/desktop/agent-projection.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/agent-projection.authority.yaml)
- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`sdks/typescript/core/app/local-app-runtime-platform-conversation.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-conversation.ts)
- [`kit/features/chat/src/components/canonical-message-actions.tsx`](https://github.com/nimiplatform/nimi/blob/main/kit/features/chat/src/components/canonical-message-actions.tsx)
- [`apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx)
