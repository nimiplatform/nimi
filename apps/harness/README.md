# Nimi Harness

Harness is the PC workbench included with Nimi Home. It runs in the supervised Local App Host and updates with Home. Ask for a plan, review the proposed edits and inspect the result in the project workspace. It also accepts tasks from other Apps and can use tools those Apps expose.

[User guide](NIMI_APP.md) · [中文使用说明](NIMI_APP.zh.md)

## Trace a task across Apps

1. **Choose who receives work.** The [manifest](nimi.app.yaml) declares `agent.body.pc` and accepts PC work handoffs. Home uses its built-in workbench for new tasks unless the user has chosen another receiver. Home can turn a quick question into a task, and a compatible chat App can forward a user-confirmed brief. The chosen recipient stays attached to that task.
2. **Use the assigned partner.** The renderer connects through App Shell. Runtime handles inference and context compression for that partner. Opening another partner's settings leaves the task assignment unchanged.
3. **Choose tools.** The [session](src-electron/harness-session.ts) combines file, search, transcription and integration tools. [Integration discovery](src-electron/integration-tools.ts) checks available operations and current grants. Writing to a connected service still needs approval for the specific action. If the result is uncertain, look up its receipt before considering another request.
4. **Report what happened.** [Harness](src-electron/harness.ts) publishes progress and approval requests as App activity. [The desktop entry](src-electron/main.ts) selects the requested session when a user follows that activity back into the App.

## Connect to the workbench

The [session provider](src-electron/session-provider.ts) registers `ai.nimi.harness.sessions.v1` while its desktop session is live. With access to the corresponding operations, a client can list sessions, submit an input with a conversation-scoped request UUID, inspect its receipt, review a pending action or fetch a result. Remote progress uses a read-only snapshot subscription. Decisions apply to a specific task and revision. Some actions require approval on the PC. See [Integrations](https://docs.nimi.ai/runtime/integrations) for permission and lifecycle details.

Harness runs Pi durable conversations in an Electron `utilityProcess` and keeps transcripts, task queues and pre-write snapshots in a local workspace with SQLite. When attaching files, **App handoff only** keeps temporary copies outside the workspace. **Let the partner read** copies files into the workspace and can send their contents to the configured model. Nimi stores drafts, material references and request IDs for the current account. Tool edits refresh open previews.

The App has one optional AI slot, `transcription` (`audio.transcribe`). After approval, Harness streams WAV, MP3 or FLAC input to Runtime and submits the resulting artifact ID. Stopping an upload cancels it.

## Workspace Development

Use the Node and pnpm versions in the [workspace setup](../../LOCAL_DEVELOPMENT.md), plus Rust and a native linker for your host. Run `pnpm dev:desktop`, sign in and select **Open workbench**. This exercises the product entry and the bundled renderer, preload and task worker.

Quit the workbench before manually rebuilding the Desktop host. The build removes obsolete JavaScript chunks that a running workbench may still need. On macOS, closing the window keeps the workbench running.

From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm --filter @nimiplatform/harness test
pnpm --filter @nimiplatform/harness typecheck
pnpm --filter @nimiplatform/harness build
```

`pnpm --filter @nimiplatform/harness test` prepares the workspace SDK, Kit and App Shell packages and compiles the native Kit module used by file preview tests into Cargo's debug target.

For live renderer development only, enable Developer Mode in a signed-in Home. This launcher uses its own development registration and task history.

```bash
# First launch
pnpm dev:harness

# Resume an existing development registration
pnpm dev:harness --list-registrations
pnpm dev:harness --resume <selector>
```

Open **Nimi Center → Local agents** to configure the shared partner text model, and choose **Transcription** in the sidebar to configure the `transcription` slot.

## Product delivery

The [Desktop builder](../desktop/scripts/lib/home-harness.mjs) bundles the workbench into the existing Local App Host. The [declaration](nimi.app.yaml) ships with the platform resources. Check the [Home build](../../RELEASE.md) by opening the workbench, assigning read-only work while it is closed and checking the result in Home.

## Support

Open an issue in this repository for startup or Runtime problems. Include the Nimi Home version, OS/arch, Runtime status, and error message, and remove credentials or private conversation data before sharing logs.
