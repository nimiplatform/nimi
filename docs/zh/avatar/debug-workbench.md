# Avatar 后端诊断

当 VRM 模型未显示，或渲染上下文丢失后未能恢复时，可检查 Avatar 渲染器的诊断快照。`getVrmDiagnosticsSnapshot()` 返回当前挂载的 VRM 运行实例的最新快照。实例卸载后返回 `null`。

| 字段 | 含义 |
| --- | --- |
| `state` | 当前 VRM 渲染状态 |
| `retryAttempted` | 是否已尝试从渲染上下文丢失中恢复 |
| `vrmLoaded` | 模型是否已加载，等待上下文恢复时也可能为真 |
| `frameStats.framedWidth` 和 `frameStats.framedHeight` | 最近一次测得的取景尺寸 |
| `frameStats.visibleDrawableCount` | 始终为 `null`。请在[视觉呈现验收](/zh/avatar/visual-acceptance)中观察实际画面。 |

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`apps/avatar/src/shell/renderer/vrm/vrm-diagnostics.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-diagnostics.ts)
