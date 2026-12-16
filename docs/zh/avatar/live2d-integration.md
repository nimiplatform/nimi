<!-- nimi-docs: {"authority":["definition.nimi.avatar.embodiment.product-boundary","rule.nimi.avatar.embodiment.r002"],"sources":["apps/avatar/src/shell/renderer/live2d/live2d-compatibility.ts"]} -->

# 为 Avatar 准备 Live2D 模型

从 Cubism 的 `*.model3.json` 和它引用的模型文件开始。只有分层图片压缩包，还无法驱动 Live2D 角色。通过适配清单把模型自身的参数、表情、动作和点击区域映射到 Avatar 的交互，无需修改原始美术资源。

Avatar 使用 Cubism SDK for Web（`kind: 'live2d'`）。要在应用里使用某个动作或表情，先核对下方的兼容等级。

## SDK 与渲染边界

| 环节 | 负责组件 |
| --- | --- |
| 底层引擎 | 官方 Cubism SDK for Web |
| 画布渲染 | `apps/avatar` 内部托管的 WebGL Canvas |
| 模型入口 | `*.model3.json` 及其声明的动作、表情、物理、姿势、纹理与点击区域 |
| 帧更新周期 | Cubism `model.update()`，由 Avatar 帧调度统一驱动 |
| 音频口型桥接 | `wLipSync` 驱动 `ParamMouthOpenY`（及可选 `ParamMouthForm`） |
| 包级元数据 | 经校验的 Live2D 适配清单 v1 与兼容性报告 |

底层参数写入能力仅在内部严格收窄到 `kind === 'live2d'` 后供翻译层使用；模型包与创作者脚本无法访问 Cubism 内部对象或运行自定义 JS。

## 资产加载管线

Avatar 按四个确定性步骤处理 Live2D 模型包：

1. **路径解析**：通过隔离的资产解析器定位并校验本地文件路径。
2. **资源加载**：解析 `*.model3.json`，载入 Moc 字节码、纹理、动作组、表情、物理与姿势文件。
3. **兼容性校验**：校验适配清单结构、授权元数据，并逐一核对清单中声明的语义目标在模型资源中是否真实存在。
4. **窗口边界计算**：根据物理与网格范围计算逻辑尺寸，让透明桌面窗口自然贴合角色轮廓。

## 兼容等级

| 等级 | 说明 |
| --- | --- |
| `unsupported` | 校验失败——只要产生任意一条诊断错误，计算结果即降为 `unsupported` |
| `render_only` | 基础渲染：可正常绘制模型（未提供适配清单或主动申请该等级时生效），但不承诺伙伴动作映射 |
| `semantic_basic` | 基础伙伴：`idle`、`neutral`、`greet`、`listening`、`thinking` 均映射到已验证的 Cubism 动作组 |
| `companion_complete` | 完整伙伴：覆盖全部 20 项标准伙伴动作（`happy`、`sad`、`shy`、`angry`、`surprised`、`confused`、`excited`、`worried`、`embarrassed`、`neutral`、`greet`、`farewell`、`agree`、`disagree`、`listening`、`thinking`、`idle`、`celebrating`、`sleeping`、`focused`） |

只有当诊断列表为空时，Avatar 才会授予清单申请的兼容等级。

## 编写适配清单（`schema_version: 1`）

适配清单可直接内嵌在模型包中：

```text
<model-package>/runtime/nimi/live2d-adapter.json
```

也可由启动器指定外部 Sidecar 文件；系统严格遵循单一来源原则，绝不合并内嵌清单与外部 Sidecar。

### 核心字段参考

| 字段 | 要求与用途 |
| --- | --- |
| `manifest_kind` | 固定为 `"nimi.avatar.live2d.adapter"` |
| `schema_version` | 固定为 `1` |
| `adapter_id` | 适配清单的稳定唯一标识 |
| `target_model` | `{ model_id, model3, expected_runtime_digest? }`（`model3` 为相对路径或 `"auto"`） |
| `license` | `{ redistribution: "allowed" \| "forbidden" \| "unknown", evidence, fixture_use: "committable" \| "operator_local_only" \| "not_allowed" }`（无法公开再分发的个人或第三方模型应设为 `"operator_local_only"`） |
| `compatibility.requested_tier` | `"render_only" \| "semantic_basic" \| "companion_complete"` |
| `semantics.motions` | `idle: { group }`、可选 `activities`（`group`、`weak_group`、`strong_group`、`disposition`）以及 `missing_activity`（`"diagnostic_no_success" \| "idle_degraded_with_diagnostic"`） |
| `semantics.expressions` | 可选 `map`（语义名 -> Cubism 表情 ID）与 `disposition` |
| `semantics.poses` | 可选 `map` 与 `disposition`（`status: "supported" \| "unsupported" \| "not_applicable"`；非 `supported` 时必须提供 `reason`） |
| `semantics.lipsync` | 可选 `mouth_open_y_parameter`、可选 `paramMouthForm`（`"supported" \| "absent"`）与 `disposition` |
| `semantics.physics` | `mode: "model_physics" \| "absent" \| "unsupported"` 与 `disposition` |
| `semantics.hit_regions` | 可选 `map`（`head`、`face`、`body`、`accessory` 对应的名称数组）、`fallback: "alpha_mask_only" \| "fail_closed"` 与 `disposition` |

缺失或不支持的能力必须显式标记为 `unsupported` 或 `not_applicable` 并附带非空 `reason`；任何未定义的未知键都会直接触发结构校验失败。

### 最小清单示例

