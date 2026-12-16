<p align="center">
  <img src="docs/assets/nimi-logo.svg" alt="Nimi" width="76" />
</p>

<h1 align="center">Nimi</h1>
<p align="center"><strong>Make AI truly yours.</strong></p>
<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <a href="https://nimi.ai/download"><strong>Download Beta (v0.3.0)</strong></a> ·
  <a href="https://docs.nimi.ai/start/create-an-app">Create an App</a> ·
  <a href="docs/build/index.md">Adopt an Existing Repo</a> ·
  <a href="https://docs.nimi.ai/">Docs</a> ·
  <a href="https://nimi.ai/apps">App Directory</a> ·
  <a href="docs/philosophy.md">Philosophy</a> ·
  <a href="VISION.md">Vision</a> ·
  <a href="https://discord.gg/BQwHJvPn">Discord</a>
</p>

---

**Nimi is a user-controlled, cross-terminal AI foundation—delivered today from your personal computer as an open-source, local-first personal AI system and open App ecosystem.**

In Nimi, **models, compute placement, persistent personal AI companions, and specialized software can each be chosen, configured, and evolved independently**.

Users reuse their configured AI capabilities across apps, collaborate continuously with the same companion backed by isolated long-term memory, and decide which apps may invoke each other's operations.

Developers keep their own repositories, UI stacks, and business data while gaining unified multimodal routing, credential custody, open integrations, and direct multi-device access—and can expose their own specialized operations to peer apps.

| Pillar | Current Engineering Scope |
| --- | --- |
| **Multimodal AI** | 29 canonical capabilities spanning text, image, document, vision, video, speech, music, and realtime audio |
| **Compute Routing** | Flexible Local managed engines, External executors, and 49 built-in Cloud service configurations |
| **Open Integrations** | External tools & messaging (e.g. MCP, WeChat, QQ Bot, Telegram, Feishu, OneBot) plus peer Nimi app-to-app calls |
| **Ecosystem Practice** | 55 core & open-source adapted apps (including 15 apps declaring bidirectional provide & consume integrations) |

