# Host a Nimi App in Electron

Use Kit's Electron helpers if your App needs its own native main process. A `managed-web` project already runs in Nimi's desktop host. For that setup, start with the [App Shell guide](https://docs.nimi.ai/build/app-shell).

| Process | Import and responsibility |
| --- | --- |
| Electron main | `@nimiplatform/kit/shell/electron/main` registers the bridge, validates renderer access and supplies services for background work. |
| Preload | `@nimiplatform/kit/shell/electron/preload` or the corresponding `preload-cjs` entry connects the renderer to the bridge. |
| Renderer | [Renderer helpers](https://github.com/nimiplatform/nimi/blob/main/kit/shell/renderer/README.md) and the SDK's `electron-ipc` transport use the injected bridge. Keep Electron main and preload imports out of this process. |

Start with [bridge registration](#bridge-registration-and-protocols). If the App keeps working after the user closes its window, plan how to [stop work when access changes](#session-lifecycle-and-invalidation) and [shut down the App](#app-exit-controller). For a working example of an App that both provides and consumes operations, see [Harness](https://github.com/nimiplatform/nimi/tree/main/apps/harness).

## Bridge Registration and Protocols

Desktop-supervised local apps register the fixed catalogued Local App host from
their Electron main process. The admitted surface includes Runtime-selected
text generation with function tools and structured output, managed storage,
and the bounded canonical Agent configuration family:

```ts
import { registerNimiElectronAppBridge } from '@nimiplatform/kit/shell/electron/main';

const bridge = registerNimiElectronAppBridge({
  appId: 'nimi.example.local-app',
  allowedRendererUrls: [rendererUrl],
  ipcMain,
  onSessionInvalidated: invalidateAppWorkAndResetRenderers,
  assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
});
```

For installed custom-protocol renderers, pass the actual entry URL, such as
`app://example/index.html`, in `allowedRendererUrls`. Kit derives the matching
Electron scheme-and-host origin and still checks the exact document URL;
hash navigation does not grant access to another document. Do not pass Node's
`new URL(customUrl).origin` (`null`) as an origin or widen the App's allowlist.

Electron permits `registerSchemesAsPrivileged` only once, before `app.ready`.
If the App has its own renderer protocol, include the public
`NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION` descriptor in that same call:

```ts
import { NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION } from '@nimiplatform/kit/shell/electron/main';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION,
]);
```

In that composition, do not also call `registerNimiElectronAppAssetProtocolScheme`.
The helper is for Hosts with no other privileged scheme registration. Separate
registration calls can leave the App renderer unable to fetch its own API even
while IPC and the business worker work. Keep the App's own protocol privileges
appropriate to its actual resources; do not copy or alter Kit's descriptor.

## Canonical Agent Configuration

The admitted Agent configuration carrier is the canonical `agent.configure`
family: bounded Manager snapshot, shared AIConfig, autonomy, presentation, and
Memory operations. It is identical for every equally covered protected App;
the Electron Host adds no first-party product path or raw identity sideband.
For a VRM work, the selected body and optional VRMA motion have distinct
asset references. Compare `workRevision` when deciding whether the receiver
must reload. Changing just the motion can leave the body reference unchanged.

An animated `.glb` is one complete work. Declare `glb` if the receiver
can display a self-contained glTF 2.0 scene with embedded PNG or JPEG
textures and a `Listening` morph animation on the visible mesh. Read it
through the `body` material. Its animation is embedded in the same bytes.
A static GLB, a rig that only animates bones, or a separate VRMA cannot
supply this clip.

## Desktop display receivers

Declare `agent.embodiment` and the supported `embodiment_formats` in your App
manifest. Use `client.embodiment.receive` in the authorized App session.
An App that only displays a companion needs no chat or configuration access.

1. Poll for a display assignment and retain its `displayId`. Read only its
   selected body and motion in chunks. Reject the assignment if a required
   resource is missing, damaged or unsupported.
2. Activate the prepared assignment, then report the actual visibility and
   mute state. The receiver decides which window to show. Home leaves an
   already running receiver's window focus alone.
3. For automatic speech, check `canPlay` and use the current `voiceId`.
   Stop on loss of eligibility and discard any late audio. Release the
   display after stopping media. The renderer owns the audio clock.

A sender with `agent.local` uses `client.embodiment.request` to prepare and
confirm the user's choice. Explain which App will receive the materials
before confirmation. Copies already delivered cannot be recalled.
Electron asks Home to launch the exact Runtime-selected registration only
when a confirmed pending request needs a cold launch. Check the request
status to distinguish a pending launch from a visible display. The existing
embodiment snapshot and ordered subscription expose semantic state and
bounded voice-timing correlation.

## Session Lifecycle and Invalidation

Protected-session unavailability does not terminate the App, request a Host
reopen, or unregister the renderer bridge. Protected calls continue to return
bounded typed unavailable posture while Kit performs bounded same-Host session
rebind on the still-verified connection. A lost connection needs a legitimate
supervised launch path. App code receives no session material or authority selector.
After a maintenance failure, a successful session status read or same-Host
rebind resumes periodic renewal. Failed sessions are not retried by that timer,
and resuming maintenance does not replay interrupted business work.

### Business Services and Handlers
App-owned Node modules consume SDK feature clients over this same Host via:
- `bridge.services.ai`
- `bridge.services.aiConfig`
- `bridge.services.storage`
- `bridge.services.agentWork`
- `bridge.services.integration`
- `bridge.services.activity`
- `bridge.services.realm.worldCore`

Register fixed business commands through `appCommandHandlers` (which never occupy
the reserved `nimi.shell.*` namespace). Use `onSessionInvalidated` to abort
application tasks and clear account-scoped memory.

### Scope Readiness and Task Preparation

Business requests carry their own cancellation signal into the SDK model binding and check it before committing asynchronous work. Only the technical session-status probe may finish across rebind; after readiness, new business services make fresh reads. Renderer disconnect does not itself decide whether to replay or cancel a business workflow; the App owns that policy.

- **Readiness binding**: Use `onSessionReady(services)` to bind Node business modules to each ready scope. It fires once on initial readiness or real rebind, and never on routine renewal. Objects retained from an invalidated `bridge.services` stay permanently closed, including calls initiated by old callbacks after readiness returns.
- **Session preparation**: Before an explicit Node/CLI task, run `await bridge.prepareSession(signal)`. This uses the Host's bounded status/rebind path, returns no protected identity, and never retries business operations. Cancellation or an unavailable/closed Host rejects preparation. After it succeeds, obtain current services from `onSessionReady`. Keep App policy, account generation, and task cancellation checks around preparation and commit. A failed old task still requires a new explicit request.
- **Synchronous invalidation**: The invalidation callback runs before rebind and must synchronously make old App work unusable. Business reads and writes during rebind are refused, and old in-flight responses cannot become successful responses in the new scope. Standard App Tools Hosts destroy old renderer windows and create fresh ones in the same Host on this callback so old timers and queues cannot retry into the new scope. Load a fresh store; never flush or copy the invalidated store.
- **Deadlines and cancellations**: Synchronous Scenario calls (`ai.scenario.execute(spec, { signal, timeoutMs })`) settle an abort or an elapsed deadline immediately, drop the pending native call by its Host-generated identity, and never return a late result. Session invalidation cancels every outstanding call, whereas a caller deadline leaves the session valid. Normal successful renewal extends the live scope without triggering the invalidation callback; renderer disconnect does not automatically replay or cancel business workflows.

## Background Work and Integrations

Use `bridge.services.agentWork` to invite a companion into a task that the App manages. Business Agent references and execution IDs keep its status, tools and results separate from the companion's chat.

For [integrations](https://docs.nimi.ai/runtime/integrations), decide which role your App needs. An App can do both.

- **Consume.** Inspect the available targets and permitted operations before calling `integration.invoke`. If the call is accepted, query `getCall` for the actual outcome. Request cancellation through `cancelCall` where supported. Do not resend a write whose outcome is unconfirmed.
- **Provide.** Register the operations you implement on the live host. For App providers, set `supportsCancel: false` and `retryPolicy: 'none'`. Poll with `pollProvider({ waitMs })` for up to 25 seconds at a time, validate the caller's access to each business object, then complete each delivered call once. Stop processing old calls when the session ends.

Users manage shared connections and permissions in Home. The bridge exposes only the corresponding SDK operations. Unregistering it closes services. Do not carry old handles across a rebind.

## App Exit Controller

Desktop-supervised Electron Apps can use `createNimiElectronAppExitController(app)`
from the public main entry. `requestRestart()` requests a graceful App quit;
complete the App's own teardown by calling the controller's `exit()` instead of
forcing an ordinary zero exit.

Desktop observes only the exact child it launched, releases the old Runtime
lease, and prepares a fresh Host for the same selected source. The support marker
is protocol availability, never admission or App Access authority. Unsupported
launches refuse the request. No private registration selector, Desktop descriptor,
or raw native handle crosses into the App, and a requested restart is not proof
that the next Host started. Active business capture and persistence remain the
App's responsibility; interrupted work must not replay.

## Managed Asset Previews

Renderer code can call `openNimiLocalAppAssetMediaUrl(relativePath)` from
`@nimiplatform/kit/shell/renderer/bridge` to preview an App-managed asset.
The Electron host must register the asset media platform shown above. The
returned URL is scoped to that renderer and asset; call its `revoke()` method
when the preview is released. It streams byte ranges without assembling the
whole asset into a renderer Blob.

Supported media types are:
- Images: PNG, JPEG, WebP, GIF
- Audio: WAV (`audio/wav` or `audio/x-wav`), MP3 (`audio/mpeg`), Ogg Opus/Vorbis (`audio/ogg`)
- Video: MP4 (`video/mp4`), WebM (`video/webm`)

The host checks both the stored media type and the actual container signature.
A supported container still requires codecs supported by the running browser.

QuickTime/MOV (`video/quicktime`) is not accepted by this preview API. An App can
keep that original asset for its own media processing and use FFmpeg or another
deterministic media tool to create a compatible preview in managed storage.
Changing only the filename or media type does not convert a container. Preview
rejection with `invalid-payload` does not establish that the original input is
invalid for processing or that a Runtime AI capability is unavailable.

## Boundary and Window Shell

For standard chrome, create `createNimiElectronAppChromeHost` in main with the
App metadata, exact renderer URLs, and injected Electron `app`/`Menu` adapters.
Pass it as `chromeHost` to the App bridge (or Home's standard shell host), then
call `bindWindow(window)` on each actual BrowserWindow before loading it. For a
hidden title bar, spread `createNimiElectronAppChromeWindowOptions()` into the
window options. For a native title bar, pass `titleBarStyle: 'native'` to the
chrome Host and keep the platform frame. Both styles support Kit commands.
Renderer URL matching includes the query and ignores the fragment. The managed-web
carrier enables `allowEntryQueryRouting` for its query-free entry document so an
App can use query parameters for navigation. An entry declared with a query
still requires that exact query. The binding requires the
exact WebContents/mainFrame objects and current document. Real destruction,
document navigation, Host session invalidation, and unregister revoke it; a
cancelled close or hide does not. Close/quit call the App's existing lifecycle.
macOS Edit items use native roles with no renderer callbacks; other shortcuts
have one declared owner. Every registered WebContents uses isolated zoom.

### Platform Runtime Carrier
The public Windows native package targets the formal Runtime service and its
Platform-authenticated installed inventory. A Desktop-launched installed App
loads the binding from its own package. Source D2 development uses an explicitly
built source-development carrier; it does not fall back to the production
profile or replace production Desktop control. Workspace native-entry overrides
remain limited to the default Electron development host.

Both paths retain their exact peer checks, Desktop supervision, and
Runtime-owned registration/session/App Access. The carrier alone does not grant
Catalog admission or installed launch. See the [native package guide](https://github.com/nimiplatform/nimi/blob/main/kit/shell/protected-local-node/README.md)
for platform profiles and match the Runtime, SDK, Kit, and native package to the
contracts being consumed; source-only APIs are not implied by a package version.

### Architectural Invariants
- Main process code owns app-scoped IPC command registration, origin
  allowlisting, Runtime gRPC proxying, stream forwarding, and artifact URL
  serving.
- Preload code exposes only a narrowed Nimi bridge API. It must not expose raw
  `ipcRenderer`, `electron`, Node.js modules, arbitrary channel senders, or
  unrestricted event listeners.
- Electron never owns Runtime lifecycle or configuration. It consumes the
  shared native protected-local carrier for exact typed fixed-service
  `status/start/restart` and protected calls. Stop, external-daemon fallback,
  executable/service/path selection, generic config JSON, bearer injection, and
  renderer-visible protected material are forbidden.
- The local-app entrypoint carries only catalogued protected operations under
  the Runtime-owned App session, including typed AI scenario/Job operations,
  owned artifact read/upload, managed storage, WorldCore, conversation, and Agent
  configuration. Artifact access and adoption retain their exact ownership and
  size/lifetime limits. Launch metadata, app-selected carrier authority,
  AI profile mutation, unscoped artifact access, and generic gRPC proxying fail closed.
