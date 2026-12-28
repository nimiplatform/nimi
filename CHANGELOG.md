# Changelog

All notable repository-wide product, platform, and Runtime changes are documented in this file.

See [GitHub Releases](https://github.com/nimiplatform/nimi/releases) for installable products (`nimi/v*`). Components ship independently. See the [release matrix](RELEASE.md), [SDK migration notes](sdks/typescript/CHANGELOG.md) and [Kit changelog](kit/CHANGELOG.md).

The format follows Keep a Changelog and Semantic Versioning.

## [Unreleased]

### Public package candidates

- SDK and Kit 0.28.0 include the updated Persona contracts. See the
  [SDK migration notes](sdks/typescript/CHANGELOG.md) and
  [native host changes](kit/CHANGELOG.md) before updating a custom host.
- App Shell 0.29.0 exports `createNimiAppSession` and `createWebNimiAppSession`
  for Apps that supply their own UI. The Vercel AI adapter 0.12.0 requires
  SDK 0.28.x. App Tools 0.19.0 uses these SDK, Kit and App Shell ranges for
  new projects.
- In App Shell 0.29.0, replace `local-service` with `external` in slot source
  checks and `data-source` selectors. The service may run on this PC, on
  another device or in the cloud. The source describes the selected route.

### Since the 0.4.0 product build

- Desktop Home includes the Harness PC workbench. New tasks go there by default. Existing tasks retain their original receiver and approval requirements.
- Windows installation and repair now require a v2 product identity. An older service identity cannot be replaced through a manual installation.
- Supervised Windows source builds can resolve the local Go cache.
- The main repository retired its former Landing and VitePress source trees after the portal cutover. This cleanup affects source builds. The [live portal and Docs](RELEASE.md#product-web--edge-deployment-workflows) have independent release tracks.

## [0.4.0] - 2026-12-23

### [Public Beta](https://github.com/nimiplatform/nimi/releases/tag/nimi%2Fv0.4.0)

- The installers ship Home, Runtime and system helpers. Zhiyu and the original Avatar are no longer preinstalled.
- You can chat with partners directly in Home. To continue in another App,
  choose an eligible chat App as the default on this computer. You can clear
  that choice at any time. Zhiyu is a separate, optional chat App in development.
- Desktop Home uses Electron 45.8.2 with Node.js 24.24.0.
- Runtime owns companion routines and shared activities. Utopia is an
  independent project for viewing and editing a life space. A checkout in
  a different directory needs its own development registration.
- Check the receiving app before sending a PC work brief. If the selection
  in Home changes, confirm the new destination before sending. Update both
  sides of a file transfer together, review their permissions in Home and
  check any pending receipt before sending again.
### Related tooling released independently

- App Shell 0.27.0 waits for a current model selection after reconnecting.
  Use a declared slot with `requireNimiRuntime`. After a hosted update,
  save drafts before explicitly reloading a page whose partner controls
  could not load.
- App Tools 0.18.0 preserves custom Vite configuration, ignore rules and
  receiver declarations. Run `nimi-app sync --dry-run` to review an older
  scaffold before applying the ownership handover. For Android, use an
  App-owned Capacitor project.

## Earlier repository changes

These notes span multiple product and component versions between 0.2.0 and 0.4.0. See [historical releases](https://github.com/nimiplatform/nimi/releases) for individual builds.

### Added

- **Offline signed-in continuity & Home re-authentication**: Runtime now separates trusted local sign-in custody from short-lived online Realm access and refresh tokens so a signed-in device can cold-start Home and keep using prepared local models, local App data, and `LocalAgent` conversations when offline or after the online access token expires. Ambiguous or possibly rotated refresh outcomes immediately clear and fence potentially rotated online tokens while preserving local sign-in identity, and Home surfaces inline online re-authentication for online Realm and Remote Access recovery. Explicit logout, account switching, revocation, ban, and deletion continue to invalidate both online and local identity immediately. Remote Access also sleeps cleanly while idle instead of polling unnecessarily.
- **Indefinite offline reuse of verified installed App approvals**: When the official App Registry is unreachable, Runtime reuses its last verified official approval for the exact installed verified target regardless of elapsed time while installation identity, account validity, and local authorization remain intact. Monotonic deny precedence still immediately blocks any observed kill-switch or absent row even when later offline, local reads/launches/restarts never refresh stored timestamps, and new installs or updates still require online Registry verification.
- **Explicit Hosted Web publish and suspension semantics**: Hosted Web delivery and public directory availability follow explicit Registry publication and suspension state in Cloudflare. Active published versions keep serving until an explicit update, rollback, or suspension (removing the 24-hour staleness auto-stop), while explicit product suspension or Web-source disablement blocks new page and script requests before cache reads.

### Changed (performance & operations)

- **Windows `llama` load- and restart-boundary byte verification**: For Windows local NTFS managed `llama` `text.generate`, Runtime's `ExecutionHost` verifies the complete bound model file set on import, managed replacement, and every actual engine load, reopen, model switch, idle reload, or Supervisor crash restart—skipping redundant full-set disk hash reads on warm turns of the same verified resident instance while preserving admission capture, dependency validation, managed-mutation invalidation, and cancellation.
- **Lightweight in-memory ordinary-read audit**: Ordinary successful non-sensitive health and display reads are aggregated in memory instead of writing a per-call durable audit row, while durable audit recording remains enforced for security-relevant actions, sensitive reads, billing/usage accounting, business writes, and all failures.
- **Startup and refresh latency reductions**: Cache-first model recommendations, deferred Web pre-login Runtime and Realm loading, persisted public App Registry browse snapshots with coalesced live refresh, and lightweight periodic Desktop liveness updates reduce cold-start latency and unnecessary disk or network churn without changing ownership or durability boundaries.

### Changed (breaking, `@nimiplatform/sdk` Realm)

- Public world discovery is paginated on Realm. `worldPublicControllerListWorlds` and `worldPublicControllerListWorldCharacters` are removed; use `worldPublicControllerListWorldCatalog`, `worldPublicControllerListWorldCharacterCatalog`, and the new public `worldPublicControllerListPersonaCharacterCatalog`. Each returns `{ items, nextCursor, hasMore, totalCount }`, accepts `cursor`, `q` (server-side search), and `limit` (default 20, max 100), and rejects malformed or cross-query cursors with `CATALOG_CURSOR_INVALID` / `CATALOG_CURSOR_SCOPE_MISMATCH`. Migration: page with `nextCursor` until `null` instead of reading one capped array, and pass search terms via `q`. `worldCoreControllerListPersonaCharacters` is unchanged.
- `WorldPublicItemDto.tags` is replaced by `genre` (`string | null`), `themes` (`string[]`), and `era` (`string | null`) read directly from the World's canonical identity; `WorldPublicSourceCardDto.tags` is replaced by `traits` and `topics`, and interaction-mode tokens are no longer projected. Migration: read explicit fields instead of splitting `tags`.
- `WorldPublicItemDto.time` is a union on `mode`: a `static` world returns `{ mode, label, currentWorldTime: null }` with no anchor, flow, or pause fields; a `wallClockAnchored` world returns its anchor, flow, pause state, `pausedWorldTime`, and computed current time. `WorldCoreValueDto.timeModel` follows the same split. Migration: branch on `mode` and do not derive a date for static worlds.
- `WorldPublicController_getWorldDetailWithCharacters` returns only the first page (up to 20) of `sources.characters` and `sources.personaCharacters`, with `charactersNextCursor` / `personaCharactersNextCursor` to continue; `world.stats` carries totals. Migration: follow cursors instead of assuming complete arrays.

### Fixed

- World and Persona discovery distinguish offline waiting, first-page failure, and later-page failure while keeping already loaded results available. Both Persona entry points can load subsequent pages, World detail caches are scoped to the Realm target, and the post location picker reports failed World searches instead of presenting an empty catalog.
- `LocalAgent` chat, summaries, life turns, and Chat Track sidecar steps run on text targets that accept no output limit instead of failing every turn with `AI_TEXT_BEHAVIOR_UNSUPPORTED`. Runtime's internal output reservation is sent as a provider limit only when the exact target supports one; an explicit caller `max_output_tokens` / `max_tokens` still acts as a hard limit and fails before dispatch on unsupported targets.
- `@nimiplatform/app-tools` scaffolds hand ownership of project `LICENSE` to the App (`nimi-app create` writes it once as MIT for `--author` or the App title, `nimi-app sync` never rewrites it, and template MIT notice moves to `licenses/nimi-app-template.txt`).
- Scaffolded Electron hosts and the Nimi Lab host install Kit's standard application menu so macOS editing shortcuts (`Cmd+C/V/X/A/Z`) and `Cmd+Q` work reliably.
- The scaffold connection gate uses plain recovery copy (`Try again` re-checks the session; `Open Nimi` opens the App's page via the Desktop Open bridge) and moves reason codes, Runtime hints, and offline tier into a collapsed Technical details section.
- Component npm release workflows treat missing registry versions as unpublished without mistaking npm JSON error output for a published digest.
- Nimi Lab and scaffolded AI Studio media parameter fields refresh `AIConfig` readiness immediately after committed in-app config writes (`onCommitted` / `nimi://ai-studio-ai-config-changed`) and apply only the newest read so stale responses cannot overwrite newer readiness.
- Runtime startup cleanup removes interrupted voice-conversion, transcription, and audio-separation staging files strictly by Runtime-allocated numeric directory and exact filename.

## [0.2.0] - 2026-08-31

### Added

- `nimi` Runtime daemon and current CLI surface: foreground/background lifecycle, diagnostics, configuration, inter-App messaging, and audit operations.
- Runtime service implementations and gRPC wiring.
- Runtime/user/developer docs (`docs/getting-started`, `docs/runtime`, `docs/sdk`, `docs/protocol`, `docs/dev/*`).
- Open source governance bootstrap docs (`SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `DCO`).
- npm author release set for `@nimiplatform/sdk` + `@nimiplatform/app-tools`, including package-qualified one-shot author commands via `pnpm dlx @nimiplatform/app-tools ...`.

### Changed

- **Breaking (`@nimiplatform/sdk` 0.x):** Caller-local ScenarioJob abort now reports `OPERATION_ABORTED` without fabricating a Runtime `CANCELED` terminal status; applications may present it as a stopped operation while preserving the distinct reason.
- Runtime local catalog and install-plan SDK projections now treat an unspecified engine runtime mode as engine-neutral acquisition metadata while continuing to reject unknown declared modes.
- **Breaking (`@nimiplatform/sdk` 0.x):** AIProfile machine projections now use exact Machine Loadout names (`loadouts`, `loadoutId`, and `NimiAIProfileAuthoringMachineLoadoutProjection`), including the bounded Local App Model Config selection projection. Portable local implementation-configuration intent remains unchanged.
- **Breaking (`@nimiplatform/sdk` 0.x):** The public Runtime local environment plane is now exposed by `NimiRuntimeLocalEnvironmentClient` and `createNimiRuntimeLocalEnvironmentClient`; the narrower `LocalAssetAdmin` client, types, source modules, and exports were removed without aliases.
- **Breaking (`@nimiplatform/sdk` 0.x):** ScenarioJob error diagnostics now expose `NimiRuntimeScenarioJobErrorTerminalStatus` and `getNimiRuntimeScenarioJobTerminalStatusFromError`, preserving the existing FAILED/CANCELED/TIMEOUT values without treating the helper as a complete terminal-state projection.
- `README.md` source-checkout quick start aligned with `nimi init` and foreground `nimi serve`; connector custody and model selection remain on the Desktop protected Runtime surface.
- Runtime AI scenario outputs and stream deltas now use typed `ScenarioOutput` / discriminated delta wrappers instead of generic `google.protobuf.Struct`-style payload decoding.
- `realm.raw` and `runtime.raw` were renamed to `realm.unsafeRaw` and `runtime.unsafeRaw` to make raw transport boundaries explicit.
- High-level SDK AI surfaces no longer expose fallback controls; public scenario execution paths now normalize to fail-close / `DENY`.
- SDK AI provider image file inputs now require an explicit `mediaType`; image payloads fail closed instead of inferring or defaulting MIME type.
- `@nimiplatform/sdk/realm` no longer re-exports DTO types directly; migrate external `import type { SomeDto }` usage to `RealmModel<'SomeDto'>`.

### Removed

- **Breaking (Runtime/SDK 0.x):** Retired public Local ExecutionHost lifecycle RPCs and generated clients were removed; ExecutionHost supervision remains Runtime-private.
- Retired Desktop `LOCAL_AI_*` projection codes and unused Runtime voice-job/descriptor reasons were removed without compatibility aliases.
- Retired public generation, auth, grant, knowledge, model/provider, and workflow CLI groups; protected product configuration is not exposed through replacement command aliases.