> Looking for the core principles and long-term direction? Read [The Philosophy of Nimi](docs/philosophy.md) and [Nimi's Vision](VISION.md).

---

## What Adopting Nimi Means

Adopting Nimi lets you offload model setup, API key custody, multimodal execution, permissioned integrations, and desktop/web distribution to a shared foundation while keeping full ownership of your domain experience.

| Area | Boundary |
| --- | --- |
| **What Nimi handles for you** | 29 multimodal AI routes across Local/External/Cloud; model downloads, file-hash checks, managed inference engines, and hardware acceleration readiness checks; API key and external messaging/MCP credential custody with per-operation grants; per-companion long-term memory; desktop `.nimiapp`, Hosted Web, and direct P2P transport. |
| **What your app keeps** | Your own Git repository, existing UI framework and design, domain data model and private storage, and existing business account system (including self-hosted web apps). |
| **Boundaries you accept** | Users install and sign in to Nimi Home; the primary PC must be online for local execution or direct remote access; capability providers (`integration.provide`) run on a protected desktop host session and isolate caller business objects using Runtime's trusted `consumerRef`; native and third-party adapted apps distributed through the public directory must be open source. |

---

## 29 Canonical Multimodal AI Capabilities & Open Integration Gateway

Nimi Runtime is not a single-modality chat proxy—it is a **local-first multimodal execution foundation** built for personal computers and independent apps, paired with an open integration and messaging gateway:

<p align="center">
  <img src="docs/assets/readme-capabilities-en.svg" alt="Nimi 29 canonical multimodal AI capabilities, 3 compute routes, and open integration gateway" width="100%" />
</p>

- **29 typed capabilities, zero hardcoded models**: Covers multimodal generation with strict JSON and tool calling, 4x image & video upscaling, realtime face swap, local OCR & document layout, voice cloning, vocal/stem separation, singing conversion, music generation, audio-to-MIDI transcription, and duplex realtime voice ([full catalog](config/platform-canonical-capability-catalog.yaml)). Apps declare capability slots; users choose and switch models centrally in Home.
- **Flexible Local, External, and Cloud routing**:
  - **Local (managed on your PC)**: Runtime manages local inference engines, checks Metal / CUDA / Vulkan acceleration, and verifies weight hashes. **Local failures never silently fall back to cloud**, and slots can enforce strict on-device execution with `local_only`.
  - **External (user-registered executors)**: Register **Ollama**, **ComfyUI**, or other executors running locally, on your LAN, or remotely—data boundary follows your chosen host, with no hardcoded localhost ports in apps.
  - **Cloud (optional)**: **49 built-in cloud service configurations** (covering OpenAI, Anthropic, Gemini, DeepSeek, Kimi, GLM, DashScope, Volcengine, ElevenLabs, Fish Audio, Flux, Runway, Kling, Luma, OpenRouter, and more) plus custom OpenAI-compatible endpoints and OAuth connectors. Credentials stay in OS-protected storage and **never enter app code**.
- **Open app & service integrations**: Nimi brings specialized operations from independent apps, external **MCP tools & knowledge servers**, and messaging channels such as **WeChat, QQ Bot, Telegram, Feishu, and OneBot v11** into one unified discovery and authorization model. Apps can both consume authorized capabilities and expose their own; users grant access per operation, Runtime holds raw credentials, and any app can be revoked independently.

---

## Cross-App Integrations, Persistent Companions & Multi-App Workflows

Apps built on Nimi stay standalone products while collaborating directly or composing through companions:

<p align="center">
  <img src="docs/assets/readme-workflow-en.svg" alt="Nimi app-to-app deterministic integrations and multi-app collaboration workflow" width="100%" />
</p>

- **Deterministic app-to-app calls without an agent**: An app can both provide (`integration.provide`) and consume (`integration.consume`) operations directly without routing through an LLM—for example, [**Readest**](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts) exposes your desktop book library directly to its [authorized web client](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts), [**PDFMathTranslate**](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts) exposes bilingual scientific PDF translation to peer apps, and [**Nimi Harness**](apps/harness/src-electron/integration-tools.ts) both discovers authorized tools and [exposes protected task sessions and progress](apps/harness/src-electron/session-provider.ts).
- **Persistent companion & isolated long-term memory**: Runtime drives local companions while **Cognition** independently owns per-companion long-term memory. Identity and conversations carry across **Nimi Home**, **Zhiyu** (chat), and desktop **Avatar**; Zhiyu can hand off a user-confirmed brief to a workbench without exposing private chat history to ordinary business apps.
- **End-to-end multi-app workflow under integration**: Evolving a companion's live look across independent open-source apps—start a task in **Nimi Harness** → call **Persona Studio** to author character design and reference artwork → call **Live2D Studio** to rig a live model (with direct human fine-tuning inside the same live project) → surface the updated companion in desktop **Avatar**.

---

## System Architecture, Execution Paths & Data Boundaries

Nimi separates local execution, long-term memory, external executors, optional cloud services, and ecosystem identity—**users decide where every call runs, and local AI prompts are never sent to Realm**:

<p align="center">
  <img src="docs/assets/readme-architecture-en.svg" alt="Nimi system architecture showing PC Runtime, Cognition, execution paths (Local, External, Cloud), and the Realm boundary" width="100%" />
</p>

| Component | Responsibility |
| --- | --- |
| **Nimi Home** | User console and entry point: Desktop manages local models, engines, channel grants, and installed apps; Home Web ([nimi.ai/account](https://nimi.ai/account)) manages your account and supported PC connections. |
| **Runtime** ([`runtime/`](runtime/)) | Open-source Go daemon on your primary PC owning 29 AI routes, session checks, credential custody, integrations, conversation commits, and private app storage. |
| **Cognition** ([`nimi-cognition/`](nimi-cognition/)) | Independent in-process open-source memory engine isolating long-term memory and typed sources per companion without auto-uploading to cloud. |
| **Realm** (separate private service) | Owns account identity, primary-PC binding, direct P2P signaling, human social state (strictly split from local AI chats), and shared world/character metadata. Apps access approved operations through Runtime and never hold raw Realm tokens. |

Desktop supports both sandboxed hosted web apps (`managed-web`) and standalone native apps (`native`). While your primary PC is online and direct connectivity is available, authorized Hosted Web apps (`https://<slug>.nimi.xyz`), self-hosted websites, and Android clients connect **directly to your PC without cloud relay**.

---

## Developer Toolchain & Adoption Guides

- **[`@nimiplatform/app-tools`](app-tools/README.md)**: CLI, manifest checks, live desktop dev shell, and `.nimiapp` / Hosted Web / Storefront packaging.
- **[`@nimiplatform/app-shell`](packages/app-shell/README.md)**: Embedded Nimi Center for sign-in, host status, and per-slot model selection.
- **[`@nimiplatform/sdk`](sdks/typescript/README.md)**: Typed client for multimodal AI, integrations, agents/memory, Realm proxy, and the [Vercel AI SDK adapter](examples/sdk/04-vercel-ai-sdk.ts).
- **[`@nimiplatform/kit`](kit/README.md)**: Optional shared React 19 UI primitives and Electron bridges.

Apps declare typed capability slots in `nimi.app.yaml` (such as a text slot `main`) and receive `scope` from the connected App Shell—application code never hardcodes model endpoints or provider API keys:

```ts
// Call by capability slot; models, compute placement, and keys stay managed in Nimi Home
const model = createNimiLocalAppTextModel(scope.client.ai, { slotId: 'main' });
const { text } = await model.generateText({
  messages: [{ role: 'user', content: [textPart(`Summarize the following notes:\n${note}`)] }],
  signal: scope.signal,
});
```

Adopting a full repository involves manifest design, carrier selection, and permission setup—pick the guide matching your goal:

| Your Goal | Start Here |
| --- | --- |
| **Create, audit, or adapt with your AI coding agent** | [Develop a Nimi App with AI](https://docs.nimi.ai/start/develop-with-ai) · [AI Agent Bootstrap](https://docs.nimi.ai/agent) |
| **Create a new Nimi App from scratch** | [Check Dev Setup](https://docs.nimi.ai/start/install) → [Create an App](https://docs.nimi.ai/start/create-an-app) · [Hello Nimi Notes](examples/apps/hello-nimi-app/) |
| **Adopt an existing Web / Electron / OSS repo** | [Adopt an Existing Repo Guide](docs/build/index.md) · [Self-Hosted Web Reference](examples/remote-runtime-web/) |
| **Use multimodal AI or Vercel AI SDK** | [SDK Examples](examples/sdk/) · [Choose Local, External & Cloud AI](https://docs.nimi.ai/desktop/local-ai) |
| **Connect apps, MCP servers, or messaging** | [App Integrations, MCP & Channels](https://docs.nimi.ai/runtime/integrations) |
| **Build with persistent companions & memory** | [Companions Across Apps](docs/platform/agents.md) · [Agents & Memory API](docs/runtime/agents-and-memory.md) |
| **Package & publish to the App Directory** | [Packaging & Publishing Guide](docs/ship/index.md) · [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry) |

---

## Install & Requirements

- **Install Nimi Home**: Public Beta **[`v0.3.0`](https://github.com/nimiplatform/nimi/releases)** is available at [nimi.ai/download](https://nimi.ai/download), bundling **Nimi Home**, **Runtime**, **Zhiyu**, and **Avatar** for Apple Silicon Mac (macOS `26.0+`) and Windows x64 (`10.0.19041+`). It already satisfies local v2 desktop app development (`Home 0.3.0-rc.1+`) without compiling Desktop from source.
- **First-run prerequisites**: Sign in to your Nimi account in the browser, then prepare a local model, register an external executor, or add a cloud connector in Home → **AI Capabilities**. Cloud routes send only the context needed for that call and may incur provider charges.
- **Contribute to this monorepo**: Requires Node.js `>=24.24.0 <25.0.0` and pnpm `10.34.9`; see [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md).

---

## Repository Layout, Licensing & Governance

| Path | Responsibility |
| --- | --- |
| [`runtime/`](runtime/) | Local-first Go daemon, gRPC services, 29 AI routes, connectors, and open integration gateway |
| [`nimi-cognition/`](nimi-cognition/) | Independent in-process companion memory and cognition engine |
| [`sdks/`](sdks/) | Primary [TypeScript SDK](sdks/typescript/README.md) (`@nimiplatform/sdk`), Vercel AI SDK adapter, and generators |
| [`packages/`](packages/) | [`@nimiplatform/app-shell`](packages/app-shell/README.md) (Nimi Center & model controls) and shared packages |
| [`kit/`](kit/) | Shared React 19 UI primitives, feature modules, and Electron bridges (`@nimiplatform/kit`) |
| [`app-tools/`](app-tools/) | CLI, Vite plugin, packaging, and GitHub release toolchain (`@nimiplatform/app-tools`) |
| [`apps/`](apps/) | First-party apps (Home `desktop`, `zhiyu`, `avatar`, `harness`, `utopia`, `lab`, `web`, and edge services) |
| [`examples/`](examples/) | Runnable v2 app templates, SDK samples, and self-hosted web/mobile references |
| [`proto/`](proto/) · [`.nimi/spec/`](.nimi/spec/) | Wire protocol contracts (`proto/runtime/v1`) and canonical product authority root |
| [`docs/`](docs/) | Source for [docs.nimi.ai](https://docs.nimi.ai/), including [The Philosophy of Nimi](docs/philosophy.md) |

- **Open-source foundation & private service boundary**: The core foundation, SDK, Kit, App Tools, and first-party apps in this repository are open source under Apache-2.0, MIT, or CC-BY-4.0 (component map in [LICENSE](LICENSE)). Native and third-party adapted apps distributed through the public directory remain open source (see [The Philosophy of Nimi · Principle P4](docs/philosophy.md)); closed-source software and commercial services integrate through explicit executor and integration boundaries. The **Realm** service handling accounts, human social state, and shared world metadata is proprietary and hosted outside this repository.
- **Community & governance**: [Architecture](docs/platform/index.md) · [Build from Source](LOCAL_DEVELOPMENT.md) · [Contributing](CONTRIBUTING.md) · [Testing](TESTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [Governance](GOVERNANCE.md) · [Release Process](RELEASE.md) · [Discord](https://discord.gg/BQwHJvPn)

---

## Ecosystem App Catalog (55 Core & Open-Source Adapted Apps)

The Nimi ecosystem spans **6 core monorepo apps**, **9 Nimi native ecosystem apps**, and **40 adapted open-source third-party apps** (**55 apps total**) across media creation, companions, research, coding agents, design, and daily productivity—including **15 apps declaring bidirectional provide and consume integrations**. Browse and install apps at **[nimi.ai/apps](https://nimi.ai/apps)**, or inspect any repository below as an engineering reference:

| Domain | Count | Apps (links to public source repositories) |
| --- | ---: | --- |
| **Core Apps (Monorepo)** | 6 | [Nimi Home](apps/desktop/) · [Zhiyu](apps/zhiyu/) · [Avatar](apps/avatar/) · [Nimi Harness](apps/harness/) · [Utopia](apps/utopia/) · [Nimi Lab](apps/lab/) |
| **Nimi Native Ecosystem** | 9 | [Persona Studio](https://github.com/nimiplatform/nimiapp-realm-persona-studio) · [World Studio](https://github.com/nimiplatform/nimiapp-realm-world-studio) · [Overtone](https://github.com/nimiplatform/nimiapp-overtone) · [Storybook](https://github.com/nimiplatform/nimiapp-storybook) · [Odd Bureau](https://github.com/nimiplatform/nimiapp-odd-bureau) · [Inscape](https://github.com/nimiplatform/nimiapp-inscape) · [ParentOS](https://github.com/nimiplatform/nimiapp-parentos) · [PolyAgent](https://github.com/nimiplatform/nimiapp-polyagent) · [Shijing](https://github.com/nimiplatform/nimiapp-shijing) |
| **Video, Audio & Character Creation** | 8 | [OpenCut](https://github.com/nimiplatform/OpenCut) · [OpenMontage](https://github.com/nimiplatform/OpenMontage) · [MoneyPrinterTurbo](https://github.com/nimiplatform/MoneyPrinterTurbo) · [VideoLingo](https://github.com/nimiplatform/VideoLingo) · [Toonflow](https://github.com/nimiplatform/Toonflow-app) · [VoiceStudio](https://github.com/nimiplatform/VoiceStudio) · [LangCore Live2D Studio](https://github.com/nimiplatform/langcore-live2d-studio) · [Pose & Character Atlas](https://github.com/nimiplatform/ai-pose-gallery-zh) |
| **Companions & Chat Clients** | 5 | [airi](https://github.com/nimiplatform/airi) · [SillyTavern](https://github.com/nimiplatform/SillyTavern) · [Chatbox](https://github.com/nimiplatform/chatbox) · [NextChat](https://github.com/nimiplatform/NextChat) · [Prompt Optimizer](https://github.com/nimiplatform/prompt-optimizer) |
| **Knowledge, Research & Reading** | 10 | [Readest](https://github.com/nimiplatform/readest) · [PDFMathTranslate](https://github.com/nimiplatform/PDFMathTranslate) · [Open Notebook](https://github.com/nimiplatform/open-notebook) · [DeepTutor](https://github.com/nimiplatform/DeepTutor) · [Vane](https://github.com/nimiplatform/Vane) · [WeKnora](https://github.com/nimiplatform/WeKnora) · [AnythingLLM](https://github.com/nimiplatform/anything-llm) · [NoteGen](https://github.com/nimiplatform/note-gen) · [Paperless-AI](https://github.com/nimiplatform/paperless-ai) · [Everyone Can Use English](https://github.com/nimiplatform/everyone-can-use-english) |
| **Coding, Workbenches & Agents** | 6 | [DeepSeek Harness](https://github.com/nimiplatform/deepseek-harness) · [DeerFlow](https://github.com/nimiplatform/deer-flow) · [Dyad](https://github.com/nimiplatform/dyad) · [bolt.diy](https://github.com/nimiplatform/bolt.diy) · [Jev Search](https://github.com/nimiplatform/jev-search) · [Jev Ultrafast](https://github.com/nimiplatform/jev-ultrafast) |
| **Design, Diagrams & Slides** | 5 | [Open Design](https://github.com/nimiplatform/open-design) · [Open Pencil](https://github.com/nimiplatform/open-pencil) · [Next AI Draw.io](https://github.com/nimiplatform/next-ai-draw-io) · [Presenton](https://github.com/nimiplatform/presenton) · [Screenshot-to-Code](https://github.com/nimiplatform/screenshot-to-code) |
| **Data, Meetings, Career & Life** | 6 | [Data Formulator](https://github.com/nimiplatform/data-formulator) · [Meetily](https://github.com/nimiplatform/meetily) · [OpenWhispr](https://github.com/nimiplatform/openwhispr) · [Reactive Resume](https://github.com/nimiplatform/reactive-resume) · [Resume Matcher](https://github.com/nimiplatform/Resume-Matcher) · [Mealie](https://github.com/nimiplatform/mealie) |

<details>
<summary><strong>Expand full descriptions & integration roles for all 55 apps</strong></summary>

#### Core Apps (6)
| App | Integration / Role | Summary |
| --- | --- | --- |
| [Nimi Home](apps/desktop/) | Host Entry | Desktop console for 29 AI capabilities, model library, engines, channel grants, and apps |
| [Zhiyu](apps/zhiyu/) | Companion Chat | Bundled companion chat app with confirmed brief handoff to workbenches |
| [Avatar](apps/avatar/) | Desktop Embodiment | Bundled floating desktop companion continuing the same identity and conversation |
| [Nimi Harness](apps/harness/) | Bidirectional · Workbench | Standalone workbench discovering authorized tools and exposing protected task sessions |
| [Utopia](apps/utopia/) | Agent Habitat | Autonomous agent habitat experience |
| [Nimi Lab](apps/lab/) | Capability Lab | Interactive multimodal AI capability testing and verification workbench |

#### Nimi Native Ecosystem Apps (9)
| App | Integration / Role | Summary |
| --- | --- | --- |
| [Persona Studio](https://github.com/nimiplatform/nimiapp-realm-persona-studio) | Realm Data · AI | Create and manage Realm Personas, character profiles, and artwork drafts |
| [World Studio](https://github.com/nimiplatform/nimiapp-realm-world-studio) | Realm Data · AI | Co-author Realm world settings, lore, and character concepts with AI |
| [Overtone](https://github.com/nimiplatform/nimiapp-overtone) | Multimodal AI | Local-first AI music studio: arrangement, ABC/MIDI editing, stem split, transcription, and voice conversion |
| [Storybook](https://github.com/nimiplatform/nimiapp-storybook) | Multimodal AI | Interactive character-driven reading and branching narrative creation |
| [Odd Bureau](https://github.com/nimiplatform/nimiapp-odd-bureau) | Multimodal AI | Turn photographed everyday objects into expressive characters for mystery stories and musical theater |
| [Inscape](https://github.com/nimiplatform/nimiapp-inscape) | AI Capabilities | Local-first personality exploration and daily reflection space |
| [ParentOS](https://github.com/nimiplatform/nimiapp-parentos) | AI Capabilities | Local-first child growth journal, family milestones, and reminders |
| [PolyAgent](https://github.com/nimiplatform/nimiapp-polyagent) | Consume · Agent | Constrained prediction-market monitoring, strategy execution, and order management |
| [Shijing](https://github.com/nimiplatform/nimiapp-shijing) | AI Capabilities | Deterministic calendar charting paired with personal rhythm reflection |

#### Adapted Open-Source Third-Party Apps (40)
| App | Domain | Integration / Role | Summary |
| --- | --- | --- | --- |
| [OpenCut](https://github.com/nimiplatform/OpenCut) | Video & Audio | Multimodal AI | Open-source multitrack video/audio editor with speech-to-caption |
| [OpenMontage](https://github.com/nimiplatform/OpenMontage) | Video & Audio | Multimodal AI | Agentic video production with narration, subtitles, and local rendering |
| [MoneyPrinterTurbo](https://github.com/nimiplatform/MoneyPrinterTurbo) | Video & Audio | Provider | Script-to-1080p short video production with voiceover and timeline captions |
| [VideoLingo](https://github.com/nimiplatform/VideoLingo) | Video & Audio | Multimodal AI | Speech transcription, bilingual subtitle alignment, vocal separation, and dubbing |
| [Toonflow](https://github.com/nimiplatform/Toonflow-app) | Video & Audio | Multimodal AI | Storyboard canvas, character assets, and animated short video creation |
| [VoiceStudio](https://github.com/nimiplatform/VoiceStudio) | Video & Audio | Multimodal AI | Local voice cloning, TTS synthesis, audiobooks, transcription, and video dubbing |
| [LangCore Live2D Studio](https://github.com/nimiplatform/langcore-live2d-studio) | Video & Audio | Multimodal AI | WebGL2 Live2D rigging, local face tracking, and conversational character creator |
| [Pose & Character Atlas](https://github.com/nimiplatform/ai-pose-gallery-zh) | Video & Audio | Bidirectional | Combine local poses, outfits, and portraits to generate characters with PC-to-Web sync |
| [airi](https://github.com/nimiplatform/airi) | Companions & Chat | Companion | Animated voice companion with persistent conversations |
| [SillyTavern](https://github.com/nimiplatform/SillyTavern) | Companions & Chat | Multimodal AI | Power-user character chat, world books, tools, and multimodal frontend |
| [Chatbox](https://github.com/nimiplatform/chatbox) | Companions & Chat | Multimodal AI | Multi-feature AI chat, document search, and image generation client |
| [NextChat](https://github.com/nimiplatform/NextChat) | Companions & Chat | Bidirectional | Lightweight prompt-mask chat and image generation client |
| [Prompt Optimizer](https://github.com/nimiplatform/prompt-optimizer) | Companions & Chat | Multimodal AI | Prompt authoring, iterative refinement, and multimodal comparison |
| [Readest](https://github.com/nimiplatform/readest) | Knowledge & Reading | Bidirectional | Ebook reader and annotations with desktop-to-web direct library integration |
| [PDFMathTranslate](https://github.com/nimiplatform/PDFMathTranslate) | Knowledge & Reading | Bidirectional | Formula-preserving scientific PDF translation exposed for cross-app calls |
| [Open Notebook](https://github.com/nimiplatform/open-notebook) | Knowledge & Reading | Multimodal AI | Privacy-first research workspace with cited Q&A and multi-speaker podcasts |
| [DeepTutor](https://github.com/nimiplatform/DeepTutor) | Knowledge & Reading | Multimodal AI | Local-first document study, problem solving, structured notes, and study planning |
| [Vane](https://github.com/nimiplatform/Vane) | Knowledge & Reading | Bidirectional | AI research engine across web and local documents with clickable citations |
| [WeKnora](https://github.com/nimiplatform/WeKnora) | Knowledge & Reading | Multimodal AI | Document RAG search, citation tracing, and knowledge-base wiki |
| [AnythingLLM](https://github.com/nimiplatform/anything-llm) | Knowledge & Reading | Multimodal AI | Workspace document organization and cited knowledge Q&A |
| [NoteGen](https://github.com/nimiplatform/note-gen) | Knowledge & Reading | Bidirectional | Local-first idea capture, Markdown notes, and personal knowledge search |
| [Paperless-AI](https://github.com/nimiplatform/paperless-ai) | Knowledge & Reading | Bidirectional | Document archiving or Paperless-ngx companion with auto-metadata and cited Q&A |
| [Everyone Can Use English](https://github.com/nimiplatform/everyone-can-use-english) | Knowledge & Reading | Bidirectional | Sentence-by-sentence listening, recording, and vocabulary practice from your own media |
| [DeepSeek Harness](https://github.com/nimiplatform/deepseek-harness) | Coding & Agents | Consumer | Local coding and file-work agent harness with remote Web companion |
| [DeerFlow](https://github.com/nimiplatform/deer-flow) | Coding & Agents | Bidirectional | Long-horizon research, document work, and workspace orchestration |
| [Dyad](https://github.com/nimiplatform/dyad) | Coding & Agents | Consumer | Local Git workspace AI app builder, previewer, and iterator |
| [bolt.diy](https://github.com/nimiplatform/bolt.diy) | Coding & Agents | Multimodal AI | Prompt-driven full-stack web app generation, editing, and preview |
| [Jev Search](https://github.com/nimiplatform/jev-search) | Coding & Agents | Bidirectional | Plain-language source selection and multi-source web link ranking via `text.decide` |
| [Jev Ultrafast](https://github.com/nimiplatform/jev-ultrafast) | Coding & Agents | Bidirectional | Single-goal local Chrome browser agent powered by `text.decide` and `text.generate` |
| [Open Design](https://github.com/nimiplatform/open-design) | Design & Slides | Multimodal AI | Interactive prototype, slide deck, and media collaborative design workspace |
| [Open Pencil](https://github.com/nimiplatform/open-pencil) | Design & Slides | Bidirectional | AI-native layered vector and component design editor exporting artwork or code |
| [Next AI Draw.io](https://github.com/nimiplatform/next-ai-draw-io) | Design & Slides | Multimodal AI | Natural-language, image, and document-driven draw.io diagram editing |
| [Presenton](https://github.com/nimiplatform/presenton) | Design & Slides | Multimodal AI | AI presentation generation, editing, and export |
| [Screenshot-to-Code](https://github.com/nimiplatform/screenshot-to-code) | Design & Slides | Multimodal AI | Convert screenshots and recordings into editable frontend code variants |
| [Data Formulator](https://github.com/nimiplatform/data-formulator) | Data & Productivity | Multimodal AI | Table exploration, branched analysis, visual comparisons, and report export |
| [Meetily](https://github.com/nimiplatform/meetily) | Data & Productivity | Multimodal AI | Privacy-first meeting recording, transcription, and editable notes |
| [OpenWhispr](https://github.com/nimiplatform/openwhispr) | Data & Productivity | Multimodal AI | Desktop voice dictation, multi-speaker meeting notes, and note-grounded chat |
| [Reactive Resume](https://github.com/nimiplatform/reactive-resume) | Data & Productivity | Bidirectional | Privacy-first resume builder, cover letters, and interview prep |
| [Resume Matcher](https://github.com/nimiplatform/Resume-Matcher) | Data & Productivity | Multimodal AI | Tailor resumes to job descriptions, review diffs, and export PDFs |
| [Mealie](https://github.com/nimiplatform/mealie) | Data & Productivity | Bidirectional | Self-hosted family recipe manager, meal planner, and shopping lists |

</details>

### Build and Publish Your App on Nimi

Stop rebuilding model settings, API key custody, local inference engines, messaging grants, and multi-target distribution for every AI app. Keep your project in your own GitHub repository, focus on your domain craft, and let Nimi handle the AI and collaboration foundation:

1. **Create or adapt**: Start fresh with [Create an App](https://docs.nimi.ai/start/create-an-app), or follow the [Adopt an Existing Repo](docs/build/index.md) guide to connect an existing Web or Electron open-source project.
2. **Compose multimodal AI & cross-app capabilities**: Tap into 29 multimodal AI capabilities and open integration channels, or expose your specialized operations via [`integration.provide`](https://docs.nimi.ai/runtime/integrations) so peer apps and companions can work with you.
3. **One toolchain, multiple deployment targets**: Use [`@nimiplatform/app-tools`](app-tools/README.md) to build `.nimiapp` desktop bundles, Hosted Web artifacts, and storefront assets, then submit immutable GitHub Releases to [**Nimi App Registry**](https://github.com/nimiplatform/nimi-app-registry) to reach desktop users and `https://<slug>.nimi.xyz`.

---

Maintained by **Nimi Network Limited** · [nimi.ai](https://nimi.ai)
