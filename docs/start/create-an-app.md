<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-001a"],"sources":["app-tools/bin/nimi-app.mjs","app-tools/package.json","app-tools/lib/app-scaffold.mjs","app-tools/templates/default-starter/src/main.ts","app-tools/templates/default-starter/index.html","app-tools/scripts/dev-shell.mjs"]} -->

# Get your first reply in a Nimi app

Start with a working text box. Send a question to a model you choose in Nimi Center and watch the answer appear. You can do this without editing any source files or putting a provider key in the app.

Prefer to let your AI coding agent scaffold, configure, and build your first app from a product description? Use [Develop a Nimi App with AI — Create a new App](/start/develop-with-ai#create). Follow the steps below to run the minimal starter manually.

**Before you start**, [set up your environment](/start/install) (Node.js 24.24+, pnpm 10.34.9, a compatible Nimi Home with Developer Mode enabled, and a prepared text model).

Already have a repository? [Adopt your project](/build/#adopt). To run the complete notes app, [start from the example](/start/hello-nimi-notes).

## 1. Create a project

In an interactive terminal, start in a directory where you can create a new folder.

```bash
pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app create --dir hello-nimi --carrier managed-web,web
```

The wizard asks for the app ID, initial version, display name, package name and author. Use the suggested values for a local experiment or choose your own. Review the preview and enter **`y`** at **Create this App?** to write the files. (Note: passing `--version` to `create` sets **your app's version**; select the CLI version via `--package`.)

The starter includes both a desktop window (`managed-web`) and a browser entry (`web`). Run the desktop version first.

## 2. Install and check the starter

```bash
cd hello-nimi
pnpm install
pnpm run init
pnpm run sync
pnpm run check
```

Run `init` before changing the generated files. It adds project guidance and release workflows. `sync` refreshes the managed files. When `check` passes, your manifest, source and dependencies are ready for the next step.

## 3. Ask a question

Keep Home open and run this from the project directory.

```bash
pnpm dev
```

1. In the app window, select **Set up** if it appears. In Nimi Center, choose an available text model for **Main Model** (`main`). If you already see **Send**, a model is selected.
2. Enter **Give me a short title for a talk about urban gardens.**
3. Select **Send**. Watch for text to appear below the input. A complete reply without an error confirms the call worked.

**Your first app is running.** Open Nimi Center from the edge of the window and select another compatible model, if available. Ask the same question again. The app code stays the same.

If the window never opens, [check Home and registration](/start/troubleshooting#launch). If you can select a model but get an error on Send, [check the model](/start/troubleshooting#model).

## What to change next

- [Read the starter code](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/src/main.ts). `waitForNimiShell()` finds the shell, and the active `shell.scope.client` streams the reply. [See how the SDK call works](/sdk/first-ai-call).
- [Build a notes feature](/start/hello-nimi-notes) with cancellation, explicit saves and a list that survives reopening.
- [Try the browser entry](/start/connect-web-app#local) from the same project.

## Source Basis

- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`app-tools/lib/app-scaffold.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-scaffold.mjs)
- [`app-tools/templates/default-starter/src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/src/main.ts)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/templates/default-starter/index.html`](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/index.html)
- [`app-tools/scripts/dev-shell.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/scripts/dev-shell.mjs)