```json
{
  "manifest_kind": "nimi.avatar.live2d.adapter",
  "schema_version": 1,
  "adapter_id": "ren-live2d-adapter",
  "target_model": {
    "model_id": "ren",
    "model3": "ren.model3.json"
  },
  "license": {
    "redistribution": "allowed",
    "evidence": "Model owner reviewed redistribution rights.",
    "fixture_use": "committable"
  },
  "compatibility": {
    "requested_tier": "semantic_basic"
  },
  "semantics": {
    "motions": {
      "idle": { "group": "Idle" },
      "activities": {
        "neutral": { "group": "RenNeutral" },
        "greet": { "group": "RenGreet" },
        "listening": { "group": "RenListening" },
        "thinking": { "group": "RenThinking" }
      },
      "missing_activity": "diagnostic_no_success"
    },
    "expressions": {
      "map": { "happy": "smile" },
      "disposition": { "status": "supported" }
    },
    "poses": {
      "map": {},
      "disposition": {
        "status": "not_applicable",
        "reason": "Model has no pose3 file."
      }
    },
    "lipsync": {
      "mouth_open_y_parameter": "ParamMouthOpenY",
      "disposition": { "status": "supported" }
    },
    "physics": {
      "mode": "model_physics",
      "disposition": { "status": "supported" }
    },
    "hit_regions": {
      "map": {
        "head": ["head"],
        "body": ["body"]
      },
      "fallback": "alpha_mask_only",
      "disposition": { "status": "supported" }
    }
  }
}
```

## 制作核对清单

- [ ] 模型根目录有且仅有一个 `*.model3.json`。
- [ ] `target_model.model_id` 与解析出的模型 ID 完全一致。
- [ ] `FileReferences.Moc` 与所有引用的纹理文件均存在。
- [ ] 已配置有效的循环 `idle` 动作组。
- [ ] 申请 `semantic_basic` 时，`neutral`、`greet`、`listening`、`thinking` 均有有效映射（申请 `companion_complete` 时覆盖全部 20 项动作）。
- [ ] 所有映射的表情 ID 均存在于 `FileReferences.Expressions` 中。
- [ ] 声明支持口型同步时，`mouth_open_y_parameter` 已在 `model3.json` 的 `Groups` 中声明。
- [ ] 点击区域别名匹配 `HitAreas` 声明，或已设置合理的 `fallback`。
- [ ] `fixture_use: "committable"` 的测试模型必须具备 `license.redistribution: "allowed"`。

## 验证模型变更

1. 将适配清单置于 `<model-package>/runtime/nimi/live2d-adapter.json`（或指定外部 Sidecar 路径）并逐项核对上述清单。
2. 在本地启动 Avatar 窗口，检查计算出的兼容等级以及是否产生诊断错误码（本地启动与 Live2D 验证方式见 [`apps/avatar/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/README.md)）。

## 诊断错误码（全部 11 项）

只要命中以下任意一项诊断，兼容性报告的等级就会置为 `unsupported`，避免掩盖部分失效：

| 诊断错误码 | 触发原因与修复建议 |
| --- | --- |
| `AVATAR_LIVE2D_COMPAT_MANIFEST_MISSING` | 当前校验路径要求提供适配清单，但未找到清单文件；请补充 `<model-package>/runtime/nimi/live2d-adapter.json` 或配置外部 Sidecar。 |
| `AVATAR_LIVE2D_COMPAT_MANIFEST_INVALID` | 清单 JSON 无法通过严格结构校验（语法错误、`manifest_kind`/`schema_version` 不符、缺少必填项、包含未知字段，或非 `supported` 的 `disposition` 缺少 `reason`）。 |
| `AVATAR_LIVE2D_COMPAT_MODEL_ID_MISMATCH` | `target_model.model_id` 与已加载模型的 `modelId` 不一致。 |
| `AVATAR_LIVE2D_COMPAT_LICENSE_UNVERIFIED` | `license.fixture_use` 为 `"committable"`，但 `license.redistribution` 不是 `"allowed"`。 |
| `AVATAR_LIVE2D_COMPAT_MOTION_MISSING` | `semantics.motions.idle.group` 或某项动作的 `group` / `weak_group` / `strong_group` 在模型动作组中不存在。 |
| `AVATAR_LIVE2D_COMPAT_EXPRESSION_MISSING` | `semantics.expressions.map` 中某个条目指向了模型中不存在的表情 ID。 |
| `AVATAR_LIVE2D_COMPAT_POSE_UNAVAILABLE` | 清单声明了姿势映射或 `poses.disposition.status: "supported"`，但模型缺少 `pose3.json`（`posePath` 为空）。 |
| `AVATAR_LIVE2D_COMPAT_LIPSYNC_PARAMETER_MISSING` | `lipsync.disposition.status` 为 `"supported"`，但未填写 `mouth_open_y_parameter` 或该参数未在 `model3.json` 的 `Groups` 中声明。 |
| `AVATAR_LIVE2D_COMPAT_PHYSICS_UNAVAILABLE` | `physics.mode` 为 `"model_physics"` 或 `physics.disposition.status` 为 `"supported"`，但模型缺少 `physics3.json`（`physicsPath` 为空）。 |
| `AVATAR_LIVE2D_COMPAT_HIT_REGION_MISSING` | `hit_regions.disposition.status` 为 `"supported"`，但某个语义区域（`head`、`face`、`body`、`accessory`）的所有别名都无法匹配 `HitAreas` 中的 `Id` 或 `Name`。 |
| `AVATAR_LIVE2D_COMPAT_UNSUPPORTED_SEMANTIC` | 清单申请了 `semantic_basic` 或 `companion_complete`，但遗漏了该等级必需的 `semantics.motions.activities.<id>.group` 映射。 |

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`apps/avatar/src/shell/renderer/live2d/live2d-compatibility.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/live2d/live2d-compatibility.ts)
