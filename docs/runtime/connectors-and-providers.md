# Use a cloud provider, Ollama or ComfyUI

Someone who already runs Ollama can use a compatible model in a Nimi App. A creator can also register a ComfyUI workflow with defined inputs and outputs. In both cases, the user keeps managing that service, and the App requests the capability through its usual [AI slot](/sdk/ai-config-surface).

## Choose where the request runs

| Execution Plane | Managed By | Typical Backends | Credentials & Origin | Risk-Control Scope (`text.generate`) |
| --- | --- | --- | --- | --- |
| **Managed Local** | `RuntimeLocalService` (Loadouts) | Supervised `llama.cpp`, `sd.cpp`, speech/audio & spaCy workers | No API key; verified on-disk `ModelAsset`s | `ScopeLocal` (exempt from outbound PEM/PAT blocking) |
| **External Executor** | `RuntimeExternalExecutorService` | User-operated **Ollama** or **ComfyUI** (`same_host`, `lan`, or `cloud`) | Optional write-only Bearer token in Runtime SecretStore; `base_url` is management-only | `same_host` -> `ScopeLocal`; `lan` or `cloud` -> `ScopeOutbound` |
| **Cloud Connector** | `RuntimeConnectorService` | 49 built-in cloud service configs (API key or OAuth/plan) | Sealed API key or rotating OAuth refresh token in Runtime SecretStore | `ScopeOutbound` (full PEM/PAT content checks enforced) |

Apps never read `base_url`, API keys, or OAuth tokens from any plane. An App's `AIConfig` slot binds only an opaque `connectorRef` + `CloudModelTarget`, an `external` target reference, or a `local` route intent.

## Cloud connectors and key-source routing

Cloud credentials live exclusively in Runtime's sealed per-account credential store managed by `RuntimeConnectorService` (11 RPCs: `CreateConnector`, `GetConnector`, `ListConnectors`, `UpdateConnector`, `DeleteConnector`, `TestConnector`, `ListConnectorModels`, `ListProviderCatalog`, `ListModelCatalogProviders`, `ListCatalogProviderModels`, `GetCatalogModelDetail`).

### How key-source routing works

