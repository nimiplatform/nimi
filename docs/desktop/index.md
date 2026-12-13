<!-- nimi-docs: {"authority":["definition.nimi.platform.product-lifecycle.home-surface","rule.nimi.platform.product-lifecycle.p-web-005a","rule.nimi.platform.product-lifecycle.remote-runtime-management"],"sources":["apps/web/src/auth/account-center-model.ts","apps/web/README.md","apps/desktop/README.md"]} -->

# Get started with Nimi Home

Use Home to get a model ready, open an app and decide what can connect to your computer. Start on the computer that will run your AI.

## Get your first reply

1. [Download the desktop beta](https://nimi.ai/download) for an Apple Silicon Mac with macOS 26+ or a Windows x64 PC from build 10.0.19041.
2. Open **Nimi Home** and select **Sign In**. Complete sign-in and any two-factor verification in the system browser. Return to Home. Your password stays in the browser and the local Runtime keeps credentials in protected storage.
3. Open **AI Capabilities**. [Prepare a local text model or connect a cloud service](/desktop/local-ai). Cloud requests can send relevant context to the provider and incur charges.
4. Ask a short question on the Home screen. To keep talking to a particular companion, open [a companion conversation](/desktop/conversations) instead. Zhiyu and Avatar come with the desktop installer.

## What can I do on my computer?

| In Home | Try this |
| --- | --- |
| **Home and activity** | Resume a task, open an app notification in its original window or check service and hardware status. |
| **Apps** | Install a reviewed package from the catalog, import a local `.nimiapp` or [enable Developer Mode](/start/install) for a project you are building. Check what the app requests before installing it. |
| **AI Capabilities** | Reuse local models, cloud connectors and external executors. In a particular app, open Nimi Center to change which compatible model it uses. |
| **Connections & Access** | Review a request from another device, pause or revoke access, or allow a specific installed tunnel app to wake remotely. |
| **Integrations** | Choose which apps can perform which operations on a connection. You can withdraw one app’s permission while keeping the connection for the others. |

## What can I do in a browser?

Sign in to [Nimi Home Web](https://nimi.ai/account) to manage your profile, friends, privacy, security, sessions and account data. You can explore worlds and characters, [open published web apps](https://nimi.ai/account/apps) or [connect your primary computer](https://nimi.ai/account/connect).

When remote management is configured and approved in Desktop Home, [the Runtime page](https://nimi.ai/account/runtime) lets you inspect service status, pause or resume approved sources, adjust existing app model settings or stop Runtime. Closing the browser ends only that connection. **If you stop Runtime, restart it on the computer itself.**

An authorized web app runs at its own address. It needs an online primary PC and a network that allows a [direct connection](/platform/protocol) to use your PC’s AI. Access to a web app does not give it Home’s management permissions.

## Source Basis

- [`.nimi/spec/platform/product-lifecycle.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/product-lifecycle.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/desktop/shell-ui.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/shell-ui.authority.yaml)
- [`apps/web/src/auth/account-center-model.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/web/src/auth/account-center-model.ts)
- [`apps/web/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/web/README.md)
- [`apps/desktop/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/README.md)
