<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.scaffold-web-carrier","rule.nimi.platform.app-ecosystem.mobile-development-entry"],"sources":["app-tools/package.json","app-tools/README.md"]} -->

# Build an app with the user's AI

Imagine adding **Summarize** to a note editor. Your app decides which text to send and where the result goes. The user chooses an available model in Nimi Center. You can keep your editor, accounts and storage, and leave provider credentials with Nimi.

## Start from what you have

| Starting point | Next step | What to look for |
| --- | --- | --- |
| A new idea | [Check your setup](/start/install) and [create a desktop app](/start/create-an-app) | Type a question and see a real reply arrive in the window. |
| An existing repository | [Connect one feature](/build/#adopt) | Run the same user task before and after connecting Nimi. Keep the output usable in your app. |
| A working starter | [Run Hello Nimi Notes](/start/hello-nimi-notes) | Stream a summary, cancel an attempt, save a complete result and reopen it. |
| A Nimi app with a new requirement | [Choose a capability](/sdk/) or [connect to other apps](/runtime/integrations) | Find the operation, required access and result your feature needs. |

For a first desktop app, start with **`managed-web`**. Nimi runs your frontend in a sandboxed desktop window. You can use plain TypeScript or your existing UI framework. You do not need to compile Nimi or maintain an Electron main process.

## Where will people use your app?

A **carrier** is the environment that runs your app. Declare one or more in `nimi.app.yaml`.

- **Desktop.** Choose `managed-web` for a static frontend, or `native` if your app needs its own Electron host, native modules or local helper processes. [Compare desktop packages](/ship/desktop).
- **Browser.** Add `web` to test the same project in a browser. [Connect a Web app](/start/connect-web-app) to the user's primary PC, then choose Hosted Web or your own HTTPS site.
- **Android.** Connect an [existing Capacitor app](/start/connect-android-app) using `mobile`. You keep your Android build and signing process.

Web and Android clients need an authorized direct connection to the primary PC for Nimi AI. For a browser demo, you can let visitors try features that work without a connection before they sign in.

[Compare all carriers](/build/#carriers) · [Troubleshoot a first run](/start/troubleshooting) · [Prepare a release](/ship/)

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
