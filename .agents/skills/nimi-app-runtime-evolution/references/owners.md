# Locate the owner of an App integration gap

Follow the row matching the observed failure or required result. In an audit, use this mapping to identify the proposed change and its owner. Implementation requires authorization.

| Need | Owner and boundary |
| --- | --- |
| Creation, manifest v2 validation, AST checks, `nimiAppVitePlugin()`, package resolution, stale `node_modules` or a `.tgz` gate fails before Runtime | Check the selected App Tools CLI, `nimi.app.yaml`, resolved lock and scaffold contract. Generators, AST checks and lifecycle validation belong to `app-tools`. |
| `<nimi-shell>`, Nimi Center edge handle, `<nimi-model-pill slot-id="...">`, model selection or DC2 proxy fails | Trace `packages/app-shell` and the relevant injection in Hosted Web or Desktop (`apps/hosted-web`, `managed-web-snapshot.ts`). Keep the three subpaths (root, `/runtime`, `/mobile`). No fourth `connect-page` subpath or Service Worker. |
| Local backend needs OpenAI-compatible HTTP/SSE | Use the in-process `@nimiplatform/kit` loopback bridge for `/v1/chat/completions`, `/v1/embeddings`, `/v1/images/*`, `/v1/audio/*`, `/v1/rerank` or `/v1/models`. No `ArtifactCache`. Images default to `b64_json`. Strip the Nonce from `process.env` before spawning MCP stdio children. |
| Existing request or result is wrong | Find where the value changes or disappears, including SDK, Kit or App Shell transport and projection. |
| Runtime supports a behavior unavailable to a protected App | Extend the existing typed public carrier. Preserve authorization, `slot_id` resolution, `LOCAL_ONLY` and lifetime. |
| Exact model or protocol needs tools, reasoning or structured output | Check the Runtime Driver's versioned behavior adapter and explicit combination support. |
| Existing task needs an input feature or result detail | Extend that contract and its projections. An optional field alone does not justify a new capability. |
| Independent request, result, execution or lifecycle semantics | Define the CapabilityContract with its Runtime owner, then the catalog and implementation. Modality alone does not decide this. |
| Research workflow, tool callbacks, subtitles, media assembly or project recovery | The App owns business state and workflow. Share an adapter only for an established reusable mapping. |

## Relevant constraints

- Tools belong to `text.generate`. Runtime executes the model step. The consuming App's AI Host may execute business tools and own later turns. Exact provider/model registration belongs to the Runtime owner. Apps cannot hardcode a provider or bypass the configured route.
- Account Default (`AIConfigAccountDefaultOwner`) seeds empty slots idempotently through `SeedAppAIConfigFromAccountDefault`. Preserve one active machine-local configuration per deterministic `slot_id` and Runtime enforcement of `ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY`.
- Preserve the Tier-1 allowlist and the [atomic paused-source veto](../../../../runtime/internal/localappkernel/remote_access_store.go). For `pc-app-tunnel`, preserve blocking `shell-preload.js`, a direct DC2 proxy without a Service Worker and explicit Tier-2 approval for the target registration. Adapted personal local Apps use single-user workspace mode.
- At `/account/runtime`, [Account Web](../../../../apps/web/src/auth/account-manager-session.tsx) obtains owner authorization from Realm via `POST /api/auth/runtime-clients/authorize/owner`. Pause and resume use the [SDK management connection](../../../../sdks/typescript/runtime/remote.ts) to call `setRemoteSourcePaused` on the bound PC Runtime.

For unresolved semantics, consult only the implicated units in [core protocol](../../../../.nimi/spec/platform/core-protocol.authority.yaml) (CapabilityContract and P-CAPCAT), [AI provider](../../../../.nimi/spec/runtime/ai-provider.authority.yaml) (R051, R119–R124 and the relevant capability or Driver rule), or the affected SDK, App Shell, Kit or lifecycle owner. Use [authority work](../../nimi-authority-work/SKILL.md) for semantic authoring or review. Settled behavior can be repaired directly.
