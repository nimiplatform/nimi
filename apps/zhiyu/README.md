# Zhiyu

Zhiyu (`nimi.zhiyu`) uses one React renderer to let people discover characters, add companions and resume conversations from Home. The desktop version ships with Nimi. Web and Android are development targets with no public download here.

[User guide](NIMI_APP.md) · [中文使用说明](NIMI_APP.zh.md)

## Follow a conversation across Apps

- **Discover a character.** With `agent.acquire`, call `agents.listCharacters` to find one and `agents.connectCharacter` to create or reopen the companion. A link from Home uses `#sourceRef=...` to open a profile. The user still decides whether to connect and send a first message.
- **Return to a conversation.** Use `agent.local` for the current companion. On a compatible desktop, users can choose an installed display app and import native resource packs. The [activity panel](src/shell/agent-chat/ZhiyuAgentActivityReferences.tsx) can show App messages related to the companion and open the source object when supported.
- **Hand off a task.** On a desktop with a work App selected in Home, [build an editable brief](src/shell/agent-chat/zhiyu-work-handoff.ts). Confirm the recipient and the selected text before handing over the task. Keep the original conversation in Zhiyu.

Desktop uses `createDesktopNimiAppSession` from `@nimiplatform/app-shell/runtime`, Web uses `@nimiplatform/app-shell`, and Android uses `createMobileNimiAppSession` from `@nimiplatform/app-shell/mobile`. All three bind views to the current `NimiAppScope` and remove stale state on disconnect or revocation. Nimi manages credentials and companion identity.

## Workspace Setup

Run these commands at the repository root.

```bash
pnpm install
pnpm dev:prepare
pnpm --filter @nimiplatform/app-shell build
pnpm dev:desktop
```

`pnpm dev:prepare` builds `@nimiplatform/sdk` and `@nimiplatform/kit` only (and `pnpm dev:prepare:watch` does not watch `@nimiplatform/app-shell`). After updating workspace SDK or Kit source, rerun `pnpm dev:prepare`; after updating `@nimiplatform/app-shell` source, run `pnpm --filter @nimiplatform/app-shell build`, then restart the App dev server. Zhiyu consumes workspace packages strictly through their built public exports (`workspace:*`).

## Desktop Development

Sign in to Nimi Home, enable Developer Mode and keep Home open.

```bash
# First launch
pnpm dev:zhiyu

# Resume an existing development registration
pnpm dev:zhiyu -- --list-registrations
pnpm dev:zhiyu -- --resume <selector>
```

Run the package checks from `apps/zhiyu` or use `pnpm --filter @nimiplatform/zhiyu <script>` at the root.

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm build:electron
pnpm check:resource-pack-support
```

`pnpm dev:renderer` runs Vite on `127.0.0.1:1472` for layout debugging only. It does not establish a protected App session. See [LOCAL_DEVELOPMENT.md](../../LOCAL_DEVELOPMENT.md) for monorepo environment details.

## Web Development

Enable Developer Mode in Nimi Home, then start local Web development.

```bash
pnpm --filter @nimiplatform/zhiyu dev:web
```

`dev:web` runs `nimi-app dev --platform web`. On first launch, confirm the development project in Nimi Home, open the printed address in a browser on the same machine, and sign in with Nimi.

### Remote Realm & HTTPS Testing

1. Enable remote access in your primary PC's Nimi Home.
2. Copy `apps/zhiyu/.env.web.example` to `apps/zhiyu/.env.web.local` and configure a browser-trusted TLS certificate and private key for the registered HTTPS origin.
3. Run `pnpm --filter @nimiplatform/zhiyu dev:web -- --realm official` (using the Registry-admitted origin/callback/client ID under `local_development.web` in `nimi.app.yaml`) or `-- --realm local` (reads `local_development.web.local`, defaulting to `https://zhiyu.localhost:4472` and client `nimi.zhiyu.web.dev`).

If sign-in works but the conversation will not load, check the WebRTC connection to the PC separately. Disconnecting leaves Home signed in. Reconnecting does not resend previous requests.

Use these commands to check browser builds.

```bash
pnpm --filter @nimiplatform/zhiyu build:web
pnpm --filter @nimiplatform/zhiyu build:web:release
```

`build:web:release` outputs static assets to `dist-web/` (paired with Cloudflare Pages `functions/` and `public/_routes.json`, routing only `/api/*` through the coordination handler while AI, Agent, and file traffic travels directly to the primary PC Runtime). See [App Tools Web setup](../../app-tools/README.md) for release parameters.

## Android Development & Release

Requirements: JDK 21, Android SDK (`compileSdk 37`, `targetSdk 36`, `minSdk 31`), Capacitor dependencies installed.

### Debug Builds

- **Official Realm (App Link)**: Register the Android App Link, publish `/.well-known/assetlinks.json` for your debug certificate/package (default debug package `ai.nimi.apps.zhiyu.dev`), set `NIMI_ANDROID_CLIENT_ID` and HTTPS `NIMI_ANDROID_REDIRECT_URI` (and optional `NIMI_ANDROID_PACKAGE_NAME`), then run `pnpm --filter @nimiplatform/zhiyu dev:mobile`.
- **Local Realm maintainer debugging (`android-dev-scheme`)**: Register the local `android-dev-scheme` source (`ai.nimi.apps.zhiyu.dev:/oauth/callback`, client `nimi.zhiyu.android.dev`, debug signing fingerprint) in your local Realm Registry, forward ports over USB, and launch:

```bash
adb -d reverse tcp:3000 tcp:3000
adb -d reverse tcp:3002 tcp:3002
pnpm --filter @nimiplatform/zhiyu dev:mobile -- --realm local
```

USB port forwarding handles local login and Realm signaling only. AI and file channels connect directly between the phone and PC Runtime. Keep `loggingBehavior: 'none'` in Capacitor config so login parameters are not logged. Backgrounding closes the active Runtime connection without replaying requests on resume.

### Release APK Build

Set `NIMI_ANDROID_PACKAGE_NAME`, `NIMI_ANDROID_CLIENT_ID`, `NIMI_ANDROID_REALM_ENVIRONMENT_ID`, `NIMI_ANDROID_REALM_URL`, `NIMI_ANDROID_OFFICIAL_WEB_URL`, `NIMI_ANDROID_REDIRECT_URI`, incrementing `NIMI_ANDROID_VERSION_CODE`, and signing variables (`NIMI_ANDROID_KEYSTORE`, `NIMI_ANDROID_STORE_PASSWORD`, `NIMI_ANDROID_KEY_ALIAS`, `NIMI_ANDROID_KEY_PASSWORD`), then run:

```bash
pnpm --filter @nimiplatform/zhiyu build:android:release
```

This builds the mobile renderer, syncs Capacitor, and outputs `android/app/build/outputs/apk/release/app-release.apk`. Run `pnpm --filter @nimiplatform/zhiyu sync:android` when switching back to debug configuration so release assets are not carried over.

## Standalone Directory Builds

If testing Zhiyu outside this monorepo checkout, copy the source (excluding `node_modules`, build directories, and `.env*.local`), replace `workspace:*` entries in `package.json` with compatible published `@nimiplatform/sdk`, `@nimiplatform/kit`, `@nimiplatform/app-shell`, and `@nimiplatform/app-tools` versions (or local `.tgz` overrides including matching native optional packages), and run `pnpm install`. Zhiyu is hand-authored and does not use scaffold `init` or `sync`.
