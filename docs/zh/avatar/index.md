<!-- nimi-docs: {"authority":["definition.nimi.avatar.embodiment.product-boundary","rule.nimi.avatar.embodiment.r002"],"sources":["kit/features/avatar/src/host-handoff-port.ts","apps/avatar/src/shell/renderer/app-shell/composition-state.ts","apps/avatar/src/shell/renderer/semantic-projection/event-dispatch.ts"]} -->

# 让伙伴出现在桌面上

在 Nimi Home 为当前伙伴打开 **Avatar**，就能在桌面浮窗里看到 Live2D 或 VRM 形象。播放支持朗读的回复时，Avatar 根据这一条回复的音频和时间信息同步口型。

Avatar（`nimi.avatar`）随桌面安装包提供。它在本机绘制形象、播放动作。对话由 Runtime 保存，通过受保护会话向 Avatar 提供更新。更换外观时，原来的对话仍然保留。

**想制作模型？** 先看 [Live2D 素材与参数](/zh/avatar/live2d-integration)或 [VRM 骨骼与动作](/zh/avatar/vrm-motion-authoring)。

## 宿主无关的具身管线

```text
Runtime（LocalAgent 大脑与主对话）
  ├─ 具身状态更新（activity_requested、emotion_changed）
  └─ 最终语音资产（通过 conversation.readArtifact 读取）
                    │
                    v  [受保护 App 会话]
Avatar 中立层（apps/avatar）
  ├─ 会话与启动上下文校验（CompositionState）
  ├─ 语义动作 / 表情映射与本地平滑
  └─ 本地音频播放与口型权重计算
                    │
         +----------+----------+
         v                     v
   Live2D 分支            VRM 3D 分支
  (Cubism WebGL)       (Three.js / three-vrm)
```

Avatar 在调度到底层图形引擎前，所有输入均保持在引擎中立层处理：

- **封闭后端集合**：仅支持 `live2d` 与 `vrm` 两种渲染后端（`nimi2d` 已退役并在清单校验阶段直接拒绝）。单一工厂负责校验模型清单并初始化对应分支；模型包不能注入自定义渲染器或创作者 JavaScript 脚本。
- **统一分支契约**：每个图形分支都实现统一接口，包括 `kind`（`'live2d' | 'vrm'`）、`nominalBounds`（逻辑视口尺寸与归一化身体中心）、语义动作/表情/复位适配接口、渲染 `surface`、`metadata()` 与 `shutdown()`。
- **本地最终语音播放**：Avatar 通过自身受保护会话读取主对话的最终语音 `artifactId`，在本地完成音频播放与口型分析。高频嘴部权重与 WebGL 绘制状态完全留在本地渲染链路中，不会回传给 Runtime 公共协议。

## 本地观察事件

Avatar 内部驱动消费 Runtime 发来的具身更新（`runtime.agent.presentation.activity_requested`、`runtime.agent.state.emotion_changed`），并在本地派发以下观察事件（仅供内部渲染和交互反馈使用，不是跨 App 命令接口）：

| 事件名 | 含义 |
| --- | --- |
| `avatar.before.activity.start` | 映射执行前检查，可能被当前取消策略拦截 |
| `avatar.activity.start` | 当前动作映射开始应用时触发 |
| `avatar.activity.end` | 该映射落定时触发（可能紧随 `start` 连续发出，不代表物理动画片段播放完毕） |
| `avatar.activity.cancel` | 动作在执行前被本地策略取消时触发 |
| `avatar.expression.change` | 本地表情映射发生变化时触发 |
| `avatar.user.click` | 指针命中已验证的点击区域时触发 |
| `avatar.speak.interrupt` | 当前本地语音播放或口型同步被打断时触发 |

语音播放生命周期由本地状态总线管理（资产读取路径使用内部 `avatar.conversation.voice.audio_chunk` 事件），不会触发 `avatar.speak.start` 或 `avatar.speak.end`。

## 实例启动与 `CompositionState` 生命周期

### 启动交接

当桌面端 Home 或其他界面拉起、聚焦 Avatar 时，会通过 Avatar 宿主端口提交 `AvatarHostHandoffRequest`，携带目标定位字段：`agentHandle`、`conversationAnchorId`、`avatarInstanceId`、`launchSource`、`switchIntentRef`、`committedPresentationRef` 与 `temporaryCustodyRef`（未使用的可空字段传 `null`）。

所有交接字段在经宿主与 Runtime 复验前都仅视作非可信提示。由于 `agentHandle` 严格绑定调用方会话，Avatar 绝不会直接复用传入的句柄作为权限凭据，而是先校验自己的无凭据受保护 App 会话，再根据 `conversationAnchorId` 在当前会话内向 Runtime 解析出专属的 `agentHandle`。若要将已运行的 Avatar 切换为另一位 Agent，必须经用户确认并重新提交一次性 `switchIntentRef`。

### 就绪诊断状态（`CompositionState`）

Avatar 根据会话、驱动、模型和启动上下文的检查结果决定呈现视图：

| `CompositionState` | 含义 | 产品交互是否可用 |
| --- | --- | --- |
| `loading` | 壳层或 Runtime 初始化尚未完成 | 不可用 |
| `ready` | 会话、驱动与模型前置条件全部通过（交互还需图形后端就绪） | 后端就绪后可用 |
| `fixture_not_verified` | 开发预览模型可见，但显式标记为非正式产品输出 | 不可用 |
| `degraded_reauth_required` | 受保护 App 会话需要重新认证或续期 | 不可用 |
| `degraded_cloud_offline` | 必需的 Realm 传输链路不可用 | 不可用 |
| `degraded_runtime_unavailable` | Runtime 绑定、驱动或模型前置条件不可用 | 不可用 |
| `degraded_launch_context_invalid` | 渲染器启动上下文未通过格式校验 | 不可用 |
| `error_bootstrap_fatal` | 未归类的启动致命错误 | 不可用 |

运行期间如果 Runtime 断开连接，Avatar 会卸载模型舞台与伙伴交互界面并展示诊断视图，直到重新建立有效会话与绑定后再恢复。

## 模型制作指南

- [Live2D 集成与适配清单](/zh/avatar/live2d-integration) — Cubism 模型加载流程、兼容等级、适配清单 v1 写法以及全部 11 个诊断错误码。
- [VRM 模型能力与动作编写](/zh/avatar/vrm-motion-authoring) — VRM 能力描述文件、确定性生成动作路由、映射 Sidecar 与 `.vrma` 交换格式。

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`kit/features/avatar/src/host-handoff-port.ts`](https://github.com/nimiplatform/nimi/blob/main/kit/features/avatar/src/host-handoff-port.ts)
- [`kit/features/avatar/src/avatar-model-manifest.ts`](https://github.com/nimiplatform/nimi/blob/main/kit/features/avatar/src/avatar-model-manifest.ts)
- [`apps/avatar/src/shell/renderer/app-shell/composition-state.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/app-shell/composition-state.ts)
- [`apps/avatar/src/shell/renderer/semantic-projection/event-dispatch.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/semantic-projection/event-dispatch.ts)
- [`apps/avatar/src/shell/renderer/sdk/SdkDriver.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/sdk/SdkDriver.ts)
