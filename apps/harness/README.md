# Nimi Harness

Nimi Harness runs a Pi durable conversation in a Desktop-supervised Electron host. Runtime supplies the partner’s configured model. Harness owns the local transcript, tasks and tool approvals.

When transcription is approved, Harness streams the selected WAV, MP3, or FLAC recording to Runtime and submits the resulting artifact ID to the transcription slot. Stopping the tool also cancels an active upload.

## Workspace development

Run the following from the Nimi repository root with Node 24, the pnpm version pinned in `package.json`, and the Rust toolchain and native linker for your host. Harness uses App Shell, Kit, SDK and App Tools from this workspace. The Nimi Center integration builds on the MIT-licensed [Harness source at 7cde898cb](https://github.com/nimiplatform/nimi/tree/7cde898cb/apps/harness).

```sh
pnpm install --frozen-lockfile
pnpm --filter @nimiplatform/harness test
```

The test command builds the workspace SDK and Kit. On macOS and Windows it also compiles the native Kit module used by the file preview test. The test build goes into Cargo’s debug directory.

To run Harness, start Nimi Home with a matching Runtime, sign in and enable Developer Mode. Use `pnpm dev:harness` for first launch. To return to existing App data, run `pnpm dev:harness --list-registrations` and pass the current selector to `pnpm dev:harness --resume <selector>`. Open Local agents in Nimi Center to review the shared text model. Use Transcription in the sidebar to choose the recording model.

## Native packaging

Build on the target host. Prepare the matching Kit native package for the intended host trust profile. The production builders are `node kit/shell/protected-local-node/scripts/build-darwin-arm64-package.mjs` on Apple Silicon and `node kit/shell/protected-local-node/scripts/build-windows-x64-package.mjs` on Windows x64. The macOS production builder requires the release team’s `NIMI_MACOS_TEAM_ID`.

With the native package prepared, run these commands from the repository root on Apple Silicon. On Windows x64, use `windows-x86_64` for both target arguments.

```sh
pnpm --filter @nimiplatform/harness exec nimi-app build --target macos-aarch64 --production
pnpm --filter @nimiplatform/harness exec nimi-app pack --target macos-aarch64 --production
```

The build uses the workspace production builder declared in the Harness build profile. The pack step writes the local `.nimiapp` archive and its target metadata to `apps/harness/dist/nimi-app/`.

## Public release preflight

Run `pnpm exec nimi-app check --production` from the standalone publisher project with compatible published SDK, Kit and App Tools versions, its frozen lockfile, managed project files and a build command that works in that checkout. The workspace manifest here uses `workspace:*`, which the public dependency check rejects. Follow the publisher workflow for release and Registry submission. [Native release guide](../../app-tools/skills/nimi-app-lifecycle/references/release.md#native-desktop)

## Desktop tasks

The desktop composer copies selected or dropped files into the session workspace. Draft text, selected material references and the submit ID are saved together through account-scoped Kit storage. Successful Pi writes and edits open the original from the transcript. The workspace browser reads text and Markdown directly and can reveal other files in the OS. A recorded tool result refreshes an open preview, including changes made before the next model reply.

The desktop can queue a follow-up using the durable conversation inbox. Remote submissions keep their existing busy response. Session names are stored in the managed catalogue; the durable agent document owns the editable instructions used by the model. Opening a conversation with a pending run leaves the task waiting for the user's decision or explicit resume.

## Configuration and session ownership

The native renderer attaches its one Desktop session to App Shell. Nimi Center handles account access, AI Models and Local agents. The embedded Kit partner manager edits the shared LocalAgent configuration. Both inference and compaction use Runtime Body steps with the task’s existing partner binding. Selecting a partner for management leaves that binding unchanged.

The only App slot is `transcription` for `audio.transcribe`. Each recording requires approval. The protected Scenario Job client binds this slot explicitly and Runtime captures the configured route when it accepts a new job. Model changes update the recording card in place. The text result is passed to the partner as tool output.

## Remote session integration and historical notes

The Desktop Host registers the `ai.nimi.harness.sessions.v1` Integration so an admitted remote client can list sessions, submit durable inputs by conversation-scoped UUID, inspect receipts/progress, and review pending tool decisions while the PC Host retains conversation, tool, and file ownership.

The current workspace `package.json` and `nimi.app.yaml` declare only the Electron desktop entry (`pnpm dev` / `pnpm dev:electron`, `pnpm dev:renderer`, `pnpm dev:shell`) under canonical App ID `nimi.harness`. Earlier development logs, `0.1.0` candidate notes, and retired standalone Web/Android Capacitor setup instructions remain in Git history rather than as active package workflows here.

## Support

Open an issue in this repository for startup or Runtime problems. Include the Harness version, the platform, Runtime status and the error message. Remove credentials and conversation data before sharing logs.
