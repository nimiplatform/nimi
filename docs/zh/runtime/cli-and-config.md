# 启动 Runtime 并检查配置

调试自己的应用时，打开 Nimi Home 并启用[开发者模式](/zh/start/install)。如果要检查 Windows 安装版服务或从主仓源码运行，请在下表选择对应的启动方式。

产品数据存放位置由 `nimi.json` 中的数据根目录决定。正式安装的 Runtime 使用操作系统受保护的服务自有配置；仅在非生产环境或隔离测试中，可通过 `NIMI_RUNTIME_CONFIG_PATH` 显式传入便携 JSON 配置或设置 `NIMI_RUNTIME_*` 环境变量并重启 Runtime 生效。将数据根目录与便携配置拆开，可避免测试配置时误移动用户数据。

## 各平台启动与托管方式

| 运行场景 | 启动入口 | 托管机制与日志查看方式 |
| --- | --- | --- |
| **已安装 Windows（x64）** | Windows 固定服务（`nimi start` / `stop` / `status`） | 由 Windows 服务控制管理器以固定服务身份运行。`nimi serve` 仅供服务启动器调用，不要在普通用户终端里直接运行。 |
| **已安装 macOS（arm64）** | Nimi 桌面端 Home | 由桌面端直接托管本地 Runtime 守护进程；仅限 Windows 固定服务的控制命令（`nimi start`、`stop`、`status`、`health` 以及 `doctor` 的服务检测）在 macOS 和 Linux 构建上不可用。 |
| **仓库源码开发（macOS arm64 / Windows x64）** | `pnpm dev:runtime`（`scripts/dev-runtime.mjs`） | 在当前用户会话中启动 `nimi-source-supervisor` 并将日志直接输出到终端（不支持 Linux，会在启动检查时以 `source-runtime-platform-unsupported` 退出）。默认对接官方 Realm；如需连接本地 Realm，请在 `pnpm dev:runtime` 和 `pnpm dev:desktop` 后同时附加 `-- --realm local`。 |

## 公开 `nimi` CLI 命令参考

执行 `nimi <command> --help` 可查看各子命令的参数详情。使用时请明确区分三类命令：**跨平台版本查看**、**显式指定 `NIMI_RUNTIME_CONFIG_PATH` 的便携配置管理**以及**仅限 Windows 固定服务的系统服务控制**。

| 命令 | 适用范围 | 用途 |
| --- | --- | --- |
| `nimi version` | 跨平台（全部系统构建） | 输出 Runtime 二进制版本号。 |
| `nimi config init [--force --json]` | 跨平台（需显式设置 `NIMI_RUNTIME_CONFIG_PATH`） | 以原子写入方式（`0600`）初始化一份非生产便携 schema v1 配置文件。 |
| `nimi config get [--json]` | 跨平台（需显式设置 `NIMI_RUNTIME_CONFIG_PATH`） | 打印该显式配置文件解析后的 Runtime 配置。 |
| `nimi config set [--stdin\|--file PATH] [--set k=v ...] [--unset k ...] [--json]` | 跨平台（需显式设置 `NIMI_RUNTIME_CONFIG_PATH`） | 校验并原子更新配置项。 |
| `nimi config validate [--json]` | 跨平台（需显式设置 `NIMI_RUNTIME_CONFIG_PATH`） | 校验显式指定的配置文件并报告字段或范围错误；未设置 `NIMI_RUNTIME_CONFIG_PATH` 时会失败退出。 |
| `nimi serve` | 生产服务启动器 | 在已安装固定服务身份下进入生产守护进程生命周期。 |
| `nimi start [--timeout 15s] [--json]` | 仅 Windows 固定服务 | 启动已安装的 Windows Runtime 服务。 |
| `nimi stop [--timeout 10s] [--json]` | 仅 Windows 固定服务 | 正常停止已安装的 Windows Runtime 服务（不提供 `--force` 选项）。 |
| `nimi status [--json]` | 仅 Windows 固定服务 | 查看固定服务状态（`service-running` 或 `stopped`）；在 macOS/Linux 上会返回非零退出码。 |
| `nimi health [--json]` | 仅 Windows 固定服务 | 查询 Windows 受保护服务控制器状态（`service-running` 或 `stopped`）；macOS/Linux 由桌面端托管 Runtime，执行该命令会返回不可用并退出非零。服务处于运行状态也不代表账号已登录或模型已就绪。 |
| `nimi doctor [--json] [--acknowledge-job-isolation PATH]` | 仅 Windows 固定服务（`--acknowledge-job-isolation PATH` 跨平台可用） | 检查二进制版本、便携配置、SDK 以及 Windows 固定服务状态；在 macOS/Linux 上除 `--acknowledge-job-isolation PATH` 外会因无系统服务控制器而退出非零。 |
| `nimi logs` | 全平台不可用 | 出于保护边界，CLI 不暴露受保护服务日志；源码开发请直接查看运行 `pnpm dev:runtime` 的终端输出。 |

