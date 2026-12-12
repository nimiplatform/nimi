# `@nimiplatform/app-shell`

Zero-framework, zero-Kit precompiled Shadow DOM platform shell for Nimi Apps across Hosted Web, Desktop (`managed-web` & `native`), and Android Capacitor.

## Subpaths (Strict 3-Subpath Contract)

- `@nimiplatform/app-shell` — Runtime-free (<2 KB) accessor (`getNimiShell()`, `waitForNimiShell()`) and TypeScript/DOM/JSX contracts only. Never bundles Shadow DOM runtime or calls `customElements.define`.
- `@nimiplatform/app-shell/runtime` — Full Shadow DOM Custom Elements (`<nimi-shell>`, `<nimi-status-pill>`, `<nimi-model-pill slot-id="...">`), zero-Kit headless session & Electron renderer IPC bridge, and precompiled browser bundles (`dist/browser/{shell.js,shell-preload.js,manifest.json}`).
- `@nimiplatform/app-shell/mobile` — Android 12+ Capacitor session adapter (`createMobileNimiAppSession`) and native `NimiAppAccess` Android plugin (`android/`).

## Custom Elements

- `<nimi-shell>` — Singleton Shadow DOM orchestrator and portal root.
- `<nimi-status-pill variant="pill|compact|icon" align="start|end">` — Account, PC connection status, and model drawer trigger. Automatically suppresses `<nimi-shell>`'s floating corner dock when connected.
- `<nimi-model-pill slot-id="<id>">` — Displays the active model, its source (`Local` / `Local Service` / `Cloud`), and the verification state for Local and Local Service models. Click to open the model drawer. Cloud choices show whether a model was found on refresh or entered manually. Always uses `slot-id` (never HTML `slot`).

## Host CSS Custom Properties

- `--nimi-shell-tone`: `light | dark | auto`
- `--nimi-shell-accent`: `<color>` (default `#1476D4`; foreground text is computed dynamically to guarantee WCAG AA >= 4.5:1 contrast)
- `--nimi-shell-radius`: `<length>` (default `12px`)
- `--nimi-shell-z-index`: `<integer>` (default `2147483000`)
