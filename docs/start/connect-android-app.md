<!-- nimi-docs: {"authority":["rule.nimi.platform.remote-clients.android-registration","rule.nimi.platform.remote-clients.android-development","rule.nimi.platform.ui-design-system.android-app-session","rule.nimi.zhiyu.local-partner-surface.android-entry","rule.nimi.platform.app-ecosystem.mobile-development-entry"],"sources":["packages/app-shell/src/mobile.ts","packages/app-shell/android","apps/zhiyu/src/mobile/main.tsx","apps/zhiyu/capacitor.config.ts","apps/zhiyu/android","app-tools/lib/mobile-development.mjs","examples/remote-runtime-mobile/README.md"]} -->

# Connect an Android app to the user's PC

For example, your mobile editor can ask a model on the user's primary PC to summarize a paragraph, then place the summary back in the editor. The phone connects directly over WebRTC. Keep the user's draft if the connection drops and let them decide whether to send again.

## Before you start

- Use an existing Android 12+ (`minSdk 31`) Capacitor 8 project with JDK 21, Android SDK, [matching Nimi dependencies](/start/install#packages) and `@capacitor/core@^8`, `@capacitor/app@^8`, `@capacitor/browser@^8`.
- Connect with `@nimiplatform/app-shell/mobile` and its native `NimiAppAccess` plugin. Sign in to Nimi Home and enable remote access on the primary PC.
- You own Gradle setup, signing, installation and distribution. App Tools has no `create --carrier mobile` template or APK release process. iOS requires a separate adapter.

## 1. Declare `mobile` in `nimi.app.yaml`

Add `mobile` to `carriers` and point `local_development.mobile.command` to your Android dev script:

```yaml
schema_version: 2
app_id: com.example.companion
profile: standalone
manifest_role: submitted-input
carriers:
  - mobile
locales:
  en:
    display_name: My Companion
    summary: Summarize notes using a model configured on your PC.
app_access: [runtime.consume]
ai_slots:
  - slot_id: main
    capability_contract: text.generate
    label: Note summary
    required: true
storage_policy:
  kind: nimi-mediated-default
local_development:
  mobile:
    command: pnpm run dev:android
```

Running `pnpm exec nimi-app dev --platform mobile` delegates directly to `local_development.mobile.command`. Desktop-only flags (`--resume`, registration selectors, CDP flags) do not apply.

## 2. Choose how sign-in returns to your app

Ordinary Android debug builds default to the **official Realm** with an OS-verified **HTTPS App Link** (`android-app-link`) using your debug package name and debug signing certificate—you do not need a release keystore just to test against official Realm. Reserve `android-dev-scheme` strictly for explicit `--realm local` maintainer environments.

| Mode | Callback Carrier | Requirements |
| --- | --- | --- |
| Default (official Realm, debug or release builds) | `android-app-link` | Admitted package name and signing fingerprint (debug or release), HTTPS callback URI, `/.well-known/assetlinks.json` published on your domain, and OS-verified App Link |
| Explicit `--realm local` | `android-dev-scheme` | Debug build, registered package name and signing fingerprint, exact private-use URI scheme, and a non-production local Realm + local Registry |

Security boundaries enforced by `@nimiplatform/app-shell/mobile` and Realm:

- `android-dev-scheme` cannot prove domain ownership, so the official production Realm and public Registry always reject it.
- Both carriers run the official system-browser OAuth flow with PKCE/state validation and enforce the same `app_access` permission snapshot as Web.

## 3. Wire up `@nimiplatform/app-shell/mobile` and `NimiAppAccess`

In an existing Capacitor 8 Android project:

1. Install `@nimiplatform/app-shell`, `@nimiplatform/sdk`, and Capacitor peers (`@capacitor/core`, `@capacitor/app`, `@capacitor/browser`).
2. Configure matching admitted client and Realm settings in `capacitor.config.ts` (`plugins.NimiAppAccess`) with `loggingBehavior: 'none'` so OAuth callback parameters never leak into Android system logs:

```ts
// capacitor.config.ts
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.example.companion',
  appName: 'My Companion',
  webDir: 'dist-mobile',
  loggingBehavior: 'none',
  server: { androidScheme: 'https' },
  plugins: {
    NimiAppAccess: {
      realmBaseUrl: 'https://realm.nimi.ai',
      clientId: 'com.example.companion.android',
      redirectUri: 'https://companion.example.com/oauth/callback',
    },
  },
};

export default config;
```

3. After building the web assets in `dist-mobile`, run `npx cap sync android` to copy the configuration and register the bundled `NimiAppAccessPlugin.java` in the Android project. Sync again after changing the configuration.
4. Once `document.body` exists, create the session with `createMobileNimiAppSession` from `@nimiplatform/app-shell/mobile` (matching the exact `capacitor.config.ts` values) and attach it to `<nimi-shell>`:

```ts
// src/mobile/main.tsx
import { createMobileNimiAppSession } from '@nimiplatform/app-shell/mobile';

const session = createMobileNimiAppSession({
  appId: 'com.example.companion',
  clientId: 'com.example.companion.android',
  realmEnvironmentId: 'production',
  realmBaseUrl: 'https://realm.nimi.ai',
  officialWebBaseUrl: 'https://nimi.ai',
  redirectUri: 'https://companion.example.com/oauth/callback',
});

const shell = document.querySelector('nimi-shell') ?? document.createElement('nimi-shell');
shell.attachSession(session, { autoStart: false });
if (!shell.isConnected) document.body.appendChild(shell);
await session.start();
```

Sign-in and the PC connection may still be pending when the session starts. Check `shell.scope` before each action. If it is null, call `shell.openCenter({ section: 'account' })` and wait for the user to connect before using `scope.client`. See [App Shell](/build/app-shell).

At runtime, `NimiAppAccess` verifies the installed package name, signing certificate digest, and configured callback carrier.

For a complete multi-carrier Capacitor reference sharing one React renderer across Desktop, Web, and Android, inspect [`apps/zhiyu`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md) in the monorepo—specifically [`apps/zhiyu/mobile-config.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/mobile-config.ts), [`apps/zhiyu/capacitor.config.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/capacitor.config.ts), [`apps/zhiyu/src/mobile/main.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/mobile/main.tsx), and [`apps/zhiyu/src/production/remote-entry.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/production/remote-entry.tsx).

## 4. Mobile lifecycle and device testing

Mobile connections enforce strict backgrounding and isolation rules:

- **Backgrounding closes the active peer**: Moving the App to the background disconnects the active WebRTC Runtime connection.
- **Foregrounding rechecks without replay**: Returning to the foreground revalidates identity before reconnecting; it never auto-replays messages or resumes interrupted streams.
- **Independent sign-out**: Signing out on Android clears only this mobile App's session and leaves PC Nimi Home signed in.
- **On-device testing**: Test the sign-in callback, direct peer connection, a live capability call, background/foreground recovery, and Home pause/revoke on a physical Android 12+ device. When testing against a local Realm over USB (`adb -d reverse`), remember that USB forwarding covers only login/signaling—AI streams and files still travel over direct phone-to-PC WebRTC.

## 5. Optional React Native byte-carrier adapter

If you are building a **React Native** app rather than Capacitor, [`examples/remote-runtime-mobile/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-mobile) provides an optional `react-native-webrtc` byte-carrier adapter (`createReactNativeRuntimePeer`) you can pass as `peerFactory` to `connectRemoteRuntime` from `@nimiplatform/sdk/runtime/remote`.

Unlike `@nimiplatform/app-shell/mobile`, this adapter is a low-level transport bridge only:

- You must natively link both `react-native-get-random-values` and `react-native-webrtc` (cannot run in Expo Go or a browser preview).
- You must build your own native system-browser OAuth login and `android-app-link` callback handling matching an admitted Registry source.

## Source Basis

- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
- [`.nimi/spec/platform/ui-design-system.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/ui-design-system.authority.yaml)
- [`.nimi/spec/zhiyu/local-partner-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/zhiyu/local-partner-surface.authority.yaml)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`packages/app-shell/src/mobile.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/mobile.ts)
- [`packages/app-shell/android`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/android)
- [`apps/zhiyu/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md)
- [`apps/zhiyu/src/mobile/main.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/mobile/main.tsx)
- [`apps/zhiyu/capacitor.config.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/capacitor.config.ts)
- [`app-tools/lib/mobile-development.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/mobile-development.mjs)
- [`examples/remote-runtime-mobile/README.md`](https://github.com/nimiplatform/nimi/blob/main/examples/remote-runtime-mobile/README.md)