在仓库根目录可直接通过 `pnpm` 脚本调用常用运维命令：

```sh
# 跨平台查看二进制版本
pnpm runtime:cmd -- version

# 显式指定非生产便携配置路径后初始化、校验与查看（必须设置 NIMI_RUNTIME_CONFIG_PATH）
NIMI_RUNTIME_CONFIG_PATH=/tmp/nimi-runtime-dev.json pnpm runtime:config:init
NIMI_RUNTIME_CONFIG_PATH=/tmp/nimi-runtime-dev.json pnpm runtime:config:validate
NIMI_RUNTIME_CONFIG_PATH=/tmp/nimi-runtime-dev.json pnpm runtime:config:get

# 在 macOS arm64 / Windows x64 上启动源码开发守护进程（默认对接官方 Realm）
pnpm dev:runtime

# 仅限 Windows 固定服务的检测命令（macOS/Linux 上会返回不可用并退出非零）
pnpm runtime:health
pnpm runtime:cmd -- doctor
```

在 Windows 源码环境下，`pnpm runtime:start`、`pnpm runtime:stop` 和 `pnpm runtime:status` 会先编译守护进程再调用对应的服务控制命令。内部工作进程子命令（`managed-image-backend`、`ort-worker`、`sherpa-worker`）以及 macOS 受保护状态工具（`macos-protected-state-{provision,status,reset}`）由 Runtime 或安装程序自动调度，普通 App 开发者无需手动执行。

## 产品控制与 `<dataRoot>` 目录布局

产品控制记录 `nimi.json` 是 `dataRoot.path` 的唯一来源：

- **macOS：** `~/.nimi/nimi.json`
- **Windows：** `%USERPROFILE%\.nimi\nimi.json`

服务自持的密封凭据、会话密钥与安全账本存放在操作系统受保护目录中（例如 Windows 上的 `%ProgramData%\Nimi\Runtime\Protected`），严禁手动迁移到用户可写目录。

在生效的 `<dataRoot>` 下，Runtime 统一管理 7 个核心数据子目录以及按环境隔离的状态分区（见 `runtime/internal/config/data_plane.go`）：

```text
<dataRoot>/
├── models/         # 已校验的本地模型权重（GGUF、safetensors 等）
├── dependencies/   # 已下载的运行依赖包（CUDA、Python/uv、引擎归档）
├── environments/   # Runtime 托管的可执行环境与隔离工作进程
├── apps/           # 已安装 Nimi App 的应用包数据（apps/packages）
├── accounts/       # 按账号主体隔离的数据目录
├── core/           # 正式安装环境的账号、会话、App 与审计状态库
├── dev/<realm>/    # 源码开发按 Realm（official | local）隔离的私有状态
├── logs/           # 轮转运维日志
└── audit/          # 本地审计导出目录（独立于受保护安全账本）
```

## 配置文件结构（`FileConfig`）

Runtime 按三级优先级解析配置：**环境变量 > 便携 JSON 配置文件 > 内置默认值**。配置只在进程启动时加载并校验，修改后需重启守护进程生效；写入操作始终采用临时文件落盘同步并原子重命名（权限 `0600`）。

### 便携配置文件约束

