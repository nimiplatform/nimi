# 接入云服务、Ollama 或 ComfyUI

已经运行 Ollama 的用户，可以在 Nimi 应用中选择兼容模型。创作者也可以接入指定输入输出的 ComfyUI 工作流。原来的服务仍由用户管理，应用通过同一套 [AI 槽位](/zh/sdk/ai-config-surface)发起请求。

## 选择请求的执行位置

| 执行平面 | 管理服务 | 典型后端 | 凭据与地址保管 | `text.generate` 风控作用域 |
| --- | --- | --- | --- | --- |
| **本地托管（Local）** | `RuntimeLocalService`（Loadout） | 托管 `llama.cpp`、`sd.cpp`、语音与 spaCy 工作进程 | 无 API Key；使用经 SHA-256 校验的本地 `ModelAsset` | `ScopeLocal`（豁免出站 PEM/PAT 拦截） |
| **外部执行器（External）** | `RuntimeExternalExecutorService` | 用户自建的 **Ollama** 或 **ComfyUI**（`same_host` / `lan` / `cloud`） | 可选只写 Bearer Token（存入 Runtime SecretStore）；`base_url` 仅管理面可见 | `same_host` 归入 `ScopeLocal`；`lan` 与 `cloud` 归入 `ScopeOutbound` |
| **云端连接（Cloud）** | `RuntimeConnectorService` | 内置 49 种云端服务配置（API Key 或 OAuth/Plan） | 密封 API Key 或轮换 OAuth 刷新令牌，仅存放在 Runtime SecretStore | `ScopeOutbound`（完整执行 PEM/PAT 出站拦截） |

无论采用哪类执行平面，App 都读取不到 `base_url`、API Key 或 OAuth 令牌。App 的 `AIConfig` 槽位只绑定不透明的 `connectorRef` 与 `CloudModelTarget`、外部目标引用，或者 `local` 路由意图。

## 云端 Connector 与密钥源路由

云端凭据统一存放在按账号隔离的 Runtime 密封凭据库中，由 `RuntimeConnectorService`（11 个 RPC：`CreateConnector`、`GetConnector`、`ListConnectors`、`UpdateConnector`、`DeleteConnector`、`TestConnector`、`ListConnectorModels`、`ListProviderCatalog`、`ListModelCatalogProviders`、`ListCatalogProviderModels`、`GetCatalogModelDetail`）管理。

### 密钥源路由流程

1. **在 Nimi Home 中创建 Connector：** 用户在桌面端 Home 的云服务配置中选择已注册厂商、认证模式以及（在厂商契约允许时的）自定义端点。
2. **仅暴露不透明引用：** Runtime 将密钥写入受保护的 SecretStore，对外只返回脱敏后的 `connectorRef` 与展示信息（供 `ListDesktopConnectorReferences` 与 `client.aiConfig.listOptions` 使用）。
3. **三类云端模型来源：**
   - **`CATALOG`：** 随 Runtime 内置 YAML 模型目录发布的精选模型。
   - **`DISCOVERED`：** 通过 `ListConnectorModels` 实时向厂商拉取（如 `/v1/models`）的当前账号可用模型。
   - **`DIRECT`：** 面向兼容端点（如 `openai_compatible`）由用户直接填写的模型 ID。
4. **请求准入期冻结：** 收到调用请求时，Runtime 将槽位绑定的 `connectorRef` 与 `CloudModelTarget` 解析为不可变 `ResolvedAssembly`，并交由对应 L2 协议方言直连厂商，全程不让密钥接触 App 渲染层或宿主进程。

### API Key Connector 与 OAuth / Plan Connector

- **标准 API Key Connector：** 将用户提供的厂商 API Key 密封保存至 Runtime SecretStore；在非生产便携配置中可通过 `apiKeyEnv` 引用环境变量，但内联 `apiKey` 与 `apiKeyEnv` 不可同时填写。
- **OAuth / Plan Connector（`openai_chatgpt_plan`）：** 与标准 API Key 版 `openai` 严格区分。它使用 Nimi 发起的浏览器 OAuth（SIWC）授权流程，刷新令牌的轮换、并发串行化与原子落盘全部在本地 Runtime Connector 保管库内完成（直连 `https://auth.openai.com/api/accounts/oauth/token` 且不跟随 HTTP 重定向）。通过 `GET https://api.openai.com/v1/models` 发现的账号已授权新模型可在发布首日即作为 `DISCOVERED` 目标经 `POST /v1/responses` 调用。Runtime 绝不会在 `openai_chatgpt_plan` 与 API Key 版 `openai` 之间自动转换或回退；删除该 Connector 时，Runtime 会主动向 `https://auth.openai.com/api/accounts/oauth/revoke` 发起令牌吊销并如实反馈吊销确认结果。

### 已注册服务配置目录（49 种云端配置 + `local` 保留标识）

`runtime/internal/providerregistry/generated.go` 注册了 **50 个规范 Provider ID**（包含 **49 种云端服务配置** 与 1 个内置 `local` 路由保留标识），覆盖文本、多模态、图像、视频、语音、音乐与 3D 世界生成：

