# Kit Auth

## What It Is
Official account authentication keeps Web Account Auth for Realm-owned browser sessions separate from Desktop Browser Auth Gate for Runtime-owned OAuth attempts. Ordinary ecosystem Apps use `@nimiplatform/app-shell` rather than Kit auth.

## Public Surfaces
- `@nimiplatform/kit/auth`
- `@nimiplatform/kit/auth/shell`
- `@nimiplatform/kit/auth/styles.css`
- `@nimiplatform/kit/auth/particle-background` exports the optional motion-aware background for hosts that install `three` and `simplex-noise`.
- Current surfaces:
  - `headless`: active
  - `ui`: active
  - `runtime`: none
  - `realm`: none

The default install includes the React i18next adapter used by the sign-in views. Hosts that omit optional dependencies can supply their own compatible adapter.

## When To Use It
- Use `WebAccountAuthPage` with `WebAccountAuthAdapter` for Web email, OTP, password, two-factor, and provider interaction. The adapter must request Realm's browser-session response and expose no token persistence.
- Use `DesktopBrowserAuthGate` with `ShellOAuthCodeBridge` and `DesktopBrowserAuthRuntimeBroker` for Desktop. It has no credential methods and no bearer projection.
- Custom OAuth bridge callers must supply `expectedState` from the current
  attempt. The host ignores unrelated callbacks without consuming its listener;
  receiving a matching callback does not establish successful account login.

## What Stays Outside
- Realm identity, cookie, and authorization truth; Runtime login-attempt, code-exchange, refresh, and local token custody.
- App-local auth store wiring.
- Direct Electron/Tauri auth imports.
- Independent token systems outside `ui`.

## Current Consumers
- `web` consumes Web Account Auth.
- `desktop` consumes Desktop Browser Auth Gate.

## Verification
- `pnpm --filter @nimiplatform/kit build`
- `pnpm check:nimi-kit`
