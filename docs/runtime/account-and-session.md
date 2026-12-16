<!-- nimi-docs: {"authority":["rule.nimi.runtime.remote-access.source-admission","rule.nimi.runtime.remote-access.primary-control"],"sources":["sdks/typescript/realm/runtime-client.ts","packages/app-shell/src/core/app-session.ts"]} -->

# Sign-in, offline use and remote access

A user can be signed in on the PC while a Web App is disconnected. Check `shell.snapshot.identity.status` for sign-in and `shell.scope` for an active Runtime connection before enabling an action. A previously trusted PC can keep working offline with prepared local resources. New online access needs valid Realm credentials.

Realm issues the account identity. On the PC, Runtime protects credentials, verifies local App sessions and accepts authorized WebRTC connections from Web and Android clients.

## Loopback OAuth and protected local sessions

Desktop Home never handles raw Realm access or refresh tokens in renderer code. Login runs through a loopback OAuth transaction coordinated by `RuntimeAccountService`:

```text
  Desktop Home            RuntimeAccountService         System Browser           Realm
       |                           |                          |                    |
       |-- BeginLogin ------------>|                          |                    |
       |<-- authUrl + txId --------|                          |                    |
       |-- open system browser ------------------------------>|                    |
       |                           |                          |-- Sign in / MFA -->|
       |                           |<-- loopback callback ----|<-- auth code ------|
       |                           |-- exchange code + store in SecretStore ------>|
       |<-- SessionActive event ---|                          |                    |
```

When Desktop Home launches a native or `managed-web` App, Runtime opens a supervised local session (`RuntimeAuthService.OpenLocalAppSession`) bound to the verified process/carrier:

- **Implicit Identity Derivation:** Runtime derives Account ID, App ID, and admitted `AppAccess` scopes from the verified peer—Apps never pass bearer tokens or self-declare scopes.
- **Session Lifecycle:** `@nimiplatform/app-shell` exposes separated `identity` and `runtime` connection states on `shell.snapshot` across Desktop, Web, and Android carriers without ever touching token bytes (lower-level native `NimiLocalAppClient` hosts also expose `auth.status()`).

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

export async function ensureSignedIn() {
  const shell = await waitForNimiShell();
  if (shell.snapshot.identity.status !== 'signed-in' || !shell.scope) {
    // Prompt the user to sign in or reconnect via Nimi Center.
    shell.openCenter({ section: 'account' });
    return null;
  }
  return shell.scope.client;
}
```

## Offline continuity and ambiguous refresh fencing

Runtime separates **trusted local sign-in custody** from **short-lived online Realm access/refresh tokens**:

- **Offline Operation:** If a signed-in PC goes offline or restarts after the online access token expires, Home stays signed in locally. Authorized local data, prepared Local Loadouts, and verified installed Apps (reusing their last verified official Registry approval for that exact installed target) keep working.
- **Pre-Dispatch Refresh Failure:** When background refresh fails before network dispatch (for example, offline), Runtime defers refresh and keeps recoverable refresh custody intact.
- **Ambiguous Refresh Fencing:** When a refresh outcome is uncertain (post-dispatch transport drop, Realm `503` verification outage, or crash recovery across a pre-refresh fence), Runtime immediately clears and fences the potentially rotated online tokens without replaying them, while preserving local sign-in identity. Online Realm and Remote Access calls report `online-auth-required` until fresh re-authentication in Home succeeds (same-identity re-authentication preserves the local session generation).
- **Immediate Hard Invalidation:** Explicit logout, account switch, confirmed revocation, account ban/deletion, or contract-invalid refresh atomically invalidates both online credentials and local identity, fencing active App sessions and canceling local work. An observed active Registry kill-switch blocks new launch/bind immediately even if the machine later goes offline.

## Remote direct access (`RuntimeRemoteAccessService`)

Hosted Web (`*.nimi.xyz`), admitted self-hosted external Web Apps, Nimi Home Web (`/account`), and Android clients connect directly to the user's account-bound **primary PC Runtime** over WebRTC DataChannels (Pion WebRTC v4 + STUN/STUNS only—TURN URLs and relay candidates are explicitly rejected). No second Runtime runs on the browser or phone.

### Primary Ed25519 host identity

Runtime generates and stores a private **Ed25519** host key in the service SecretStore scoped to the Realm environment and Account. Desktop Home prepares binding via `GetPrimaryRuntimeState` / `PreparePrimaryRuntime` (signing Realm's canonical primary-host proof without ever receiving the private key) and sends the user to the official account site to confirm primary ownership.

### Two-tier remote source admission

Remote access is opt-in in Desktop Home and admits sources strictly by **(Account, primary binding, source revision)**—never by browser cookie or device ID. Tier-1 sources auto-admit atomically on interactive consent (`ownerApprovedBindingId`, never silent `prompt=none`) only while `paused == 0`, whereas Tier-2 sources wait for explicit Desktop Home confirmation (`ConfirmRemoteSource`); see [App Access Scopes — Remote Admission Tiers](/reference/app-access#remote-tiers) for the canonical scope matrix.

> Note: Realm's wire protocol reports pending Tier-2 confirmation as status `awaiting_pc_approval` (underscores), which `@nimiplatform/sdk` and `@nimiplatform/app-shell` normalize to connection stage `'awaiting-pc-approval'` (hyphens).

### Direct DataChannels (`DC1` and `DC2`), remote wake, and 15s grace

```text
  Web / Android Client  <--- STUN-only WebRTC Peer --->  Primary PC Runtime
     - DC1: nimi-runtime-v1 (protocol: nimi-runtime-protobuf-v1)
            Typed Runtime RPCs, streams, bounded asset uploads (max 16 active calls)
     - DC2: nimi-app-tunnel-v1 (Tier-2 remote.tunnel only)
            HTTP & WebSocket tunnel frames (OPEN/RESPONSE_HEAD/DATA/CREDIT/RESET/GOAWAY)
            Bidirectional byte CREDIT flow control (low threshold 64-128 KiB, ceiling 256 KiB)
