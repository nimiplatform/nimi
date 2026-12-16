---
sidebar: false
aside: false
description: Stable bootstrap instructions, 4-state project detection, current public package baseline, and skill routing for AI coding agents developing or adapting Nimi Apps.
---

<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-016b"],"sources":["app-tools/skills/nimi-app-lifecycle/SKILL.md","app-tools/bin/nimi-app.mjs","app-tools/package.json","app-tools/README.md"]} -->

# Nimi Bootstrap for AI Coding Agents

This is the stable entry point for AI coding agents (Claude Code, Codex, Cursor, Antigravity, and similar tools) asked to assess, create, adapt, iterate on, troubleshoot, or release a Nimi App.

Human-facing prompts and toolchain overview live at [Develop a Nimi App with AI](/start/develop-with-ai). Machine-readable site index: [`/llms.txt`](/llms.txt).

## 1. Confirm scope, then identify repository state

**Confirm requested scope first**: read-only audit, implementation/adaptation, bug fixing, upgrade, and release preparation carry different permissions. Repository state determines the technical path—it **never** authorizes installing packages, editing files, initializing, upgrading, or releasing on its own.

Inspect the working directory **before** downloading packages or running commands, separating **project adoption state** from **local machine environment readiness** (whether `node_modules`, Node/pnpm, Nimi Home, or models are ready on this computer):

| Project adoption state | How to recognize it | Next action (within authorized scope) |
| --- | --- | --- |
| **Empty directory** | No existing app code or `nimi.app.yaml` | Locate the official `nimi-app-lifecycle` Skill (Step 2) and read `references/create.md` **before** running `nimi-app create`. |
| **Existing non-Nimi repository** | App code exists, with neither `nimi.app.yaml` nor local Skill | Locate the Skill (Step 2) and read `references/audit.md` (read-only assessment) or `references/adapt.md` (adoption). |
| **Partially initialized Nimi project** | `nimi.app.yaml` exists (e.g., after `create` or an interrupted setup), **but** `.agents/skills/nimi-app-lifecycle/SKILL.md` is missing | For a **read-only audit**, inspect and report the partial state without installing or editing. When **implementation is authorized**, inspect `package.json`, installed `@nimiplatform/app-tools`, and `nimi.app.yaml`, locate the matching Skill via Step 2, and complete the missing `install` / `init` / `sync` steps. *(Note: `init --adopt` does not create a scaffold lockfile; never judge initialization solely by scaffold-lock presence.)* |
| **Initialized Nimi App** | Both `nimi.app.yaml` and `.agents/skills/nimi-app-lifecycle/SKILL.md` exist | Follow the repository's local `AGENTS.md`, local Skill, and declared package versions. If this is a fresh clone missing `node_modules` and implementation/testing is authorized, restore dependencies with `pnpm install` (do **not** re-initialize), then run `pnpm exec nimi-app check` to detect any managed-guidance drift. Do **not** upgrade Nimi packages unless explicitly asked. |

## 2. Locate the official `nimi-app-lifecycle` Skill

All authoritative carrier rules, manifest v2 constraints, verification flows, and release gates live in the 15-file `nimi-app-lifecycle` Skill (`SKILL.md` + 14 guides under `references/`). **Read `SKILL.md` and the applicable reference guide before scaffolding or editing files.**

Read the project's `.agents/skills/nimi-app-lifecycle/SKILL.md` first. If `@nimiplatform/app-tools` is already installed, `pnpm exec nimi-app --help` prints the packaged Skill path. Task guides live in `references/` beside `SKILL.md`.

**Read-only audits** require no installation or Nimi Home. If the local Skill is missing and the installed CLI is unavailable, skip `pnpm dlx` and read these public files directly.

- Skill entry: `https://raw.githubusercontent.com/nimiplatform/nimi/main/app-tools/skills/nimi-app-lifecycle/SKILL.md`
- Audit guide: `https://raw.githubusercontent.com/nimiplatform/nimi/main/app-tools/skills/nimi-app-lifecycle/references/audit.md`

**For authorized creation or adoption** without a local Skill, fetch the pinned package and print its Skill path.

```bash
pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app --help
```

If you cannot reach the applicable guide, report the missing file or network access. Avoid guessing manifest fields, carriers, or APIs.

> **Important distinction**: `@nimiplatform/nimi-coding` is an internal engineering helper invoked by `nimi-app init`, `sync`, and `check` to keep managed repository guidance aligned. It is **not** a replacement for you (the AI coding agent), and App workflows do not require manual `nimicoding` commands.

## 3. Current public package & environment baseline

Apply these versions for **new projects, fresh adoptions, or explicit upgrades** (initialized Apps keep their declared ranges unless upgrading):

| Component | Current Public Baseline | When required |
| --- | --- | --- |
| **Nimi Home** | Public Beta `0.3.0` (`0.3.0-rc.1+` required) | Local desktop/web live runs & product acceptance (**not** required for read-only audits) |
| **Node.js / pnpm** | Node `>=24.24.0 <25.0.0`, pnpm `10.34.9` | Before scaffolding, installing packages, or running CLI checks (**not** required for read-only audits) |
| **`@nimiplatform/app-tools`** | `0.17.0` | CLI (`nimi-app`), Vite plugin, packaged `nimi-app-lifecycle` Skill |
| **`@nimiplatform/sdk`** | `0.26.0` | Typed Runtime client (`shell.scope.client`) |
| **`@nimiplatform/app-shell`** | `0.26.0` | `<nimi-shell>` / Nimi Center UI shell |
| **`@nimiplatform/kit`** | `0.26.0` | Optional React 19 UI primitives, `native` Electron host helpers, local OpenAI loopback bridge |
| **`@nimiplatform/nimi-coding`** | `0.7.1` | Dev dependency invoked by App Tools during `init` / `sync` / `check` |
| **`@nimiplatform/sdk-adapter-vercel-ai`** | `0.10.0` | Optional Vercel AI SDK 7 adapter |

