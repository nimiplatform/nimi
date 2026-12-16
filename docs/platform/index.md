<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","definition.nimi.platform.core-protocol.cognition-domain"],"sources":["runtime/README.md","nimi-cognition/README.md","packages/app-shell/README.md"]} -->

# How independent apps work together

Imagine a reader that sends a passage to a pronunciation tool. The reader knows which passage you selected. The tool knows how to turn it into an exercise. You choose whether the reader may call that operation. Neither app needs the other’s entire library.

Nimi is a user-controlled, cross-terminal AI foundation delivered today from your personal computer as an open-source, local-first personal AI system and open app ecosystem. Models, compute placement, persistent companions, and specialized software evolve independently. When designing an app, start by deciding what it needs to share.

## Choose the smallest connection that does the job

| What you want | What to use | What stays separate |
| --- | --- | --- |
| Use multimodal models the person already configured | Declare required capabilities in [an AI slot](/sdk/ai-config-surface) across [29 canonical capabilities](/reference/capabilities) (text, image upscale, OCR, video, speech, music, and realtime audio). | Your app keeps its settings. Runtime handles credentials and enforces allowed routes, including `local_only`. |
| Use external services or offer an operation | [Integrations](/runtime/integrations) bring peer app operations, external MCP tools, and messaging channels (WeChat, Feishu, Telegram, etc.) into one unified discovery and grant model. | Providers control their own business objects, enforce caller isolation via `consumerRef`, and must be online to handle calls. |
| Invite a familiar companion into a task | [Agent Work](/platform/agents) lets an app supply instructions, sources and tools to a selected LocalAgent. | The app owns the workflow. Work access alone never grants the chat transcript. |
| Return to an item in another app | Publish an [activity](/runtime/integrations) with an object reference. The source app confirms whether it can open the item. | A notification gives no access to the source app’s private storage. Opening the item does not restart a task. |

For a concrete example, [Harness](https://github.com/nimiplatform/nimi/tree/main/apps/harness) can look up permitted integrations while working on a project. It also offers operations for authorized clients to submit tasks, inspect progress and request results. Each direction has its own permissions.

## Follow a request

1. **The app** owns its interface, accounts, tools, workflow and results. Its [manifest](/reference/manifest) declares access and where it runs. The author can keep an existing project and release it from its own repository.
2. **App Shell and the SDK** connect the app to the current session. App Shell provides Nimi Center. The TypeScript SDK carries calls and results. Kit provides optional React UI and the Electron host tools required for a custom native host.
3. **Runtime** runs on the primary PC. It checks the session and permissions, then routes an AI request to a prepared local model, a cloud connector or a compatible external executor such as Ollama or ComfyUI. It also runs LocalAgents, manages conversations and provides app-private storage.
4. **Cognition** runs inside the Runtime process. It holds long-term memory separately for each LocalAgent and stores typed Agent Source material. Apps use Runtime for authorized memory operations.
5. **Realm** is the external, private service for identity, social relationships, characters, worlds, primary PC binding and connection signaling. Apps access permitted Realm data through the SDK. A local inference request does not require sending the prompt to Realm.

In architecture discussions, the **Brain** is the LocalAgent’s decision-making role in Runtime. **Nerves** are the public clients and verified connections. **Replaceable Cyberware** refers to a role an app can take, such as displaying a companion or executing a workspace task. Selecting a different receiver affects future tasks. Existing tasks keep the recipient the user confirmed.

## Where the app runs

[Nimi Home](/desktop/) is the management interface. Desktop Home runs on the PC. The signed-in web interface manages accounts and supported remote actions. Authors publish [Hosted Web apps](/ship/web-and-mobile) separately.

A `managed-web` desktop app uses Nimi’s sandboxed host on Windows x64 and Apple Silicon macOS. A `native` app supplies its own Electron host. Both use protected local sessions. Admitted `web` and Android `mobile` clients connect directly to the account’s primary PC. No relay or second Runtime is involved. [Compare deployment options](/start/) or [trace a connection](/platform/protocol).

For an app that needs people, characters or shared worlds, see [Realm and worlds](/platform/worlds-and-realm). For the principles and long-term direction behind this architecture, read [The Philosophy of Nimi](/philosophy) and [Nimi's Vision](https://github.com/nimiplatform/nimi/blob/main/VISION.md).

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/product-lifecycle.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/product-lifecycle.authority.yaml)
- [`.nimi/spec/cognition/memory.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/cognition/memory.authority.yaml)
- [`runtime/README.md`](https://github.com/nimiplatform/nimi/blob/main/runtime/README.md)
- [`nimi-cognition/README.md`](https://github.com/nimiplatform/nimi/blob/main/nimi-cognition/README.md)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