```

- **Per-Install Remote Wake:** Disabled by default. Desktop Home configures wake policy per exact installed `launch_selector` (`SetInstalledAppRemoteWakePolicy`), listens via `SubscribeRemoteAppWakeRequests`, and reports outcomes with `ReportRemoteAppWakeResult`. If Desktop Home is not actively subscribed, `RequestRemoteAppWake` returns `DESKTOP_HOME_UNAVAILABLE` immediately without queuing.
- **15-Second Disconnect Grace & Immediate Revocation:** Unplanned transport disconnects grant a symmetric **15-second disconnect grace window** before releasing peer resources. Explicit source pause, revocation, user-context loss, expired authorization, or host shutdown immediately terminates affected peers, live streams, and tunnel sessions. If only the tunneled target App Host exits, Runtime resets DC2 streams without tearing down DC1 (`nimi-runtime-v1`). Disconnected clients never stop the PC Runtime or trigger automatic business replay.

## Direct gRPC Reference: Bearer JWT validation (`runtime/internal/authn`)

Ordinary Apps never attach Bearer JWTs. For direct gRPC endpoints accepting `Authorization: Bearer <jwt>`, Runtime's unary and stream interceptors (`runtime/internal/authn/interceptor.go`, `validator.go`) enforce strict fail-closed validation:

| Validation Check | Live Runtime Enforcement |
| --- | --- |
| **Algorithm** | Strictly `RS256` (`alg=none` and all non-RSA algorithms rejected; minimum 2048-bit RSA modulus). |
| **Key ID & JWKS** | `kid` header required; fetched from `jwksUrl` (HTTPS required except loopback, no redirects followed, max 1 MiB body, 5 min cache TTL + 2 min fallback TTL, 1 s refresh coalescing). |
| **Claims & Skew** | Requires `sub`, `iat`, `exp`, `sid`, plus matching `iss` and `aud`; clock skew tolerance `±60s`; max token lifetime `24h`. |
| **Atomic Config Group** | `issuer`, `audience`, `jwksUrl`, and `revocationUrl` must be configured all together or omitted together (`ValidateConfigGroup`). Partial configuration fails closed. |
| **Revocation Check** | Mandatory POST to `revocationUrl` with `{ session_id, subject_user_id, issuer, audience, issued_at, expires_at }`, expecting JSON containing both `active` and `revoked` booleans (15 s bounded cache, single-flight coalesced). |

Mapped gRPC failure reason codes:

| Condition | gRPC Code | Reason Code | Retryable |
| --- | --- | --- | --- |
| Malformed header, bad signature, missing `kid`/`sid`, expired/skewed JWT | `Unauthenticated` | `AUTH_TOKEN_INVALID` | `false` |
| Revocation endpoint reports `revoked: true` or `active: false` | `Unauthenticated` | `SESSION_EXPIRED` | `false` |
| Revocation endpoint unreachable, non-200, non-JSON, or invalid schema | `Unavailable` | `AUTH_REVOCATION_UNAVAILABLE` | `true` |

## Related documentation

- [Connect a Web App](/start/connect-web-app)
- [Connect an Android App](/start/connect-android-app)
- [App Shell & Nimi Center](/build/app-shell)
- [Transport, Retries & Error Handling](/sdk/transport-and-error)

## Source Basis

- [`.nimi/spec/runtime/protected-session.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/protected-session.authority.yaml)
- [`.nimi/spec/runtime/security-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/security-core.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
- [`proto/runtime/v1/account.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/account.proto)
- [`proto/runtime/v1/auth.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/auth.proto)
- [`proto/runtime/v1/remote_access.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/remote_access.proto)
- [`runtime/internal/authn/validator.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/authn/validator.go)
- [`runtime/internal/authn/interceptor.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/authn/interceptor.go)