在自动化测试或开发沙箱中，可通过 `NIMI_RUNTIME_CONFIG_PATH` 显式指定便携 JSON 配置文件路径。Runtime 不再自动探测 `~/.nimi/runtime/config.json`，并且明确禁止将 `NIMI_RUNTIME_CONFIG_PATH` 指向该历史路径。

::: warning 便携配置禁止包含产品控制独占字段
通过 `NIMI_RUNTIME_CONFIG_PATH` 加载的便携配置一旦包含 `dataRootRef` 或任何 `managedRoots.*` 字段（`models`、`dependencies`、`environments`、`apps`、`accounts`、`logs`、`audit`），Runtime 会直接拒绝启动（fail-closed）。数据根目录只能通过 `nimi.json` 中的 `dataRoot.path` 管理。
:::

### 便携 `config.json` 示例

除结构化分组外，顶层配置字段保持扁平（`schemaVersion: 1`）。云端服务商凭据与端点由桌面端 Home 的云服务连接器统一管理，`nimi config set` 会拒绝修改任何 `providers.*` 字段。

```json
{
  "schemaVersion": 1,
  "shutdownTimeoutSeconds": 10,
  "localService": {
    "enabled": true,
    "mode": "desktop-local"
  },
  "aiHttpTimeoutSeconds": 30,
  "globalConcurrencyLimit": 8,
  "perAppConcurrencyLimit": 2,
  "idempotencyCapacity": 10000,
  "auditRingBufferSize": 20000,
  "localAuditCapacity": 5000,
  "sessionTtlMinSeconds": 60,
  "sessionTtlMaxSeconds": 86400,
  "logLevel": "info",
  "auth": {
    "jwt": {
      "issuer": "https://realm.nimi.ai",
      "audience": "nimi-runtime",
      "jwksUrl": "https://realm.nimi.ai/api/auth/jwks",
      "revocationUrl": "https://realm.nimi.ai/api/auth/sessions/introspect"
    },
    "account": {
      "realmBaseUrl": "https://realm.nimi.ai",
      "realmRealtimeUrl": "https://realm.nimi.ai"
    }
  },
  "engines": {
    "llama": {
      "enabled": true,
      "version": "b12823",
      "port": 1234
    },
    "speech": {
      "enabled": false,
      "version": "0.1.0",
      "port": 8330
    }
  },
  "scheduling": {
    "diskDenialThresholdBytes": 524288000,
    "slowdownRamThresholdBytes": 2147483648,
    "slowdownVramThresholdBytes": 1073741824,
    "slowdownDiskThresholdBytes": 2147483648,
    "preemptionOccupancyPercent": 75
  }
}
```

`ValidateFileConfig` 强制校验的范围如下：

- `schemaVersion`：必须等于 `1`。
- `localService`：若配置该对象，必须同时提供 `enabled` 与 `mode: "desktop-local"`。
- `shutdownTimeoutSeconds`：`1..600`（默认 `10`）。
- `aiHttpTimeoutSeconds`：`1..600`（默认 `30`）。
- `globalConcurrencyLimit`：`1..256`（默认 `8`）；`perAppConcurrencyLimit`：`1..128`（默认 `2`，且不能大于 `globalConcurrencyLimit`）。
- `sessionTtlMinSeconds`：`1..86400`（默认 `60`）；`sessionTtlMaxSeconds`：`1..604800`（默认 `86400`，且不能小于 `sessionTtlMinSeconds`）。
- `idempotencyCapacity`、`auditRingBufferSize`、`localAuditCapacity`：`1..1000000`。
- `auth.jwt`：`issuer`、`audience`、`jwksUrl`、`revocationUrl` 四项必须同时提供或同时省略。
- `engines.{llama,speech}.port`：`1..65535`。

## 生效中的 `NIMI_RUNTIME_*` 环境变量

