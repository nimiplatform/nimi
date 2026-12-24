<p align="center">
  <img src="assets/readme/nimi-logo.svg" alt="Nimi" width="76" />
</p>

<h1 align="center">Nimi</h1>
<p align="center"><strong>Make AI truly yours.</strong></p>
<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <a href="https://nimi.ai/en/download/"><strong>Download Nimi</strong></a> ·
  <a href="https://nimi.ai/en/apps/">App directory</a> ·
  <a href="https://docs.nimi.ai/start/develop-with-ai">Build with AI</a> ·
  <a href="https://docs.nimi.ai/">Docs</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

**Nimi is a user-controlled AI foundation for multiple devices.** Today it ships as an open-source, local-first personal AI system for your computer and an ecosystem of independent apps.

You can change the model that summarizes your notes without switching editors. You can also switch editors and keep using a model you already set up. The same separation lets you choose where computation runs, which companion you work with and which operations one app can request from another.

For software authors, the user's PC provides a shared execution environment. You keep your repository, interface, accounts and business data. Nimi handles model setup, routing, credential storage and access checks. Your app decides what to do with the result.

[Philosophy](PHILOSOPHY.md) explains the principles. [Vision](VISION.md) describes longer-term goals, including wider device support and collaboration across apps that have never been adapted to each other.

## Install the public Beta