| 分类 | 标准厂商 ID |
| --- | --- |
| **通用大模型与多模态** | `anthropic`、`openai`、`openai_chatgpt_plan`、`openai_compatible`、`gemini`、`deepseek`、`mistral`、`cohere`、`xai`、`perplexity`、`kimi`、`glm`、`minimax`、`dashscope`、`volcengine`、`qianfan`、`stepfun`、`spark`、`spark_maas`、`spark_reasoning`、`mimo` |
| **云推理平台与聚合网关** | `openrouter`、`azure`、`bedrock`、`fireworks`、`groq`、`together`、`siliconflow`、`nimillm`、`typesafe` |
| **图像、视频与世界生成** | `flux`、`ideogram`、`stability`、`kling`、`luma`、`pika`、`runway`、`vidu`、`worldlabs`、`spaitial` |
| **语音、音色与音乐** | `elevenlabs`、`fish_audio`、`azure_speech`、`aws_polly`、`google_cloud_tts`、`volcengine_openspeech`、`loudly`、`mubert`、`soundverse` |
| **内置保留标识** | `local` *（仅用于本地路由分类；在 JSON 配置中填写 `providers.local` 会被拒绝）* |

## 外部执行器（`RuntimeExternalExecutorService`）

外部执行器允许进阶用户把自建的 **Ollama** 或 **ComfyUI** 服务接入 Nimi，同时避免向 App 暴露原始服务地址或 Bearer Token。与本地托管 Loadout 不同，Runtime 不负责安装、拉起或校验外部执行器的二进制文件；**外部执行器也不因部署在同一台主机而自动获得本地托管模式的严格本地隐私保证**。

### 支持的适配器与网络位置分类

| 适配器类型（`ExternalExecutorAdapterKind`） | 目标模型形态 | 发现与执行契约 |
| --- | --- | --- |
| `EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA` | 实时发现的模型（`ExternalOllamaTargetMetadata`） | 通过 `/api/tags` 与 `/api/show` 发现模型，并与 Nimi 的 Ollama 方言能力取交集（`completion`、`embedding`、`vision`、`tools`、`thinking`）。嵌入结果会把实测模型摘要（digest）纳入 `space_id`，防止同名模型替换后静默混用向量空间。 |
| `EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER` | 已保存工作流模板（`ExternalComfyWorkflowTemplate`） | 保存 `workflow_api.json` 图结构及显式 `input_bindings`（`STRING`、`INT64`、`FLOAT64`、`BOOL`、`IMAGE_REF`、`VIDEO_REF`、`AUDIO_REF`）和 `output_bindings`，派发前通过 `/object_info` 预检 `required_node_classes`。 |
| `EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2` | 已保存工作流模板（`ExternalComfyWorkflowTemplate`） | 沿用相同的模板与输入输出绑定契约，对接 Comfy API v2 端点。 |

每个 `ExternalExecutor` 都必须声明明确的 `ExternalExecutorLocality`：

- `EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST`：与 Runtime 位于同一台机器（例如 `http://127.0.0.1:11434` 或 `http://127.0.0.1:8188`）。其 `text.generate` 请求适用 `ScopeLocal`，豁免出站 PEM/PAT 拦截。
- `EXTERNAL_EXECUTOR_LOCALITY_LAN`：局域网内的其他主机，按 `ScopeOutbound` 执行出站内容检查。
- `EXTERNAL_EXECUTOR_LOCALITY_CLOUD`：公网或云端地址，按 `ScopeOutbound` 执行出站内容检查。

### 管理接口（`RuntimeExternalExecutorService`）

受信任的 Nimi Home 管理面调用 9 个 RPC：

- **执行器生命周期：** `CreateExternalExecutor`、`UpdateExternalExecutor`（修改 `base_url` 或轮换 `bearer_token` 会递增 `generation`）、`DeleteExternalExecutor`、`ListExternalExecutors`、`TestExternalExecutor`。
- **执行目标生命周期：** `DiscoverExternalTargets`（Ollama 实时发现）、`SaveExternalTarget`（原地新建或更新 ComfyUI 模板并重算 `content_sha256`，不破坏既有 `AIConfig` 引用）、`DeleteExternalTarget`、`ListExternalTargets`。

### 在 App 中查询可选目标

普通 App 不直接调用 `RuntimeConnectorService` 或 `RuntimeExternalExecutorService`，而是通过 `client.aiConfig.listOptions` 读取脱敏后的可选目标（或引导用户在 Nimi Center 中选择）：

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

## 相关文档

- [本地模型、Loadout 与 AIProfile 执行机制](/zh/runtime/local-models)
- [AI 内容风控与出站检查](/zh/runtime/ai-risk-control)
- [AI 配置接口（AI Config Surface）](/zh/sdk/ai-config-surface)

## Source Basis

- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/runtime/model-catalog.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/model-catalog.authority.yaml)
- [`proto/runtime/v1/connector.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/connector.proto)
- [`proto/runtime/v1/external_executor.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/external_executor.proto)
- [`runtime/internal/providerregistry/generated.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/providerregistry/generated.go)
