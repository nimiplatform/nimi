# Avatar Backend Diagnostics

When a VRM model fails to appear or recover after context loss, inspect the Avatar renderer's diagnostic snapshot. `getVrmDiagnosticsSnapshot()` returns the latest snapshot for the attached VRM runtime. It returns `null` after that runtime detaches.

| Field | Meaning |
| --- | --- |
| `state` | Current VRM render state |
| `retryAttempted` | Whether recovery after render context loss has been attempted |
| `vrmLoaded` | Whether a VRM has loaded, including a model awaiting context recovery |
| `frameStats.framedWidth` and `frameStats.framedHeight` | Most recent framing dimensions, available once measured |
| `frameStats.visibleDrawableCount` | Always `null`. Check visible output during [visual acceptance](/avatar/visual-acceptance). |

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`apps/avatar/src/shell/renderer/vrm/vrm-diagnostics.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-diagnostics.ts)