[**Nimi 0.4.0 Beta**](https://github.com/nimiplatform/nimi/releases/tag/nimi%2Fv0.4.0) includes Desktop Home, Runtime and system helpers. Home supports quick chats and lets you choose a compatible chat app. Install independent apps separately.

| [Download](https://nimi.ai/en/download/) | Supported systems | Before installing |
| --- | --- | --- |
| macOS `.pkg` | Apple silicon, macOS 26 or 27 (minimum `26.0`) | Signed and notarized |
| Windows `.exe` | x64, build `10.0.19041` or later | **Unsigned Beta.** Check the file's SHA-256 against the release. Stop if it differs. |

On first launch, sign in online through your browser and choose a local data folder. Prepare a model in **AI capabilities** or connect an external executor or cloud provider. Try a short question in Home. With a valid local sign-in and permissions, prepared local models and some local data remain usable offline. Account services, new directory installs and updates require connectivity. [Installation guide](https://docs.nimi.ai/guide/install) · [Verify downloads](SECURITY.md#signed-artifact-verification)

## How Nimi works

<p align="center">
  <img src="assets/readme/readme-architecture-en.svg" alt="Desktop sessions and approved remote clients reach the PC Runtime. Cognition owns memory. Realm handles identity and binding separately from AI execution." width="100%" />
</p>

| Component | Responsibility |
| --- | --- |
| [Desktop Home](apps/desktop/) | Installed entry point for models, apps, permissions, companions and confirmation of new or changed remote sources. |
| [Home Web](https://nimi.ai/account) | Signed-in browser entry for account tasks, published Web apps and supported remote management of the bound PC. |
| [Runtime](runtime/) | Go service on the PC. Validates sessions, holds credentials, executes requests and commits companion conversations and activity. |
| [Cognition](nimi-cognition/) | In-process engine that manages long-term memory and knowledge separately for each companion. |
| Realm | Private service outside this repository for accounts, social relationships, shared world and character definitions, primary PC binding and connection signaling. Local inference runs on the PC. |

Desktop apps use verified local sessions. A `managed-web` app runs in a desktop sandbox. A `native` app supplies its own host. Hosted Web apps at `<slug>.nimi.xyz` have separate origins and sessions. Some offer guest previews. Guest access grants no rights to a personal Runtime.

[Approved Web and Android clients](https://docs.nimi.ai/ship/web-and-mobile) need authentication, authorization and a direct connection to the account's online primary PC. If that connection fails, there is no relay. Clients share access to one Runtime. Separate Runtimes do not synchronize automatically. Android support depends on the individual app.

### Models and compute

The [capability catalog](config/platform-canonical-capability-catalog.yaml) defines **29 AI capabilities** across text, documents, vision, image, video, speech, music, realtime interaction and worlds. A contract identifies the operation. Available models, hardware and supported routes determine whether it can run.

- **Local** runs on your computer with managed engines and verified model files. A failed local request never silently switches to the cloud. A slot can require `local_only`.
- **External** sends requests to a registered executor such as Ollama or ComfyUI. Check whether that host is on your PC, your network or elsewhere.
- **Cloud** sends the required context to the selected provider and may incur charges. The [provider configuration](config/runtime-provider-capabilities.yaml) includes **49 managed cloud configurations**. Runtime keeps connector credentials out of app code.

<details>
<summary>Explore capability IDs, execution routes and integrations</summary>

<img src="assets/readme/readme-capabilities-en.svg" alt="Capability IDs grouped by task, plus execution routes, messaging channels and MCP tools" width="100%" />

[Capability reference](https://docs.nimi.ai/reference/capabilities) · [Model setup](https://docs.nimi.ai/desktop/local-ai)

</details>

### Companions and cross-app work

A companion (`LocalAgent`) can continue a conversation in Home or an authorized chat app. If you enable autonomous life, Runtime advances simulated routines within configured limits and budgets. This works without Utopia. Sending work to a PC app requires a confirmed recipient. Changing the selection affects future tasks.

Apps can also call each other without a language model. A provider (`integration.provide`) runs in a protected desktop session and isolates data by the trusted `consumerRef`. A consumer (`integration.consume`) can invoke only authorized operations. Runtime also connects [MCP tools and messaging channels](https://docs.nimi.ai/runtime/integrations).

<img src="assets/readme/readme-workflow-en.svg" alt="Examples of direct integrations and how a confirmed task reaches a PC work app" width="100%" />

Explore the source for the [Readest library provider](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts), its [Web client](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts) and the [PDFMathTranslate provider](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts).

### Projects and availability

On 23 December 2026 the [public directory](https://nimi.ai/en/apps/) listed **51 apps** (42 open-source adaptations and 9 Nimi originals). Of those, 49 had desktop builds and 47 had Web entries, with overlap. Check each listing for current systems, versions and permissions. A mobile declaration alone does not establish an Android release.

**Open source adaptations.** While Nimi is new, we do the initial integration work so upstream teams can evaluate it without committing their own time first. Our independent forks are unofficial and imply no upstream endorsement. We support upstream maintainers who want to take over or publish their own version, and honor removal requests even where the license permits continued use. [Our approach](OPEN_SOURCE_ADAPTATIONS.md) · [Contact us](mailto:ecosystem@nimi.ai)

- **Source examples** include [Home](apps/desktop/), [Harness tool discovery](apps/harness/src-electron/integration-tools.ts) and its [session provider](apps/harness/src-electron/session-provider.ts), alongside [Lab](apps/lab/) for local development.
- **Directory examples** include [NoteGen](https://github.com/nimiplatform/note-gen) for both integration roles and [Overtone](https://github.com/nimiplatform/nimiapp-overtone) for music workflows.
- **Separate releases** exist for [Harness](https://github.com/nimiplatform/nimiapp-harness/releases) (PC work) and [Nimi 2D Studio](https://github.com/nimiplatform/nimi2d/releases) (character authoring). Neither appeared in that directory snapshot. Check compatibility before using a release with a newer Home.
- **Independent development** continues on [Zhiyu](https://github.com/nimiplatform/nimiapp-zhiyu) (chat), [Nimi Avatar](https://github.com/nimiplatform/nimiapp-avatar) (desktop display) and [Utopia](https://github.com/nimiplatform/nimiapp-utopia) (life spaces).

## Build an app

Give your coding agent the [official bootstrap](https://docs.nimi.ai/agent) and say whether you want an assessment, a new app or changes to an existing project. The [nimi-app-lifecycle Skill](app-tools/skills/nimi-app-lifecycle/SKILL.md) routes each task. In an initialized app, start with its own instructions, local Skill and installed versions.

**New project.** Use Node.js `>=24.24.0 <25.0.0` and pnpm `10.34.9`. In a working directory outside this monorepo, review the proposed files and confirm creation.

```sh
pnpm dlx --package=@nimiplatform/app-tools@latest nimi-app create \
  --dir my-editor-app --carrier managed-web --app-id com.example.editor \
  --version 0.1.0 --title "Example Editor" \
  --package-name example-editor --author "Your Team"
cd my-editor-app
pnpm install
pnpm run init
pnpm run sync
pnpm run check
```

Sign in to Desktop Home, enable Developer Mode and run `pnpm dev` in the app directory. [Create an app](https://docs.nimi.ai/start/create-an-app) · [Hello Nimi Notes](examples/apps/hello-nimi-app/)

**Existing project.** Start with a [read-only assessment](app-tools/skills/nimi-app-lifecycle/references/audit.md). For [adoption](https://docs.nimi.ai/build/), choose carriers and declare permissions and capability slots in `nimi.app.yaml` v2. Prepare `NIMI_APP.md` and the development and build scripts. With App Tools installed, preview changes with `pnpm exec nimi-app init --adopt --dry-run`. Add `--json` for automation. Review the changes and install the matching project-local `@nimiplatform/nimi-coding` before [applying them](app-tools/skills/nimi-app-lifecycle/references/adapt.md).

In [Hello Nimi Notes](examples/apps/hello-nimi-app/nimi.app.yaml), the `main` slot requests `text.generate`. The [streaming implementation](examples/apps/hello-nimi-app/src/notes-store.ts) passes the connected App Shell client (`scope.client`) to the SDK and waits for a confirmed result. The model helper comes from `@nimiplatform/sdk/ai`.

```ts
const model = createNimiLocalAppTextModel(client.ai, { slotId: 'main' });
```

| Task | Start here |
| --- | --- |
| Connect an app and select models | [App Shell](packages/app-shell/README.md) · [Kit UI and Electron bridges](kit/README.md) · [Self-hosted Web example](examples/remote-runtime-web/) |
| Call AI or work with companions | [TypeScript SDK](sdks/typescript/README.md) · [SDK examples](examples/sdk/) · [Vercel AI SDK adapter](examples/sdk/04-vercel-ai-sdk.ts) · [Agents and memory](https://docs.nimi.ai/runtime/agents-and-memory) |
| Test, package and publish | [App Tools](app-tools/README.md) · [Publishing guide](https://docs.nimi.ai/ship/) · [App Registry](https://github.com/nimiplatform/nimi-app-registry) |

Desktop `.nimiapp` packages, Hosted Web bundles and storefront assets have independent release tracks. For public distribution, submit a public GitHub repository, a matching open-source license and immutable GitHub Releases for Registry review. Admission and successful installation are separate checks.

## Contribute to Nimi

Start with [local development](LOCAL_DEVELOPMENT.md), [contributing](CONTRIBUTING.md) and [testing](TESTING.md). [Nimi Coding](https://docs.nimi.ai/nimicoding/) helps contributors query [canonical product rules](.nimi/spec/). See [protocols](proto/) for wire contracts and [architecture](https://docs.nimi.ai/platform/) for an overview.

This repository maintains the [account and portal integration](apps/web/), [install gateway](apps/install-gateway/) and [Hosted Web delivery](apps/hosted-web/). Public site and Docs authoring live in `nimi-creative`. See the [engineering handoff](scripts/release/handoff/REFRESH.md) and [release process](RELEASE.md).

Maintained by **Nimi Network Limited** · [License by component](LICENSE) · [Governance](GOVERNANCE.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [nimi.ai](https://nimi.ai/)
