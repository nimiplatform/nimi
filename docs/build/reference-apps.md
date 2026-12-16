<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.p-napp-035a"],"sources":["examples/apps/hello-nimi-app/nimi.app.yaml","examples/apps/pc-app-tunnel/nimi.app.yaml","apps/zhiyu/README.md","apps/harness/README.md","apps/utopia/README.md","apps/avatar/README.md","apps/hosted-web/README.md","examples/remote-runtime-web/README.md","apps/harness/src-electron/integration-tools.ts","apps/harness/src-electron/session-provider.ts"]} -->

# Find an example by task

Pick the smallest example that exercises the behavior you need. Most apps can start with the first two rows. Run examples with your own [development environment](/start/install).

| I want to… | Open | What to examine |
| --- | --- | --- |
| Get a first reply | [Desktop starter](/start/create-an-app) | A plain TypeScript form, the `main` text slot and streaming output. |
| Keep a result | [Hello Nimi Notes](/start/hello-nimi-notes) · [Source](https://github.com/nimiplatform/nimi/tree/main/examples/apps/hello-nimi-app) | Cancel a summary, save an approved result to `notes/saved.json` and load it on reopen. |
| Call my PC backend from a browser | [Tunnel Notes](https://github.com/nimiplatform/nimi/tree/main/examples/apps/pc-app-tunnel) | Check the allowed HTTP methods, relative `fetch('/api/notes')` and `shell.tunnelStatus`. The Vite proxy tests the API locally. A live tunnel also needs a registered PC target and an authorized remote connection. |
| Add AI to a site with existing logins | [Self-hosted site](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web) | Associate an existing site account with Nimi. Try switching accounts and unlinking. |
| Use an SDK operation | [TypeScript examples](https://github.com/nimiplatform/nimi/tree/main/examples/sdk) | Pass the connected app client into a recipe. Start with [text and streaming](/sdk/first-ai-call). |

## Learn from larger projects

### Share a UI across devices

[Zhiyu](https://github.com/nimiplatform/nimi/tree/main/apps/zhiyu) uses one React UI with a desktop host, a web entry and an Android Capacitor session. Compare sign-in, connection recovery and opening an existing companion conversation. The desktop edition ships with Nimi. The other entries are development references.

### Make one app useful to another

[Harness](https://github.com/nimiplatform/nimi/tree/main/apps/harness) is a separate PC workspace app. Compare [how it discovers authorized tools](https://github.com/nimiplatform/nimi/tree/main/apps/harness/src-electron/integration-tools.ts) with [the session operations it offers](https://github.com/nimiplatform/nimi/tree/main/apps/harness/src-electron/session-provider.ts). Look at how it presents pending approvals, keeps pre-edit file snapshots and protects task results. [Learn how integrations work](/runtime/integrations).

### Learn from adapted open-source & ecosystem apps

Beyond the monorepo references, [`github.com/nimiplatform`](https://github.com/orgs/nimiplatform/repositories) hosts 49 public native and adapted open-source app repositories (full indexed catalog in the main [README](https://github.com/nimiplatform/nimi/blob/main/README.md); published directory at [nimi.ai/apps](https://nimi.ai/apps)):

- **[Readest](https://github.com/nimiplatform/readest)**: Ebook reader whose desktop host exposes your local library via [`library-provider.ts`](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts) for direct consumption by the [web client](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts).
- **[PDFMathTranslate](https://github.com/nimiplatform/PDFMathTranslate)**: Bilingual scientific PDF translation exposed to peer apps via [`document-provider.ts`](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts) with `consumerRef` caller isolation.
- **[LangCore Live2D Studio](https://github.com/nimiplatform/langcore-live2d-studio)**: Standalone [`schema_version: 2` manifest](https://github.com/nimiplatform/langcore-live2d-studio/blob/nimi/nimi.app.yaml) publishing desktop bundles, Hosted Web, and Storefront assets via [GitHub Releases](https://github.com/nimiplatform/langcore-live2d-studio/releases).
- **[Overtone](https://github.com/nimiplatform/nimiapp-overtone)**: Local-first multimodal music studio combining music generation, stem separation, audio-to-MIDI transcription, and voice conversion.

### Choose a specialized reference

- [Avatar](https://github.com/nimiplatform/nimi/tree/main/apps/avatar) renders the active companion in a floating Live2D or VRM window. It ships with Nimi. [Understand the rendering options](/avatar/).
- [NimiUtopia](https://github.com/nimiplatform/nimi/tree/main/apps/utopia) is a separate Chinese-language app for companion habitats. It uses a dedicated text slot to preview scenery changes.
- [Nimi Lab](/start/use-nimi-lab) is a monorepo-only workbench. Compare image, audio, video and multiple model slots against the same Runtime build.
- [Hosted Web](https://github.com/nimiplatform/nimi/tree/main/apps/hosted-web) serves approved releases, injects App Shell and isolates previews. For your own site, start with [Web deployment](/ship/web-and-mobile).

## Source Basis

- [`examples/apps/hello-nimi-app/nimi.app.yaml`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/nimi.app.yaml)
- [`examples/apps/pc-app-tunnel/nimi.app.yaml`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/pc-app-tunnel/nimi.app.yaml)
- [`apps/lab/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/README.md)
- [`apps/zhiyu/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md)
- [`apps/harness/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/README.md)
- [`apps/utopia/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/utopia/README.md)
- [`apps/avatar/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/README.md)
- [`apps/hosted-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/hosted-web/README.md)
- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`examples/remote-runtime-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/examples/remote-runtime-web/README.md)
- [`apps/harness/src-electron/integration-tools.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts)
- [`apps/harness/src-electron/session-provider.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/session-provider.ts)