1. **Connector Creation (Nimi Home):** The user creates one or more Connectors in Desktop Home under **Cloud Services**, choosing a registered provider, credential mode, and optional custom endpoint (where permitted by the provider's contract).
2. **Opaque Reference Binding:** Runtime persists the credential in its protected SecretStore and exposes only a sanitized `connectorRef` and display metadata (`ListDesktopConnectorReferences` / `client.aiConfig.listOptions`).
3. **Target Selection & Model Discovery:** Cloud targets resolve via three explicit sources:
   - **`CATALOG`** — Curated models shipped in Runtime's YAML model catalog.
   - **`DISCOVERED`** — Live account-entitled models queried on demand via `ListConnectorModels` (for example `/v1/models`).
   - **`DIRECT`** — Explicit provider model IDs entered directly for compatible endpoints (such as `openai_compatible`).
4. **Execution-Time Capture:** At request admission, Runtime resolves the slot's `connectorRef` and `CloudModelTarget` into an immutable `ResolvedAssembly` and dispatches over the provider's L2 wire dialect without ever exposing credentials to the App renderer or host process.

### API-key vs. OAuth / plan connectors

- **Standard API-Key Connectors:** Store a user-supplied provider API key in Runtime SecretStore (or reference an environment variable `apiKeyEnv` in non-production portable configs; inline `apiKey` and `apiKeyEnv` cannot both be set).
- **OAuth / Plan Connectors (`openai_chatgpt_plan`):** Distinct from standard API-key `openai`. Uses a Nimi-issued browser OAuth (SIWC) flow whose rotating refresh token is serialized and renewed strictly inside Runtime's local Connector custody store against `https://auth.openai.com/api/accounts/oauth/token` (no HTTP redirects followed). Live account-entitled models from `GET https://api.openai.com/v1/models` are selectable Day-0 as `DISCOVERED` targets on `POST /v1/responses`. Runtime never converts or falls back between `openai_chatgpt_plan` and API-key `openai`, and on Connector deletion explicitly attempts token revocation at `https://auth.openai.com/api/accounts/oauth/revoke`.

### Registered provider catalog (49 cloud configs + `local` sentinel)

`runtime/internal/providerregistry/generated.go` registers **50 canonical provider IDs** (**49 cloud service configurations** plus 1 reserved `local` route sentinel) across text, multimodal, image, video, speech, music, and 3D/world capabilities:

| Category | Canonical Provider IDs |
| --- | --- |
| **Foundation & General LLM / Multimodal** | `anthropic`, `openai`, `openai_chatgpt_plan`, `openai_compatible`, `gemini`, `deepseek`, `mistral`, `cohere`, `xai`, `perplexity`, `kimi`, `glm`, `minimax`, `dashscope`, `volcengine`, `qianfan`, `stepfun`, `spark`, `spark_maas`, `spark_reasoning`, `mimo` |
| **Cloud Gateways & Inference Platforms** | `openrouter`, `azure`, `bedrock`, `fireworks`, `groq`, `together`, `siliconflow`, `nimillm`, `typesafe` |
| **Image, Video & World Generation** | `flux`, `ideogram`, `stability`, `kling`, `luma`, `pika`, `runway`, `vidu`, `worldlabs`, `spaitial` |
| **Speech, Voice & Music** | `elevenlabs`, `fish_audio`, `azure_speech`, `aws_polly`, `google_cloud_tts`, `volcengine_openspeech`, `loudly`, `mubert`, `soundverse` |
| **Built-In Sentinel** | `local` *(reserved for local route classification; rejected as a `providers.local` JSON config entry)* |

## External executors (`RuntimeExternalExecutorService`)

External Executors let power users connect their own self-hosted **Ollama** or **ComfyUI** servers to Nimi without handing raw server URLs or Bearer tokens to Apps. Unlike Managed Local Loadouts, Runtime does not install, start, or verify the on-disk binaries of an External Executor, and **External Executors never inherit Managed Local strict privacy guarantees** solely because of network locality.

### Supported adapters and locality classes

| Adapter Kind (`ExternalExecutorAdapterKind`) | Target Model | Discovery & Execution Contract |
| --- | --- | --- |
| `EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA` | Live-discovered models (`ExternalOllamaTargetMetadata`) | Discovers models via `/api/tags` and `/api/show`, intersecting declared tokens (`completion`, `embedding`, `vision`, `tools`, `thinking`) with Nimi's Ollama dialect. Captures observed model digest into `embedding` `space_id` so replacing a same-named model never silently mixes vector spaces. |
| `EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER` | Saved workflow templates (`ExternalComfyWorkflowTemplate`) | Stores an explicit `workflow_api.json` graph plus typed `input_bindings` (`STRING`, `INT64`, `FLOAT64`, `BOOL`, `IMAGE_REF`, `VIDEO_REF`, `AUDIO_REF`) and `output_bindings`, preflight-checking `required_node_classes` against `/object_info` before dispatch. |
| `EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2` | Saved workflow templates (`ExternalComfyWorkflowTemplate`) | Same explicit template and I/O binding contract targeting Comfy API v2 endpoints. |

Each `ExternalExecutor` declares an explicit `ExternalExecutorLocality`:

- `EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST` — Same machine (e.g. `http://127.0.0.1:11434` or `http://127.0.0.1:8188`). Exempt from outbound `text.generate` PEM/PAT blocking (`ScopeLocal`).
- `EXTERNAL_EXECUTOR_LOCALITY_LAN` — Another host on the local network. Treated as `ScopeOutbound` for content checks.
- `EXTERNAL_EXECUTOR_LOCALITY_CLOUD` — Remote/internet endpoint. Treated as `ScopeOutbound` for content checks.

### Management operations (`RuntimeExternalExecutorService`)

Trusted Home management surfaces invoke 9 RPCs:

- **Executor lifecycle:** `CreateExternalExecutor`, `UpdateExternalExecutor` (rotating `base_url` or `bearer_token` increments `generation`), `DeleteExternalExecutor`, `ListExternalExecutors`, `TestExternalExecutor`.
- **Target lifecycle:** `DiscoverExternalTargets` (live discovery for Ollama), `SaveExternalTarget` (in-place create/update for ComfyUI templates, recomputing `content_sha256` without breaking `AIConfig` references), `DeleteExternalTarget`, `ListExternalTargets`.

### Inspecting available targets from an App

Apps do not call `RuntimeConnectorService` or `RuntimeExternalExecutorService`. Instead, Apps query sanitized configuration options via `client.aiConfig.listOptions` (or let users pick connectors/targets in Nimi Center):

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function listConfiguredProviders(
  client: NimiAppRuntimeClient,
  capabilityContract = 'text.generate',
) {
  const [cloudConnectors, externalExecutors] = await Promise.all([
    client.aiConfig.listOptions({ kind: 'cloud-connectors', capabilityContract }),
    client.aiConfig.listOptions({ kind: 'external-executors', capabilityContract }),
  ]);
  return { cloudConnectors, externalExecutors };
}
```

## Related documentation

- [Local Models, Loadouts & AIProfile Execution](/runtime/local-models)
- [AI Risk Control & Outbound Content Checks](/runtime/ai-risk-control)
- [AI Configuration Surface](/sdk/ai-config-surface)

## Source Basis

- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/runtime/model-catalog.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/model-catalog.authority.yaml)
- [`proto/runtime/v1/connector.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/connector.proto)
- [`proto/runtime/v1/external_executor.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/external_executor.proto)
- [`runtime/internal/providerregistry/generated.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/providerregistry/generated.go)
