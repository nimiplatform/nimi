# Web AGENTS.md

## Scope
- Applies to `apps/web/**`.
- `apps/web` owns Nimi's trusted browser account and production portal integration surface on `https://nimi.ai`: authentication (`/login`, `/register`, `/account/recovery`, `/account/2fa`, `/account/oauth/callback`), Nimi Home Web (`/account/*`: overview, published App access status, authorized Realm World and Character exploration, profile, friendship and privacy management, account security, sessions and data, PC-issued primary Runtime binding confirmation, and verified owner management at `/account/runtime` and `/account/connect`), edge routing (`public/_worker.js`), `APP_HOST` Storefront v2 catalog bindings (`/.well-known/nimi-apps*`), and final Cloudflare Pages composition, verification, and rollback.
- Long-term public website authoring and official `docs.nimi.ai` authoring belong to `nimi-creative`. `apps/web` receives versioned, reviewed static public Web artifacts from `nimi-creative` for `nimi.ai` composition. Legacy `apps/web/src/landing/**` and public `apps/web/src/pages/**` remain only as transition fallbacks until final production cutover and retirement—do not author new public landing features here or re-couple `src/auth/**` or `src/explore/**` to `src/landing/**`.

## Hard Boundaries
- Keep trusted account and exploration code (`src/auth/**`, `src/explore/**`) decoupled from `src/landing/**` and legacy public `src/pages/**`; shared primitives for account surfaces belong in `src/shared/**`.
- Web must not import Desktop renderer or package surfaces, `@renderer/*`, `@runtime/*`, `@desktop-public/*`, `@tauri-apps/*`, Runtime-private code, local-file behavior, native IPC, or Desktop CORS bypasses.
- Use `@nimiplatform/kit` and public typed SDK/Realm surfaces. Web account UI submits credential interactions to Realm but owns neither account truth nor bearer custody.
- Never allow external public-site artifacts to overwrite `_worker.js`, `_headers`, `_routes.json`, account/auth routes, `/.well-known/nimi-apps*`, or OAuth callback/origin policies. Do not execute untrusted build scripts inside release environments holding production credentials.
- Do not restore Web Shell, hash-shell routing, Desktop adapters, feeds, public social discovery, or chat routes. Authenticated friendship management consumes the existing Realm graph and privacy projections.

## Retrieval Defaults
- Start with the affected account/edge route or composition script. For account behavior, follow the Web adapter and its public Kit/SDK contract. Inspect an upstream owner when a concrete dependency, contract question, or failure points there. Web implementation uses public interfaces only.

## Verification Commands
- TypeScript changes: run the directly affected tests and `pnpm --filter @nimiplatform/web typecheck`.
- Shared routing, account adapters, edge worker, or composition changes: run `pnpm --filter @nimiplatform/web test`.
- Bundling, assets, dependencies, or release preparation: run `pnpm --filter @nimiplatform/web build`; it already includes typecheck.
- When the task includes visual or interaction acceptance, inspect the affected Web route; static checks alone do not establish that result.
