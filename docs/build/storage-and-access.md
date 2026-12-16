<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-appacc-002","rule.nimi.runtime.app-surface.r001"],"sources":["examples/sdk/12-storage-and-agents.ts","examples/sdk/advanced/app-access.ts","sdks/typescript/core/app/local-app-runtime-platform-assets.ts"]} -->

# Save app data and choose access

A saved note belongs to the signed-in account in your app. Another app using the same model cannot read it. Use `shell.scope.client.storage` to keep the note. If another app needs a specific action, [offer an integration](/runtime/integrations) and let the user authorize access.

## 1. Storage policy in `nimi.app.yaml`

Declare `storage_policy` explicitly in `nimi.app.yaml`:

```yaml
storage_policy:
  kind: nimi-mediated-default
```

- **`nimi-mediated-default`** *(recommended)*: Your App stores structured JSON documents and binary files exclusively through `client.storage` inside Runtime's account-partitioned App directory. Works identically on Desktop, Web, and Android without filesystem permissions or any extra `app_access` domain (App-private storage is a built-in Runtime entitlement).
- **`app-owned-os-storage`**: Reserved for `native` Desktop Apps that genuinely read or write user-chosen OS directories (such as a code workspace in Nimi Harness). Requires an `os_storage_disclosure` block explaining what OS paths the App touches and how users delete data.

## 2. App-private JSON storage

Use `client.storage.writeJson`, `readJson` and `removeJson` with relative paths. Runtime rejects traversal such as `../`. Initialize an empty list only for a missing entry, reported as `reasonCode === 'APP_STORAGE_ENTRY_NOT_FOUND'` or the desktop bridge's `code === 'not-found'` / `reasonCode === 'NOT_FOUND'`. Propagate permission, availability and JSON errors to avoid overwriting real notes with an empty list.

<<< ../../examples/sdk/12-storage-and-agents.ts#storage-json

Best practices for JSON storage:

- Write only after explicit user confirmation or a confirmed terminal AI completion—never commit partial streamed fragments automatically.
- Partition documents cleanly (for example, `notes/saved.json` or `history/<run-id>.json`) rather than stuffing unbounded binary blobs into JSON. Runtime enforces a **256 KiB** per-document JSON limit and a **16 MiB** total JSON partition quota per account/App (independent of binary asset storage quotas).
- Always treat storage reads as untrusted data and validate shape on load so schema upgrades stay backward-compatible.

## 3. Binary assets and adopting AI artifacts

For images, audio clips, video files, or exported bundles, use `client.storage.assets` (`write`, `read`, `stat`, `list`, `remove`, `move`, `adoptArtifact`, plus desktop-only `reveal`):

<<< ../../examples/sdk/12-storage-and-agents.ts#storage-assets

### Adopting temporary execution artifacts

Files produced by AI jobs (such as generated images, upscaled videos, or synthesized audio) live in temporary Runtime execution storage. To keep an output permanently in your App's private asset store, adopt it explicitly with `adoptArtifact`:

```ts
const savedAsset = await client.storage.assets.adoptArtifact({
  artifactId: completedJob.artifacts[0]!.artifactId,
  relativePath: `outputs/${completedJob.jobId}.png`,
  overwrite: false,
});
// Persist `savedAsset.relativePath` (the normalized path returned by Runtime).
```

Always persist the normalized `relativePath` returned by `adoptArtifact` rather than assuming the raw input string.

## 4. `app_access` for each feature

Declare only the exact domains your App actually uses under `app_access` in `nimi.app.yaml`:

| Domain | Unlocks |
| --- | --- |
| `runtime.consume` | AI text, streaming, embeddings, rerank, decide, multimodal jobs, voice assets, and realtime AI sessions |
| `realm.data` | Read/write Realm `WorldCore` and `PersonaCharacter` records |
| `app.activity` | Publish structured App activity / todo cards to Nimi Home |
| `remote.tunnel` | Allowlisted PC `/api/*` routes over WebRTC DC2 (`pc-app-tunnel`) and remote wake status *(triggers Tier-2 PC Home confirmation)* |
| `agent.local`, `agent.acquire`, `agent.configure`, `agent.work`, `agent.session.manage`, `agent.companion` | LocalAgent discovery, conversations, memory configuration, delegated work, and session management |
| `agent.utopia.read`, `agent.utopia.manage` | Reading and managing companion autonomous life habitat state |
| `agent.body.pc`, `agent.body.app` | Acting as a replaceable PC or App execution body for LocalAgents |
| `integration.consume` | Discover targets and call operations the user grants. |
| `integration.provide` | Register operations, receive requests and return results from a protected local host. Ordinary remote clients can only consume. Isolate caller-owned objects using the Runtime-issued `consumerRef` on each incoming call. |
| `integration.manage` | Nimi Home manages connections and permissions. Third-party apps cannot grant themselves access. |

See the complete operation-to-domain table in [App Access Reference](/reference/app-access).

> [!TIP] Remote access and PC approval
> Remote sources requesting only `{runtime.consume, realm.data, app.activity}` qualify for Tier-1 automatic admission after sign-in consent, whereas `remote.tunnel` or broader agent/integration scopes enter Tier-2 (`'awaiting-pc-approval'` in the SDK/App Shell until confirmed in PC **Nimi Home → Connections & Access**); see [App Access Scopes](/reference/app-access).

## 5. Handle lost access and account switches

Runtime enforces your `EffectiveAppAccessSnapshot` on every RPC regardless of UI state. Use `shell.snapshot` to guide the user cleanly and listen to `nimi:revoked` to tear down sensitive state immediately:

<<< ../../examples/sdk/advanced/app-access.ts#shell-scope

Keep two portability rules in mind:

- **Portable vs. native client**: `shell.scope.client` (`NimiAppRuntimeClient`) intentionally omits `auth`, `currentUser`, and `host` so your business code runs identically across `managed-web`, `native`, `web`, and `mobile`. Only native Electron host code receiving `NimiLocalAppClient` has `client.auth.status()`.
- **Fail closed on denial**: If a call fails with `principal-unauthorized` or an access error, read `extractNimiErrorFields(error)` and surface the `reasonCode` / `actionHint` instead of retrying in a loop or synthesizing fallback state.

## Source Basis

- [`examples/sdk/12-storage-and-agents.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/12-storage-and-agents.ts)
- [`examples/sdk/advanced/app-access.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/advanced/app-access.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-assets.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-assets.ts)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/runtime/app-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/app-surface.authority.yaml)
