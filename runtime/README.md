# Nimi Runtime

Runtime is the Go service on the user’s PC that executes AI requests, manages models and authenticated sessions, and mediates access to companion memory, app storage and integrations.

| I want to… | Start here |
| --- | --- |
| Choose a local model, cloud service or external executor | [Set up AI in Nimi Home](https://docs.nimi.ai/desktop/local-ai) |
| Add generation, a media job or a tool to my app | [Use the TypeScript SDK](../sdks/typescript/README.md) |
| Expose an operation to another app | [Integrations and activity](https://docs.nimi.ai/runtime/integrations) |
| Investigate an interrupted request | [Streaming and jobs](https://docs.nimi.ai/runtime/streaming) · [Local audit](https://docs.nimi.ai/runtime/audit-local) |
| Change the daemon or CLI | [Build from source](#source-development) · [Run tests](#tests) |

## Released Binary First

Use the binary that comes with the [desktop installer](https://nimi.ai/download). Run `nimi version` to identify the build. Check model readiness in Home before diagnosing a failed generation.

Cross-platform CLI commands:
- `serve` — production daemon entry point used by the platform service launcher
- `config` — portable configuration inspection and validation (`init`, `get`, `set`, `validate`)
- `version` — print build and version info

Windows installed-service commands (return an unsupported failure on macOS and Linux builds; macOS and source development manage Runtime through Nimi Home or `pnpm dev:runtime`):
- `start` / `stop` — control the installed Windows Runtime service (no `stop --force`)
- `doctor` / `status` / `health` — report sanitized service-controller state (`service-running` or `stopped`) using only an admitted daemon manager or service controller, without probing protected RPCs, checking AI readiness, or falling back to another process

```bash
# Windows installed Runtime service example
nimi start
nimi doctor
nimi status
```

- `logs` currently returns `protected Runtime service logs are unavailable` on all builds. Source-development logs appear in the terminal running `pnpm dev:runtime`.

Connector custody and ModelAsset/Loadout selection are exposed only through
Desktop's verified protected Runtime surface. The CLI and standalone SDK
clients do not own parallel provider credentials, model selection, or
generation routing.

Run `nimi <command> --help` for the current command contract. Internal helper
subcommands invoked by Runtime itself (such as `managed-image-backend`,
`ort-worker`, `sherpa-worker`, and `macos-protected-state-*`) are not public
CLI surfaces.

App-facing inference uses the SDK's typed Runtime clients after Desktop's
verified protected surface has committed Connector and Loadout intent.

## Source Development

If you are developing Nimi Runtime itself from this repo, start it from the repository root:

```bash
pnpm dev:runtime
```

See [Config Notes](#config-notes) for product data discovery and non-production portable configuration rules.

## Runtime Surface

Registered runtime gRPC services defined in `proto/runtime/v1/` currently include:
- `RuntimeAiService` — local and cloud AI execution, streaming, multimodal (`ai.proto`)
- `RuntimeAiRealtimeService` — duplex realtime text/audio session surface (`ai_realtime.proto`)
- `RuntimeAiVideoSessionService` — realtime video frame session surface (`ai.proto`)
- `RuntimeAiVisualSessionService` — realtime visual frame session surface (`ai.proto`)
- `RuntimeLocalService` — local model inventory, Loadouts, acquisition, and supervision (`local_runtime.proto`)
- `RuntimeAgentService` — live agent execution, hook lifecycle, and Runtime-mediated LocalAgent Memory (`agent_service.proto`)
- `AgentSessionService` — durable agent session lifecycle and turns (`agent_session.proto`, protected/local-app transports)
- `RuntimeConnectorService` — provider connector lifecycle and credential hosting (`connector.proto`)
- `RuntimeExternalExecutorService` — external AI executor registration and management (`external_executor.proto`)
- `RuntimeAuthService` — authentication and token management (`auth.proto`)
- `RuntimeAccountService` — account session and Runtime-mediated account operations (`account.proto`)
- `RuntimeRealmRealtimeService` — Realm realtime bridge and event subscriptions (`realm_realtime.proto`)
- `RuntimeAppService` — app messaging, sessions, and registration (`app.proto`)
- `RuntimeAppPackageService` — installed app package lifecycle (`app.proto`, protected transport)
- `RuntimeAppActivityService` — app activity publication and handoff (`app_activity.proto`, protected/local-app transports)
- `RuntimeIntegrationService` — app integration providers, consumers, and snapshots (`integration.proto`, protected/local-app transports)
- `RuntimeArtifactService` — Runtime-owned artifact custody and reads (`artifact_service.proto`)
- `RuntimeRemoteAccessService` — remote Runtime peer connection and coordination (`remote_access.proto`)
- `RuntimeDevelopmentService` — local development registration and tooling hooks (`development.proto`)
- `RuntimeServiceControlService` — Runtime lifecycle, product control, and maintenance hooks (`runtime_service_control.proto`)
- `RuntimeAuditService` — audit logging and replay (`audit.proto`)

Notes:
- Cognition is an in-process owner reached only through typed Runtime-owned bridges;
  the pre-V1 generic Cognition gRPC service and Knowledge CLI are not public surfaces.
- standard `grpc.health.v1.Health` probing is also registered for daemon health, but
  it is not part of the runtime-owned proto service inventory above.

Desktop reaches Runtime through its verified native transport.

## Config Notes

- Product Control has the fixed path `~/.nimi/nimi.json`; only its
  `dataRoot.path` selects product data storage (Runtime independently validates
  that path and retains only derived verification state).
- Production Runtime private configuration is service-principal-owned protected
  state at an OS-specific path that is not a Desktop, SDK, or public CLI
  interface. `~/.nimi/runtime/config.json`, `~/.nimi/config.json`, and
  `NIMI_RUNTIME_CONFIG_PATH` are not production discovery or migration inputs.
- The source-development portable config surface is non-production only and
  exists only when `NIMI_RUNTIME_CONFIG_PATH` explicitly names a non-retired
  path. It has no default discovery, rejects `~/.nimi/runtime/config.json`, and
  rejects Product Control-owned `dataRootRef` and `managedRoots` fields.
- Runtime managed roots are derived from the selected data root and protected
  state cannot select or override it.
- Provider credentials belong to the protected Connector service; public CLI
  `providers.*` mutations fail closed. Portable config is not a credential setup path.
- `config` changes that touch runtime wiring remain restart-scoped
- Connector/provider authority is the repo-local `.nimi` spec surface:
  `.nimi/spec/runtime/ai-provider.authority.yaml`, `.nimi/spec/runtime/model-catalog.authority.yaml`,
  and imported kernel provider catalog/capability tables. Runtime catalog source
  files and generated snapshots are support/projection inputs, not standalone
  product truth.

## Appearance files from Nimi 0.3.0 Beta

Before replacing your Beta installation, check that you still have the original
files for each companion's appearance. If a file exists only in the Beta
installation, **keep that installation and its data root intact and postpone
the upgrade**. There is no supported export from the protected database.
Do not copy protected directories or edit their contents.

If you have the originals, sign in as the same owner and select the same
companion in an authorized appearance editor. Import a supported model or
image, review it and save. Runtime validates the files before replacing the
selection. An incompatible or damaged file needs a valid original. The old
rendering settings and recovery point may not carry over.

Runtime leaves Beta appearance bytes in place during startup and ordinary
edits. They are not automatically converted or available for playback. Ending
the companion or deleting its account also removes its identifiable appearance
materials from Runtime's managed recovery copies. Keep any originals you
want to reuse before taking either action.

## Tests

From the repository root:

Use Python 3.12 in an activated virtual environment. Install the pinned numerical
test dependency before running the Python suite; this does not install models or
change an execution profile.

```bash
python -m pip install --requirement runtime/test-requirements.txt
pnpm test:runtime:go
pnpm test:runtime:python
```

Provider live smokes are opt-in and require their corresponding
`NIMI_LIVE_*` credentials:

```bash
pnpm test:runtime:live
```

## Proto Wire Baseline

`pnpm proto:breaking` checks wire compatibility against officially published releases:
`runtime/proto/runtime-v1.baseline.json` records its lineage (component tag carrying the wire protocol, commit, and published artifacts). The `runtime/proto/runtime-v1.baseline.binpb` binary descriptor must be byte-for-byte reproducible from that release tag's `proto/` directory. CI gates strictly reject snapshots refreshed from unreleased local commits.

- **Intentional Breaking Changes**: Must be declared in `declaredBreaking`, specifying the Buf rule, file path, affected message, rationale, and the migration section title in the new `0.x` minor release notes in `CHANGELOG.md`.
- **Refreshing the Baseline**: After publishing a wire-bearing component release, refresh the baseline descriptor from that tag and record the formal adjudication of differences:

```bash
pnpm proto:baseline:refresh -- --tag sdk/v<SemVer> \
  --published npm:@nimiplatform/sdk@<SemVer>,... \
  --adjudication "<Review conclusion regarding differences>"
```

## References

- Runtime reference: [Runtime documentation](https://docs.nimi.ai/runtime/)
- Runtime domain authority: [.nimi/spec/runtime](../.nimi/spec/runtime) — one
  container per area; `rpc-foundations.authority.yaml` and
  `protected-session.authority.yaml` carry the transport and session contracts
  that the per-file `kernel/` tree used to hold.
- Contributor workflow: [CONTRIBUTING.md](../CONTRIBUTING.md)
