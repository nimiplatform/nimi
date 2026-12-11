# Kit Renderer Shell

`kit/shell/renderer` is shared renderer-side shell glue for Nimi apps. It
publishes:

- `@nimiplatform/kit/shell/renderer/bridge`
- `@nimiplatform/kit/shell/renderer/bootstrap`
- `@nimiplatform/kit/shell/renderer/host`

The module is host-neutral. Renderer code calls injected bridge hooks and SDK
transports; it must not import Electron main/preload code, app stores,
navigation, or product UI.

For protected App media uploads, pass a file, byte array, readable stream, or async byte iterable to `client.ai.artifacts.uploadStream({ body, mimeType, signal })`. The signal can cancel an in-flight commit. Use `artifacts.upload` to import an App asset, prepare audio from a source, or upload an ABC score.

## Boundary

- Bridge helpers normalize command invocation, Runtime defaults, auth session
  storage, daemon status projections, OAuth helpers, and small shell UI
  commands.
- Bootstrap helpers coordinate renderer entry loading, auth session bootstrap,
  Runtime readiness checks, and non-critical startup steps.
- Host helpers define `nimi.renderer.host/v1`: a provider-scoped facade with
  opaque identity, explicit renderer/overlay theme targets, typed overlay
  leases, localization, surface lifecycle, and standard-shell error mapping.
  Missing providers or targets fail closed; there is no global host fallback.
- Host-specific implementation lives in `kit/shell/electron` (`kit/shell/tauri`
  is retired).

The bridge exports typed chrome bind/state/command/unbind functions and
generation-bound event subscriptions. Their responses are checked against the
closed shell contract. UI consumes `menuPlacement`, `windowDrag`, caption
geometry and shortcut ownership independently; these facts are not an OS
discriminator. An unsupported Tauri or content host stays typed unavailable.
