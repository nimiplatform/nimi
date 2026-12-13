<!-- nimi-docs: {"authority":["rule.nimi.platform.governance-release.p-gov-026-positioning","rule.nimi.platform.app-ecosystem.p-scaf-001a"],"sources":["app-tools/package.json","packages/app-shell/package.json","config/published-installers.json","sdks/typescript/package.json","kit/package.json","sdks/typescript/adapters/vercel-ai/package.json","app-tools/scripts/dev-shell.mjs","apps/desktop/src-electron/local-development-plan.ts"]} -->

# Set up your computer for app development

You can build a standalone app in its own repository. A live desktop reply needs a compatible Nimi Home, a model that can generate text and the JavaScript tools below.

## Check Nimi Home first

**Apps with `schema_version: 2` require Nimi Home `0.3.0-rc.1` or later for desktop development.** Check the version on the [download page](https://nimi.ai/download) before installing. Beta `0.2.5-rc.16` predates this support. If you only have that version, you can [create and check a project](/start/create-an-app) now, then launch it once a compatible installer is published or with a source host (`pnpm dev:desktop` in [`LOCAL_DEVELOPMENT.md`](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md)).

The desktop installer supports Apple Silicon Macs running macOS 26.0+ and Windows x64 build 10.0.19041 or later.

1. Open Nimi Home. Sign in to your Nimi account in the system browser and return to Home.
2. In **AI Capabilities**, [prepare a text model](/desktop/local-ai). For local generation, check that the engine and model files are ready. For cloud generation, configure and test a connection. The provider receives the text you send and may charge for requests.
3. Turn on **Settings → Developer Mode** and keep Home open. This lets Home register and launch the local project when you run `pnpm dev`.

Home manages your available models. In the app, Nimi Center lets you choose which compatible model handles each feature.

## Check Node.js and pnpm

```bash
node --version
pnpm --version
```

Use Node.js `>=24.24.0 <25.0.0` and pnpm `10.34.9`. Only [Android projects](/start/connect-android-app) also need JDK 21 and the Android SDK (Android 12+, API 31).

**Ready?** [Create a new app](/start/create-an-app) or [connect an existing project](/build/#adopt).

## Package versions for existing projects {#packages}

New projects get the package ranges from App Tools. To check an existing project, run `pnpm list --depth 0` in its root and compare with the versions used in these guides.

| Package | Version |
| --- | --- |
| `@nimiplatform/app-tools` | `0.17.0` |
| `@nimiplatform/app-shell`, `@nimiplatform/sdk` | `0.26.0` |
| `@nimiplatform/nimi-coding` | `0.7.1` |
| `@nimiplatform/kit` | `0.26.0` |
| `@nimiplatform/sdk-adapter-vercel-ai` | `0.10.0` |

Install Nimi Coding as a project development dependency for initialization and checks. Use Kit for a native Electron host or when you choose its UI components. The Vercel adapter is optional and targets AI SDK 7.

Keep `pnpm-lock.yaml` in version control. After editing dependency ranges, run `pnpm install` and `pnpm exec nimi-app check`. If an older template generated a v1 manifest, [migrate the project](/build/#upgrade). The `--version` option on `create` sets **your app's version**. Select the CLI version in the `--package` argument.

::: details Testing local package archives
For an unpublished build, use complete package archives in the standalone project's `pnpm-workspace.yaml`. Adjust the paths and filenames to your builds.

```yaml
packages:
  - .
overrides:
  '@nimiplatform/app-tools': file:../nimi-packages/nimiplatform-app-tools-0.17.0.tgz
  '@nimiplatform/app-shell': file:../nimi-packages/nimiplatform-app-shell-0.26.0.tgz
  '@nimiplatform/sdk': file:../nimi-packages/nimiplatform-sdk-0.26.0.tgz
```

For a native host, include the matching Kit and platform-specific protected-local archives. Rerun `pnpm install` after changing archives. You can develop and test a local `pack --target <target> --production` with overrides. Restore registry dependencies before production checks, production builds, Storefront validation or Hosted Web release builds.
:::

[Diagnose setup problems](/start/troubleshooting)

## Source Basis

- [`config/published-installers.json`](https://github.com/nimiplatform/nimi/blob/main/config/published-installers.json)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`packages/app-shell/package.json`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/package.json)
- [`sdks/typescript/package.json`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/package.json)
- [`kit/package.json`](https://github.com/nimiplatform/nimi/blob/main/kit/package.json)
- [`sdks/typescript/adapters/vercel-ai/package.json`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/adapters/vercel-ai/package.json)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`LOCAL_DEVELOPMENT.md`](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md)
- [`.nimi/spec/platform/governance-release.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/governance-release.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/scripts/dev-shell.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/scripts/dev-shell.mjs)
- [`apps/desktop/src-electron/local-development-plan.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/src-electron/local-development-plan.ts)
