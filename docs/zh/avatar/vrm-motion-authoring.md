<!-- nimi-docs: {"authority":["definition.nimi.avatar.embodiment.product-boundary","rule.nimi.avatar.embodiment.r002"],"sources":["apps/avatar/src/shell/renderer/vrm/vrm-capability-profile.ts","apps/avatar/src/shell/renderer/vrm/vrm-mapping-sidecar.ts","apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts"]} -->

# 为 VRM 角色配置动作

如果角色能转头却无法跟随视线目标，先检查骨骼、表情预设和关节限位。能力描述文件记录模型能做什么，配套的映射文件（Sidecar）把这些能力对应到 Avatar。动作生成器根据受支持的动作路径生成可重复的运动。

Avatar 会核对模型指纹和能力描述，拒绝不支持的姿势。使用 Cubism 资源时，请参阅 [Live2D 指南](/zh/avatar/live2d-integration)。

## VRM 能力描述文件

每个 VRM 模型都会依据类型化能力描述文件声明自身真实具备的能力：

- **身份标识**：`profile_id`、`backend_kind`（`vrm`）与 `model_fingerprint`。
- **生成动作声明**：`generated_motion` 互斥地列出支持与不支持的路由以及关节安全限位。
- **骨骼与表情事实**：人形骨骼映射、表情预设、LookAt 视线目标和关节旋转范围。（Live2D 模型则通过 [Live2D 适配清单](/zh/avatar/live2d-integration) 声明动作组、表情 ID 与参数 ID，不使用 VRM Sidecar。）

只声明模型真实具备的能力；缺失能力描述文件、指纹不匹配或目标不受支持都会直接拒绝，避免拉扯变形或伪造成功。

## 确定性生成动作路由

当 Runtime 下发已准入的语义动作（例如 `agree`）时，Avatar 会将其映射到内置 VRM 后端路由：

| 路由 ID | 作用 |
| --- | --- |
| `idle_subtle` | 轻量待机姿态与呼吸动作 |
| `listen_lean` | 倾听时的前倾姿态 |
| `nod_yes` | 点头表示赞同 |
| `shake_no` | 摇头表示否定 |
| `greet_wave` | 挥手问候 |

这些 ID 属于 Avatar 内部后端路由，并非新的 Runtime 公共动作名。给定 `(model, route, intensity, loop)`，VRM 生成动作提供器会返回生成的动画片段，或在缺少能力描述、目标不支持或姿态不安全时返回带 `reasonCode` 的 `fail_closed` 结果，绝不会静默退回待机动作。

## VRM 映射 Sidecar 结构

映射 Sidecar 将单条已准入的 VRM 路由绑定到经验证的模型目标。解析器只接受以下**封闭的顶层字段**，任何未定义字段（包括 `route` 或 `fallback`）均会报错：

| 字段 | 约束说明 |
| --- | --- |
| `sidecar_id` | 非空唯一映射标识 |
| `route_id` | 上表中的已准入 VRM 路由 ID |
| `backend_kind` | 必须为 `vrm` |
| `profile_id` | 必须与参与评估的 VRM 能力描述文件一致 |
| `confidence` | `0` 到 `1` 之间的数值，需满足 `>= threshold` 才可准入 |
| `threshold` | `0.82` 到 `1` 之间的数值；可提高但不能低于 `0.82` 下限 |
| `manual_confirmation` | `unconfirmed`、`confirmed` 或 `rejected` |
| `source_kind` | `deterministic_manifest`、`static_name_match`、`llm_semantic_match` 或 `human_review` |
| `target_fields` | 非空列表，每项包含 `target_kind`、`name` 及可选 `role` |

核心准入规则：

- **合法 `target_kind`**：`humanoid_bone`、`expression_preset`、`lookat`、`motion_group` 与 `parameter_id`；所有目标都必须与当前 VRM 能力描述文件中的事实相符。
- **LLM 推导映射必须人工确认**：凡 `source_kind` 为 `llm_semantic_match` 的映射，必须在 `manual_confirmation: confirmed` 后才予准入。
- **不做候选排序或回退**：`confidence` 仅用于与 `threshold` 比较决定是否准入，不用于多条重复映射之间的择优；每条路由应只提供一条明确映射。

### 结构示例

```yaml
sidecar_id: demo-nod
route_id: nod_yes
backend_kind: vrm
profile_id: demo-vrm-profile
confidence: 0.95
threshold: 0.9
manual_confirmation: confirmed
source_kind: human_review
target_fields:
  - target_kind: humanoid_bone
    name: neck
```

通过结构解析并不代表模型已经可以执行该动作；完整评估还会核对 `profile_id`、`backend_kind`、`route_id`、确认状态以及已加载模型上的骨骼和表情事实。

## `.vrma` 动画交换格式

Avatar 通过 `@pixiv/three-vrm-animation`（共享 GLTF 加载器上注册的 `VRMAnimationLoaderPlugin`）支持 `.vrma` 用于动画制作、资产交换与离线检查。

在正式运行时的 Avatar 产品路径中，待机与伙伴动作由确定性生成动作提供器驱动——仅仅把 `idle_subtle.vrma` 放进模型目录不会自动替换产品待机行为。

## 验证模型变更

1. 核对模型与能力描述文件的 `model_fingerprint`、`backend_kind` 和 `profile_id` 是否一致。
2. 逐条核对声明的路由与封闭 Sidecar 结构是否通过校验。
3. 在本地启动 Avatar 窗口验证真实渲染表现与失败诊断（开发启动、冒烟测试与 VRM 诊断方法参见 [`apps/avatar/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/README.md)）。

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`apps/avatar/src/shell/renderer/vrm/vrm-capability-profile.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-capability-profile.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-mapping-sidecar.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-mapping-sidecar.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-loader.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-loader.ts)
- [`apps/avatar/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/README.md)
