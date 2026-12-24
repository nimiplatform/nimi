# Nimi Runtime protocol definitions

Use [Runtime v1](runtime/v1/) to trace an RPC, check a message field or review a wire change. For app development, start with the [TypeScript client](../sdks/typescript/) and its session and permission checks. For the behavior an operation must preserve, see the [product contracts](../.nimi/spec/).

## Find a service

- Core & governance: `common.proto`, `auth.proto`, `account.proto`, `audit.proto`, `capability_configuration.proto`, `development.proto`, `runtime_service_control.proto`
- AI & media: `ai.proto`, `ai_realtime.proto`, `ai_scheduling.proto`, `artifact_service.proto`, `connector.proto`, `external_executor.proto`, `realtime_control.proto`, `voice.proto`
- Local runtime: `local_runtime.proto`, `local_runtime_asset_catalog.proto`, `local_runtime_device_environment.proto`, `local_runtime_execution_profile.proto`, `local_runtime_recommendation.proto`
- Agents & Cognition Memory: `agent_common.proto`, `agent_configure.proto`, `agent_embodiment.proto`, `agent_life.proto`, `agent_presentation.proto`, `agent_service.proto`, `agent_session.proto`, `agent_source_materialization.proto`, `agent_life_space.proto`, `agent_work.proto`, `cognition_memory.proto`
- Apps, integrations & remote access: `app.proto`, `app_activity.proto`, `integration.proto`, `realm_realtime.proto`, `remote_access.proto`

## Generate & Check

Install Buf on your `PATH` or in `$(go env GOPATH)/bin`. Run from the workspace root. [The Buf wrapper](../scripts/run-buf.mjs) generates Go bindings and updates the Kit proto mirror. Regenerate and check TypeScript separately.

```bash
pnpm proto:generate
pnpm proto:lint
pnpm proto:breaking
pnpm proto:drift-check
pnpm generate:sdks
pnpm check:sdks-generators
```