## 4. Task-to-Skill & documentation routing

Read only the task guide relevant to the current request, and consult the linked docs for exact API or schema contracts:

| User intent | `nimi-app-lifecycle` guide | Deep technical docs |
| --- | --- | --- |
| Read-only feasibility audit / effort estimate | `references/audit.md` | [Build Apps](/build/) · [AI Capabilities](/reference/capabilities) |
| Create a brand-new Nimi App | `references/create.md` *(read before `create`)* | [Start](/start/) · [CLI Reference](/reference/cli) |
| Adapt an existing Web / Electron / OSS / self-hosted / Android repo | `references/adapt.md` | [Connect Existing App](/build/) · [App Shell](/build/app-shell) · [Connect Web](/start/connect-web-app) · [Connect Android](/start/connect-android-app) |
| Add AI capabilities, Integrations, MCP, or Companions | `references/adapt.md` | [SDK Overview](/sdk/) · [Multimodal Media](/runtime/multimodal) · [Integrations & Activity](/runtime/integrations) · [LocalAgents & Memory](/runtime/agents-and-memory) · [App Access Scopes](/reference/app-access) |
| Diagnose a failure or suspected Nimi platform gap | `references/platform-gaps.md` | [Troubleshooting](/start/troubleshooting) · [Transport & Errors](/sdk/transport-and-error) · [Error Ownership](/reference/error-ownership) |
| Upgrade Nimi packages or migrate v1 manifest | `references/upgrade-platform.md` *(update dep ranges before `sync`)* | [App Manifest (v2)](/reference/manifest) · [CLI Reference](/reference/cli) |
| Sync an adapted open-source fork with upstream | `references/sync-upstream.md` | [Build Apps](/build/#sync) |
| Author user-facing Home intro (`NIMI_APP.md`) | `references/introduction.md` | [Publishing Overview](/ship/) |
| Author `safety_profile` & data disclosures | `references/safety-declaration.md` | [Publishing Overview](/ship/) · [Storage & Access](/build/storage-and-access) |
| Verify real user journeys (desktop, web, installed `.nimiapp`) | `references/acceptance.md`, `acceptance-desktop.md`, `acceptance-web.md`, `acceptance-installed.md` | [Publishing Overview](/ship/) · [Desktop (.nimiapp)](/ship/desktop) |
| Prepare Storefront v2 listing (`en` + `zh` + artwork) | `references/storefront.md` | [App Manifest — Storefront v2](/reference/manifest#storefront-v2) · [Publishing Overview](/ship/#storefront) |
| Package & publish GitHub Release / Registry PR | `references/release.md` | [Desktop (.nimiapp)](/ship/desktop) · [Hosted Web & Mobile](/ship/web-and-mobile) |

## 5. Non-negotiable guardrails

Keep detailed carrier, AST, and packaging rules anchored in the Skill and CLI (`nimi-app check`); always uphold these top-level boundaries:

1. **Preserve the user's product**: Keep existing UI frameworks, business accounts, data models, non-AI services, original host toolchains (including Tauri unless Electron migration is explicitly approved), and open-source licenses (`LICENSE`). Never hardcode provider API keys or direct LLM endpoints on adapted paths.
2. **Identify the exact Web integration mode before editing imports**: App-Tools-managed `managed-web` and Hosted Web `web` carriers rely on host/edge shell injection and import `@nimiplatform/app-shell`, whereas **independent self-hosted websites** keeping their own domain and auth intentionally bundle `@nimiplatform/app-shell/runtime` (see [`examples/remote-runtime-web/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web) and [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)). Always confirm which model fits the user's site before touching imports or carriers.
3. **Respect Skill workflow ordering**: Read `references/create.md` before `nimi-app create`; install updated dependency ranges before running `nimi-app sync` (`references/upgrade-platform.md`); pass an explicit mode (`--target <target-id>`, `--aggregate`, or `--storefront --rev <int>`) to `nimi-app pack` and follow `references/acceptance-installed.md` vs. `references/release.md` for local `.tgz` acceptance vs. `--production` release gates.
4. **Separate static checks from live product acceptance**: Passing `nimi-app check` verifies manifest, AST, lockfile, and managed-guidance hygiene—**not** end-to-end UX or AI output quality. Report any unexecuted live desktop, web, or model path honestly as `NOT-VERIFIED`.
5. **Isolate platform gaps without blocking independent work**: If a specific capability hits a genuine Nimi platform gap or broken public contract, preserve the affected original feature and record minimal reproduction evidence per `references/platform-gaps.md`, continue independent work that does not depend on that gap, and clearly report remaining impact—never fabricate success or silently downgrade requirements.
6. **Require explicit human authorization before releasing**: Never push Git release tags (`v*`, `web-v*`, `storefront-*-v*`), publish GitHub Releases, or submit external Registry PRs until the user reviews the verification summary and explicitly approves.

## Source Basis

- [`app-tools/skills/nimi-app-lifecycle/SKILL.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/SKILL.md)
- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
