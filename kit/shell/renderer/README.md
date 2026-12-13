# Connect an App renderer

Use the host's injected bridge for window commands, startup and overlays. Keep Electron main and preload code in the [host](../electron/README.md). The renderer helpers stay independent of App stores, navigation and product UI.

| Task | Import |
| --- | --- |
| Send a command, observe daemon status, handle OAuth or inspect Runtime defaults | `@nimiplatform/kit/shell/renderer/bridge` |
| Load a renderer entry, start a session, check readiness or defer noncritical work | `@nimiplatform/kit/shell/renderer/bootstrap` |
| Provide localization, theme targets, overlay leases, lifecycle and error mapping | `@nimiplatform/kit/shell/renderer/host` |

## Use the current window

The `nimi.renderer.host/v1` interface requires the provider and target for this renderer. Missing targets remain unavailable. There is no global host fallback.

Bind window controls, observe command and state events for that binding, then unbind on disposal. Follow [the window control contract](../capabilities/README.md). Read `menuPlacement`, `windowDrag`, caption geometry and shortcut handling separately. Check for each behavior instead of inferring an OS.

## Upload media

For protected App media uploads, pass a file, byte array, readable stream or async byte iterable to `client.ai.artifacts.uploadStream({ body, mimeType, signal })`. The signal can cancel an in-flight commit. Use `artifacts.upload` to import an App asset or prepare media input from a local source.
