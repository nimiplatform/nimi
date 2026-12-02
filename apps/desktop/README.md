[App introduction and usage](NIMI_APP.md)

# Nimi Desktop

Nimi Desktop is the Electron application hosting Nimi Home: the central workstation for chats, characters, worlds, settings, and Nimi Apps, as well as the process supervisor managing Nimi App hosts. AI model execution is powered by the Nimi Runtime, while account and ecosystem identity are managed by Realm.

## Development

### Prerequisites & Launch

From the repository root, launch Desktop directly — `pnpm dev:desktop` automatically starts or reuses the matching source Runtime (defaulting to the official Realm):

```bash
# Start Desktop (starts or reuses the source Runtime automatically)
pnpm dev:desktop

# Optional: run Runtime in its own terminal when debugging Go foreground logs directly
pnpm dev:runtime
```

Pass `-- --realm local` when developing against a local Realm instead of the default `official` Realm. If you start `pnpm dev:runtime` separately, use the same Realm selection in both terminals.

`pnpm dev:desktop` prepares the workspace SDK/Kit dependencies, builds the Electron main process, starts the renderer dev server on `127.0.0.1:1420`, and enables loopback CDP on port `9333` (customizable via `--cdp-port <port>`, or disable with `--no-cdp`).

Once launched, sign in through Nimi Home (which routes through your default browser) before launching supervised Nimi Apps. See [LOCAL_DEVELOPMENT.md](../../LOCAL_DEVELOPMENT.md) for full development setup across Windows and macOS.

When the same project has Web and Electron development registrations, Home’s **Integrations → Authorize apps** distinguishes their carriers. Select the registration that will invoke the provider. Its permission applies to that consumer and the operations you select. When Runtime cannot identify the carrier, Home shows the general development label.

Connections & access opens `/account/runtime` on the official account site. When the admitted HTTPS manager is deployed separately from the login site, set `NIMI_RUNTIME_MANAGER_WEB_URL` to that manager's base URL; otherwise, it falls back to `NIMI_WEB_URL`. HTTP login-only deployments cannot be used as remote manager entries. Loopback URLs are labeled as local development previews and do not serve other devices. Configuring these URLs does not start a website, register a source, or grant access. Account security continues to use `NIMI_WEB_URL`.

### Recover a retired Nimi Chat v2 backup

Use a standalone SQLite backup. If the source has a journal or WAL, use SQLite's backup facility to capture the committed state into a separate file first. From the repository root, list the saved conversation IDs and titles with `pnpm --filter @nimiplatform/desktop exec tsx scripts/recover-chat-v2.ts --source /absolute/v2-backup.db --list`. Then choose one output:

```bash
pnpm --filter @nimiplatform/desktop exec tsx scripts/recover-chat-v2.ts --source /absolute/v2-backup.db --output /absolute/new-candidate.db
pnpm --filter @nimiplatform/desktop exec tsx scripts/recover-chat-v2.ts --source /absolute/v2-backup.db --thread-id THREAD_ID --output /absolute/selected.nimi-chat.json
```

The first command writes a standalone v3 SQLite database containing the recovered threads and message rows (preserving IDs and parent relationships) for offline inspection or archiving. The second exports one completed text conversation (up to 1 MiB) as a portable `nimi.home-chat.v1` JSON transcript archive. The output path must be new. Neither command installs a live Home database or imports into Harness automatically. Both report how many relevant drafts remain in the source backup: v2 stored no draft owner, so the recovered output contains none of those drafts. Keep the original backup. Existing pre-GA v3 Home Chat databases (`chat-ai/main.db` under the selected data root) are likewise left untouched on disk without online UI or automated migration; inspect a standalone copy read-only with standard SQLite tools if needed.

### Validation & Testing

Run workspace checks from the repository root:

```bash
# TypeScript type checking
pnpm --filter @nimiplatform/desktop typecheck

# Unit and integration test suite
pnpm --filter @nimiplatform/desktop test

# Complete quality verification suite
pnpm --filter @nimiplatform/desktop run test:quality
```

## Configuration

Desktop source development resolves its Realm profile through `app-tools/lib/development-environment.mjs` (reading defaults from the repository root `.env` file `nimi/.env`, with shell environment variables and CLI `--realm` taking precedence):

- **Default Realm (`official`)**: Defaults to the official Realm (`https://realm.nimi.ai` for API/realtime and `https://nimi.ai` for web, environment ID `production`). No `.env` override is required for normal source development.
- `NIMI_DEV_REALM`: Selects `official` (default) or `local` (overridden by `--realm official|local`).
- `NIMI_DEV_REALM_URL`, `NIMI_DEV_REALTIME_URL`, `NIMI_DEV_WEB_URL`, `NIMI_DEV_REALM_ENVIRONMENT_ID`: Optional overrides used only when `NIMI_DEV_REALM=local` (defaults: `http://127.0.0.1:3002`, `http://127.0.0.1:3003`, `http://localhost:3000`, `dev`). Origins must be exact HTTPS origins (HTTP is allowed only for `localhost` or `127.0.0.1`).
- Note: `.env` `NIMI_REALM_URL` (and `NIMI_WEB_URL`) are ignored for development Realm selection; the launcher populates `NIMI_REALM_URL`, `NIMI_REALTIME_URL`, and `NIMI_WEB_URL` from the resolved development Realm profile.

### AI Configuration Architecture

- **User Intent Storage:** Desktop records the user's high-level capability preferences (such as preferring Local vs. Cloud providers).
- **Execution Selection:** Runtime dynamically resolves and validates the concrete model and provider when an AI task executes.
- **Display Isolation:** Local hardware and model catalog information in the UI is display-only and decoupled from request-side routing decisions.

## macOS Packaging & Local Service

Use `pnpm dev:desktop` for source development. To check the package layout, run
`pnpm build:macos:electron:layout`. To verify installation and the system service,
build a formal signed package with `pnpm build:macos:release`, quit Nimi, and use
the normal installer and uninstaller for the same installation slot.
