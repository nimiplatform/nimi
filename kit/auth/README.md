# Kit Auth

For an independent Nimi App, mount `<nimi-shell>` and use [App Shell](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md) to sign in and connect. The components here implement the official Nimi Web and Desktop sign-in flows.

## Choose the official entry

| Host | UI and adapter | What completes sign-in |
| --- | --- | --- |
| Web | `WebAccountAuthPage` with `WebAccountAuthAdapter` for email, OTP, password, two-factor and provider interactions | Request Realm's browser-session response. Realm manages cookies and authorization. Keep bearer tokens out of the browser store. |
| Desktop | `DesktopBrowserAuthGate` with `ShellOAuthCodeBridge` and `DesktopBrowserAuthRuntimeBroker` | Send the user to the browser. Runtime manages the login attempt, exchanges the code, refreshes the session and stores tokens. The gate only observes the outcome. |

Supply `expectedState` from the active attempt to a custom OAuth bridge. Unrelated callbacks leave the listener available. After a matching callback, wait for the Runtime result before showing the user as signed in.

## Imports

Use `@nimiplatform/kit/auth`, `@nimiplatform/kit/auth/shell` and `@nimiplatform/kit/auth/styles.css`. Provide `react-i18next` for the React sign-in views. To customize the sign-in background, pass a render function through the optional `background` prop.

The host supplies App-specific store bindings and any Electron integration. Keep those imports outside the shared views.

## Verification

- `pnpm --filter @nimiplatform/kit build`
- `pnpm check:nimi-kit`
