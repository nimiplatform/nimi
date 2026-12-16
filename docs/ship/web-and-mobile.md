<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.hosted-web-publication","rule.nimi.platform.app-ecosystem.hosted-web-preview-sandbox","rule.nimi.platform.remote-clients.web-registration","rule.nimi.platform.remote-clients.android-registration"],"sources":["app-tools/README.md","app-tools/lib/hosted-web-release.mjs","apps/hosted-web/README.md","examples/remote-runtime-web/README.md"]} -->

# Release a web or Android app

Your browser and Android editions can ship independently of the desktop package. Users need an authorized direct connection to the primary PC for Nimi AI. Test sign-in and a real request from the target device.

| You have | Choose | Who runs it |
| --- | --- | --- |
| A static site | [Hosted Web](#hosted) | You release a static bundle. Nimi handles the domain and hosting. |
| A website with its own accounts | [Your HTTPS origin](#self-hosted) | You run the site and backend and connect users to Nimi. |
| An Android app | [Signed package and App Link](#android) | You build, sign and distribute the app. |

## 1. Publish a static site with Hosted Web {#hosted}

After approval and publication, users can open `https://<slug>.nimi.xyz` from your listing at `https://nimi.ai/apps/<slug>`. You need no Cloudflare account or DNS setup. You still run any backend your product requires.

If your site has useful features before sign-in, implement `guest-preview`. For example, let visitors try a local drawing canvas and ask them to connect when they request generation. Guests have no `shell.scope` for Nimi AI or Nimi-managed storage.

### Prepare and Build a Hosted Web Release

1. Choose a permanent **`public_slug`** and add it to `nimi.app.yaml` (`carriers` must include `web`).
2. Run `pnpm exec nimi-app sync` and commit the generated `.github/workflows/nimi-web-release.yml`.
3. Verify the release build locally before tagging:

```bash
NIMI_WEB_VERSION=0.1.0 NIMI_WEB_ARCHIVE=nimi-web-0.1.0.zip \
  pnpm exec vite build --mode web-release
```

App Tools emits `nimi-web-bundle.json` containing the canonical `shell_bootstrap` metadata and verifies archive rules:

- App ZIP32 archives are immutable and **must not** contain `__nimi/**` or `_releases/**/*.html` paths.
- Do not bundle `@nimiplatform/app-shell/runtime` into the web output directory (defaults to `dist/renderer`; `dist-web` is used only for hybrid `native` + `web` Apps). The Hosted Web Worker (`apps/hosted-web`) injects `<script type="application/json" id="nimi-shell-bootstrap">`, optional blocking `/__nimi/shell/<version>/shell-preload.js` (for `pc-app-tunnel` releases), and `/__nimi/shell/<version>/shell.js` via Cloudflare `HTMLRewriter` at the edge while lazy-loading `agent-center.js` on demand.
- In CI, `.github/workflows/nimi-web-release.yml` runs `build:web:release` (falling back to `build:release`) and does **not** require `NIMI_REPOSITORY_ADMIN_TOKEN` (that secret is only used by desktop `nimi-app-release.yml` releases).

### Submit for review and verify the published app

Check [publisher settings](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md#publishing-on-github) for tag protection, immutable releases and permission for the workflow to read repository settings.

1. Enable **Release immutability** in GitHub Settings and add a tag ruleset protecting `web-v*` against updates and deletions.
2. Push an annotated tag matching strict `web-vX.Y.Z` (major.minor.patch, no extra prerelease suffix):

```bash
git tag -a web-v0.1.0 -m "Hosted Web 0.1.0"
git push origin web-v0.1.0
```

3. Submit the release and hosted source together to the [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry#remote-application-sources).
4. Once approved and synced, your App serves from `https://<slug>.nimi.xyz`. When a **published** Hosted Web App needs to render untrusted HTML content previews (such as generated HTML snippets), load them inside the cookie-free `https://sandbox.nimi.xyz/frame` iframe over `postMessage` (`nimi:sandbox-ready` -> `nimi:sandbox-render`); the sandbox has zero Cloudflare D1/R2 access and keeps production coordination cookies (`__Host-nimi_rc`) isolated (it is not a staging URL for unapproved app bundles).

Open the production URL and check sign-in, connection and a real task. If you offer a guest preview, try the features that work without a Nimi connection while signed out first, then connect to the primary PC and verify the AI action. See [remote access](/start/connect-web-app) for consent and elevated access.

### Roll back or suspend a release

- **Explicit version switching**: Once published, an active Hosted Web version continues serving from its applied Cloudflare R2/D1 state until an explicit update, rollback, or suspension is applied.
- **Suspension vs. directory hiding**: Hiding an App from the public Storefront directory is separate from suspension. When an App or Web source is explicitly suspended, the edge Worker blocks new page and script requests before cache reads while retaining only existing coordination cleanup routes.
- **Rollback**: Maintainers can roll back to any retained approved release compatible with current platform policy. Before shipping breaking storage format changes, verify older versions tolerate or cleanly reject newer documents.

## 2. Keep your existing HTTPS site {#self-hosted}

If you run an existing website on your own domain with its own user accounts (following [`examples/remote-runtime-web/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web)):

- **Admitted Registry source**: Register your exact production HTTPS origin, same-origin callback URI, canonical App ID, and client ID in the Registry (separate from any development origin).
- **Browser-trusted HTTPS**: Serve your site over valid TLS. Never ask users to bypass certificate warnings.
- **Narrow server role**: Your backend handles only your own account sessions and bounded Nimi sign-in/signaling coordination (`accountBinding`). Never proxy AI payloads or store Runtime/provider credentials on your website server.
- **Direct browser-to-PC traffic**: AI prompts, responses, and files travel directly over WebRTC between the browser and the user's primary PC Runtime.

## 3. Ship a signed Android package {#android}

Nimi does not run an App Tools APK build or Play Store submission pipeline—Android packaging, signing, and store publishing remain **App-owned**.

When shipping an Android 12+ Capacitor App using `@nimiplatform/app-shell/mobile`:

1. **Use `android-app-link` exclusively**: Production and public builds must use an OS-verified HTTPS App Link backed by `/.well-known/assetlinks.json` containing your **release** signing certificate fingerprint. Never ship `android-dev-scheme` (rejected by official Realm and the public Registry).
2. **Register the production Android source**: Admit your exact release package name, release signing certificate digest, HTTPS callback URI, and client ID in the Registry.
3. **Keep bridge logging off**: Leave `loggingBehavior: 'none'` in `capacitor.config.ts` so OAuth callback parameters never enter Android logs.
4. **Build and sign with your own Gradle pipeline**: See `build:android:release` in [`apps/zhiyu/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md#release-apk-build) for a reference env-var and keystore setup.
5. **Verify on a physical device**: Validate official-Realm App Link sign-in/callback, direct WebRTC peer connection over real networks, a live capability round-trip, background/foreground lifecycle recovery, and PC Home pause/revoke before releasing.

## Source Basis

- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`app-tools/lib/hosted-web-release.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/hosted-web-release.mjs)
- [`apps/hosted-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/hosted-web/README.md)
- [`examples/remote-runtime-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/examples/remote-runtime-web/README.md)
- [`apps/zhiyu/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md)
- [`.nimi/spec/platform/hosted-web.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/hosted-web.authority.yaml)
- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
