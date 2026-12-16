<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.scaffold-web-carrier","rule.nimi.platform.app-ecosystem.mobile-development-entry"],"sources":["app-tools/package.json","app-tools/README.md"]} -->

# Build an app with the user's AI

Imagine adding **Summarize** to a note editor. Your app decides which text to send and where the result goes. The user chooses an available model in Nimi Center. You can keep your editor, accounts and storage, and leave provider credentials with Nimi.

## Start from your project state

The recommended way to create or adapt a Nimi App is through your daily AI coding agent using [Develop a Nimi App with AI](/start/develop-with-ai). Every underlying contract and manual step remains open in these docs.

| Project state | Recommended AI prompt | Manual path | What to look for |
| --- | --- | --- | --- |
| **I have a new idea** | [Create a new Nimi App](/start/develop-with-ai#create) | [Check setup](/start/install) & [get a first reply](/start/create-an-app) | Send a real request and see a model reply arrive in the window. |
| **I have an existing project** | [Assess fit (read-only)](/start/develop-with-ai#audit) → [Adapt it](/start/develop-with-ai#adapt) | [Connect an existing app](/build/#adopt) | Run the same user task before and after connecting Nimi while keeping your product intact. |
| **I have a working starter** | [Add features or integrations](/start/develop-with-ai#iterate) | [Run Hello Nimi Notes](/start/hello-nimi-notes) | Stream a summary, cancel an attempt, save a complete result, and reopen it. |
| **I have a Nimi App to extend, debug, or ship** | [Extend](/start/develop-with-ai#iterate) · [Diagnose](/start/develop-with-ai#troubleshoot) · [Ship](/start/develop-with-ai#ship) | [SDK](/sdk/) · [Integrations](/runtime/integrations) · [Ship](/ship/) | Verify each declared capability, permission, and user journey end-to-end. |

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
