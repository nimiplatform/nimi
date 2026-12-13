<p align="center">
  <img src="docs/assets/nimi-logo.svg" alt="" width="76" />
</p>

<h1 align="center">Nimi</h1>
<p align="center"><strong>Make AI truly yours.</strong></p>
<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

**Nimi is an open-source, local-first personal AI system for your computer and a toolchain for building and distributing apps that share it.** Users configure local models, local services (such as Ollama or ComfyUI), or cloud providers once in **Nimi Home** and reuse them across independent apps—while each app keeps its own interface, private storage, and permissions. With user permission, apps can also expose selected operations to other apps, and companions stay continuous across surfaces (for example, continuing a conversation from **Nimi Home** in **Zhiyu**, or sending an edited brief to a PC workspace app while keeping the original chat private).

[**Create an app**](https://docs.nimi.ai/start/create-an-app) · [**Connect an existing project**](https://docs.nimi.ai/build/#adopt) · [**Download Home Beta**](https://nimi.ai/download) · [Why we're building Nimi](VISION.md)

## Real apps built on Nimi

| What to look for | Where to look |
| --- | --- |
| **One app, two ways to use it.** Readest exposes its PC book library to its authorized web client through declared operations. | [Library provider](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts) · [Web client](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts) |
| **A tool other apps can call.** PDFMathTranslate exposes operations to upload a document, translate it, and retrieve a bilingual PDF with per-caller isolation. | [Document operations](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts) |
| **Both sides of an integration.** Harness discovers permitted tools and offers its own workspace sessions, progress, and results to authorized clients. | [Discover tools](apps/harness/src-electron/integration-tools.ts) · [Offer session operations](apps/harness/src-electron/session-provider.ts) |
| **Independent multi-track releases.** LangCore Live2D Studio ships desktop, web, and storefront releases from its own repository. | [App manifest](https://github.com/nimiplatform/langcore-live2d-studio/blob/nimi/nimi.app.yaml) · [GitHub Releases](https://github.com/nimiplatform/langcore-live2d-studio/releases) |

These repositories are engineering examples. Check [the app directory](https://nimi.ai/apps) for published apps and supported platforms.

## Build in your own repository

Keep your UI, accounts, and business logic. Declare the AI slots and access your app needs in `nimi.app.yaml`. [App Shell](packages/app-shell/README.md) supplies Nimi Center (sign-in, connection status, and model selection), and the [TypeScript SDK](sdks/typescript/README.md) provides the session client.

In a connected app with a `<nimi-shell>` element and a `text.generate` slot named `main`, summarize text using whichever model the user selected:

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import { textPart } from '@nimiplatform/sdk/contracts';

export async function summarize(note: string) {
  const shell = await waitForNimiShell();
  const scope = shell.scope;
  if (!scope) throw new Error('Sign in and connect to Nimi first.');

  const model = createNimiLocalAppTextModel(scope.client.ai, { slotId: 'main' });
  const { text } = await model.generateText({
    messages: [{ role: 'user', content: [textPart(`Summarize this note:\n${note}`)] }],
    signal: scope.signal,
  });
  return text;
}
```

- **Start small.** [Check your environment](https://docs.nimi.ai/start/install) and [get a first reply](https://docs.nimi.ai/start/create-an-app). [Hello Nimi Notes](examples/apps/hello-nimi-app/) adds streaming, cancellation, and private storage.
- **Connect an existing project.** [Adopt your repository](https://docs.nimi.ai/build/#adopt), [use the Vercel AI SDK](examples/sdk/04-vercel-ai-sdk.ts), or [connect a self-hosted site with its own accounts](examples/remote-runtime-web/).
- **Work with other apps.** [Integrations](https://docs.nimi.ai/runtime/integrations) let an app discover operations, request work, and check results. Providers handle their own data and must be running when called.
- **Ship from your own repository.** [App Tools](app-tools/README.md) packages desktop `.nimiapp` bundles, Hosted Web bundles, and Storefront v2 assets via **GitHub Releases**. Submit a release to the [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry) for review; approved static web releases run on **Hosted Web** at `https://<slug>.nimi.xyz`. ([Publishing guide](https://docs.nimi.ai/ship/))

## Current availability

The current public Beta installer ([`0.2.5-rc.16`](https://nimi.ai/download)) bundles **Nimi Home**, the **Runtime**, **Zhiyu** (companion chat), and **Avatar** (floating desktop character) for Apple Silicon Macs (macOS 26+) and Windows x64 (build 10.0.19041+); local development of v2 desktop apps requires **Home `0.3.0-rc.1` or later**, currently available from source via `pnpm dev:desktop` until the next installer ships.

Sign in to a Nimi account in your browser, then open **AI Capabilities** in Home to [prepare a local model or connect a cloud service](https://docs.nimi.ai/desktop/local-ai).

- **Shared models, isolated apps.** Reuse compatible local models, cloud providers, or local services such as Ollama and ComfyUI across apps while keeping each app's settings and storage separate. Cloud requests send only the context needed for that call to the selected provider and may incur charges; provider credentials stay out of app code.
- **Direct PC execution.** Authorized web and Android clients connect directly to your primary PC when it is online and the network permits direct connections, with no cloud relay. Manage your account and supported PC connections at [Nimi Home on the web](https://nimi.ai/account).

## Repository layout

| Path | Role |
| --- | --- |
| [`runtime/`](runtime/) | Local-first Go daemon, gRPC services, model execution, and integrations |
| [`nimi-cognition/`](nimi-cognition/) | In-process companion memory and cognition engine |
| [`sdks/`](sdks/) | Maintained [TypeScript SDK](sdks/typescript/README.md) (`@nimiplatform/sdk`), Vercel AI SDK adapter, and generators |
| [`packages/`](packages/) | [`@nimiplatform/app-shell`](packages/app-shell/README.md) (Nimi Center and model pills) and shared UI packages |
| [`kit/`](kit/) | Shared React 19 UI primitives, feature modules, and Electron native bridge (`@nimiplatform/kit`) |
| [`app-tools/`](app-tools/) | CLI, Vite plugin, packaging, and GitHub release workflows (`@nimiplatform/app-tools`) |
| [`apps/`](apps/) | First-party apps (Home `desktop`, `zhiyu`, `avatar`, `harness`, `utopia`, `lab`, `web`, and edge services) |
| [`examples/`](examples/) | Runnable v2 app templates, SDK recipes, and self-hosted web/mobile references |
| [`proto/`](proto/) · [`docs/`](docs/) | Wire contracts (`proto/runtime/v1`) and documentation source for [docs.nimi.ai](https://docs.nimi.ai) |

## Explore and contribute

[Architecture](https://docs.nimi.ai/platform/) · [Examples](examples/) · [Run from source](LOCAL_DEVELOPMENT.md) · [Contributing](CONTRIBUTING.md) · [Testing](TESTING.md) · [Discord](https://discord.gg/BQwHJvPn)

Realm, the external service for accounts, shared resources, and connection coordination, is private and lives outside this repository. See [LICENSE](LICENSE) for Apache-2.0, MIT, and CC-BY-4.0 component defaults and third-party exceptions. Models and third-party assets carry their own terms.

[Releases and checksums](https://github.com/nimiplatform/nimi/releases) · [Security reports and verification](SECURITY.md) · [Changelog](CHANGELOG.md) · [Governance](GOVERNANCE.md) · [Release process](RELEASE.md)

Maintained by **Nimi Network Limited** · [nimi.ai](https://nimi.ai)
