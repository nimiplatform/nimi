<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-016b"],"sources":["app-tools/skills/nimi-app-lifecycle/SKILL.md","app-tools/bin/nimi-app.mjs","app-tools/lib/app-lifecycle-guidance.mjs","app-tools/README.md"]} -->

# Develop a Nimi App with AI

You do not need to memorize `nimi.app.yaml` fields, carrier rules, or SDK plumbing before creating or adapting a Nimi App. Describe what you want to build—and what must remain intact—to the AI coding agent you already use (Claude Code, Codex, Cursor, Antigravity, or similar).

Nimi ships a lifecycle Skill (`nimi-app-lifecycle`) inside `@nimiplatform/app-tools` alongside deterministic static checks (`nimi-app check`). Every generated manifest, source file, workflow, and SDK call remains ordinary code in your own repository—you can inspect, edit, or maintain any part of it manually using the [developer references](/reference/).

## Start from your current project state

| Where you are today | Jump to prompt | Prerequisites right now |
| --- | --- | --- |
| **I have an idea** — build a new Nimi App from scratch | [1. Create a new Nimi App](#create) | Node.js + pnpm to scaffold; [Nimi Home](/start/install) to run |
| **I have an existing project** — check fit before changing anything | [2. Assess Nimi fit (read-only)](#audit) | **None** (no installs, no Nimi Home needed) |
| **I have an existing project** — adapt it to Nimi | [3. Adapt an existing project](#adapt) | Node.js + pnpm to adapt; [Nimi Home](/start/install) to verify live |
| **I already have a Nimi App** — add AI, cross-app integrations, or companions | [4. Add capabilities & integrations](#iterate) | Project already initialized with Nimi |
| **Something is broken** — diagnose and fix a failure | [5. Diagnose & fix a failure](#troubleshoot) | Exact repro steps and observed error |
| **Ready to test installed builds or publish** | [6. Verify, package & ship](#ship) | Local build or GitHub repo for release |
| **Maintenance** — upgrade Nimi packages or sync an upstream fork | [Quick tasks: Upgrade & upstream sync](#upgrade-sync) | Existing Nimi App repository |

---

## State 1: I have an idea

### 1. Create a new Nimi App {#create}

Open an empty folder in your AI coding agent and paste this prompt. The `/agent` entry directs your agent to the official `nimi-app-lifecycle` Skill so it picks the right setup before scaffolding.

<PromptBox label="Quick prompt">

```text
Read https://docs.nimi.ai/agent, then create a new Nimi App in this directory.

What I want to build: [Describe your app and the main thing a user should be able to do]

Finish the implementation and verify the core workflow as completely as you can in a real environment.
```

</PromptBox>

::: details Optional: structured prompt with explicit constraints
<PromptBox label="Detailed template">

```text
Read https://docs.nimi.ai/agent and follow the official nimi-app-lifecycle creation guide BEFORE scaffolding the project, then build a new Nimi App in this directory:

- Product goal: [What the app does and who uses it]
- Must-have first user workflow: [Exact interaction proving v1 works, e.g., paste text, stream a summary, cancel mid-stream, save a finished note, reopen and read it back]
- Target devices: [e.g., Desktop only / Desktop + Browser]
- Constraints or preferences: [e.g., minimal UI, prefer local models by default, or leave blank]

Explain major trade-offs before irreversible choices, run checks/build/tests, tell me how to verify the real workflow on my machine, and report anything you could not verify live.
```

</PromptBox>
:::

---

## State 2: I already have a software project

### 2. Assess Nimi fit (read-only) {#audit}

Run this in your own repository or any open-source project you want to bring into Nimi. It requires **no installations, no Nimi Home setup, and makes zero file edits**.

<PromptBox label="Quick prompt (read-only)">

```text
Read https://docs.nimi.ai/agent and do a strictly read-only feasibility assessment of integrating this repository with Nimi.

Do not modify files or install packages. Tell me what maps cleanly onto Nimi, what stays untouched (UI, accounts, storage, non-AI services, license), any real platform gaps or trade-offs, and the smallest first verifiable workflow to adapt.
```

</PromptBox>

### 3. Adapt an existing project {#adapt}

Once you are ready to integrate, paste this in the project root:

<PromptBox label="Quick prompt">

```text
Read https://docs.nimi.ai/agent and adapt this project to Nimi.

Keep the existing product features, UI, user data, accounts, and license intact. Route AI through Nimi's public capabilities and verify the adapted workflow in a real run.

Extra requirements (optional): [e.g., adapt subtitle transcription first / keep existing local database]
```

</PromptBox>

::: details Optional: structured adaptation prompt
<PromptBox label="Detailed template">

```text
Read https://docs.nimi.ai/agent and adapt this existing repository into a Nimi App following the official adoption guide:

- Priority workflow to adapt first: [e.g., Replace the manual API key setting in subtitle transcription with user-selected Nimi models]
- What MUST stay intact: [e.g., existing UI, file format, undo/export, existing login/backend, original open-source license]
- Target devices: [e.g., Desktop first / Desktop + Web / Keep self-hosted website]

If you hit a genuine Nimi platform gap, preserve the affected original functionality and reproduction evidence, continue adapting independent features that do not depend on that gap, and report the remaining gap and impact clearly without silently downgrading requirements. Run checks and tests, then summarize what you verified live vs. what needs my verification.
```

</PromptBox>
:::

---

## State 3: I already have a Nimi App

Once initialized, the repository holds its own `AGENTS.md` and `.agents/skills/nimi-app-lifecycle/SKILL.md`. Agents that automatically load `AGENTS.md` and project skills often only need your plain requirement—no URL required.

### 4. Add AI features, cross-app integrations, or companions {#iterate}

Describe the outcome you want in plain language—you do not need to look up capability IDs or access scope names first:

<PromptBox label="Quick prompt">

```text
Follow this repository's Nimi development guide and implement the following change:

[Describe what you want, for example:
- Add audio transcription with timestamps using the user's chosen speech model
- Let other authorized Nimi Apps invoke this app's bilingual PDF translation
- Let this app call another authorized Nimi App or MCP tool during search
- Let the user's Nimi companion help organize notes here without accessing private chat history]
```

</PromptBox>

### 5. Diagnose and fix a failure {#troubleshoot}

Paste concrete observable facts instead of guessing the cause:

<PromptBox label="Quick prompt">

```text
Follow this repository's Nimi development guide to diagnose and fix this issue:

- Where I ran it: [Desktop pnpm dev / Installed .nimiapp / Hosted Web / Android]
- Steps, expected result, and actual result: [...]
- Error or evidence: [Paste exact error text, reasonCode/traceId, console log, or screenshot details]

Attribute the root cause to app code, Nimi adaptation/config, local environment/model readiness, or a Nimi platform gap. Fix what belongs in this repo, add regression checks if meaningful, and verify.
```

</PromptBox>

### 6. Verify, package & ship {#ship}

<PromptBox label="Quick prompt">

```text
Follow this repository's Nimi development guide to prepare this app for:
[Local .nimiapp install test / Desktop GitHub Release & Registry submission / Hosted Web release / Storefront listing]

Audit NIMI_APP.md, manifest permissions, storage/safety disclosures, and required checks, run tests and local packaging, and summarize what I should verify live. Do NOT push git tags, publish GitHub Releases, or open external PRs before I explicitly approve.
```

</PromptBox>

### Quick tasks: Upgrade Nimi toolchain or sync an upstream fork {#upgrade-sync}

::: details Upgrade Nimi packages & managed files
<PromptBox label="Upgrade prompt">

```text
Follow this repository's AGENTS.md and .agents/skills/nimi-app-lifecycle/references/upgrade-platform.md.

Upgrade this project's Nimi packages and managed files to [latest compatible public release / target versions]. Preview changes first, update dependency ranges before syncing, preserve app code, license, NIMI_APP.md, and data compatibility, then run checks, build, and tests and report what needs live verification.
```

</PromptBox>
:::

::: details Sync an adapted open-source fork with upstream
<PromptBox label="Upstream sync prompt">

```text
Follow this repository's AGENTS.md and .agents/skills/nimi-app-lifecycle/references/sync-upstream.md.

Inspect upstream changes from [upstream URL or remote/branch], summarize conflicts or risks to the Nimi adaptation layer first, then merge cleanly while keeping our Nimi manifest, shell integration, and original license. Re-run checks and tests and note what needs live verification.
```

</PromptBox>
:::

---

## How the toolchain works together {#toolchain}

You do not need to coordinate every package by hand. Each layer owns a distinct job:

```text
You (Product owner)
  │  Product intent, boundaries, real-use judgment, release approval
  ▼
Your AI Coding Agent (Claude Code, Codex, Cursor, Antigravity, ...)
  │  Reads /agent + local AGENTS.md + .agents/skills/nimi-app-lifecycle/
  │  Edits code, runs checks & tests, prepares verification & release
  ▼
Nimi Toolchain & Runtime Libraries
  ├── @nimiplatform/app-tools   Scaffolds, syncs skill & workflows, static checks, dev & pack
  ├── @nimiplatform/nimi-coding Internal engineering helper invoked by App Tools (init/sync/check)
  ├── @nimiplatform/app-shell   Nimi Center UI (sign-in, host status, model slots, remote tunnel)
  ├── @nimiplatform/sdk         Typed client for 29 AI capabilities, storage, integrations, companions
  └── @nimiplatform/kit         Optional React 19 UI primitives, Electron host helpers & local OpenAI bridge
```

### Division of responsibilities

| Role | Owns | Does not own |
| --- | --- | --- |
| **You** | Product purpose, what must stay intact, major trade-offs, live user-journey judgment, release approval | Memorizing YAML schemas, AST check rules, or GitHub Actions release plumbing |
| **Your AI Coding Agent** | Reading the repo and lifecycle Skill, choosing/updating carriers and slots, editing code, running `nimi-app check` and tests, diagnosing root causes, preparing release checklists | Silently dropping features, fabricating pass results, or pushing public releases without your approval |
| **Nimi Toolchain** | Versioned lifecycle Skill, deterministic static guardrails (`nimi-app check`), local desktop/web dev shells, packaging, and typed Runtime contracts | Deciding your app's product design, business domain model, or visual craft |

### What each component actually does

- **Your AI Coding Agent vs. `@nimiplatform/nimi-coding`**: These are **two different things**. You talk to your own AI coding agent (Claude Code, Codex, Cursor, Antigravity, etc.). `@nimiplatform/nimi-coding` is a small project engineering dependency invoked automatically by App Tools during `init`, `sync`, and `check` to keep managed repository guidance consistent—App developers do **not** need to learn or run `nimicoding` manually.
- **`AGENTS.md` + `.agents/skills/nimi-app-lifecycle/`**: The 15-file lifecycle Skill (`SKILL.md` plus 14 task guides covering audit, create, adapt, platform gaps, upgrades, upstream sync, acceptance, safety declarations, storefront, and release) ships alongside `@nimiplatform/app-tools`. During `init` and `sync`, App Tools maintains your project's matching copy and the marked guidance block in `AGENTS.md`, and `nimi-app check` detects drift if managed guidance falls behind after a package update.
- **`@nimiplatform/app-tools` (`nimi-app` CLI + Vite plugin)**: Provides `create`, `init`, `sync`, `check`, `dev`, `test`, `build`, and `pack`. Its `check` command runs deterministic manifest, AST, and lockfile checks so common integration mistakes fail fast before you launch the app. See the [CLI & Vite Plugin Reference](/reference/cli).
- **`@nimiplatform/app-shell` (Nimi Center)**: Mounts once in your app to provide account sign-in, primary PC connection status, per-slot model selection, and remote tunnel status—so you never build provider settings or key storage yourself. See [App Shell & Nimi Center](/build/app-shell).
- **`@nimiplatform/sdk`**: Exposes `shell.scope.client` for all 29 multimodal AI capabilities, durable async jobs, private app storage, cross-app Integrations (`integration.provide` / `integration.consume`), persistent companions, and Realm access. Existing Vercel AI SDK projects can also plug in [`@nimiplatform/sdk-adapter-vercel-ai`](/sdk/adapters). See the [SDK Overview](/sdk/).
- **`@nimiplatform/kit` *(optional)***: Keep your own UI framework (React, Vue, Svelte, vanilla TypeScript). Add Kit only when you want shared React 19 UI components, `native` Electron host helpers, or Kit's built-in local OpenAI-compatible loopback bridge for existing Node/Python backends that expect an OpenAI-style local endpoint. See [Kit UI](/build/kit-ui).

---

## When each prerequisite is needed & how to judge "done" {#ownership}

You do not need every tool installed on minute one:

| Prerequisite | When it is needed |
| --- | --- |
| **Read-only feasibility audit** | Requires **none** of the Nimi toolchain or Nimi Home upfront |
| **AI Coding Agent** | When starting assessment or development |
| **Node.js & pnpm** | Before scaffolding, installing dependencies, or running CLI commands ([versions](/start/install)) |
| **Nimi Home** (Beta `0.3.0+`, Developer Mode) | When running the app locally, debugging desktop/web sessions, or testing installed `.nimiapp` packages |
| **Prepared model** (Local / External / Cloud) | When verifying real AI outputs end-to-end |
| **GitHub Release & Registry setup** | Only when preparing a public release or listing |

Three checks always remain yours:

1. **`nimi-app check` is a static guardrail, not proof of product quality.** Static checks catch broken manifests, bad imports, and lockfile or guidance drift, but cannot verify UX quality, domain output accuracy, or cancellation and persistence behavior. Test the real user journey in the running app and ask your agent to mark any unrun live path as `NOT-VERIFIED`.
2. **Isolate platform gaps without derailing the whole project.** If a specific capability hits a genuine Nimi platform limit, keep unaffected work moving while preserving the original feature and minimal reproduction evidence.
3. **Approve trade-offs and releases explicitly.** Review major scope changes before implementation, and never allow an agent to push release tags or open Registry PRs without your explicit go-ahead.

### Manual guides & agent bootstrap

- **AI agent bootstrap**: [`/agent`](/agent) · [`/llms.txt`](/llms.txt)
- **Manual quickstart**: [Set up your environment](/start/install) · [Get a first reply](/start/create-an-app) · [Connect an existing app](/build/)
- **Deep references**: [SDK Overview](/sdk/) · [App Manifest (v2)](/reference/manifest) · [AI Capabilities](/reference/capabilities) · [Publishing Overview](/ship/)

## Source Basis

- [`app-tools/skills/nimi-app-lifecycle/SKILL.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/SKILL.md)
- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/lib/app-lifecycle-guidance.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-lifecycle-guidance.mjs)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