| 环境变量 | 对应 JSON 字段 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `NIMI_RUNTIME_CONFIG_PATH` | — | *（无）* | 显式指定非生产便携 JSON 配置文件路径。 |
| `NIMI_RUNTIME_LOG_LEVEL` | `logLevel` | `info` | 最低日志级别（`debug`、`info`、`warn`、`error`）。 |
| `NIMI_RUNTIME_SHUTDOWN_TIMEOUT` | `shutdownTimeoutSeconds` | `10s` | 优雅停机超时时间（Go 时长格式，例如 `15s`）。 |
| `NIMI_RUNTIME_AI_HTTP_TIMEOUT_SECONDS` | `aiHttpTimeoutSeconds` | `30` | 上游 AI 厂商 HTTP 请求超时秒数。 |
| `NIMI_RUNTIME_GLOBAL_CONCURRENCY_LIMIT` | `globalConcurrencyLimit` | `8` | 全局并发 AI 请求上限。 |
| `NIMI_RUNTIME_PER_APP_CONCURRENCY_LIMIT` | `perAppConcurrencyLimit` | `2` | 单个 App 的并发 AI 请求上限。 |
| `NIMI_RUNTIME_IDEMPOTENCY_CAPACITY` | `idempotencyCapacity` | `10000` | 内存幂等缓存 LRU 容量。 |
| `NIMI_RUNTIME_AUDIT_RING_BUFFER_SIZE` | `auditRingBufferSize` | `20000` | 内存审计环形缓冲区容量。 |
| `NIMI_RUNTIME_LOCAL_AUDIT_CAPACITY` | `localAuditCapacity` | `5000` | 本地运行审计缓存容量。 |
| `NIMI_RUNTIME_SESSION_TTL_MIN_SECONDS` | `sessionTtlMinSeconds` | `60` | 会话最小允许 TTL（秒）。 |
| `NIMI_RUNTIME_SESSION_TTL_MAX_SECONDS` | `sessionTtlMaxSeconds` | `86400` | 会话最大允许 TTL（秒）。 |
| `NIMI_RUNTIME_ALLOW_LOOPBACK_PROVIDER_ENDPOINT` | — | `false` | 本地测试时是否允许向回环地址厂商端点发起非 TLS HTTP 请求。 |
| `NIMI_RUNTIME_AUTH_JWT_{ISSUER,AUDIENCE,JWKS_URL,REVOCATION_URL}` | `auth.jwt.*` | `""` | 原子生效的 JWT 验签与吊销查询配置组。 |
| `NIMI_RUNTIME_ACCOUNT_REALM_BASE_URL` | `auth.account.realmBaseUrl` | `NIMI_REALM_URL` | 用于 OAuth 端点发现与代理请求的 Realm API 源地址。 |
| `NIMI_RUNTIME_ACCOUNT_REALM_REALTIME_URL` | `auth.account.realmRealtimeUrl` | `NIMI_REALTIME_URL` | Runtime 私有的 Realm 实时服务地址。 |
| `NIMI_RUNTIME_ACCOUNT_{AUTHORIZATION,TOKEN}_URL` | `auth.account.{authorizationUrl,tokenUrl}` | `""` | 测试或预发环境显式覆盖 OAuth 授权与换票地址。 |
| `NIMI_RUNTIME_ENGINE_LLAMA_{ENABLED,VERSION,PORT}` | `engines.llama.*` | `false`、`b12823`、`1234` | 托管 `llama.cpp` 推理引擎参数。 |
| `NIMI_RUNTIME_ENGINE_SPEECH_{ENABLED,VERSION,PORT}` | `engines.speech.*` | `false`、`0.1.0`、`8330` | 托管语音引擎参数。 |
| `NIMI_RUNTIME_ENGINE_MANAGED_IMAGE_BACKEND_SOURCE` | — | `""` | Runtime 内部使用的托管图像后端归档源选择器。 |
| `NIMI_RUNTIME_SCHEDULING_DISK_DENIAL_THRESHOLD_BYTES` | `scheduling.diskDenialThresholdBytes` | `524288000`（500 MiB） | 剩余磁盘低于该阈值时拒绝调度重型任务。 |
| `NIMI_RUNTIME_SCHEDULING_SLOWDOWN_{RAM,VRAM,DISK}_THRESHOLD_BYTES` | `scheduling.slowdown*ThresholdBytes` | 2 GiB / 1 GiB / 2 GiB | 触发 `slowdown_risk` 提示的可用内存、显存与磁盘阈值。 |
| `NIMI_RUNTIME_SCHEDULING_PREEMPTION_OCCUPANCY_PERCENT` | `scheduling.preemptionOccupancyPercent` | `75` | 触发 `preemption_risk` 的全局槽位占用百分比。 |
| `NIMI_RUNTIME_CLOUD_<PROVIDER>_{BASE_URL,API_KEY}` | — | `""` | 非生产/开发测试用的云服务覆盖变量，支持 13 个规范 ID（`DASHSCOPE`、`DEEPSEEK`、`GEMINI`、`GLM`、`KIMI`、`MINIMAX`、`MIMO`、`NIMILLM`、`OPENAI`、`OPENAI_COMPATIBLE`、`OPENROUTER`、`VOLCENGINE`、`VOLCENGINE_OPENSPEECH`）；正式环境请使用桌面端 Home 云服务连接器。 |

## 已废弃且启动即拒绝的环境变量与配置键

以下旧版路由、直连本地端点及远程目录覆盖配置均已退役。只要检测到这些环境变量非空或出现在配置文件中，Runtime 就会拒绝启动并输出明确提示（见 `runtime/internal/config/load.go` 与 `file_config_io.go`）：

- **已废弃路由与本地端点变量：** `NIMI_RUNTIME_DEFAULT_LOCAL_TEXT_MODEL`、`NIMI_RUNTIME_DEFAULT_CLOUD_PROVIDER`、`NIMI_RUNTIME_LOCAL_LLAMA_{BASE_URL,API_KEY}`、`NIMI_RUNTIME_LOCAL_MEDIA_{BASE_URL,API_KEY}`、`NIMI_RUNTIME_LOCAL_SPEECH_{BASE_URL,API_KEY}`、`NIMI_RUNTIME_LOCAL_AI_{BASE_URL,API_KEY}`、`NIMI_RUNTIME_ENGINE_MEDIA_{ENABLED,VERSION,PORT}`（以及 JSON 键 `defaultLocalTextModel`、`defaultCloudProvider`、`providers.local`、`providers.<id>.defaultModel`、`engines.media`、`grpcAddr`、`httpAddr`、`usageStatsBufferSize`、嵌套 `runtime` 对象与 `auth.developerRegistration`）。
- **已废弃远程与自定义目录变量：** `NIMI_RUNTIME_MODEL_CATALOG_REMOTE_ENABLED`、`NIMI_RUNTIME_MODEL_CATALOG_REMOTE_URL`、`NIMI_RUNTIME_MODEL_CATALOG_REFRESH_INTERVAL`、`NIMI_RUNTIME_MODEL_CATALOG_CACHE_PATH`、`NIMI_RUNTIME_MODEL_CATALOG_CUSTOM_DIR`（及对应 JSON 键）。

启动前请清理这些遗留项，改用 `AIConfig`、本机 Loadout、云端 Connector 或已注册的外部执行器来配置执行目标。

## 相关文档

- [开发环境搭建](/zh/start/install)
- [故障排查](/zh/start/troubleshooting)
- [本地审计与 AI 活动观测](/zh/runtime/audit-local)

## Source Basis

- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/protected-session.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/protected-session.authority.yaml)
- [`runtime/cmd/nimi/usage_text.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/cmd/nimi/usage_text.go)
- [`runtime/cmd/nimi/runtime_health_commands.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/cmd/nimi/runtime_health_commands.go)
- [`runtime/cmd/nimi/doctor_commands.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/cmd/nimi/doctor_commands.go)
- [`runtime/internal/daemonctl/protected_service_controller_stub.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/daemonctl/protected_service_controller_stub.go)
- [`runtime/internal/config/types.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/types.go)
- [`runtime/internal/config/load.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/load.go)
- [`runtime/internal/config/file_config_io.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/file_config_io.go)
- [`runtime/internal/config/data_plane.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/data_plane.go)
- [`scripts/dev-runtime.mjs`](https://github.com/nimiplatform/nimi/blob/main/scripts/dev-runtime.mjs)
