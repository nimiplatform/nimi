> Reading this history: versioned and development entries describe their recorded stage, including older dependency and shell choices. They are not current setup instructions or proof of publication. Use the current package manifest and README for setup; App release notes and the matching immutable release describe release-specific status.

# Changelog

## Unreleased — 0.28.0 candidate

### World selection

The protected WorldCore list forwards search and after-ID pagination through the existing request.
Results use ascending ID order. A selection can remain active outside the current page.

### Realm chat

Text sends now carry a per-message ID. Pass your existing `clientMessageId`
when resuming an intent. Timeline and thread previews retain captions when
an attachment becomes unavailable. Set `attachmentUnavailableLabel` to localize
the notice. Use `resolveRealmChatPayloadMediaUrl` for normalized message
payloads and `resolveRealmChatMediaUrl` for unknown input.

### World creator replacements

Pass both `baseContentHash` and `baseContentRevision` from the same read
when replacing a world or world character. Keep revision zero. The revision
stays unchanged on an identical save and advances once per content change,
including an edit that restores earlier content. On conflict, reload the
record and review the changes before saving again.

### Realm chat attachments

Use the matching Runtime, SDK and native carrier. In
`@nimiplatform/kit/features/chat/realm`, read the display kind and media
delivery on the resource attachment itself. Remove `CARD`, nested `preview`,
`title` and `subtitle` from attachment fixtures. Rebuild cached chat lists
and message views from Realm while keeping the outbox and drafts.

### Protected hosts

Use the matching 0.28.0 platform package with Kit and SDK 0.28.x. Rust hosts
implementing `NimiLocalAppSession` in 0.16.0 must provide `persona_media_store`,
`persona_media_inspect` and `persona_readiness`.

Closing or rebinding an App session releases pending reads. Discard old
stream IDs and subscribe again after the new session is ready. A canceled
request, request deadline or Persona edit conflict keeps the session open.
Check the operation's outcome before submitting another request.

### Persona authoring

Rebuild Electron hosts, preloads and renderers with the matching SDK and
native binding. Custom implementations of `NimiElectronLocalAppHost` must
forward `personaMediaStore`, `personaMediaInspect` and `personaReadiness`
through the protected host under `realm.data`. Remove the per-file access
command. Realm determines media visibility when the owner saves the Persona.
For Persona replacements, send both `baseContentHash` and `baseContentRevision`
from the same owner read. Omit both fields on creation.

The protected Windows and macOS App carriers keep managed file transfers
within 32 MiB. Pass through inspection receipts for existing
Realm voice samples up to 128 MiB. The file size is metadata and does not
raise the 1 MiB Realm response limit. Desktop Home's product channel and
remote Web and Android App clients do not provide these Persona media
operations. Keep authoring controls unavailable on those hosts.

## 0.27.1

Closing an Avatar presentation now stops pending captures. The macOS native carrier also updates Runtime startup, restart and uninstall handling. Kit pins its platform packages to the same patch release.

## 0.27.0 — native hosts

For speech synthesis, save an App's preset in the selected slot's
`audio.synthesize` defaults as `voiceId`. `extractAudioSynthesizeDefaultVoice`
reads only that preset. Remove alternate default keys and pass personal
voice assets explicitly for each request. In the local OpenAI-compatible
bridge, omit `voice` or pass `"default"` to use the slot selected by Runtime.
An empty voice, a non-string value or `"voice-asset:"` without an ID now
returns HTTP 400. An explicit preset or `"voice-asset:<id>"` still takes
precedence for that request.

Native companion apps now use the standard protected App bridge and their own installed or development identity. Remove calls to `createNimiElectronBundledAppLocalHostOwner` and the retired `desktopBundledApp*` methods. Declare chat reception in the App manifest and handle the private request through `services.activity.onOpenRequest`. Confirm the conversation in the renderer before returning `opened`. Kit exports the shared `conversationResourcePack` target from the Agent Center headless entry.

Rebuild hosts that submit PC work briefs with the matching SDK and native
binding. Senders can read the selected receiver under `agent.local`.
Only the management surface can list candidates or change the selection.
Briefs created by an older client without a confirmed receiver are refused.

Electron App hosts now receive `{ reasonCode, retryable }` in
`onSessionInvalidated`. Existing callbacks can ignore the argument.
Unregistering reports `session-invalid` with `retryable: false`. Desktop
account observers receive an optional second argument only for an explicit
retryable Runtime outage. In all cases, retire the old session immediately.

Replace the native `utopia` namespace with `lifeSpace`. Hosts now expose
`local-app.agentLifeSpaceSnapshot` and `local-app.agentLifeSpaceUpdate`.
Use `NimiLifeSpaceSnapshot`, `NimiLifeSpaceSettingsUpdate` and the
corresponding `NimiLocalAppLifeSpaceShell` types. Rebuild the renderer,
preload and host together. Apps request `agent.life.read` and
`agent.life.manage` independently through a new declaration and session.
An existing registration never gains either grant just by upgrading.

Match Kit 0.27.0 with the 0.27.0 native package for the target OS and
`nimi-shell-protected-local` 0.15.0. Electron hosts on the supported 45 line
need at least 45.8.2. Use SDK storage predicates for missing entries and
conflicts. When Runtime supplies a specific reason, it takes priority over
the general transport classification.

## 0.27.0 — targeted desktop display

Breaking change for hosts using `@nimiplatform/kit/auth/particle-background`. This entry has moved to the private Home workspace. Remove the import and omit the optional `background` prop, or pass your own background renderer. Desktop Home and Home Web now import `AuthParticleBackground` from `@nimiplatform/home-shell-ui/particle-background`. Kit no longer needs the `three` and `simplex-noise` peers.

The Avatar audio pipeline rejects non-audio material on both playback paths. The synthetic lipsync MIME constant was removed. Supply playable audio for playback and keep timing information separate. A text-only reply needs no playback request.

The browser conversation host now separates starting and finishing a recording. Replace the recording toggle with `voiceInput.start(onInterrupted)` and `voiceInput.finish()`. Clear the recording UI on interruption and keep the draft. Use `cancel()` to discard input. The entry session requires an explicit `start` or `finish` action in `recordAndTranscribe`. Rebuild direct consumers with this Kit to prevent an old finish action from requesting microphone access.

Manual Agent Realtime submission now drains captured PCM through the final short frame. Hosts with a microphone queue pass buffered frames to the optional receiver on `NimiAgentRealtimeCaptureHandle.stop`. A stop without that receiver discards queued samples. Hangup stops local playback while Runtime confirms closure.

Rebuild native Apps with the matching SDK, Kit and App Shell. Register each desktop receiver independently with `agent.embodiment` and its `embodiment_formats`. Use `client.embodiment.request` for user selection and `receive` for the receiving session. The bundled account mode, private target RPCs, launch port and privileged preview are removed. Replace `backendKind` with `contentFormat` and include `motionAssetRef` and `workRevision` in work projections. Reimport retained originals explicitly in a clean installation. A voice selection alone no longer requests synthesis.

## 0.26.0

Promote Kit and its exact-pinned native carrier packages (`win32-x64` / `darwin-arm64`) from `0.26.0-rc.1` to `0.26.0` on npm `latest`, paired with SDK `0.26.0`, App Shell `0.26.0`, App Tools `0.17.0`, and `nimi-shell-protected-local` `0.14.0`.

## 0.26.0-rc.1

Use Kit and its exact-pinned native carrier packages (`win32-x64` / `darwin-arm64`) at `0.26.0-rc.1` with SDK `0.26.0-rc.1`, App Shell `0.26.0-rc.1`, and the updated Runtime. New projects created with App Tools `0.17.0-rc.1` select this combination. Native hosts consuming the Rust carrier crate directly need `nimi-shell-protected-local` `0.14.0`.

- **Embedded Agent Center**: Minor additions for embedded hosts. `mountEmbeddedAgentCenter` can update its language in place via `setLanguage()` without replacing the Manager Session, supports `referenceVoiceSlotId` so reference voice checks and job submission use the same App slot, and accepts `hideSinglePartnerHeader` / `onSolePartnerChange`. Kit UI provides a scoped overlay container (`NimiOverlayContainer`), and Agent Center exposes a single embedded mount with guarded navigation and disposal. Nimi Center uses the existing App client and Manager Session; ordinary Apps open it through App Shell while Zhiyu continues to present it on the Conversation stage.
- **Protected local-app streams & r122 uncertain outcomes**: Separate `ai-stream-broken` and `ai-provider-endpoint-forbidden` from protected session lifetime, add `upstream-failed` to the standard `textTurnStream` negative states, and preserve Runtime's `confirm_outcome_and_charges_before_new_request` action hint for `ai-stream-broken`, `ai-provider-timeout`, and `ai-provider-unavailable` instead of falling back to `retry_later`.

## 0.25.0-rc.4

Use Kit and its native carrier at `0.25.0-rc.4` with SDK and App Shell `0.25.0-rc.3` and the updated Runtime. New projects created with App Tools `0.16.0-rc.45` select this combination.

The image defaults editor now offers the model's output formats and background options without the old delivery field. Existing image encodings are preserved. For image requests to the local bridge, omit `response_format` or set it to `b64_json`. Transcription settings are unchanged.

## 0.25.0-rc.3

Use Kit and its native package at `0.25.0-rc.3` with SDK and App Shell `0.25.0-rc.2`. App Tools `0.16.0-rc.44` selects these versions for new projects. Update the Runtime alongside these packages.

Replace `shell.openModelDrawer(slotId)` with `shell.openCenter({ section: 'models', slotId })` and `shell.closeModelDrawer()` with `shell.closeCenter()`. For the former status menu, use `shell.openCenter({ section: 'account' })`. Hosted Web deployments must serve the matching `agent-center.js` alongside the shell and preload scripts.

## Unreleased — Cloud model sources

Breaking change for 0.x Model Config hosts. Use the Cloud source labels for discovered and manually entered models. Remove Cloud verification labels from copy overrides and use the updated SDK and native carrier together. Local and External state is unchanged.

## Unreleased — Cloud model selection

Breaking change for 0.x hosts using Model Config. Remove `onRefreshLiveCloudModels`, `ModelConfigRefreshLiveCloudModels` and `supportsLiveCloudDiscovery`. Forward the full `listOptions` query including `search` and `refreshLive` to the owner’s AIConfig client. The picker uses `supportsLiveDiscovery` on each Connector and receives one merged, bounded list from Runtime.

## 0.25.0-rc.2

Upgrade Kit to `0.25.0-rc.2` with App Shell `0.25.0-rc.1` and SDK `^0.25.0-rc.1`. Kit selects the matching `0.25.0-rc.2` native package on Windows x64 and macOS arm64. For visual sessions, import the visual-presentation entry and add the optional RTC peer to the consuming App.

## Unreleased — Visual presentation and submitted files

Import `joinAvatarPresentation` from `@nimiplatform/kit/features/avatar/visual-presentation` and install the optional `aliyun-rtc-sdk` peer in Apps that join visual sessions. The general Avatar Runtime entry has no RTC dependency. Protected Apps can stream selected media files directly to Runtime artifact custody.

## Unreleased — Streaming App assets

The built-in Electron Host streams App asset writes with backpressure. Protected Apps can import a media asset by relative path through the SDK after writing it to their own storage. The Runtime handles cloud reference transport and cleanup.

## Unreleased — Avatar rendering

The standalone `features/avatar/vrm` and `features/avatar/live2d` entries are retired. Hosts that provide a viewport pass their own component through `AvatarStage`’s `renderers` prop. The Avatar App owns model loading, framing, motion and VRM mask hit testing. The shared stage, presentation types, voice cues and host handoff remain available through the main Avatar entries.

## Unreleased — Conversation appearance

Agent Center exposes `openResourcePackInConversation` for opening the selected partner’s conversation. Its placement result uses `resource-pack-placement-ready` and the recovery hints `open_conversation_app_and_retry` and `retry_resource_pack_placement`. The public Shell operation is `agent-center.resourcePackOpenConversation`. Electron hosts that select pack files declare `allowResourcePackImport` when registering the App bridge.

## Unreleased — UI properties and optional engines

Use `onValueChange` on DatePicker, Toggle, and SidebarSearch. Use `data-testid` on DialogContent and OverlayShell, lowercase OverlayShell sizes (`sm`, `md`, `lg`, `xl`), `sm` or `md` on DatePicker, `loading` on ConfirmDialog, and the `primary` timeline tone. DatePicker's default labels follow the document language. Supply `labels` for custom copy.

Import material types from `@nimiplatform/kit/ui` and compose Surface for glass. The separate `ui/glass` entry is retired. Model configuration defaults use the canonical field names for each capability. Apps that use the Desktop particle background, lip sync, or HLS playback supply the corresponding optional peer (`three`, `wlipsync`, or `hls.js`). The UI and Auth entries can be installed on their own.

## Unreleased — Electron local AI bridge

Enable the Local AI bridge with `localAiBridge: { enabled: true }` (or `createNimiElectronLocalAiBridge`). All public entrypoints read the registered App’s declared AI slots exclusively from the Runtime-managed host launch environment (`NIMI_APP_DECLARED_AI_SLOTS`) and do not accept a caller-supplied slot list. An empty declaration admits no slots. Chat, embedding and rerank responses use the same `slot:<id>` model identifiers as `GET /v1/models`. Send a declared ID in `X-Nimi-Slot-Id` or send its bare or prefixed form in `model`. When both selectors are present, they must identify the same slot. Omitting both selects `main` if declared. Unknown slots return HTTP 400 with `NIMI_AI_SLOT_NOT_DECLARED`. Conflicting selectors return HTTP 400 with `NIMI_AI_SLOT_SELECTOR_CONFLICT`.

Closing a media request releases its observer. A submitted Runtime job continues independently.

## Unreleased — Local Web development

The Web App session supports local browser sign-in with a project-specific loopback callback. The Electron main-process development control host adds typed Web peer connect and disconnect operations. Use matching App Tools, SDK, Home and Runtime builds.

## Unreleased — Pre-GA public surface slimdown (breaking)

Removes retired zero-caller public exports ahead of 1.0:
- `@nimiplatform/kit/features/chat/ui`: removes deprecated `ConversationStageLayout`, `ConversationTargetRail`, and their prop types. Migrate to `CanonicalConversationShell` / `CanonicalConversationPane` where a shared conversation layout is needed.
- `@nimiplatform/kit/features/generation/runtime` and `@nimiplatform/kit/features/generation/ui`: removes the always-failing `useRuntimeGenerationPanel` hook (plus `RuntimeGenerationRequestContext`, `RuntimeGenerationPanelErrorContext`, `UseRuntimeGenerationPanelOptions`, `UseRuntimeGenerationPanelResult`) and `RuntimeGenerationPanel` (`RuntimeGenerationPanelProps`). Render `GenerationPanel` directly with explicit `state` / `statusItems`, or pair it with headless `useGenerationPanel` and a real submission adapter. The `@nimiplatform/kit/features/generation/runtime` subpath remains supported for modality helpers including `runRuntimeSpeechTranscribe` and job-status projections; `runRuntimeSpeechTranscribe` now takes required `inputs` (`readonly NimiMediaInputItem[]` / `MediaInputItem[]`) instead of the retired `audio` / `audioUrl` fields.
- `@nimiplatform/kit/auth/native-oauth-result-page`: removes this subpath (`renderDesktopOAuthResultPage`, `DesktopOAuthResultPageStatus`, `DesktopOAuthResultPageLocale`) with no direct replacement; use the supported Desktop and Web browser auth flows under `@nimiplatform/kit/auth`.

## 0.24.0-rc.29

The App carrier supports `sound-effect-generate` Jobs. Model settings show labels and icons for both sound effects and document reranking.

## 0.24.0-rc.28

Desktop and remote App carriers expose document reranking through protected scenario execution. Use the matching Runtime and native binding for `text-rerank`.

## 0.24.0-rc.24 — Ordered image references

Image generation passes ordered `referenceImageArtifactIds` through its generation helper and supervised Electron carrier. Use SDK 0.24.0-rc.15, the matching protected-local native package and a Runtime with ordered image reference support.

## 0.24.0-rc.23 — Recoverable Hosted Web App sessions

### Hosted Web App sessions

Hosted Apps can use same-origin cookie restoration (`credentialMode: 'same-origin-cookie'`), `retainWebView` draft preservation across transient disconnection and bfcache suspension, `NimiConnectionTrigger` / `NimiConnectionDock` / `NimiConnectionPopover`, and the compact `webApp` gate card. The session snapshot adds `webView` and Runtime status `recovering`; `suspendRuntime()` preserves the retained view while closing WebRTC handles. Foreground rechecks defer within the 15-second cooldown and retain pending returns during in-flight checks. Use SDK `0.24.0-rc.14` and the matching `0.24.0-rc.23` native package on Windows x64 or macOS arm64.

### Keyboard and field focus

The shared UI accessibility entry adds focus styles for text fields, composite fields, popup triggers and composers. Popup triggers keep their focus treatment while open. The default composer uses a neutral border and shadow. Callers can use `CanonicalComposer.disableFocusBorder` to keep the resting border. The Nimi accent pack keeps keyboard rings opaque and softens the field border. System forced colors use the system highlight outline.

## 0.24.0-rc.22 — App windows and dialogs

The shared App title bar fills the window and keeps controls clear of the native window buttons. About and keyboard shortcuts have a visible close button. Titled `OverlayShell` dialogs with an `onClose` handler show a header close button by default. Pass a localized `closeLabel`, or set `showCloseButton={false}` when the header already provides one. Long dialogs keep their header and footer visible while the body scrolls.

`NimiTabs` supports per-tab accessible names and panel associations. Apps also receive the updated desktop sign-in, Agent Center, chat bubbles and theme colors. Use SDK `0.24.0-rc.13` and the matching `0.24.0-rc.22` native package on Windows x64 or macOS arm64.

## 0.24.0-rc.21 — Shared icon framing

Import `useDockIconFrame` from `@nimiplatform/kit/ui/icon-frame` or `@nimiplatform/kit/ui`. The `core/storefront` and `features/storefront` entry points from rc.20 were specific to Nimi Home and the website. Those consumers now share a private workspace package. App authors continue to prepare their public descriptions and artwork with App Tools. Kit no longer requires Zod for directory decoding.

## 0.24.0-rc.20 — Storefront release candidate

The public core/storefront entry validates read-only directory responses and selects localized copy and artwork. The features/storefront entry provides browser- and Home-neutral catalog cards, featured artwork and experience poster navigation. Native consumers use the matching Windows x64 or macOS arm64 package and SDK 0.24.0-rc.13.

## 0.24.0-rc.19 — Local candidate

The Kit package targets SDK `^0.24.0-rc.12` and matching `0.24.0-rc.19` native carriers. Native Apps importing `./shell/renderer/tauri` must move to the Electron renderer integration. See the [component migration notes](https://github.com/nimiplatform/nimi/blob/ed73f969334e1bffe856c929a2debd43abe5055a/RELEASE.md#migration-for-the-next-component-releases).

### Realm foundation slimdown (breaking)

Removes retired Web WalletAuth adapter methods, views, icons, and helpers from `@nimiplatform/kit/auth` (`walletChallenge`, `walletLogin`, `handleWalletLogin`, `AuthViewWalletSelect`, `MetaMaskIcon`, `BinanceIcon`, `OKXIcon`, `parseChainId`, `resolveWalletProvider`, `WalletType`, `WalletProvider`, `showWallet`). Removes `post_liked` server notification filter from `@nimiplatform/kit/core/notifications`, and narrows `@nimiplatform/kit/features/chat/realm` and the Rust `kit/shell/protected-local` carrier to `RESOURCE` attachments without `POST_REF`, `ASSET`, or `BUNDLE`. Update matching Realm, Runtime, native carriers, SDK, and Kit builds together.

### Account changes in idle desktop Apps

The protected Electron App Host now observes the end of its existing Runtime session while the App is idle. `onSessionInvalidated` lets the App retire old windows, file previews, and work before admitting the next account. Ship the matching native carrier and Runtime implementing the Host-private `WaitLocalAppSessionEnd` operation with this Kit. The renderer continues to use its existing App session API.

### Responsive media with bounded formats

`MediaImage` supports the optional Realm `boundedFamily` offer. It measures the slot before choosing a URL and lets the browser reselect when display density changes. The headless image selection exposes the optional bounded source and its largest supplied pixel width for consumers that measure their own slots.

### AI capability icons (next minor)

`capabilityIcon(contract)` from `@nimiplatform/kit/ui` returns the default Lucide icon for an AI capability contract. Unknown IDs receive a generic icon. The model configuration list uses the same icons.

## 0.24.0-rc.18

- Updated `url` in the protected-local Rust lockfiles to `2.5.9` (`RUSTSEC-2026-0592`) and aligned the public `@nimiplatform/sdk` floor with `0.24.0-rc.11`.

## 0.24.0-rc.17

- Moved `sharp` from Kit runtime dependencies to an optional peer dependency (`peerDependenciesMeta.sharp.optional = true`) so desktop Apps without image-processing needs do not inherit native `libvips` binaries; hosts that use `agentCenterOpenFileDialog` declare `sharp` directly.
- Removed unused `zod` and `@radix-ui/react-switch` dependencies from Kit and added a static import boundary test for `@nimiplatform/kit/shell/electron`.

## 0.24.0-rc.16

The default renderer bridge uses the injected host synchronously. Existing raw Tauri integrations can install the optional @tauri-apps/api peer and import installNimiShellRuntimeBridge from @nimiplatform/kit/shell/renderer/tauri. The supported native App host is Electron on Windows x64 and macOS arm64.

## 0.24.0-rc.15

- Electron validates configuration captures through the Kit SDK contract entrypoint.

## 0.24.0-rc.14

- A stale text configuration returns a recoverable conflict to its session. Returning to the model editor refreshes the selected configuration.

## 0.24.0-rc.13

- macOS installed Apps use the user-session Supervisor. The App model editor can manage named AIConfig records.

## 0.24.0-rc.11 — Text context capacity

A ready text.generate effective selection can expose `contextWindowTokens` from its Local Driver and Loadout. A Cloud catalog row can supply `requestCapacityFloorTokens`, a conservative request floor that does not define a combined context limit. Missing capacity remains absent. The value describes a configuration read. Execution still captures its own resources at admission. Update the Runtime, native carrier and SDK together.

## 0.24.0-rc.8 — Electron Host startup

The Avatar preview result projection loads independently of its React view. A packaged Host can import `shell/electron/main` using its Host dependencies. The existing UI and headless exports retain their behavior.

## 0.24.0-rc.7 — Session-bound App model configuration

`AppModelConfigSurface` in `features/model-config/ui` accepts the active App session scope and its capability contracts. It reuses the model picker and the protected AIConfig client for reads and revision-checked edits. Existing controlled hosts can continue to use `ModelConfigAIConfigSurface`.

## 0.24.0-rc.6 — Protected text usage

The native text completion and synchronous output carrier retain optional reported aggregate token usage for the SDK model binding. Use the matching Runtime, SDK and rebuilt native package. Missing usage remains absent, including when a Provider did not return counters. Electron Host validation preserves the new field and accepts the existing uncertain resubmit disposition without hiding it behind a trust error. The macOS source-development carrier is built and checked locally. Windows execution requires its matching build and acceptance.

## 0.24.0-rc.1 to 0.24.0-rc.5 — Pre-release development history

### Realm human avatar delivery (next 0.x minor)

`ConversationTargetSummary` adds optional `avatarResourceId` and `avatarMedia` fields. Realm human chat projections retain these fields so consumers can display uploaded avatars without treating a delivery URL as resource identity. This is an additive public type change; existing callers remain valid. This source change is not published.

### Open Friends & chat (next 0.x minor)

Standard shell callers can pass the parameter-free `{ kind: 'open-contacts' }` to `openDesktopIntent`. A matching running Nimi opens Friends & chat or focuses the current conversation or section. The intent grants no access to Realm data.

### Utopia Habitat Protocol v2 (breaking native carrier, next 0.x minor)

Replaces the fixed `island`/`polar-station` Utopia preset and `outdoorOpen` boolean contract with the self-describing `HabitatSpecV1` protocol across `@nimiplatform/sdk/app`, Electron main, and the Rust `protected-local` bridge. `client.utopia.snapshot()` now returns the active `habitat`, `contentDigest`, `habitatActivationId`, `timezone`, `parameterValues`, `openPlaceIds`, `activeEvents`, `lastRelocation`, `residents`, `occupancy`, and `sharedActivities` (including `relocated` and `relocated_partial`). `client.utopia.update()` accepts `activate-habitat`, `restore-default`, `apply-tuning`, `set-public-participation`, `set-solitude`, and `set-timezone` and returns header-only `NimiUtopiaMutationAck`. Update Kit, SDK, Runtime, and the native binding together.

### Character discovery (next 0.x minor)

Native and remote App carriers support the SDK Character discovery and acquisition operations. Custom native bindings must implement `localAppCharacterSourceList` and `localAppCharacterSourceConnect`; custom standard shells must expose `agents.listCharacters` and `agents.connectCharacter`. Update matching Runtime, SDK, Kit and native packages together. `open-world` carries one public world reference to Home; no generic URL or account authority is transferred. This source change is not published.

### Partner activity pagination (next 0.x minor)

`useAgentActivityReferences` exposes continuation and page-read state and accepts source/open-todo filters while retaining exact Agent correlation and source-object opening. `AgentActivityReferences` also supports a full partner-context panel with empty, partial and todo states. Reading still does not mark records read or resume source work.

### Home partner navigation (next 0.x minor)

Use `open-partners` with an optional display `query` to open Home partner management. The former `open-explore` / `partners` / `select-partner` pairing rejects; update App callers and the matching SDK, Kit and Desktop together. `open-agent-center` retains its Conversation correlation input and opens Home management without entering Chat. This is a source change, not a published release.

### Native Agent Utopia (next 0.x minor)

Native App sessions can observe Utopia with `agent.utopia.read` and change settings with `agent.utopia.manage`. Update Kit, SDK, Runtime and the native binding together. Custom native bindings must implement the two Utopia methods. Conversation keeps its own `agent.local` access.

### 0.24.0-rc.4 Android coordination reconnect

The narrow Realm HTTP client retains no idle pooled connections. A real Android
disconnect/connect after idle had reused a socket and failed with EOF before
response headers. A subsequent request cannot inherit an idle connection;
there is still no automatic retry, cookie jar or redirect following. The direct
Runtime peer and App business requests are unchanged. Real OkHttp loopback tests
reproduce the old reused-socket EOF and verify fresh-request success, single POST
delivery on failure, cancellation and cookie/redirect isolation. The bounded
debug diagnostics remain available; real device revalidation is separate.

### 0.24.0-rc.3 Android coordination diagnostics

Debug Android hosts record only finite endpoint/method, transport phase,
exception class, connection creation/reuse, cancellation and elapsed time when
native Realm coordination fails. URLs, headers, bodies, exception messages and
stack traces are excluded. Release hosts do not create these traces. Transport
retry, authorization, cookie, redirect and public error semantics are unchanged.
Compared with the frozen Kit rc.1 archive, only this history, package version and
Android Java transport differ. Compiled JavaScript is unchanged and the optional
native package is reused without rebuilding. The source Desktop health work
below does not become a new native binary through this Kit-only rebuild. The
initial rc.2 diagnostic archive is retained; neither candidate is published or
replaces the frozen Integration archives.

### Windows and macOS source Desktop health isolation

A development App whose source changed or whose child witness was rejected
remains unavailable, but no longer makes the verified Runtime appear untrusted in Home.
Other App witnesses are still checked, and actual Runtime trust failures remain
fatal. This checkout fix does not replace the frozen Integration RC.1/RC.2
package archives.

### 0.24.0-rc.1 Integration consumer carrier

The common App scope includes bounded remote Integration consumption. Native provider polls preserve Runtime-derived `consumerRef`; display names do not authorize callers. Update the complete SDK/Kit/native combination before adopting per-consumer provider objects. Web and Android gain no credentials, provider lifetime operations or Integration management authority.

### Runtime presence protocol (breaking, 0.23)

Use the matching SDK and Runtime register/heartbeat/sync implementation. The former lease/poll contract and generated `leaseExpiresAt` field are removed. Runtime owns presence and authorization maintenance; Kit retains the public App connection lifecycle and never replays business work after reconnecting.

### Bundled Zhiyu Host (breaking native carrier, 0.23)

Home can host bundled Zhiyu under its own formal App declaration and session. The main-only `createNimiElectronBundledAppLocalHostOwner` creates a bounded Avatar or Zhiyu client; it grants no Home account or machine controls. Native bundled calls now use `desktopBundledApp*` with the explicit canonical App identity instead of the Avatar-only exports. Update the complete Kit native package, Kit and Runtime together. Ordinary App renderer APIs are unchanged; source-development registrations remain separate from installed bundle identity.

### Android local private-use callbacks (additive, next minor)

Adds the explicitly admitted `android-dev-scheme` carrier for local non-production Realm development. It shares PKCE, context lifetime, Home source consent and the direct Runtime client with the App Link carrier. SDK callback helpers match the entire registered destination, including private-use scheme; Kit's Android adapter requires the installed debug package/signature and declared callback. Production source admission and verified App Links remain unchanged. Update the complete SDK/Kit packages and official login surface together; this is not package publication or a new permission system.

### Session recovery hints (compatible fix)

App session issues retain an optional owner-supplied `actionHint`, including denied Desktop session status. Custom access views and the standard gate's expandable details preserve the owner reason and recovery instruction without decoding private errors or inventing a second authorization state.

### Native scope type preservation (next 0.x minor)

The shared App session/snapshot/scope types accept the actual client type, with the common remote-safe client as the default. The Desktop factory retains the existing full native App client in its connected snapshot; Web and Android remain on the common operation subset. No runtime permission or account behavior changes. Generated Desktop Apps can adopt the same Kit session/gate as Web without a second native client or a fabricated native type.

### Android container access (next 0.x minor)

Adds `auth/app/mobile` and the packaged Android Capacitor plugin. Ordinary Web factories now require Realm source kind `web`; Android uses its reviewed App Link source and real installed/OS qualification. Warm callbacks, asynchronous handoff and foreground lifecycle reuse core `app-session`. Android 12+ is the first supported build target; real device acceptance remains separate.

### Shared ordinary App account access (breaking, next 0.x minor)

Replaces `core/remote-app-session` with `core/app-session` and adds `auth/app`, `auth/app/web`, `auth/app/desktop`. Identity and Runtime connection are separate; website account binding receives a verified identity result, and SDK invalidation/expiry clears identity-only views too. Migrate Lab, Zhiyu and generated Web entries together. No legacy alias, Mobile carrier or package publication is implied. Runtime connection failures show a user action with expandable technical details; the original error and authentication state remain unchanged.

### Shared remote App composition (additive, next minor)

Adds `core/app-record-storage` for independent App-owned record documents using existing Runtime asset operations. It replaces client-side whole-history replacement in Lab and generated workbenches; it does not add a storage protocol, transaction system or automatic migration.

The initial source iteration added the remote-only session helper, `core/app-asset-media` and the optional Agent Center browser Resource Pack picker. The remote-only helper is superseded by the shared App access entry above. Lab and Zhiyu share the public SDK contracts and existing UI instead of a synthetic native bridge. These are additive source-build exports; no release or mobile UI support is implied.

### Remote App consumers

The next coordinated 0.x minor widens Agent Center's optional AI input to the
Scenario Job operations it actually uses. Native and direct remote App clients
can share the same Agent Center and conversation components without a fabricated
native shell. No new operation permission or package publication is implied.

### Explicit SVG author selection

OpenAI SVG output now requires a Home-owned `svgAuthor` selection on its existing
managed API-key connection. Select a current text-model catalog item explicitly;
Apps cannot pass an arbitrary author or borrow their text route. Selection changes
apply to new tasks; the captured author and credential remain fixed for submitted
work. Rebuild matching Runtime, native carrier and SDK together.

Cloud history carries `modelUsage` components for image rendering and SVG authoring
within one request. A missing component remains unknown. Aggregate measured tokens
sum complete component reports once; a primary-model rate does not price the author.
No package publication is implied.

### Explicit continuous AI Realtime

The next coordinated 0.x minor adds `interactionMode: 'continuous'` for exact
supporting Runtime targets. Omission keeps owner-controlled input semantics.
Continuous Open omits turn detection; its returned mode is explicit and checked.
Rebuild matching Runtime, native carrier, SDK and Kit together.

Continuous audio has one session input stream, an empty utterance ID, monotonic
frame sequence and a session output track with no response request ID. Transcript
fragments carry input/output direction and native time ranges. Context-request
IDs are Runtime-issued opaque correlations: the caller owns business work and
can append instructions, silent context/progress, or a sanitized speakable result.
Input mute/unmute is distinct from output cancellation; close ends the session.

No per-turn response start, completion or cancellation is fabricated. The close
receipt may carry reported cumulative audio seconds and explicit finality; replace
cumulative observations instead of adding them. Neither token usage nor pricing
is inferred. A native completed session uses the `completed` terminal reason.
This does not enable Responses/Decisions delegation or the Agent self-intention
seam for a continuous-only target, and no package publication is implied.

### Current model image and media controls

The next coordinated 0.x minor adds image complexity, output format, transparent
markup and GIF frame controls to the generation runner and protected App
carriers. Owned masks now cross the Electron carrier, and animated image
summaries preserve the Runtime-reported duration. Rebuild matching SDK, Kit,
native carriers and Runtime together.

For OpenAI masked edits, migrate provider-native alpha masks to opaque binary
PNG masks with white editable and black preserved pixels. Native reasoning
replay may contain provider text; it is continuation data, not a displayable
answer/summary or an encryption guarantee. Extended video input bounds remain
subject to exact Runtime target support. No package publication is implied.

### Focused conversation read markers

`ConversationReadMarker` is an additive chat/ui export for Home and protected
App message surfaces. It reports only the last visibility observation in each
browser batch while the document is visible and focused; callers still own the
exact message or activity revision and the read operation. Mounting an overscan
row is not a read. This new export belongs to the next coordinated 0.x minor.

### Passive chat reading-position restoration

`ConversationPositionRequest` accepts optional `focus: false` for restoring a
page's reading position while retaining focus on its navigation control. Explicit
message navigation keeps its existing focus behavior. Initial transcript pinning
now respects an admitted message position. This compatible type widening belongs
to the next 0.x minor; no package publication is implied.

### Explicit human read positions

Human Chat read operations now require `readThroughMessageId`: callers must pass
the displayed or explicitly acknowledged message position instead of asking the
server to mark its newest message as read. Update `RealmChatService.markChatRead`
and `markRealmChatRead` callers and rebuild matching SDK/Kit source packages.
This breaking source change belongs to the next coordinated 0.x minor, not a
published release.

### Agent Realtime close result preservation

The headless state adds `closeUnconfirmed` when a remote closure has not been
confirmed. Close failures retain the original scope for explicit retry and block
a replacement Open; concurrent Close calls share one operation. The shared Entry
offers retry and an explicit Nimi Home Stop recovery path, and does not rewrite a
Runtime terminal failure as closed.

Update custom state fixtures for the added field and rebuild matching SDK/Kit
source packages. This source change (breaking for custom state fixtures) belongs
to the next coordinated 0.x minor; no package publication or automatic replay is
implied.

## 0.22.1 — 2026-10-27

Fix protected `realm.worldCore.list` responses larger than 1 MiB by carrying
complete bounded pages up to the existing 32 MiB Runtime message payload
limit. Single-object and Persona response limits are unchanged. Use SDK
0.22.1, matching Kit/native 0.22.1, protected-local 0.11.2 and Tauri 0.11.1,
and rebuild Runtime with the matching operation policy. No response is truncated.

## 0.22.0 — 2026-10-27

Use with SDK 0.22.0, the matching Kit 0.22.0 native npm package, and Rust
carriers protected-local 0.11.1 and Tauri 0.11.0. This breaking 0.x minor includes the development changes
recorded below: canonical Conversation quotations and playback, Realm media
delivery, Desktop Open v2, Agent Center controls and Home product lifecycle.
Update custom carriers and rebuild against the matching Runtime source.
This component release does not publish a Nimi installer or any App.

### Home product lifecycle (breaking 0.x minor)

Production Home starts the fixed Runtime on demand and its native lifecycle host adds `stop()`, which resolves only after process termination is observed. Native `NimiDesktopControl` implementations must implement `request_runtime_service_stop`; use matching Runtime and carrier builds with `RequestRuntimeStop`. This host-only operation is not a renderer command or App capability. Explicit product quit closes supervised Apps before Runtime; the terminal-owned D2 development topology remains separate. Rebuild the native carrier and packaged Home together. No package publication is implied.

### Worlds and My partners (0.x minor)

Desktop Open envelopes now require schema version 2. Explore accepts `worlds` with `discover-worlds` or `discover-characters`, and `partners` with `select-partner`; `productIntent` is required. The old Persona section and schema version 1 are rejected. Rebuild matching SDK, Kit, and native carriers together. Home resolves partner management in its own account scope; opening management does not create a Conversation. Agent Center removes the ambiguous global settings gear and retains contextual capability repair actions. No package publication is implied.

### Canonical desktop message actions (breaking 0.x minor)

Home Agent Chat and Zhiyu share contextual message actions, exact text quotations, bounded source navigation, and a renderer-owned playback controller. Consumers mount `useLocalAppConversationPlayback` and `LocalAppConversationPlayer` outside transient menus and virtual message rows, and supply `CanonicalTranscriptView.messageActions`. The former `LocalAppConversationVoiceButton` export and row-owned audio implementation are removed; update callers directly instead of retaining a compatibility wrapper.

Use the matching Runtime, SDK and native carrier with canonical quote/readMessage support. Quotation selectors, pending submission ownership and read-window watermarks must survive the full typed path; a read window never hydrates the live tail. This is source-development work for the next coordinated SDK/Kit minor; it does not publish packages or certify product acceptance.

### 0.22.0 — Realm media delivery (development)

Agent introduction now separates `voiceSampleUrl` (original reference audio), `voiceSampleContentHash` / `voiceSampleMimeType` (verified original facts), and `voicePreviewUrl` (playback). Agent Center's reference-voice view exposes `previewUrl`; cloning continues to use the original and keys managed input by content hash, so renewing its URL does not change input identity. Rebuild native carriers with the matching protocol. Private media capabilities are omitted from durable account identity; Home uses one fenced `getMe` query for live profile/media display.

Breaking 0.x change: Resource and attachment reads carry `delivery`, explicit `externalUrl` and availability instead of provider `url`, `storageRef` or `thumbnail`. Upload preparation requires request ID, SHA-256, byte length and MIME; binary PUT is followed by asynchronous finalize and publication readiness. Profile writes store `avatarResourceId` / `profileCoverResourceId`, never temporary signed URLs. Upgrade Realm, Runtime, SDK, Kit and the native carrier together. No npm or production deployment is implied.

Human Chat now uses the same canonical media bubble. Consumers with a restricted native window supply `metadata.openMediaOriginal` through their existing host opener. Native HLS retains play intent and position while refreshing expired grants with `preload="none"`.

Kit `features/media` owns responsive images, avatars and HLS playback. Pass an authorized read-owner refresh callback for expiring media. Preserve `originalUrl` for explicit byte-exact download; `previewUrl` is an audio preview.

### Host-controlled Agent Center Resource Pack visibility (0.x minor)

`AgentCenter` and `AppAgentCenterEntry` add `showResourcePack`, defaulting to `false`. Hosts must explicitly opt in to show the shared Appearance Resource Pack card; Zhiyu enables it and Nimi Chat hides it. Consumers that previously relied on the always-visible card must pass `showResourcePack` to retain it. Canonical selection, permissions, operation availability, preview, Apply, and Clear remain owned by the existing session.

### Agent Center initial-read progress (0.x minor)

Canonical Agent Center snapshots now include `reads`, a read-only completion map for the published manager, shared AIConfig, autonomy, presentation and memory observations. Consumers may show a partial read-only overview during initial loading; pending is not canonical absence or action permission. The original initial mutation gate, per-domain failure handling, explicit refresh and revision checks remain in force. Use the canonical factory and rebuild consumers of the widened snapshot type; there is no wire protocol or Runtime authority change.

### Realm launch hard cut (0.x minor)

Desktop Account status and event projections now require the Runtime-owned `authorizationRevision` equality value. Use matching Runtime, native carrier, SDK, and Kit builds: authenticated snapshots require a nonempty revision, refresh-pending may carry an empty revision, and other states require an empty revision. Consumers compare the exact opaque value without treating it as authority or a credential. Missing fields are rejected; ordinary Local App auth/currentUser and account mutation responses are unchanged.

Use matching source-built Realm, SDK, Kit and Desktop. Realm Post/feed, user/Post search and recommendations are deferred: their generated operations, handwritten SDK helpers, offline replay and Desktop Activity entry are removed. Explore retains World and Persona catalogs and source actions; exact-handle friend requests use `social.addFriendByHandle`, while full profile reads retain their separate privacy checks. Ordinary friendship, direct messaging and presence remain supported. `open-explore` accepts only `worlds` or `personas`; `activity`/`view-activity` reject. No compatibility route or automatic user-data migration is provided. This changes the next unreleased minor, not the published 0.21.0 package.

Account 2FA setup now sends the actual prepare body and requires the same-session `challengeId` when enabling; callers must retain the prepare response until successful enable.

### Home system-entry account observation (0.x minor)

The registered Desktop Electron bridge adds main-only `readDesktopAccountSessionStatus()` and `subscribeDesktopAccountSessionProjection(listener)` over the existing protected account owner. A `null` observation means the account stream is unavailable; native actions still require a fresh owner status and Product Control check. No generic account invocation or session proof is exposed.

Host adapters that used `desktopAccountHost.close()` when replacing a renderer must use `closeRendererStreams()` instead. `close()` now ends the account host and its main observers permanently; bridge unregister owns that final close. The shared account projection parser and renderer-facing account operations retain their existing contracts. Use matching source-built Kit and Desktop; this is not a release of the published 0.21.0 package.

The Home preload event allowlist hard-cuts `menu-bar://open-tab` to the closed `system-entry://action` and `system-entry://visibility` events. Rebuild the matching Desktop preload before restarting or reloading Home; the isolated overview keeps its separate narrow preload and receives no generic bridge.

Native stream retirement remains host-owned when a renderer cancels its request. First-party and Avatar stream readers also observe a close that arrived before their next read, so an already closed stream cannot retain the old protected transport. Rebuild the matching native carrier for these lifecycle fixes.

### LocalAgent, Agent Center & Carrier Contracts (0.x Minor)

These contract updates require matching source-built Runtime, SDK, native carrier, and Kit packages under the 0.x minor policy. They do not provide a legacy compatibility fallback or automatic data migration/cleanup, do not add new permissions, and do not imply a package release. Apps that only use AI Consume keep their existing contracts.

- **LocalAgent scope & Agent Center autonomy**: Runtime LocalAgent no longer handles user commitment fulfillment or exposes user commitment CRUD, generic control outcomes, task timezones, or user todo/task management interfaces. True user task fulfillment belongs to Personal Agent products, while ordinary chat and optional same-turn self-intentions (confirmed only after the owner accepts them) remain available. Agent Center projects current interaction, retained intentions, and simulated history without inventing an interaction end time or progress. Unified proactive contact settings are managed through Agent Center / `agent.configure` independently from the solitary life-simulation toggle rather than being enabled or rescheduled per anchor.
- **Background output-token accounting**: Agent autonomy enforces a positive `maxBackgroundOutputTokens` (proto `max_background_output_tokens`) as the per-activity output-token limit, while `0` retains the Runtime default. Daily accounting uses execution-reported input plus output token usage rather than a model-provided estimate. An unsupported explicit limit rejects only that activity without falling back to a weaker limit, and Agent Center labels this behavior directly.
- **LocalAgent Conversation state, regeneration & follow-up**: Conversation snapshots now carry `state.textTurnId` and message `partial` alongside request-correlation fields to separate text and media activity states and project incomplete answers. Consumers must handle `state-changed` and the new snapshot fields; active text occupancy is no longer inferred from whole-turn activity, and optional image reads do not block the transcript. Explicit regeneration regenerates text from the prior turn reference without re-sending attachment parts or repeating tool side effects. To stop upcoming or active replies, Conversation exposes `conversation.cancelFollowUp` only for follow-ups that have not started yet, while in-flight replies use the existing `interrupt` control.
- **Shared LocalAgent Chat owners**: `features/chat/headless` provides shared canonical observation and pending-request helpers, and `features/chat/ui` provides reusable voice playback/retry, media stop, and follow-up controls. Desktop and Zhiyu consume these shared owners while keeping App pages, navigation, and view mapping App-owned. `AppConversationEntry` (used by Lab's registered `agent-conversation` workspace) delegates observation to the same owner; Desktop and Zhiyu do not need to adopt that full composition.
- **Content refusal notice & Conversation context control**: AI content refusal now surfaces through a single nonmodal notice in standard App chrome with bounded safe diagnostics, while ordinary Conversation controls keep a separate Home handoff for a known Conversation. Agent Center can explicitly configure the future history range and supplemental-context mode for that Conversation without altering existing messages or App workflows. Custom standard Shell carriers must implement `agentConfigure.conversationContext.update`; ordinary App AI requests and access declarations are unchanged.
- **Realtime capture & close handling**: Realtime capture uses the Runtime-returned PCM tuple, and the formal Electron Host decodes shell audio-frame byte arrays before calling the typed SDK. Explicitly closing a Realtime session stops captured resources before interrupting pending owner turns, and any capture discarded during close is never submitted as a new turn.

### Compatible 0.x Minor Additions & Behavior Fixes

Existing callers can adopt the following additions incrementally without migration:

- **Composer focus border**: `CanonicalComposer` accepts an optional `disableFocusBorder` flag that keeps the composer shell border in its resting color while the field is focused. This additive optional prop is a minor change under the 0.x policy; existing consumers keep the governed focus border by default.

- **Embedding `purpose`**: Generation's `RuntimeAIConsumeInput` accepts an optional embedding `purpose` (`retrieval-document` or `retrieval-query`), passed unchanged to the SDK. Omitting it preserves the existing unspecified behavior without affecting model selection.
- **Conversation submission recovery**: Adds an optional `onAdmitted(submission)` callback so owners can run cleanup after confirmed admission and before the persisted copy is removed. It does not fire for unknown/rejected receipts or `"keep as draft"`.
- **LocalAgent media reader recovery**: Media consumers can explicitly re-read failed stored artifacts via `retryFailed()` and inspect read failures with `getReadError()`. Ready previews remain cached and no new generation is started.
- **Agent Center navigation & Resource Pack binding**: Agent Center adds optional per-Agent Resource Pack placement and selected-Agent callbacks. Hosts retain navigation ownership and resolve the exact Resource Pack binding for the selected Agent.
- **Transcript bottom inset & scroll follow**: `CanonicalTranscriptView` accepts an optional `contentBottomInsetPx` prop so hosts with a variable-height floating composer can keep the latest reply and its actions reachable; omitting it preserves current spacing. As a behavior fix, transcript bottom-follow now survives scroll events caused by late content or voice measurement, while scrolling upward to read still releases follow.
- **`DatePicker` & `DatePickerPanel` bounds, layering & modal fixes**: `DatePicker` accepts an inclusive `minDate` (`YYYY-MM-DD`) and `DatePickerPanel` accepts the corresponding `Date`, enforcing the lower bound in selection wheels and confirmation without rewriting an existing field value when opened. Both components also accept an optional `contentLayer` prop (`'popover'` by default, or `'dialog'`) to raise the portalled panel above a containing dialog, matching `SelectField`. In addition, the panel now contains `pointerdown` and closes on capture-phase `Escape` so using it inside a modal dialog no longer closes the outer dialog, and an empty or invalid `value` opens on today (clamped to the allowed range) instead of `maxDate`.

Minor API addition: `NimiAppCommand` and `NimiMenubarCommand` accept optional
`order` and `group` presentation hints. Lower order values appear first within
a menu (default 50); adjacent differing groups receive a separator. Existing
declarations remain valid. This requires a minor release under Kit's 0.x policy.

## 0.21.0 — 2026-10-13

Standard App navigation and chrome add `core/navigation`, `core/app-commands`
and `ui/app-chrome`, with typed renderer bridge and Electron main bindings.
Use SDK 0.21.0 and the matching Kit 0.21.0 native npm package; native ABI and
Rust crate versions remain unchanged. This is a breaking 0.x minor.

Create one in-memory controller per window/scope. Move page references into
its App-validated destination; render from its immutable snapshot and use
push/replace/back/forward for every entry. Remove writable activeTab/router
history mirrors and persisted navigation restoration. Keep business data,
drafts, effects and leave decisions in the App. Reset on forced scope loss;
complete an App leave decision before a voluntary account/child switch.

Create and inject the main chrome Host, bind each actual BrowserWindow before
loading it, and render `NimiAppChrome` outside business gates. Declare a
sidebar only when one exists. Host operations require the current binding
generation, exact WebContents/mainFrame and document; hidden accelerators stop,
native macOS Edit uses system roles, and zoom is isolated per WebContents.

Home removes its old global tab/back-stack and duplicate detail/conversation/
settings positions. Old generated activeViewId/localStorage paths and external
App routers must be manually cut to App-owned destinations alongside matching
managed Host glue. There are no compatibility aliases or automatic history
migrations. App Tools provides the complete scaffold contract and migration
instructions with its matching release.

Tab and Shift+Tab exit full and compact menus from the menubar's position in
the page tab order, including nested popovers, without losing focus on close.

## 0.20.0 — 2026-10-13

This release includes breaking 0.x API changes. Keep SDK 0.21.0 and upgrade
Kit together with its matching 0.20.0 native npm package; the Rust carrier ABI
and crate version remain unchanged.

### Agent Realtime playback migration

Agent Realtime retains interruption controls until Host audio playback drains,
including after Runtime output generation completes. Host media adapters must
settle `finishOutputTrack({ lifecycle: 'completed' })` after queued audio ends;
interrupt and close must also release that wait. `interruptOutput()` now returns
`null` when it only stops completed output still playing locally. Consumers that
read its Runtime acknowledgement must check for `null`; no acknowledgement is
fabricated for local playback. This return-type widening is a breaking 0.x minor
API change. Custom Host playback adapters must implement the drain and
interruption contract above; callers must handle the nullable result before
reading its Runtime acknowledgement.

### Conversation setup panel migration

- `ConversationSetupPanel` gains an optional `icon`, and
  `CanonicalConversationShell` a matching `setupIcon`, so a product renders its
  own brand mark on the setup-blocking panel; the generic sparkle glyph is
  removed. The panel drops its floating card chrome and presents the brand
  mark, product copy, and primary action directly on the conversation
  background; the unavailable state keeps its status icon, and a panel without
  an icon stays typographic. The primary action uses the shared action radius
  instead of a capsule.
- The collapsed issue-code disclosure is removed together with the
  `diagnosticsLabel`/`setupDiagnosticsLabel` props, and the overline row is
  removed together with the `eyebrow`/`setupEyebrow` props; setup issues
  remain available on `ConversationSetupState.issues` for hosts that need
  them. Migration: stop passing the diagnostics and eyebrow props. All other
  additions are optional and backward compatible.

### Current-machine Local action

- The current-machine Local action shows an applied label from observed
  configuration and keeps that action available for an explicit recheck.
  Machine selections can change independently of the App AIConfig revision;
  each click reads them again, skips unchanged routes, and applies newly
  selected capabilities with the existing compare-and-swap operation.

### Host AIConfig option projection

Electron App-owned Node services now project the public preset-voice query to
the native AIConfig input. `services.aiConfig.listOptions({ kind: 'preset-voices' })`
no longer fails on a missing native capability field. Other option queries
retain their capability, connector and search values. The public API and native
ABI are unchanged; Apps do not supply native-only fields.

## 0.19.3 — 2026-10-12

Unpackaged Windows Electron Apps supervised by the fixed Nimi service now load
their published native carrier. Electron's default-App flag no longer selects
the source Runtime profile by itself. Explicit source-profile inputs still
require the admitted workspace carrier, and malformed inputs fail closed.
Host diagnostics also retain the bounded stage of a refused development launch.

## 0.19.2 — 2026-10-12

Published macOS App carriers can connect to the source-development Runtime when
Desktop launches the installed App with its exact Runtime executable observation.
The App keeps its packaged native carrier. The existing current-user socket,
live peer PID/audit token, executable ownership/path and process-liveness checks
remain mandatory, followed by Runtime's installed-source/session admission.
An absent source observation retains production trust; an invalid observation
or peer fails closed without fallback. Production Desktop control and signing
policy are unchanged. Rebuild and publish Apps with this native patch before
Catalog acceptance against a source Runtime; older immutable packages cannot
gain it from a Host-only update.

The 0.19.1 candidate stopped before publication because an existing signing-test
placeholder moved within the secret-scan baseline. The baseline is synchronized
without changing the scanner or native trust checks.

Closing a Home or bundled Avatar subscription now cancels its underlying idle Runtime stream immediately. Previously the reader could retain the stream until another event arrived, preventing complete connection cleanup. This is a compatible carrier fix; the Runtime wire, native exports and admission are unchanged.

The existing Host-only protected-local diagnostic switch reports the exact admitted reason for invalidating a Desktop control connection, its numeric gRPC status when available, and the static unary method that failed. Request content, status messages and other error metadata are excluded.

## 0.19.0 — Production Beta carrier candidate

The Windows native package now targets the formal Nimi Runtime service using the Platform-admitted Ed25519 product inventory key. This changes the deployment boundary and is a breaking 0.x minor change. Upgrade Kit and its native packages together for the complete Nimi Beta product; the Runtime wire and SDK 0.21.0 API remain unchanged.

The published 0.18.1 Windows artifact remains the D2 source-development carrier. Existing D2 projects must retain that explicit combination or consume a complete deliberately built source-development package; no production-to-D2 fallback is introduced. Production builds refuse an absent Platform key. The formal product installer, matched carrier and Runtime must use the same admitted key.

## 0.18.1 — 2026-10-11

Use SDK 0.21.0 and the matching 0.18.1 native package. This 0.18 release includes
breaking protected App contract changes; the development entries below retain
their detailed migration history. Upgrade the matching Runtime and rebuild App
Host/preload bundles before using the new Job, speech, embedding and World
surfaces. Publishing Kit does not publish a complete Nimi installer.

The Electron peer is now 44 and the react-i18next peer is 17. Upgrade these
dependencies together with the App's renderer. New Job observers distinguish
observation disposal from explicit cancellation; old Job `timeoutMs` options
are rejected.

The 0.18.0 release candidate stopped before publication because its Preview
typecheck lacked Vite's CSS declarations. The patch adds those Preview types;
the Runtime wire contract and public Kit APIs remain the same as 0.18.0.

## Dependency baseline (development)

The unpublished Kit now requires Electron 44 and react-i18next 17 peers. Upgrade
the carrier and renderer dependencies together. The workspace uses React 19.3,
Motion 13, and the matching Radix overlay family; mixed focus-scope versions
break nested Select/Dialog focus. Rebuild SDK/Kit and the Electron main/preload
bundles before launching consumers. No Runtime wire or storage migration is
introduced by this dependency update.

## Windows complete product unsigned Beta admission (development)

The production Windows carrier admits a fixed administrative product tree through the Platform Ed25519 inventory, actual locked process bytes and complete cohort verification. A developer Authenticode SPKI is no longer a production trust input. Source D2 keeps its separately compiled boundary. Rebuild the matching Runtime, carrier and product updater together from the admitted Platform key; the absent key still disables production admission and installation. The Host-only native `windowsProductUpdateHost` query and optional Rust `runtime_release_version` method are compatible additions, classified as a 0.x minor change in the next development release. No renderer API or generic native launcher is added.

## Critical product shutdown barrier (development fix)

Desktop's existing Host-only `disposeFormalAppResources` promise now rejects when a formal App resource cleanup fails or times out. Sender/window disposal still completes bounded cleanup and logs diagnostics; it cannot erase a failed critical barrier. Product updaters must combine the critical result with current release verification, explicit consent and Runtime/installer handoff before replacing code. No renderer command or public export is added; this is a compatible fail-closed fix staged in the current development set.

## SDK 0.21.0 / Kit and native 0.18.0 — Unified asynchronous Job lifecycle (development)

This unpublished 0.x development set makes a breaking public contract change. Upgrade the matching Runtime, SDK, Kit and native carriers together; version labels alone do not identify a build. Every supported asynchronous CapabilityContract uses Submit, the original Job ID, Get, formal contract result readers and explicit Cancel regardless of its Local, synchronous remote or native task implementation. Query and result acquisition remain Runtime-owned. Public text unary/stream, speech stream and independent realtime/frame Sessions keep their own forms.

Remove Job `timeoutMs` options and automatic Job deadline UI. Old SDK keys are rejected, including zero. Legacy Job wire timeout fields accept only absent/zero; every nonzero value fails before route selection or execution. SYNC/STREAM call budgets remain; use separate callOptions for a submission or observation call. RPC timeout or observer detach does not cancel an admitted Job. An App business timer must explicitly call Cancel and is not caught up while the App is closed or asleep.

Every supported protected Job may carry an owner-scoped `clientSubmissionId`. Save the action before Submit. Recover by pure identity lookup and Get on its original ID; missing or uncertain receipts never authorize automatic Submit. Generic identity follows the Job's ordinary retention and does not extend every result to the existing retained-media 24-hour window. Configuration changes cannot create a second generation under the same retained action identity.

Consumers retain at least one full terminal Get response even when Submit returns a terminal Job, including voice resource/reference and vision result fields. Continue using the formal artifact/ScenarioOutput/resource readers. Generic observers expose caller-controlled Get cadence, including during a healthy subscription. Observation issues are response-local and do not prove failure of accepted remote work. CANCELED closes local result publication; its typed stop outcome can remain unconfirmed and never proves billing stopped.

The observer now performs serialized Get every `getIntervalMs` (default 1000 ms) even with a silent healthy stream. `onObservation` exposes full responses and the common SDK result retains `response`. Migration: runner `signal` explicitly requests Cancel; bind view disposal to `observationSignal`. Pure observe `signal` detaches, while optional `cancelSignal` explicitly requests Cancel. Cancel rejection retains the original Job identity and never fabricates a terminal state. Kit adds typed observe entrypoints for image/video generation, speech synthesis and transcription. These public additions and 0.x timeout-option removals are a minor change.

The unreachable synchronous protected image execute union is removed. Its request and response tag 2 and `image_generate` names are reserved, and the orphan `LocalAppImageGenerateOutput` type is removed. Use image Job submission; a remote synchronous protocol still produces a public Job. The declared wire changes must match the published-baseline findings exactly; do not replace the baseline image or source tag.

## Kit/native 0.18.0 — Embedding retrieval purpose (development)

The matching unpublished SDK 0.21.0 set carries existing `text-embed` retrieval-document/query input through the closed standard Shell and native projection. It introduces no provider/model selector or inference proxy. The Runtime's exact Model Contract owns required purpose and protocol mapping; native missing/unknown fields and unreviewed mappings fail closed. Consume the complete matching SDK/Kit/native archives, compare actual returned spaces and preserve vector width/usage/fences. Nomic no longer accepts a missing-purpose raw invocation.

## Kit/native 0.18.0 — Scenario cancellation business errors (development)

The matching unpublished native and Kit packages now preserve Runtime's existing `AI_MEDIA_JOB_NOT_FOUND` and `AI_MEDIA_JOB_NOT_CANCELLABLE` as `ai-media-job-not-found` and `ai-media-job-not-cancellable`. A duplicate or terminal cancellation remains a business rejection and keeps a healthy technical session. Bare unclassified transport failures still fail closed. Runtime and SDK contracts are unchanged; rebuild the complete native/Kit archives and reinstall consumers together.

## SDK 0.21.0 / Kit 0.18.0 — Node task session preparation (development)

The unpublished next-minor development set adds `RegisteredNimiElectronAppBridge.prepareSession(signal?)` for new App-owned Node/CLI work. This public API widening requires a minor release; no version-only publication is performed here. It checks the existing same-Host technical session and permits its bounded rebind without returning protected identity or replaying business work. Canceled, unavailable and closed preparation rejects. Bind fresh services through `onSessionReady`; old captured services remain retired. Apps retain policy, account-generation and cancellation checks. Rebuild the complete Kit archive and reinstall consumers; Runtime, SDK and native contracts are unchanged.

## SDK 0.21.0 / Kit and native 0.18.0 — Supervised Host restart (development)

The matching unpublished native/Kit set preserves the controlled child's real exit code for local development, matching installed process status. First-party control uses `hostStatus`/`desktopLocalDevelopmentHostStatus`; the running-only method is retired. This 0.x control projection change and the additive Electron exit-controller export require a minor public release; publication is outside this development iteration.

Apps use `createNimiElectronAppExitController(app)`, request graceful quit through `requestRestart()`, then finish their own teardown with `exit()`. Desktop releases the old lease and reuses the original selected source through Prepare/profile/spawn. A request does not authorize AI, prove successful replacement, replay business tasks, or manage installation/launch-at-login. Rebuild complete Kit/native archives and consume them together with the matching Desktop source.

## SDK 0.21.0 / Kit and native 0.18.0 — Source-local speech diarization (development)

Matching unpublished Runtime/SDK/native builds carry optional typed transcription diarization through the original Host submit/Get/events. It contains the actual source duration and ordered source-local intervals, including real overlap. Speaker labels are local to the Job, without person identity. Preserve the complete result and apply the chunk offset once. The initial exact short-window/count combination fails explicitly; App session-wide clustering controls are not per-Job exact counts. Consume the complete matching package set rather than relying on version labels.

The matching renderer standard Shell also accepts `audio-speaker-embed`, carries its sole completed typed result through submit/Get/events, and rejects wrong-state/foreign fields and synchronous submission. This repairs a missing renderer projection; rebuild the complete Kit archive and reinstall it in existing Apps and the reference.

## SDK 0.21.0 / Kit and native 0.18.0 — Speaker representations (development)

The unpublished matching Runtime, SDK, Kit/native and Rust carrier 0.10.0 set adds the asynchronous `audio-speaker-embed` App Job. Supply original audio bytes/URI or an owned audio artifact with an optional frame range. A completed Job returns `speakerEmbedding: { vector, spaceId }`; persist both in the App business owner. Compare or average only finite, nonzero vectors with the same actual dimension and Runtime space. This result provides no person identity, authentication claim, transcription, diarization or semantic text index. The initial local Sherpa encoder supports short audio through its exact Windows x64 CPU profile; unsupported input or unavailable configuration fails explicitly. Older packages cannot project the new closed-set task. Rebuild and upgrade the complete consumed set; the version label alone is insufficient.

## Desktop browser sign-in logo entry (next patch, development)

- `DesktopBrowserAuthGate` removes the separate continue/retry button; the
  logo itself is the single entry action, matching the Web account page's
  actionable logo stage. `continueLabel`/`retryLabel` now supply the logo
  button's accessible name and `actionTestId` marks it; waiting, reopen and
  end-wait behavior are unchanged. Without a logo, a text button remains
  available for sign-in and retry. Visual change only; the public API is
  unchanged.

## SDK 0.21.0 / Kit and native 0.18.0 — Owned World image inputs (development)

The compatible input widening belongs to this unpublished minor development set. Use the newly built matching Runtime, SDK, Kit/native and Rust carrier 0.10.0 packages; a matching version label alone does not identify their contents. `world-generate` now accepts `image: { artifactId, projection }`, where projection is `ordinary` or `equirectangular-360`. Upload image bytes through the existing protected artifact upload first; prompt may be omitted when an image is present. Text-only requests still require a prompt. App paths, data URLs, provider IDs and implicit panorama detection are not inputs. Runtime captures the owned bytes before publishing the Job and performs provider upload privately. PNG/JPEG/WebP are bounded to 20 MB and 16 MP with upright orientation; panorama intent additionally requires 2:1 geometry.

World results remain portable ZIP artifacts. Persist the original App source, prompt, configuration and creation time for recovery, observe an existing Job instead of submitting again, and retain unknown submission receipts without automatic replay.

## Next minor — explicit Agent reference voice (development)

The current bound sound sample, including an opening line, can be cloned once through the existing App `voice.create` job and bound through Agent presentation CAS. No producer voice handle is imported and no shared route changes implicitly. Covered Apps pass the same canonical client to the Agent Center factory to enable the journey. The retained `clientSubmissionId` carrier and recovery-expiry projection now also admit provider-persistent Cloud `voice-create`; use matching Runtime, SDK and Kit/native builds. This is an additive next-minor capability, staged without a package publication.

## Next minor — Native Integration carrier (0.x breaking change, development)

Weixin connection setup and put input may omit `displayName`; the matching Runtime names the verified account after confirmation. The formal Kit/native carrier preserves absence as the protobuf empty string, while other adapters still require a nonempty name. Use matching SDK, Kit/native and Runtime builds; this input widening is a 0.x minor with version assignment deferred to release work.

Use matching Runtime, SDK, Kit and native builds. Integration connection input replaces top-level `endpoint` with the selected adapter's closed `config` object; MCP callers supply `{ mcp: { endpoint } }` and Telegram callers supply `{ telegram: {} }`. Reconfigure historical local connections explicitly with a one-time tool or Home; no compatibility path or automatic migration is provided.

The public carrier adds four trusted connection setup methods and the parameter-free `open-integrations` navigation intent. Ordinary App consumers receive sanitized target descriptors and their own call facts; credentials and management stay in verified Home. The four new platform IDs are frozen, while absent real adapter handlers return unavailable. These export and input changes are classified as a 0.x minor; package version assignment is deferred to release work.

## SDK 0.21.0 / Kit and native 0.18.0 — Estimated music notes (development)

Use the complete matching Runtime, SDK 0.21.0, Kit/native 0.18.0 and Rust carrier 0.10.0 package set. `music.transcribe` adds `note-events` without changing the existing three part meanings. The public input/profile/result parsers admit its typed value; older clients cannot project this new closed-set part. Basic Pitch's exact Windows CPU profile supports MIDI, timeline or both and reports unknown completeness unless the engine supplies stronger evidence.

The timeline uses original source frames with the captured range offset once. MIDI times are relative to that selected interval, using the declared 1 ms SMPTE encoding clock; its fixed note-on value and channels are encoding conventions, not measured dynamics or instrument identity. Preserve the original audio and both artifact references. Unsupported parts and ABC fail before publication; do not silently convert or omit outputs.

## 0.17.0 — Reasoning transcript delivery (development)

Pair SDK 0.20.0 with Kit/native 0.17.0, Rust carrier 0.9.0 and the matching Runtime. Omitted reasoning now keeps the selected implementation default; callers that explicitly need off must request `activation: disabled` and handle typed refusal when that target has no off mapping. Required effort includes `xhigh`. The protected text contract carries typed controls, separate authorized summaries and Runtime-owned input support projections.

Persist summary items separately from final text, together with the unchanged ordered opaque continuity. Replay all returned items in order; do not edit summaries or opaque bytes. Kit conversation helpers retain these items on completed assistant turns. An explicit context reset projects only compatible visible content while the original records remain unchanged. These are 0.x public type changes; upgrade the complete package set together.

## Next pre-1.0 hard cut — Image seeds

The matching protected image carrier admits `-1` for randomness and `0..2147483647` for fixed seeds; omitted defaults and fixed zero remain distinct. Typed image results require a nonnegative concrete seed. Use the matching Runtime v4 image dialect, SDK and native package set. This contract restriction is a pre-1.0 breaking change; it does not migrate old Loadouts or add a legacy path.

## Next minor (compatible additions)

The matching SDK adds `validateNimiLocalAppSpeechAlignment`; Kit re-exports it only through its SDK contract seam for the Electron Host. This new public validator is a compatible next-minor export. It validates the closed product-text structure before permitting spoken `token` fields; raw token/credential projections remain forbidden.

Speech synthesis summaries now retain the complete typed Runtime alignment beside the same audio artifact, including zero milliseconds. Use the matching Runtime, SDK and native builds; persist the audio reference together with alignment. This is a compatible type widening staged for the next minor, with no additional CosyVoice CHAR or realtime support.

Installed App control accepts an optional `AbortSignal` for launch. The matching native binding cancels preparation/binding and cleans up suspended children; Desktop uses it when stopping a pending launch. Runtime owns the committed launch configuration and executable verification, so the carrier no longer repeats the executable hash before creating a suspended child.

The generation consume helper adds optional embedding `dimensions`, and the protected native carrier retains its presence through the matching SDK and Runtime. This is a compatible next-minor addition. Runtime admits exact native shortening support and rejects unsupported Local or Cloud compositions; omitting the field retains the captured native default. Missing provider usage remains unspecified in the embedding summary.

The music generation helper now retains owned video references through validation and submission, so a video-conditioned request cannot become prompt-only music.

Renderer AIConfig accepts the matching SDK's bounded `speechInput` projection on Local and Cloud speech resources. The bridge speech request type carries separate identity and performance artifact references; the SDK remains the input validator. This completes the existing reference-conditioned speech carrier without changing resource selection or admitting unknown fields.

The native carrier transports owned music video references and separate speech identity/performance conditions, and projects their exact Runtime-declared input profiles. This is a compatible type widening staged for the next minor. Update Runtime, SDK, Kit and native together; empty or missing music video modes fail closed.

The protected text-turn/Scenario carrier admits nonempty context without a
user-role message for App-owned initiation and continuation. It retains roles,
tool/media validation and size limits, and rejects empty or opaque-only input.
Use matching SDK and Runtime builds; the narrow candidate API is unchanged.

The protected App voice-assets client adds owner-scoped `delete(voiceAssetId)`. Update SDK, Kit and the native carrier together. Deletion uses the asset-captured Runtime binding and returns confirmation only after the owner policy completes; provider failures remain errors for explicit retry.

Browser data URL attachments can opt into audio via an explicit accepted MIME list. Existing default image/video picker scope is unchanged. The protected text carrier accepts owned WAV, MPEG audio and MP4 Artifact references; SDK alignment is an additive next-minor widening, with Runtime still enforcing the exact model and execution-mode support.

The native protected carrier and Electron host preserve the existing `AI_MODALITY_NOT_SUPPORTED` Runtime reason as `ai-modality-not-supported` instead of generic invalid payload. This widens the native reason enum compatibly; no new Runtime operation or provider channel is added.

The protected Local App text carrier preserves system messages at their
submitted positions. Use the matching SDK and Runtime; Driver admission rejects
unsupported message-position combinations. The remaining role, media, user
message and size validation remains in force.

`chat/runtime` adds `planConversationTextReplay` and `planAppAiChatReplay` for App-owned model-change contexts, `cancelAndWait()` on the session hook, and `preserveHistory` for explicit history-budget refusal. Persist the returned context boundary beside the unchanged source history; do not replace saved messages with the request projection. Text replay depends on the matching Runtime/SDK AIConfig compatibility projection.

## 0.16.0: upgrading from 0.11.0

0.11.0 is the last Kit published before 0.16.0; Kit 0.12.0 through 0.15.3 were
development numbers that never reached npm. Every section above "0.11.0"
applies when upgrading from 0.11.0, including those marked "next minor". Use
Kit and its native packages 0.16.0 with SDK 0.19.0, Rust shell crates 0.8.0 and
the matching Runtime.

Protected Account status and mutation projections preserve the optional Runtime audit diagnostic alongside the actual account state. A missing audit record does not turn an already committed login, switch or logout into a failed operation.

Required changes from 0.11.0:

- A standard Electron App main calls `configureNimiElectronAppHostProfile` from
  `@nimiplatform/kit/shell/electron/host-profile` before loading the rest of
  Kit. Hosts built from earlier templates keep Electron's default profile, and
  its browser-persistent state does not carry over (0.13.0).
- A custom standard-shell carrier implements the App activity namespace and
  commands, `agentWork`, `integration` and `agents.getIntroduction`, carries
  `agentBinding` and Integration `targetDisplayName` / `accountLabel`, and
  carries Local-App media bytes as `Uint8Array`; the JSON `number[]` shape is
  rejected (0.13.0, 0.14.0, 0.16.0 and next-minor sections).
- Adopt the typed `musicGeneration` result; the old prior-audio extension is
  rejected (0.13.0).
- Node business work takes fresh clients in `onSessionReady(services)`;
  `bridge.services` captured before an invalidation stay retired (0.16.0).
- An Electron host that used `exchangeElectronOauthTokenInHost` moves browser
  sign-in to the SDK connector auth acquisition host (next-minor section
  "ChatGPT plan sign-in").

## Chat with reasoning models (next minor, development)

- The `simple-ai` conversation provider completes turns from models that
  return opaque reasoning continuity, instead of failing them with
  `AI_TEXT_BEHAVIOR_UNSUPPORTED`. Such a turn's `turn-completed` event carries
  `outputItems`: its ordered final text and carriers, each payload in base64
  so it survives JSON storage. Store them on that assistant history message as
  `outputItems`, and the next turn replays them unmodified. Nothing new is
  displayed, and reasoning summaries still stay out of history. Tool calls
  still fail the turn.
- Earlier assistant turns are sent as canonical ordered output, as the SDK
  Runtime binding requires. Before, a `simple-ai` or app-AI chat request with
  an earlier assistant message failed in the SDK with "Runtime assistant/tool
  continuation requires canonical turnItems".
- `useAppAiChatSession` sets `outputItems` on a completed assistant message
  when the model returned continuity. `AppAiChatMessage` accepts
  `outputItems`, or SDK `turnItems`, on assistant messages; pass them back from
  `resolveRequest`.
- Stored output whose text differs from the message text fails before
  dispatch; drop `outputItems` when the text changes. A carrier is accepted
  only by an adapter that understands its kind: if the App's text route
  changes to one that does not, a turn whose history still holds that carrier
  fails before dispatch with the Runtime's typed error rather than dropping it.
  History without carriers, or with carriers the new route accepts, is not
  affected by the change.
- `createModelConversationRuntimeAdapter({ model })` drives `simple-ai` turns
  through a caller-bound model, such as the protected App text model from
  `createNimiLocalAppTextModel`, so a protected App can use the provider
  without a Runtime client. Requests carry only the fields that are set.
  Per-request Runtime options the bound model cannot carry (`subjectUserId`,
  `timeoutMs`, `reasoning`, `metadata`) fail the request instead of being
  dropped.
- Both conversation adapters pass the turn's `AbortSignal` to the model, so a
  stop closes the stream at once instead of at the provider's next event.
- `useAppAiChatSession({ model })` takes the same kind of caller-bound model
  in place of `runtime` and `appId`, so a protected App can use the session
  hook. The same four Runtime options fail the prompt instead of being
  dropped, and passing both `runtime` and `model` fails it. The hook's
  requests now carry only the fields that are set and pass the prompt's
  `AbortSignal` to the model, and unmounting the hook closes a reply it is
  still streaming instead of letting the request run to completion.
- `resetMessages()` revokes a reply still streaming. When that reply ends
  late it no longer clears the next prompt's streaming state or cancel
  control, and a prompt sent right after the reset no longer carries the
  reset messages in its history.
- New type export `ConversationAssistantOutputItem` from
  `@nimiplatform/kit/features/chat/headless`; `@nimiplatform/kit/core/sdk-contract`
  re-exports the `NimiTextOutputItem` and `NimiTextTurnItem` types.

## Local App carrier action hints (next minor, development)

- The Electron and Tauri standard shell carriers give the same action hint
  for each Local App reason code.
- Request-level failures, where only a corrected request can succeed, get
  Runtime's own default hint `inspect_reason_code_and_retry_with_corrected_request`:
  for example `ai-media-option-unsupported`, `ai-input-invalid`,
  `ai-input-limit-exceeded`, `ai-media-spec-invalid`,
  `ai-text-output-incomplete`, `ai-content-filter-blocked` and
  `ai-output-invalid`. Every other reason without a more specific hint gets it
  too. These reasons previously fell through to
  `refresh_local_app_runtime_projection`, which sent Apps to refresh a
  projection that was not stale. The carriers do not pass on Runtime's
  per-error hint, such as one that names the unsupported option.
- `refresh_local_app_runtime_projection` remains only where the App acted on a
  session, App Access or owner projection that no longer holds:
  `process-replaced`, `account-changed`, `runtime-restarted`, `revoked`,
  `project-changed`, `presence-expired`, `session-invalid`,
  `runtime-access-denied`, `access-denied`, `local-app-access-denied`,
  `local-app-operation-unavailable`, `local-app-snapshot-unavailable`,
  `local-app-owner-unavailable`, `owner-authority-missing` and
  `current-user-display-unavailable`.
- `ai-provider-unavailable`, `ai-provider-timeout`, `ai-provider-rate-limited`,
  `agent-busy`, `realm-unavailable` and `rate-limited` get `retry_later`.
  Electron already gave it to the three provider reasons.
- `runtime-service-untrusted` gets `restart_fixed_runtime_service`, the hint
  Electron already gave an untrusted carrier failure.
- The Tauri carrier now also gives `runtime-service-repair-required` and the
  Agent presentation reasons the hints Electron gave them.

## ChatGPT plan sign-in (next minor, development)

- `exchangeElectronOauthTokenInHost` and its
  `NimiElectronOauthTokenExchangeInput`, `...Result` and `...Fetch` types are
  removed from `@nimiplatform/kit/shell/electron`. OAuth code exchange is not a
  shell command. A host that signs in a ChatGPT plan Connector implements the
  SDK connector auth acquisition host instead: a loopback callback, a stable
  host identifier and the two admitted token and key requests.
- Model Config shows a "Using ChatGPT plan" note when the chosen Cloud
  Connector's provider is `openai_chatgpt_plan`. `ModelConfigCopy` gains the
  optional `cloudChatGPTPlanLabel` and `cloudChatGPTPlanDescription`, and
  Agent Center supplies them through its own catalog keys.
- `@nimiplatform/kit/core/sdk-contract` re-exports `NIMI_CHATGPT_PLAN_USAGE_URL`
  and `nimiProviderUsesChatGPTPlan`.
- The protected-local proto adds `Connector.oauth_registration`, the issued
  client ID and account label. Unary Connector calls pass Runtime bytes
  through unchanged.

## Model config source slot (next minor, development)

`ModelConfigAIConfigSurface` accepts an optional `modelSourceSlot`. The slot
renders as a peer card beside the on-device models action, and the pair
wraps to one column when the surface is narrow. Surfaces that omit the slot
render as before.

## Runtime maintenance mode (next minor, development)

- Right after the verified Desktop channel opens, the protected carrier reads
  the Runtime's typed service mode (`GetRuntimeServiceState`), before any
  development rebind or readiness roundtrip. A Runtime that refused its stored
  data answers `MAINTENANCE` with `RUNTIME_STORED_DATA_UNSUPPORTED`; an unknown
  mode or reason fails closed as untrusted.
- `fixedRuntimeServiceStatus` and `fixedRuntimeServiceStart` project such a
  Runtime as `state: "maintenance"`, `running: false`, with
  `reasonCode: "runtime-stored-data-unsupported"`, never as running. The
  Electron fixed lifecycle host carries it as `lastError`. The source lifecycle
  host now reports the same status instead of failing.
- On a maintenance Runtime, the Product Control record and selected-root reads
  and the data-root replacement keep working through the existing carrier
  paths. Any other call fails with host reason
  `runtime-stored-data-unsupported`. A cached source control stays alive
  through the typed-mode roundtrip, because the developer-mode check is not
  served in maintenance.
- `NimiDesktopControl` gains `runtime_service_mode()` and
  `verify_runtime_serving()`. Both have defaults, so existing controls keep
  their behavior. Rebuild the matching native package with this Runtime; an
  older Runtime without the method is refused as untrusted.

## Tauri standard shell coverage (next minor, development)

- On a Tauri Host, a standard shell operation that the shared
  `nimi-shell-tauri` crate does not carry now fails in the renderer bridge with
  `capability-unavailable` (reason `tauri-standard-shell-operation-unsupported`,
  source `tauri`) before any Tauri command runs, instead of Tauri's untyped
  unknown-command error. This covers streamed text turns, Scenario execution
  and Jobs, artifact reads, voice assets, Realm chat and realtime, Agent
  introduction, references and work, Integrations, Agent Conversation, AI and
  Agent realtime, video sessions, App media handles, Avatar host handoff,
  Resource Pack import, generic Runtime config, AI profile reads and direct
  Runtime artifact reads. App-owned and native Tauri commands pass through
  unchanged.
- The `artifacts.readRuntimeBytes` Tauri alias is removed: the crate no longer
  registers `artifacts_read_runtime_bytes`, so the operation fails typed on
  Tauri like the others.
- A Kit test checks every Tauri alias against the crate's command registration.

## App Host lifetime (next minor, development)

- A Host that Nimi Desktop launched (it carries `NIMI_APP_HOST_PROFILE_DIR`),
  installed or in development, now ends when that Desktop does: it quits on its
  own and, if a quit handler holds on, exits after 2 s, the budget a Desktop
  stop gives it. Before, only source-development Hosts watched their Desktop,
  and a `before-quit` handler could keep an orphaned Host open indefinitely.

## Local-App media bytes (next minor, development)

- Electron carries Local-App media bytes as exact `Uint8Array` views from the
  renderer through main to the Host, and back. The JSON `number[]` shape is
  rejected at every changed boundary, including Scenario inline audio, artifact
  upload/read, Job and execute artifacts, Conversation attachment/voice/artifact
  bytes and presentation asset reads. A 32 MiB supported input is no longer
  expanded into a per-byte array.
- The JSON-only native Scenario and read outcomes use standard padded base64
  for these bytes, bounded before decoding; Buffer fields stay Buffers. Rebuild
  the matching native package (`kit-protected-local` 0.16) with SDK 0.19.
- Tauri keeps its JSON command wire: the renderer bridge encodes byte views as
  JSON byte arrays for Tauri's existing byte commands and restores the byte
  results they return.
- Realtime output audio frames are bounded to 64 KiB in the native carrier.
- The Electron Host keeps reads and writes of one standard storage document in
  arrival order, on the Local-App Runtime path and the Host file path alike, so
  a Host that admits standard-shell work concurrently cannot let an earlier
  write land last. Other documents are unaffected.
- Local-App cancels and closes (`action: 'cancel'`, including an in-flight
  voice transcription) no longer pass through the Host's
  `runDataRootOperation`; they end work that was already admitted.

## Focus, badge contrast and browser sign-in wait (next minor, development)

- The focus ring token is opaque accent (`#1476D4`, at least 3:1 on every
  surface), and light-theme soft status badge text uses darker tokens so
  caption text reaches 4.5:1; `check:ui-contrast-matrix` now covers both.
- `DesktopBrowserAuthGate` offers the visible action as its one button, shows
  the waiting dots only while waiting, and while waiting can reopen the same
  authorization URL or stop waiting locally (`reopenLabel`, `endWaitLabel`,
  `waitEndedMessage`). Stopping never cancels the Runtime attempt; a callback
  after it is never completed. `performDesktopBrowserAuth` accepts `signal`
  and `onBrowserOpened` for this.

## Transcript error recovery (next minor, development)

- `CanonicalTranscriptView` accepts an optional `errorAction` rendered under
  `error`, so a host can offer a retry and technical details where a history
  read failed instead of the empty state.

## Overlay shell exit reliability (next patch, development)

- `OverlayShell` keeps its exit motion and releases the dialog or drawer DOM
  after the spring settles when a fully obscured Electron renderer defers
  Motion's completion callback. A closed drawer cannot leave an invisible
  backdrop intercepting later App controls.

## Select field exit reliability (next patch, development)

- `SelectField` now releases Radix modal focus after the governed exit motion
  settles even when a background Electron renderer defers Motion's completion
  callback. A chosen voice or Connector no longer leaves later form fields
  inaccessible behind an invisible popover.

## Video audio option (next minor, development)

- `runRuntimeVideoGenerate` now forwards `generateAudio` only when the App
  supplies it. The old Kit-wide implicit `true` applied a MiniMax-H3 rule to
  unrelated Cloud models and made their supported text-to-video request fail.
  Runtime's MiniMax-H3 Driver treats an absent control as its always-on audio
  behavior and rejects an explicit `false`; Apps can omit the field for the
  default or send `true` explicitly.

## Embedding space identity (next minor, development)

- The Kit Local App scenario result type now includes the required `spaceId`
  already validated and carried by Runtime. The generation summary projects the
  same ID so equal-width vectors from different model spaces stay distinct.
- This widens the public embedding result shape; consumers that construct a
  typed test result must include the Runtime-issued space ID. Rebuild Kit with
  the matching SDK that now exposes `spaceId` on direct `embedText` results.

## Committed Cloud target reasons (next minor, development)

- Preserve Runtime's `AI_REMOTE_MODEL_CATALOG_STALE`, `AI_CONNECTOR_DISABLED` and
  `AI_CONNECTOR_CREDENTIAL_MISSING` as `ai-remote-model-catalog-stale`,
  `ai-connector-disabled` and `ai-connector-credential-missing` through the
  native, Electron and Tauri carriers; they previously surfaced as
  `runtime-service-error-unclassified`. Like `ai-connector-not-found`, they are
  recoverable configuration errors and keep the protected session.
- The carrier action hint for these reasons, `ai-connector-not-found` and
  `ai-config-invalid` now names the recovery: `reselect_app_ai_config_target`,
  `enable_cloud_connector_or_reselect_target` or
  `add_cloud_connector_credential_or_reselect_target`. Rebuild the matching
  native package when taking this correction.
- Preserve `CAPABILITY_CATALOG_MISMATCH` as `capability-catalog-mismatch` when a
  committed embedding target lacks a verified fixed output dimension. The App
  can reselect a supported target in the same protected session.

## Model config Cloud blocking reasons (next minor, development)

- A committed Cloud selection that Runtime does not report as ready now explains
  why in the model-config surface. `AI_REMOTE_MODEL_CATALOG_STALE` asks the owner
  to choose the model again from the current list; other reasons use a generic
  message, and the typed reason codes stay under Technical details.
- `ModelConfigCopy` adds optional `cloudBlockedLabel` and `cloudCatalogStaleLabel`.
  Consumers that do not override them get English defaults.
- The Cloud model picker treats a committed Connector that is no longer offered,
  for example after its provider was retired, as unselected and asks for another
  Connector instead of reporting that no models exist.

## Shared Agent introduction (next minor, development)

- Add `agents.getIntroduction({ agentHandle })` under `agent.local` for every
  covered App, including Home. Rebuild Runtime, SDK, Kit and native carriers
  together; custom standard-shell implementations must supply this method.
- The result contains optional display facts and safe static media, without
  source identity. Source detail is not an App-side substitute for this call.
- Kit exports the shared introduction reader, display mapping and component.
  Home and Zhiyu now use the same projection; no Conversation is opened or
  generated to read the introduction.
- The shared display mapping never renders a machine identifier (a lowercase
  slug such as a world id) as subtitle text. An era in that shape falls back
  to the world name, matching the rule that already filtered question topics.
- Overlay panels (popover, dialog, drawer) end their spring settle once the
  remaining change is under 2% of the travel, on the JavaScript and the
  browser-animation path alike: about 440ms instead of roughly 860ms. The
  spring and its symmetric path are unchanged. `SelectField`, which keeps
  Radix open until that exit completes, therefore releases its trigger and
  pointer gate as soon as the list has faded, so a follow-up click is no
  longer swallowed.

## 0.16.0 — Integration and independent Agent work (development)

- Preserve Runtime's existing `AI_CONNECTOR_NOT_FOUND` as `ai-connector-not-found`
  through the native, Electron and Tauri carriers. A stale App AIConfig remains
  a recoverable configuration error and does not invalidate its protected session.
  Rebuild the matching native package when taking this correction.

- The complete protected shell (the Electron Host and native carrier) adds
  `agentWork` and `integration`; custom shell implementations must carry their
  exact typed methods. The Tauri crate does not carry them. Retired Conversation
  work fields and tool-result commands are removed, with no compatibility path.
  Upgrade SDK 0.19, Runtime and native npm 0.16 / Rust 0.8 together.
- Integration call carriers preserve `targetDisplayName` and `accountLabel`
  captured by Runtime at admission, including when the connection is later
  removed. These required projection strings may be empty for older facts.
- Known Integration connection failures retain their bounded owner reason in
  `details.reasonMetadata.integration_reason` for Home's localized action
  hints. Transport classification and retry semantics stay unchanged; unknown
  reasons and raw provider messages are not forwarded.
- Electron `bridge.services` adds `agentWork`, `integration`, `activity` and
  `realm.worldCore` for App-owned Node work. Use the existing
  `onSessionInvalidated` hook to stop queues and timers; successful routine
  renewal preserves the same scope. Old in-flight results cannot become success
  in a replacement scope. Provider calls are bounded polls and single results,
  and the App retains its object validation and workflow state.
- Chat can show independent bounded App Activity cards matched only through the
  new `activityAgentRef`. The display correlation never grants Agent access.
- Verified Desktop main-process controls project current execution availability
  and an opaque scope comparison reference. The reference is Host-private and
  must never enter an App client, renderer or Activity record.
- Normal renewal extends the same live scope. Real invalidation fences all old
  business work before empty Host-private `RebindLocalAppSession`; reads and
  writes during rebind fail instead of queuing into the new scope. Old reads
  never transparently receive another account's data. Only the technical status
  probe may finish across rebind; new services explicitly read after readiness.
- Node modules receive fresh clients in `onSessionReady(services)`. Captured old
  `bridge.services` objects are permanently retired on invalidation; bind new
  modules or load new state in the callback without resuming old tasks. Routine
  renewal does not replace clients or invoke the callback.

## 0.15.3 (development)

- `CanonicalTranscriptView` no longer keeps the 24px copy gap above
  `emptyStateContent` when every empty-state copy prop is blank. Hosts that draw
  their own heading, such as a character hero, could overflow a viewport-sized
  empty state by that unused gap and show a scrollbar with nothing to scroll.
  Visual change only; the public API is unchanged.
- Change the shared `nimi-accent` pack from cyan `#45B8D6` (hover `#35A7C4`)
  with dark `#111827` primary action text to blue `#1476D4` (hover `#1166B8`)
  with white text, keeping primary action text at or above 4.5:1. The active,
  hover, field-focus and focus-ring tints and the auth brand surface follow the
  new hue. `Steps` status dots now use `--nimi-text-inverse` on status fills so
  they stay legible in both schemes. Visual change only; the public API is
  unchanged.
- `Button` `loading` now rotates its spinner, which previously rendered as a
  static ring, and keeps full color instead of the disabled fade, so work in
  progress no longer reads as an unavailable action. The button stays
  non-interactive with `aria-busy`; under reduced motion the spinner stops and
  the label carries the state. The public API is unchanged.
- Gate calls while a protected session rebind is in progress, reject old in-flight
  responses, and coalesce invalidation before any fresh scope is used. The existing
  `onSessionInvalidated` hook remains the App lifecycle boundary; successful
  routine renewal does not invalidate App state. No SDK/proto/API change.
- App Tools 0.11.3 wires that hook to destroy old renderer windows and create fresh
  ones in the same supervised Host. Consumers with Node business work must also
  cancel their own queues, retries and callbacks in the existing hook. Native
  companion package metadata follows 0.15.3; its native code and ABI are unchanged.

## 0.15.2 (development)

- Keep observing the Runtime activity-open stream while Desktop launches the
  source App. Source confirmation or the Runtime deadline can now finish the
  operation even if the launch acknowledgement remains pending; a launch result
  alone still never proves the source object opened. No API change.

## 0.15.1 (development)

- Preserve `agent-turn-not-active` through Electron Host error validation so
  consumers can refresh the completed work without retrying an unfenced stop.

## 0.15.0 (development)

- Add optional `conversation.interruptTurn({ expectedTurnId })`. Runtime atomically
  refuses `AGENT_TURN_NOT_ACTIVE` when that turn is no longer active, preserving
  any newer work from another App. Work-item stop controls should pass their
  recorded turn ID and refresh the snapshot on rejection. Omitting the field
  retains explicit current-Conversation interruption. Upgrade SDK 0.18, Kit and
  matching native 0.15 together before using the field.

## 0.14.1 (development)

- Preserve canonical `role: app` messages in the Electron native Host's snapshot
  and event validation. Apps sharing an Agent can read its Conversation after
  another App's routine commits. Native reference validation also rejects a
  session handle where an `agentBinding` is required. Use matching 0.14.1 native.

## 0.14.0 (development)

- Breaking (0.x minor): carry App-scoped `agentBinding`, typed LocalAgent work
  context, pending skill calls and result submission through the standard
  renderer, Electron and native carriers. Upgrade SDK to 0.17 and native to
  0.14 together; custom carrier test fixtures must use four reference fields
  and both new Conversation methods. App calls remain bound to their exact
  initiating session, Agent, anchor and turn. No provider or identity escapes.
- Agent Center bounded context status recognizes the Runtime `app_work` lane.

## 0.13.0 (development)

- Carry the synchronous `text-decide` Scenario and per-call control through the
  standard shell (minor). The renderer `ai.scenario.execute(spec, options)` accepts
  `{ signal, timeoutMs }`; the carrier spec keeps text-decide JSON as the SDK's
  canonical `JSON.stringify` text and results are validated against the submitted
  questions. The Electron command admits exactly `{ spec, callId?, timeoutMs? }` and
  `{ action: 'cancel', callId }`; the Host keeps in-flight calls per sender, generates
  the native call identity itself, cancels and releases it through the new
  `localAppScenarioExecuteCancel` and `localAppScenarioExecuteRelease` native
  bindings, and cancels every outstanding call on session invalidation.
  `NimiElectronLocalAppHost.scenarioExecute(input, options)` and
  `bridge.services.ai.scenario.execute(spec, options)` pass the caller signal. A
  caller deadline surfaces as the typed `timeout` reason without dropping the
  protected session; `canceled` and `timeout` join the `scenarioExecute` negative
  states and `ai-input-limit-exceeded` is admitted. Requires the matching native
  package.

- Add validated Runtime/Realm operation selectors and cancellation metadata to
  Electron `commandPolicy` inputs. Hosts can retain setup and repair commands
  while ordinary work is unavailable, without inspecting credentials or request
  bodies. Existing policies remain compatible.

- Breaking (0.x minor): add `configureNimiElectronAppHostProfile` and
  `NIMI_APP_HOST_PROFILE_ENVIRONMENT_KEY`, published on the new
  `@nimiplatform/kit/shell/electron/host-profile` subpath (also re-exported from
  `@nimiplatform/kit/shell/electron/main`). A standard Electron App main imports
  it from the subpath, which loads nothing else from Kit, calls it synchronously
  first, and loads the rest of Kit afterwards (for example with
  `await import('@nimiplatform/kit/shell/electron/main')`), before any session,
  window or `whenReady` work; a Kit module that failed to load before the call
  would otherwise leave Electron on its default paths. It binds `userData`,
  `sessionData` and `temp` to the Host technical profile Nimi Desktop prepared
  under the selected data root and throws when launched without that
  projection. The protected native carrier now prepares that profile for every
  development and installed launch, injects the development `--user-data-dir`
  itself (a caller-supplied one is rejected) and returns `hostProfileRoot` from
  the local-development `launch` result. Migration: rebuild or update an App to
  adopt the new shell; packages built from earlier templates are not patched
  and keep Electron's default profile. Browser-persistent state (cookies, Local
  Storage, IndexedDB) from an earlier default profile does not carry over into
  the new profile.

- Add `runRuntimeVoiceConvert` and `observeRuntimeVoiceConversion` to the
  generation runtime surface for the protected `audio.voice.convert` scenario
  (spec discriminant `audio-voice-convert`). Submissions carry a source vocal,
  a distinct target voice carrier and an optional semitone shift; results
  project the typed conversion with its length relation and duration delta.
  Compatible new export (minor).

- Add `runRuntimeAudioSeparation` and `observeRuntimeAudioSeparation` to the
  generation runtime surface for the protected `audio.separate` scenario.
  Submission takes exactly one inline bytes/URI source or owned artifact source
  with an optional frame range, plus optional instrument stems; results project
  typed vocals, background and instrument-part artifact identities. Compatible
  new export (minor).

- Close protected asset streams even when the consumer returns before reading
  its first chunk or while a read is pending. Asset bodies have one consumer;
  repeated return closes the native resource once. Use the matching SDK fix.

- Add `@nimiplatform/kit/core/audio` for bounded canonical float32 WAV inspection,
  frame reads, waveform blocks, same-domain mixing and streamed export. One block
  is at most 16,384 frames and a mix has at most eight tracks. The injected reader
  must pin protected asset identity; the App owns placement, gains and atomic
  storage. `createPcmWorkerClient` owns a dedicated caller-created Worker and
  transfers input sample buffers. Cancellation terminates that Worker; create a
  fresh client for later work. This is part of the unpublished 0.12 minor cohort.

- AIConfig resource projections may carry `musicInput.generation` profiles for
  exact legal input combinations and bounds. Missing profiles mean unknown or
  inapplicable; Apps must not infer them from model labels. Submission remains
  authoritative, including combined context limits.

- Breaking (0.x minor): music generation now returns a typed `musicGeneration`
  with the mix reference, measured canonical PCM facts, seed when known,
  optional generated ABC score and explicit termination. Consumers must adopt
  the complete artifact set and distinguish a budget cutoff from a natural end.
  The old prior-audio extension is rejected. Use typed score, score conditioning,
  audio reference, seed and instrumental inputs; exact Drivers reject unsupported
  combinations. The common duration ceiling is 600 seconds, with stricter model
  limits retained. Inline ABC imports are at most 1 MiB and expire after 24 hours.
  Update Runtime, SDK, Kit and the native carrier as one cohort.

- Carry an optional music `clientSubmissionId` through protected Job submit
  and its mutually exclusive read-only Get selector. Requires the matching
  SDK and rebuilt native package. Carry Runtime-owned `recoveryExpiresAt` for
  terminal music Jobs and `expiresAt` for canonical imports, with the typed
  temporary-capacity failure. These reuse existing operations and never
  automatically resubmit an author's work.

- Carry canonical audio preparation and owned audio source references through
  the renderer, Electron, Node native and protected Runtime projections.
  Preserve measured frame counts and large-output metadata without expanding
  inline audio or exposing host paths. Shared SDK validators retain carrier
  error ownership. This minor API widening requires the matching SDK/Runtime
  and a rebuilt native package; it is not an engine or App acceptance claim.

- Tooltip: a closed bubble can no longer stay on screen. If the exit
  animation never reports completion, the presence boundary is remounted
  after `TOOLTIP_EXIT_WATCHDOG_MS` and the stale bubble is dropped. The
  Radix root is now always controlled so re-hovering a trigger while its
  previous bubble is still animating out reopens the tooltip instead of
  being cancelled by Radix's own "tooltip.open" listener. Compatible
  behavior fix (patch); the public `Tooltip` props are unchanged. The new
  `TOOLTIP_EXIT_WATCHDOG_MS` constant is an additive public export (minor).

- Breaking (0.x minor): the local-app standard shell adds the App activity
  namespace and seven `nimi.shell.localApp.activity*` commands, carried by the
  Electron host, the Desktop formal host, the protected-local Node-API binding
  (native packages 0.12.0) and the Tauri shell (`nimi-shell-tauri` and
  `nimi-shell-protected-local` 0.7.0). Pair Kit 0.12.0 with SDK 0.16.0 and
  upgrade renderer, host glue and native carrier together.
- Activity open is Host-mediated: the consumer Host receives the Runtime-issued
  open request, asks the running Desktop to launch or focus the exact source
  over the Desktop Open transport (`requestElectronAppActivitySourceLaunch`),
  and returns only the Runtime result to renderer code. Renderer commands can
  pull only their own activity subscriptions; the open request id never reaches
  renderer code. When the launch or focus fails, the Host still reports a
  running source's confirmation that arrives within
  `NIMI_APP_ACTIVITY_LAUNCH_FAILURE_GRACE_MS` (5 s). A renderer pull that waits
  for the next change stays outside a Host's exclusive data-root operation gate.
- `createNimiElectronLocalAppHostForBinding` accepts an optional activity launch
  function as its third argument, and the standard shell host accepts
  `appActivitySourceLaunch` for Desktop's in-process launch owner.
- Local-development activity source opening focuses the exact supervised
  running Host through the private `focusHost` control and matching native
  `desktopFocusLocalDevelopmentHost` binding; update native and Host packages
  together. Cold starts continue through the existing launch owner.
- After a session rebind, the Electron and Desktop formal hosts replay only
  activity listing. Publication, read marks, change subscriptions and open
  deliveries fail with the session reason instead of reaching the next session
  or account; consumers re-list or re-subscribe explicitly.
- The Electron local-app Host checks the session status before each routine
  rotation, so a session the Runtime already invalidated (for example after an
  account change) reaches `onSessionInvalidated` before renewal installs a fresh
  session.

## 0.11.0

Published as Kit and its native packages 0.11.0 with SDK 0.15.0. Kit 0.10.0 and
0.10.1 were development numbers that never reached npm; every note from here
through "0.10.0" shipped in the 0.11.0 package.

- CanonicalComposer accepts optional `sendLabel` and `copy` props and forwards
  them to the inner ChatComposer, so hosts can localize the send button's
  accessible label and composer copy through the canonical surface. Compatible
  public input widening (minor); existing callers are unchanged.

- Breaking (0.x minor): retire the archived Simulator-only `scrollLock:
  'simulator-root'` overlay option. Active renderer hosts use `scrollLock:
  'none'`; Simulator integrations are archived rather than migrated.

- Model Config sections accept `collapsible: false` for a static heading with
  always-visible rows, and the surface accepts `showTitle: false` when the
  host chrome already labels the surface. Both are compatible optional
  presentation inputs (minor type widening); editing and mutation scope are unchanged.

- Model Config accepts optional host-owned capability sections with localized
  headings and collapsible groups through `ModelConfigCapabilitySection` and
  `capabilitySections`. This compatible public input widening is a minor
  change; existing ungrouped surfaces and AIConfig mutation scope are unchanged.

- Restyled the built-in current-machine Local action in Model Config as a
  titled quick-setup card with an explicit description, and clarified its
  Kit-owned base English and Chinese title, label, and hint copy. Action
  semantics, the state catalog, and mutation scope are unchanged.
- Breaking (0.x minor): custom `ModelConfigCurrentMachineLocalActionCopy`
  objects must now include `title` for the quick-setup card heading. Hosts
  using the built-in English or Chinese copy need no changes.

- Breaking: `OauthListenForCodePayload` now requires `expectedState`. Pass the
  Runtime-issued attempt state (or the state of the specific social OAuth
  attempt) with `redirectUri`. Upgrade renderer and Electron/Tauri host glue
  together. Missing, unrelated or incomplete callbacks no longer consume the
  listener. Runtime retains final authorization and code-exchange ownership.
- Callback pages report receipt of authorization, not completed account login.
- Electron OAuth callback completion no longer waits for unrelated active HTTP
  connections to close. POST bodies are limited to 16 KiB and 10 seconds;
  responses have a bounded one-second flush window before socket cleanup.

- Read the current Local resource through formal options when switching from
  Cloud. The picker and draft show that Local resource; saving still commits
  only route intent and never changes the machine's Loadout selection.

- Carry optional typed `referenceAudioInput` on AIConfig Local resources and
  Cloud targets through the native and renderer boundaries. It reports exact
  byte/URI support, reference-text mode and MIME types without exposing
  credentials, content or an execution override. Missing metadata is unknown.
- Use SDK 0.15.0 with native 0.11.0 and the matching Runtime for this field.
  App code should read these conditions instead of testing model names.
  No AIConfig storage migration or new App permission is introduced.

## 0.10.1 (development)

- Preserve and validate the Runtime-issued `spaceId` in renderer Local App
  embedding results. The public SDK contract already requires this identity;
  the renderer no longer rejects a valid result as an unknown field. Keep
  rejecting missing, invalid, or privileged result fields. SDK 0.14.0 and
  native 0.10.0 remain compatible; no Runtime protocol change is required.

## 0.10.0 (development)

- Derive installed App custom-protocol origins using Electron's exact scheme
  and host, consistently with other shell renderers. Keep exact renderer URL
  checks and reject opaque `null` and foreign origins.

- Finish Node business-service asset reads and subscriptions at Host EOF without
  closing the retired handle again. Successful audio retrieval and completed
  text streams no longer fail with a spurious `not-found`; explicit cancellation
  still closes active resources.

- Apply declared inline-audio byte limits independently of decimal JSON
  expansion in the renderer bridge. Preserve multiline transcription content
  and empty pending/no-speech text while retaining content and metadata bounds.

- Preserve annotation results up to 65536 tokens and 16 MiB through the native
  and JavaScript boundaries with the matching SDK/Runtime candidate.

- Carry `text-annotate` through native, Electron and renderer Job services.
  Preserve completed-job `textAnnotation`, including exact source whitespace
  and Unicode scalar offsets. Use the matching SDK 0.14.0 development candidate.

- Carry Local `audio-separate` requests and complete vocals/background artifact
  pairs through native, Electron and renderer services. App-specific media
  assembly and final project commits remain with the App.

- Preserve typed speech transcription through protected native, Electron and
  renderer job results, and expose it in `runtimeSpeechTranscribe` results.
  The projection carries original text, detected language, actual word/character
  timing and explicit no-speech status. Requires SDK 0.14.0, native packages
  0.10.0, Rust shell crates 0.6.0 and the matching Runtime.
- Custom carriers must retain optional completed-job `transcription` data and
  validate it consistently with `transcriptionText`. Consumers requiring word
  alignment must request it from an eligible resource; text-only output is not
  a timing fallback. No-speech results can have empty text.
- Local development packages precede publication; real consumer acceptance
  remains required before release.

## 0.9.0

- Abort uncommitted renderer asset writes and close reads on document replacement,
  renderer loss and bridge shutdown. Routine native session renewal no longer waits
  for an upload body to finish before revalidating the same live context.
- Preserve native plain-JSON Cloud model targets in Local App AIConfig options
  and committed snapshots, so model selection does not attempt a second
  Protobuf Struct conversion.
- Preserve nonempty whitespace text deltas. Malformed AI stream projections
  report a renderer result error and cancel the subscription, rather than
  blaming a valid caller request.
- Relay bounded opaque reasoning-continuity events through the renderer in
  their original order, so Codex tool turns retain their required continuity.
- Carry ordered user image URL and owned image Artifact parts through the
  existing Local App text-turn and text-generate operations. Requires SDK
  0.13.0, Rust shell crates 0.5.0 and the matching Runtime. Custom native
  bindings must preserve optional message `parts`; the text-candidate surface
  remains unchanged. Provider/model selection and artifact ownership stay
  Runtime-owned.

All notable changes to `@nimiplatform/kit` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
with the pre-1.0 discipline documented in `kit/AGENTS.md` §Semver
Discipline.

## 0.8.0 (development)

### Local App text tools (0.8.0)

- Requires SDK 0.12.0, the matching 0.8.0 native binding, and a Runtime that
  admits the extended Local App text contract. Function tools, ordered tool
  results and structured response formats use the existing text stream and
  scenario execute operations. App-owned Node work can use `bridge.services`
  on the same protected Host and cancel on `onSessionInvalidated`.
- Migration: handle the `tool-call` stream event and `tool-calls` finish reason;
  text deltas now include `itemIndex`. Scenario execute adds `text-generate`.
  Update exhaustive event/output matches. Rust shell crates advance to 0.4.0;
  rich turns use `LocalAppTextMessage` and the extended text request fields.
  The narrow text-candidate operation keeps its existing input contract.
- These APIs represent one model step. The App owns its tool handlers and
  subsequent steps; the model binding does not execute callbacks or resume
  interrupted work.
- The same unreleased minor adds `reasoning-continuity` stream/output items.
  Preserve their ordered opaque carrier in later assistant turns without
  displaying it. The common SDK model uses `Uint8Array`; the native JSON
  carrier uses byte arrays, bounded to 64 KiB per payload. Raw reasoning and
  reasoning controls are not exposed by Local App consumption.

### World creator interface (next minor)

- Preserve canonical dynamic world content consistently across list, create,
  get and replace, while keeping transport identity fields closed. Native world
  calls preserve Realm content-conflict, rate-limited and unavailable reasons.
- Align Tauri artifact uploads with the public image, WAV, MP3 and MP4 MIME set.
- Add protected `realm.worldCore` creation eligibility, world detail/replacement,
  world-character list/detail/create/replacement, world-entity list/detail/create,
  and world-relationship list/detail calls across Electron, native and Tauri.
  Realm enforces account-specific administrator authorization for world creation;
  `realm.data`, subscription and role do not grant that business permission.
- Migration: the exact Local App shell method set expands. Upgrade SDK, Kit,
  native carrier and Runtime together before using these methods. Custom shell
  implementations must implement the complete typed surface and preserve typed
  failures. These source changes are unreleased; existing public package versions
  do not provide them. No direct Realm transport or compatibility fallback is added.

### Added

- The protected music runner accepts an optional `durationSeconds` generation
  budget (1–180 whole seconds), forwarded by the typed SDK and Electron carrier.
  This is a compatible public input widening (minor release); it requires the
  matching Runtime contract and is not an exact-duration or audio-extension claim.

### Fixed

- Preserve icon decorations and loading feedback when `Button asChild` uses a
  link or custom element, and accept the canonical Realm Realtime envelope at
  the Electron native carrier boundary while rejecting unknown envelope fields.

- Accept `audio/x-wav` Runtime artifacts under the same RIFF/WAVE validation as
  `audio/wav`, keep Agent Realtime sessions open after successful individual
  turns, and share overlapping development inventory reads without retaining
  completed snapshots. These fixes are also backported to the 0.5.1 stable line.

### Added

- ProgressIndicator accepts an unknown value and places accessible names and
  value descriptions on the actual progressbar. This compatible input widening
  belongs to the 0.7.0 minor surface; existing numeric values still work.
- Kit/native 0.7.0 and the 0.3.0 Rust shell crates carry the protected App
  download pause, resume and reorder methods with Runtime-owned queue and
  progress projections. Hosts with exhaustive native method or App job phase
  matches must handle the new variants. Kit 0.7.0 requires SDK 0.11.0.

- Added typed image and finite-video face replacement Jobs and four bounded
  video Session commands to the unreleased minor surface. Custom protected
  bindings must implement `localAppVideoSessionOpen`, `localAppVideoSessionSubmit`,
  `localAppVideoSessionRead`, and `localAppVideoSessionClose`; frames cross the
  carrier as base64 while the public SDK accepts and returns `Uint8Array`.
  Artifact upload now admits `video/mp4`. SDK consumers replace the removed
  `NimiLocalAppArtifactImageMime` type with `NimiLocalAppArtifactUploadMime`.
- Added the macOS arm64 native package and main-only installed App control to
  the 0.6.0 component release. The shared installed-launch transaction uses a
  macOS current-user, same-session suspended child and retains its real exit
  status and process group. Runtime still owns package and App Access admission;
  Developer ID absence is not replaced with Nimi signing or a development path.
  Public macOS catalog lifecycle acceptance remains a separate product gate.
- Added an optional main-only `desktopHost.runtimeLifecycle` port so Home's
  service registration/approval policy also handles renderer lifecycle calls.
  This compatible host-input widening belongs to the unreleased minor surface;
  it does not expose a new renderer command or change App access.
- Added main-only verified installed App launch, focus, stop and Runtime session
  Access projection. Windows launch checks exact lease bytes, current-user
  non-elevated tokens and an owner-scoped Job Object before resuming the child.
  Kit/native 0.6.0 adds host error variants for direct process failures; hosts
  with exhaustive error matches must handle them. Renderer SDK profiles expose
  neither the launch lease nor executable paths or process identifiers.
- Added verified uninstall reservation to the Desktop machine-product facade.
  Desktop main stops the exact Host before Runtime atomically unregisters and
  removes its managed package; interrupted detachment is restored at startup.
- Added protected Desktop machine-product Catalog listing and verified package
  install methods, with exact public Registry policy reason/revision forwarding.
  This public method-set widening belongs to Kit 0.6.0; hosts with exhaustive
  native method matches must handle the two new variants. Installed launch and
  App Access remain separate owner operations.
- Added the public Windows x64 D2 native dependency and packaged Electron D2
  binding resolution. Installed Apps use their own native payload and retain
  Runtime peer, registration, exact Desktop launch, and App Access checks;
  Catalog/install/launch availability remains a separate product cutover.
- Added the optional `emptyStateAgent` identity and `emptyStateContent` slot to
  the chat `CanonicalTranscriptView` empty state, so a host can render the
  agent avatar/name and centered content (such as a composer) in place of the
  eyebrow overline. An explicitly empty `emptyTitle` now suppresses the empty
  heading instead of rendering an empty element.
- Added the optional `trailingIcon` slot to `NimiMenuItem` for trailing
  affordances such as a selected-state check icon.

### Changed

- Lowered the chat `ConversationComposerShell` surface elevation from
  `floating` to `raised`.

## [0.3.0] - 2026-08-31

### Added

- Added the optional Electron main-process `runDataRootOperation` host seam so
  a product Host can serialize fixed standard storage/artifact operations with
  an explicit Product Control data-root replacement handoff. The seam carries
  no path, owner registry, or renderer authority.
- Added the bundled Avatar asset-host `detachDataRoot` lifecycle seam, which
  drops admitted handles without deleting former-root temporary bytes during
  Product Control replacement; ordinary final host shutdown still cleans the
  current session root.

### Removed

- **Breaking (0.x):** Removed the public NAS-era
  `EmbodimentProjectionApi`, `ActivityFallbackOptions`,
  `AvatarActivityFallbackBundle`, and projection-smoothing exports, including
  the optional `runDefaultActivity` fallback contract. Built-in activity and
  signal projection are now Avatar-owned implementation details; consumers
  must use admitted backend primitives without a compatibility alias.
- **Breaking (0.x):** Removed `semantics.nas_fallback` from the public
  `Live2DAdapterManifestV1` contract. Live2D adapters now contain only the
  built-in Avatar semantic mappings; manifests retaining the retired field are
  rejected by the closed v1 parser and must delete it without a compatibility
  alias.
- **Breaking (0.x):** Removed the optional `AgentCenterVoiceAssetsClient` and
  `voiceAssetsClient` factory input. Agent Center now discovers bounded
  current-session-owned custom VoiceAsset choices through the canonical
  `agentConfigure.sharedAIConfig.listOptions({ kind: 'voice-assets' })`
  operation, so Desktop, protected Apps, production, and Simulator use the
  same Manager client. Consumers must remove the extra client injection;
  VoiceAsset create and delete remain separate `runtime.consume` operations.
- **Breaking (0.x):** Removed the unreachable Agent Center appearance shadows
  `linkLive2dAdapterManifest`, `clearAvatarAsset`, `clearBackground`,
  `removeAgentResources`, and `cleanupGeneratedVoiceArtifacts`, together with
  their pending/error-only projection fields. The canonical covered-App
  factory never implemented these methods. Consumers must use the admitted
  `replaceAvatar`, `importBackground`, `setDefaultVoice`,
  `setAvatarAutoplay`, and `restorePreviousAppearance` flows; no compatibility
  forwarding remains.
- **Breaking (0.x):** Removed `createFirstPartyAgentCenterSession`, its
  raw-identity input contract, and the shell-owned Agent Center presentation
  transport. All eligible consumers now use
  `createAppAgentCenterSession({ handle, client, hostMechanics })`; Host
  mechanics may select or temporarily hold native material but the canonical
  App client owns every product read and commit.
- **Breaking (0.x):** Removed the deprecated `ConversationShell`,
  `ConversationModeSwitcher`, `ConversationSidebarShell`, `ConversationThreadList`, and
  `ConversationTranscriptShell` public exports. Consumers must use the canonical chat surfaces.
  `Statistic` also removes the deprecated `brand` tone alias; use `primary`.
- **Breaking (0.x):** Removed the publicly reachable test-only helpers
  `resetSharedAudioPipelineControllerForTesting`,
  `resetSharedVoiceLipsyncStateBusForTesting`, and
  `clearAgentCenterRegisteredDialogPathsForTest`. Package consumers must not mutate
  Kit singleton or dialog-registration state; tests should construct and own their
  local controller, state-bus, or bridge lifecycle instead.
- **Breaking (0.x):** Removed the `features/commerce` gift dialog, inbox,
  and Realm adapter exports after the Realm and Nimi gift product hard cut.
  Consumers must remove gift affordances; no replacement or compatibility
  alias is provided.
- **Breaking (0.x):** Removed Kit Realm Chat realtime event/session/ack/replay, socket-controller, token-resolution, and persistent outbox exports. Generated Realm HTTP chat, sync-window, timeline, and Runtime-local Agent conversation surfaces remain. The message projection/cache helpers now use neutral `normalizeRealmMessageView`, `mergeRealmMessageIntoMessagesResult`, `applyRealmMessageToChatsResult`, `applyRealmMessageUpdateToMessagesResult`, and `applyRealmMessageUpdateToChatsResult` names; callers must move to those exact exports. Backend realtime protocol ownership must stay app/Runtime-owned until exact Runtime authority admits a shared implementation; no compatibility facade or offline replay replacement is provided.

### Added

- **Breaking (0.x):** `NimiLocalAppStandardShell` and the canonical formal App
  client add the required `embodiment.snapshot` and `embodiment.subscribe`
  namespace for every App with matching `agent.local` coverage. Host adapters
  must carry the two exact protected operations and preserve their ordered
  uint64 cursor; consumers receive only Runtime-owned activity, emotion,
  semantic posture, provenance, and bounded voice-timing correlation. Do not
  migrate renderer motion, lipsync, audio clock, replay, backend probe, or
  diagnostic fields into this namespace; there is no optional or privileged
  compatibility client.
- **Breaking (0.x):** The protected Local App Conversation surface adds the
  canonical `conversation.renderVoice` operation. Consumers request final
  voice only with the current opaque Agent handle, Conversation anchor,
  committed assistant message id, and idempotency request id, then read ready
  audio through `conversation.readArtifact`; raw Agent identity, caller text,
  voice selection, and first-party Runtime turns are no longer valid inputs.
- **Breaking (0.x):** Agent Center's canonical App factory now requires the
  bounded `agentConfigure.manager.snapshot` operation and exposes explicit
  `invalidate()` / `dispose()` session lifecycle. Host integrations must build
  the Manager from the current opaque `agentHandle`, invalidate it before an
  account, session, Conversation, or Agent switch, and inject file selection,
  temporary custody, and native preview only through the non-authoritative Host
  mechanics seam. Raw Agent identity and first-party product transports are not
  valid replacements for the canonical Manager client. Shell hosts should pass
  `createAgentCenterShellBridge()` through
  `createAgentCenterShellHostMechanics()`; avatar/background selection no
  longer accepts account or Agent scope and returns bounded material for the
  canonical session to commit.
- `ConversationSetupPanel` accepts optional `eyebrow` and `diagnosticsLabel`
  props so hosts can render product-toned setup copy, and raw issue codes now
  render inside a collapsed diagnostics disclosure instead of a prominent
  engineering block. `CanonicalConversationShell` forwards the new optional
  `setupEyebrow`, `setupTitle`, `setupActionLabel`, and `setupDiagnosticsLabel`
  props to the panel. All additions are optional and backward compatible.
- The protected Local App standard shell now exposes the canonical typed neutral
  AI Realtime and Agent Realtime channel operations, including bounded audio
  frames, owner control, subscriptions, status, output interruption, and close.
  All formal Apps use the same SDK contract; provider protocol and protected
  carrier state remain host-private.
- `ConfirmDialog` accepts a `loading` prop for the async submission state. The
  confirm button now forwards it to the shared Button `loading` behavior,
  rendering a spinner with `aria-busy` and disabled semantics. While submission
  is active, cancel, backdrop, and Escape dismissal are disabled as well, so an
  unavailable cancellation is not presented as an interactive action.
- The protected Local App standard shell and `@nimiplatform/sdk/app` expose the
  exact owner-scoped PersonaCharacter `listOwned`, `getOwned`, `create`, and
  `replace` operations with Runtime owner mediation, closed safe DTOs, typed
  sanitized failures, and no generic Realm or credential surface.
- Generation runners expose the bounded text/chat sampling set, batch text
  embeddings, video artifact references, and speech synthesis timing mode while
  preserving explicit optional scalar zero values on Runtime requests.
- The protected Local App standard shell exposes Runtime-selected foreground
  text candidate generation through the public renderer bridge.
- The Local App AI surface now includes bounded text-turn streaming, synchronous
  scenarios, Scenario Jobs, artifact reads, and voice-asset listing. Kit also
  re-exports the SDK Local App Scenario Job adapter so existing generation
  runners can consume the protected carrier without a Runtime proxy.
- Model Config can open an explicitly requested capability detail on first
  mount, allowing capability-specific host entry points to reuse the shared hub.
  Third-party App hosts expose only a read-only projection plus a handoff to the
  exact Nimi-owned App configuration surface, without receiving Local/Cloud,
  implementation, provider-model, or Connector authoring
  controls. The protected Local App carrier now supplies the
  bounded current Local-selection display projection used by Model Config while
  withholding configuration identity, bindings, LocalAssets, paths, and
  execution truth.
- Model Config local-selection projections now include bounded, read-only
  Driver-owned effective request defaults. Empty fields can explain the active
  on-device engine default without writing that value into App or Agent
  AIConfig intent.
- The shared `DatePicker` and `DatePickerPanel` accept an optional `labels`
  prop (a `Partial<DatePickerLabels>`) that overrides panel and field copy.
  Omitted keys keep the built-in Chinese defaults, so existing consumers
  render unchanged.
- `NumberStepper` accepts optional `decreaseLabel` / `increaseLabel` props
  and `NimiToaster` an optional `dismissLabel` prop, so hosts can localize
  the step-button and toast close-button accessible names. Defaults keep the
  previous English copy. The `AccountPanel` action button now falls back to
  the `actionLabel` text instead of a hardcoded `Edit` when no `actionIcon`
  is given. All three are non-breaking minor additions; existing consumers
  render unchanged.
- Chat surfaces accept an optional `copy` prop (`ChatCopy`, resolved by
  `resolveChatCopy` against `DEFAULT_CHAT_COPY`) covering the previously
  hardcoded English strings across the canonical target pane, character
  rail, stage panel, message bubble, stream status, markdown renderer,
  composer, and thread list. `CanonicalConversationShell` now forwards that
  copy through its built-in target, character, stage, and transcript surfaces,
  including typing announcements/actions, relationship states, and Markdown
  code-copy controls. `RealmChatTimeline` and `AppAiChatPanel` accept `emptyStateLabel`, and
  `CanonicalTranscriptView` accepts `emptyActionLabel`. Defaults keep the
  previous English copy.
- Avatar surfaces accept an optional `labels` prop
  (`AvatarPhaseLabelOverrides`) for viewport/stage phase copy, with
  `resolveAvatarPhaseLabel`, `DEFAULT_AVATAR_PHASE_LABELS`, and the
  `AvatarPhaseLabels` types exported from `avatar/ui`, `avatar/vrm`, and
  `avatar/live2d`. Missing or failed media now falls back to a shared
  placeholder surface. Lazy VRM/Live2D viewports are guarded by an error
  boundary with an explicit failure state, retry action, localized failure
  labels, and an optional host error callback instead of silently replacing a
  renderer failure with an ordinary placeholder. Failure controls use a compact
  layout in small and medium circular stages so retry remains visible and
  operable inside the clipped frame.
- Generation panels accept optional `dismissErrorLabel` and `getStatusLabel`
  props so hosts can localize the error-dismiss accessible name and the
  status vocabulary instead of rendering raw English enum values. Submitted
  and queued statuses now receive their semantic info/warning tones.
- Agent Center locale catalogs add `AgentCenter.appearance.revisionLabel`,
  `voiceKindPreset`, `voiceKindAsset`, and the loading-state announcement in
  both English and Chinese.
- `LoadingSkeleton` accepts a localized `label`; when supplied it exposes a
  polite status announcement, while unlabeled decorative skeletons remain
  hidden from assistive technology.
- Kit primitives complete the API vocabulary convergence: `TypographyRole`
  gains `'overline'`; `Toggle`, `DatePicker`, and `SidebarSearch` accept
  `onValueChange`; `OverlayShell` and `DialogContent` accept a
  `'data-testid'` prop; `OverlayShellSize` and `DatePickerSize` accept
  lowercase canonical members (`'sm'|'md'|'lg'|'xl'` and `'sm'|'md'`);
  `Statistic` and `Timeline` tones accept `'primary'`.

### Changed

- **Breaking (0.x):** protected Local App conversations now use ordered
  content parts, Runtime-issued message identities, durable image-action and
  final-voice projections, and the purpose-bound attachment upload/read and
  voice-transcription operations. The former text-only send, event, and
  snapshot members are removed. Migration: construct `parts` on send, reduce
  the closed message/action/voice event union, and hydrate from the new
  conversation snapshot; do not retain a parallel text-only reader.
- **Breaking (0.x):** Agent Center capability rows now come from the Runtime
  participation projection instead of a Kit-owned capability denominator.
  Migration: pass the shared LocalAgent AIConfig response, including its
  ordered `participation` rows, to the existing Agent Center session/adapter.
- **Breaking (0.x):** Agent Center replaces the removed permission/grant
  session factory with `createAppAgentCenterSession({ handle, client })` for
  every protected App whose current session has `agent.configure` coverage.
  The factory consumes the SDK's single nominal `NimiLocalAppAgentHandle` and
  typed `NimiLocalAppAgentConfigureClient`; removed exports
  include `createPermissionedAgentCenterSession`,
  `sealAgentCenterPermissionedSdkSurface`, permission-posture types, and the
  duplicate Kit Agent-handle brand. There is no compatibility path.
- **Breaking (0.x):** Desktop Open removes the `open-agents` target together
  with `NimiDesktopOpenAgentsIntent` and `NimiDesktopOpenAgentsView`. Character
  and partner catalog entry now uses `open-explore` with `section: 'personas'`
  and the admitted `discover-personas` or `select-partner` product intent; the
  retired target is rejected rather than aliased or redirected.
- `Tooltip` keeps enabled interactive children as the sole focus target and
  supplies a single keyboard-focusable disabled-action wrapper when the native
  control cannot receive hover or focus, preserving access to disabled reasons.
- `ConfirmDialog` deprecates the `pending` prop in favor of `loading`. `pending`
  remains as a compatible alias that maps to the Button `loading` state, so
  existing callers keep working while gaining the spinner and `aria-busy`
  affordances; migrate to `loading` to silence the deprecation.
- **Breaking (0.x):** Async ScenarioJob generation runners now distinguish a
  caller-local `operation-aborted` outcome from Runtime-observed durable
  `runtime-canceled` and `runtime-timeout` terminals instead of collapsing
  them into `runtime-call-failed`. Generation `ok: false` types and helpers now
  use the neutral NonSuccess vocabulary, and custom runners can use the
  exported terminal-status-from-error mapper. `RuntimeExecutionUnavailable`
  remains the exact SDK-method-unavailable projection.
- **Breaking (0.x):** Model Config machine-selection projections and navigation
  callbacks now use exact Machine Loadout vocabulary (`loadoutId` and
  `onOpenMachineLoadout`). The former machine-configuration names were removed
  without compatibility aliases.
- Renderer bridge errors retain structured reason, action, trace, and retry
  fields while scrubbing credentials and private paths from `message`,
  `details`, and `details.rawMessage`.

- **Breaking (0.x):** Kit no longer exports the retired Runtime model-root,
  manifest-picker, or LocalAsset-ID reveal helpers. ModelAsset custody and paths
  are Runtime-owned; hosts must use the protected Runtime ModelAsset flows and
  must not reconstruct managed storage paths.

- **Breaking (0.x):** Model Config no longer exports the retired
  `projectModelConfigLocalSelections`, `ModelConfigMachineAggregateInput`, or
  `ModelConfigMachineConfigurationInput` compatibility projection. Hosts must
  supply the Runtime-owned bounded current Loadout-selection projection
  directly; Kit does not reconstruct it from machine-local configuration and
  selection arrays.

- **Breaking (0.x):** `handleSocialOAuthLogin` now completes only a
  Realm-owned browser session. `OAuthLoginInput.onSuccess` is a payload-free
  completion signal, callers must provide the canonical
  `completeBrowserSessionLogin` current-user refresh, and token-mode or
  unconfirmed responses fail closed. The former bearer callback has no
  compatibility overload or alias.

- **Breaking (0.x):** The mixed `ShellAuthPage` / `DesktopShellAuthPage` and
  `AuthPlatformAdapter` exports are replaced by separate `WebAccountAuthPage`
  with `WebAccountAuthAdapter` from `@nimiplatform/kit/auth`, and
  `DesktopBrowserAuthGate` with
  `DesktopBrowserAuthRuntimeBroker`. Desktop consumers must remove credential
  and token-persistence adapter methods; Web consumers must use the
  Realm-owned browser-session completion projection. No compatibility exports
  are retained.

- **Breaking (0.x):** Renderer-facing OAuth token exchange is removed from the
  standard shell, Kit OAuth bridge, and public token-bearing types. OAuth code
  listeners remain available; exchange and custody must stay in an authorized
  non-renderer owner (Realm/Runtime, or Desktop native host for managed
  connectors).

- **Breaking (0.x):** Realm OAuth login/link helpers and Kit auth adapters now
  accept the canonical provider-specific credential object. Google requires a
  Google Identity Services ID token; TikTok carries its authorization code,
  redirect URI, and PKCE verifier to Realm for server-side exchange. The
  retired access-token signature and Shell-side TikTok exchange are removed.

- **Breaking (0.x):** Twitter OAuth is removed from Kit auth UI, social OAuth
  provider types, account-link surfaces, and Electron token exchange. Consumers
  must remove Twitter login/link actions; no compatibility provider alias is
  retained.

- **Breaking (0.x):** Every covered App may read, CAS-overwrite, and list bounded
  Local/Cloud options for its own canonical AIConfig owner. Desktop remains an
  optional centralized manager rather than a configuration prerequisite.

- Model Config restores the established AI Model hub, capability-detail, Active
  Model trigger, and compact Local/Cloud picker UX. App and Agent Local choices
  now project the machine-selected Loadout and deep-link to the Loadout owner
  AI configuration instead of selecting a machine model. Cloud choice is
  Connector-first for every covered App: the user selects one exact Connector
  and target, then commits both through the same single Save without a separate
  permission or confirmation flow.

- **Breaking (0.x):** `registerNimiElectronAppBridge` no longer accepts
  `onProtectedSessionFailure`. Consumers must keep App and Host lifecycle
  independent from protected-session availability; Kit keeps the bridge
  registered, returns bounded typed unavailable posture, and owns bounded
  same-Host rebind.
- **Breaking (0.x):** The scoped-route Model Config implementation is replaced
  by explicit App AIConfig, shared LocalAgent AIConfig, and first-party Machine
  Local AI owner modes. Public `./features/model-config` and
  `./features/model-picker` root/headless/ui exports are restored with canonical
  intent and non-committing choice contracts. Retired exports remain removed:
  `./core/model-config` and `./features/model-picker/runtime`. Generation
  modality request types no longer
  accept scoped configuration, binding, model, route, or target inputs. Text,
  image, video, synthesis, and transcription requests carry only caller identity,
  scenario content, and supported parameters; Runtime owns implementation
  selection. Owner-scoped voice-asset reference listing remains available.
- **Breaking (0.x):** The Local App carrier replaces per-Agent AI configuration,
  readiness, and AIProfile commands with shared LocalAgent-subsystem AIConfig
  get/overwrite and portable-profile preview/apply. The new operations carry no
  Agent handle, configuration revision, readiness, model binding, or owner
  assertion; autonomy and presentation remain per-Agent.
- **Breaking (0.x):** The generic standard-shell `ai-config.get` /
  `ai-config.set` capability and its Electron/Tauri host-local file stores are
  removed. AIConfig persistence and mutation belong to Runtime-owned canonical
  owner services; no shell-store compatibility path is shipped.
- **Breaking (0.x):** Agent Center now accepts exactly one nominal
  `AgentCenterSession` plus UI-only chrome/layout/density/section/i18n/placement/
  display-identity props. The session owns snapshot refresh, independent
  revisions, all mutations, readiness subscription, and the closed
  product-action availability projection. Removed public exports:
  `createRuntimeAgentCenterAdapter`, `createPermissionedAgentCenterAdapter`,
  `CreateRuntimeAgentCenterAdapterInput`,
  `CreatePermissionedAgentCenterAdapterInput`, `createGrantedAgentCenterPosture`, `createUnavailableAgentCenterPosture`,
  `isAgentCenterPostureGranted`, `agentCenterPostureReasonText`,
  `AgentCenterRuntimeAdapter`, `AgentCenterFirstPartyCarrierAdapter`,
  `AgentCenterPermissionedCarrierAdapter`, `AgentCenterCapabilityGroup`,
  `AgentCenterPermissionPostureState`, `AgentCenterPermissionReasonCode`,
  `AgentCenterPermissionPostureReason`, `AgentCenterCapabilityPosture`,
  `AgentCenterPermissionPosture`,
  `AgentCenterPermissionedPresentationPreviewInput`, and
  `AgentCenterPermissionedPresentationPreview`. Removed `AgentCenter` props:
  `state`, `runtimeAdapter`, `permissionedAdapter`, `runtimeLoadInput`,
  `appearanceAdapter`, `copy`, `appearanceCopy`, `behaviorCopy`, and `ariaLabel`; removed
  `localAgentRef` from `AgentCenterIdentityProjection`. Use
  `createAppAgentCenterSession({ handle, client })` and the canonical
  `i18n` seam. This is a pre-1.0 hard cut with no compatibility path.
- **Breaking (0.x):** Agent Center autonomy writes require their independent
  `expectedRevision` and return through the Manager Session's revised snapshot;
  `autonomyMutationAvailable` and `autonomyDisabledReason` placement inputs are
  removed.
- Agent Center adds one component-level `i18n.t` binding, dynamic canonical capability projection
  including `audio.transcribe`, visible loading and embedded load-error states,
  and cross-section mutation write-back. The unsupported AI Profile import
  affordance is hidden.
- **Breaking (0.x):** Agent Center capability ids are dynamic catalog strings
  rather than a handwritten union, and autonomy/presentation revisions are
  separate from Agent AI Config revision.
- **Breaking (0.x):** Agent Center cognition state replaces
  `recentCanonicalMemories` with the content-free
  `recentCanonicalMemoryCount`; consumers must use memory state/counts rather
  than private canonical Memory summaries, classes, or policy reasons.
- **Breaking (0.x):** Agent Center model state now consumes the dedicated Runtime
  Agent model-settings projection and its decimal CAS revision. The fabricated
  `NimiAIConfig` conversion path, fixed scope constant, and numeric revision
  bridge are removed; hosts inject `AgentCenterModelSettingsModule`.
- **Breaking (0.x):** Agent Center Appearance is now warning → pick → automatic
  Runtime commit. Candidate preview/apply state and public preview resolver
  helpers are removed. Imported bytes cross the Shell boundary in the same
  commit; validation and save failures preserve current appearance, committed
  renderer failure is distinct, and a successful replacement exposes one-step
  restore of the Runtime-projected previous profile.
- Agent Center's Avatar adapter now renders committed-effect evidence only and
  continues to share the Avatar-owned controlled-surface predicate.

- Avatar activity routing and generated-motion contracts are no longer
  duplicated as public Kit exports. Their concrete execution owner remains the
  Avatar app. This is a breaking pre-1.0 API cut.

- Standard Apps registry, package, account-inventory and lifecycle projections
  are removed. The current Kit projects only local-development records and the
  factory AI-profile index; retained Platform catalog metadata cannot activate
  an ordinary App. This is a breaking pre-1.0 API cut.

- Auth shell entry actions now use a host-neutral callback and expose the
  primary semantic marker only while the logo is the actionable entry control;
  the compact logo on later embedded stages is named and behaves as Back.

- `SidebarResizeHandle` now accepts native div interaction attributes instead
  of requiring a mouse-only handler, allowing consumers to use pointer capture
  without document-global drag listeners. This is a breaking pre-1.0 API cut.
- Design authority redesign (P-DESIGN-027 / P-DESIGN-028, spec-owned in
  `.nimi/spec/platform/kernel/**`):
  - Motion: one unified duration/easing scale (`motion.fast` 120ms,
    `motion.base` 200ms, `motion.slow` 320ms, `motion.ambient` 600ms plus
    four easing tokens) shared by CSS and the TypeScript mirrors;
    `motion.fast`/`motion.slow` values changed (160ms/240ms are retired).
  - Motion: new kit motion layer (`@nimiplatform/kit/ui/motion`) built on
    the `motion` package — spring presets, symmetric spring overlay
    grammar, gesture momentum helpers, `NimiMotionProvider`. Overlay
    enter/exit motion moved from (previously dead) CSS keyframe classes
    to spring-driven motion.
  - Interaction: `Button`/`IconButton`/`Toggle`/`SegmentedControl`/
    interactive `Surface` now give immediate pressed feedback
    (`motion.pressed_scale`, 0.97) on pointer-down; hover translate
    lifts are removed; `transition: all` is banned from governed
    components.
  - Shape: standard actions resolve `radius.action` = 12px (capsule
    `radius.full` 999px is reserved for chip/filter/status/pill
    primitives). This is a breaking pre-1.0 visual change.
  - Density: new runtime axis via `NimiThemeProvider density` +
    `data-nimi-density` and the generated `nimi-density-compact.css`
    pack (`sizing.*`/`typography.*` overrides); consumers must import
    `@nimiplatform/kit/ui/themes/nimi-density-compact.css`.
  - Material: glass tiers now compose `backdrop.saturate` (180%)
    vibrancy; material role matrix (canvas / structural chrome /
    content / floating) is contractual.
  - Typography: `NimiText` applies token letter-spacing, CJK profiles
    via `:lang(zh)`, and `font-optical-sizing: auto`; new `hero-title`
    role for expressive boundaries.
  - A11y: focus ring now consumes the real `focus.ring_*` tokens
    (previously it silently fell back to a hardcoded blue).
- Added `kit/preview` — a source-linked workbench for inspecting governed
  UI surfaces in the current development environment.
- Motion coverage follow-through: `SelectField` and `Tooltip`/`TooltipContent`
  moved onto the popover spring grammar with the positioning/animation
  split pattern (Radix popper owns positioning on the outer element,
  motion owns visual enter on the inner element). `ActionMenu` items
  gained pressed feedback. Radix Select Content has no `forceMount`,
  so dismissal unmounts immediately — matching platform menu behavior.
- Density axis: generated density pack selectors now cover both
  `:root[data-nimi-density=...]` (out-specifies scheme selectors) and
  subtree boundaries, and ship the `expressive` escape-hatch reset that
  restores foundation sizing/typography inside compact regions. Desktop
  renderer root defaults to `compact` density.
- Accent migration (brand decision): the `nimi-accent` pack moved from
  mint green `#4ECCA3` to cyan blue `#45B8D6` (hover `#35A7C4`),
  separating the brand accent from `status.success` green. The light
  hero gradient and ambient mesh slot 4 moved to the same hue family,
  `--nimi-accent-onAccent` alias updated, and every app/test hardcoded
  copy of the legacy mint hex was replaced with token references
  (zhiyu fallback vars, desktop home/relationship/world/profile
  surfaces, tester studio chrome, landing mint scale). The desktop
  design-contract gate now forbids both the current and legacy raw
  brand hexes.
- **Breaking (0.x):** `ChatMarkdownRendererProps.appearance` no longer
  accepts `'relay'`. The relay branch referenced app-private token
  classes that Kit does not define and had no production consumer; use
  the default `'canonical'` appearance.
- **Breaking (0.x):** Agent Center removes the no-op `layout` and `density`
  props and their inert data attributes. Consumers should remove both props;
  Agent Center owns one stacked regular-density composition.
- **Breaking (0.x):** Agent Center removes the unused
  `AgentCenterAppearanceCopy` export and 100 orphaned appearance catalog keys
  left behind by the retired diagnostic/setup UI. Consumers should use the
  canonical `AgentCenterI18n` key seam for the remaining appearance surface.
- Chat deprecates the legacy `ConversationShell` family
  (`ConversationShell`, `ConversationSidebarShell`,
  `ConversationStageLayout`, `ConversationTargetRail`,
  `ConversationThreadList`, `ConversationTranscriptShell`,
  `ConversationModeSwitcher`, and their prop types) in favor of the
  canonical conversation shell family; the exports remain functional.
- Agent Center replaces its private control set with shared Kit
  primitives (Button, Toggle, SelectField, ConfirmDialog,
  ProgressIndicator, InlineAlert, StatusBadge), moves its accent from a
  hardcoded emerald palette to the brand action-primary and status
  tokens, adds arrow-key roaming to the section tabs and the behavior
  radiogroup, and gates the appearance live view on the module's own
  committed-readiness predicate.
- Avatar viewport `badgeLabel` resolvers now return the phase id when no
  action cue is present, with copy rendered through
  `resolveAvatarPhaseLabel` at the UI layer; the idle phase label is unified
  to `'Idle'`, and the VRM/Live2D placeholder surfaces share a single
  implementation.
- **Breaking (0.x):** Avatar removes unused `accentColor` and `glowColor`
  fields from the VRM/Live2D viewport-state projections and deletes their
  unrendered hardcoded emotion palette. Consumers should derive any visual
  treatment from admitted theme tokens at the rendering boundary.
- Chat bubble geometry (corner radius, text size, max width) is unified
  across the canonical, realm-timeline, stream-status, and app-AI
  surfaces; message timestamps use a shared 24-hour `formatMessageTime`
  helper; the image preview overlay uses the standard dialog z-layer
  instead of hardcoded `z-[1000]`/`z-[1001]` overrides; composer errors
  render through `InlineAlert`; legacy `bg-mint-*` classes that no theme
  defines are replaced with success status tokens; the settings toggle
  row exposes `role="switch"`/`aria-checked`; and the closed canonical
  drawer/right sidebar are `inert` and close on Escape.
- Model Picker route tabs render through `SegmentedControl` (radio
  semantics), Generation progress through `ProgressIndicator`, and Model
  Config loading through `LoadingSkeleton`. `panelClassName` no longer implies
  the legacy `max-w-sm rounded-3xl` overrides.
- Kit primitive vocabulary deprecations (all aliases remain functional):
  `Toggle.onChange`, `DatePicker.onChange`, and `SidebarSearch.onChange`
  in favor of `onValueChange`; the uppercase `OverlayShellSize` members
  (`'S'|'M'|'L'|'XL'`) and DatePicker `'normal'|'small'` sizes in favor of
  lowercase canonical members; the `Statistic`/`Timeline` tone value
  `'brand'` in favor of `'primary'`; and the `dataTestId` prop in favor of
  `'data-testid'`. `FeedbackTone` is now an alias of `StatusTone`.
- **Breaking (0.x):** Agent Center appearance catalogs drop the unused
  `AgentCenter.appearance.enableLabel` and
  `AgentCenter.appearance.disableLabel` keys together with the matching
  `AgentCenterAppearanceCopy` fields; the autoplay control is now a shared
  Toggle. Hosts referencing those keys must remove them.
- Chat, Agent Center, and Avatar surfaces now render from
  surface/text/status/elevation tokens instead of hardcoded light-palette
  classes, hex fallbacks, and literal shadows, so
  `applyNimiTheme({ scheme: 'dark' })` now reaches those surfaces.
  Hardcoded brand gradients, inline `backdrop-blur` material fills, literal
  durations/easings, and off-scale font sizes/radii in those modules were
  migrated to the corresponding Kit tokens and `Surface` materials in the
  same pass.

### Fixed

- Agent Center now commits shared AIConfig and autonomy state directly from
  the canonical mutation response. An unrelated follow-up projection read can
  no longer turn a successful Runtime write into a reported failure or leave
  the Manager Session on the pre-commit revision.
- Agent Center catalogs cover the current speech-synthesis and image-generation
  capabilities in English and Chinese, and host bindings can report missing
  keys so the shipped Kit fallback is not replaced by a generic `Label`.
- Shared kit primitives now consistently expose the standard token-driven
  focus ring. `Toggle`, `NumberStepper` step buttons, `SidebarItem`,
  `Pagination` page buttons, `DashedAddButton`, `FieldTrigger`, and
  `Breadcrumb` links/buttons gained `FOCUS_RING_CLASS_NAME`, and the
  hand-written simplified rings in `ActionMenu`, `NimiTabs`,
  `SegmentedControl`, `PillTabs`, and `AccountPanel` items/action were
  replaced with the same constant so ring width, color, and offset all come
  from the `--nimi-focus-ring-*` tokens. `Tooltip` and `TooltipTrigger`
  wrapper spans are now keyboard focusable (`tabIndex=0`), so keyboard users
  can open tooltips by focusing the trigger; hover behavior is unchanged.
- `DatePicker` closes on Escape and returns focus to its trigger, its panel
  uses the popover z-layer token instead of `z-[120]`, and its focus ring
  references the valid `--nimi-focus-ring-*` tokens instead of the
  nonexistent `--nimi-ring`.
- Model Config capability-defaults numeric fields no longer swallow decimal
  points or minus signs while typing: intermediate drafts like `0.` or `-`
  stay in the field, only complete valid numbers commit, integer fields
  reject fractional input, and blurring an invalid draft restores the last
  valid value.
- `EmptyState` accepts a ReactNode `title` (the HTML attribute intersection
  no longer narrows it to string); `FieldShell` links its label to the
  wrapped control with `htmlFor`/`id`; `Steps` marks the current step with
  `aria-current="step"`; `DialogContent` restores initial focus into the
  dialog and returns focus on close, matching `OverlayShell`; the Toast
  viewport no longer double-announces items (its duplicate `aria-live` is
  removed); `LoadingSkeleton` is `aria-hidden` instead of announcing an
  empty live region; and `SelectField` warns in development when an option
  with an empty-string value is dropped (a Radix limitation).
- The canonical target pane focus ring references the valid
  `--nimi-focus-ring-color` token instead of the nonexistent `--nimi-ring`.
- `Button` `asChild` now hands the button chrome directly to the single child
  element instead of wrapping it in the native-button icon/spinner spans.
  Those extra wrapper children made Radix Slot (>= 1.2.5) throw
  "Slot failed to slot onto its children" and unmounted every consumer tree
  that rendered `<Button asChild>`. Callers that passed `leadingIcon` /
  `trailingIcon` together with `asChild` should inline the icon into the
  slotted child, matching Radix single-child semantics.

### Changed (pre-existing entries)

- Removed the bearer-bearing `authToken` prop from `RealmChatTimeline`.
  Protected image/video material must now enter through the optional
  `resolveMediaSource` owner adapter, which returns a renderer-safe URL and an
  optional disposer. Kit no longer fetches Realm media with an Authorization
  header. This is a breaking pre-1.0 minor change.
- Hardcut the pre-1.0 Electron local-app carrier to
  `registerNimiElectronAppBridge` and `local-app-standard-shell-v1`. The public
  surface is now exactly session status, reserved public-permission posture,
  and bounded app-private JSON storage. Consumers must replace the retired
  operation/resource grant, Runtime artifact, Agent inventory/conversation,
  voice, and artifact-only host/bootstrap helpers with
  `createNimiLocalAppStandardShellSurface`; no compatibility alias is shipped.
  Kit advances to `0.3.0` for this breaking pre-1.0 minor change.

### Added

- Added `@nimiplatform/kit/shell/renderer/host` as the provider-scoped
  `nimi.renderer.host/v1` surface: exact canonical host bindings, opaque
  instance identity, explicit renderer/overlay targets, per-instance theme,
  host-neutral capability errors, and overlay lease contracts without a
  process-global fallback.
- Added the Agent Center bounded LocalAgent source/context projection. Kit now
  consumes the SDK-validated source status and latest turn summary through its
  core SDK contract, maps them to the closed `ready`, `blocked`, `truncated`,
  `failed`, or `unknown` UI states, and renders read-only Overview/Advanced
  diagnostics without raw context or machine reason copy.
- Added `@nimiplatform/kit/auth/shell` as a lightweight public auth entry
  that exports `ShellAuthPage` and its adapter/type contracts without the
  desktop shell particle background or Three.js dependencies.
- Added Electron host command policy types on `@nimiplatform/kit/shell/electron/main`
  so installed-app hosts can deny selected standard/app-domain commands before
  their handlers run while preserving structured fail-closed shell errors.
- Added `@nimiplatform/kit/features/agent-center` as the reusable Runtime
  Local Agent Center surface. Apps now consume typed Runtime/appearance
  adapters instead of passing arbitrary app panels into Agent Center; model
  readiness, autonomy, cognition, appearance, and advanced diagnostics are
  rendered from Runtime/SDK projections.
- Admitted five standard shell capabilities across `shell/capabilities`,
  `shell/renderer/bridge`, `shell/electron`, and `nimi_shell_tauri`:
  `file-dialog.open`, `file-reveal.reveal`, `export.saveFile`,
  `artifacts.write`, and the `floating-window.*` operation family
  (platform rule `P-KIT-041F`). Hosts without an implementation fail closed
  with `capability-unavailable`; the installed-app capability set forbids all
  of them by default.
- Finalized the `floating-window.*` three-layer contract (renderer bridge,
  Electron host hooks, and the new `nimi_shell_tauri::standard_floating_window`
  Tauri command module). Contract shapes: `setBounds` takes an integer,
  physical-pixel `{x?,y?,width?,height?}` patch (at least one field; `x`/`y`
  and `width`/`height` move together); `beginManualDrag` takes no payload and
  returns `{mode:'manual', originX, originY}` — `mode` is a
  `'system'|'manual'` union reserved for a future platform, but both hosts
  always report `'manual'` (system-level `start_dragging` is unreliable for
  transparent always-on-top windows) plus the window's current outer position
  as the drag origin; `moveManualDrag` takes
  `{originX, originY, totalDeltaX, totalDeltaY}` and sets the window position
  to `origin + totalDelta`; `constrainToVisibleArea` takes `{minVisibleRatio}`
  (clamped `0.05..=1.0`, default `0.2`) and returns `{constrained}` indicating
  whether the window actually moved. The renderer type exports changed from
  `FloatingWindowManualDragPoint` to `FloatingWindowBounds`,
  `FloatingWindowIgnoreCursorEventsOptions`,
  `FloatingWindowManualDragOrigin`, `FloatingWindowMoveDelta`, and
  `FloatingWindowConstrainResult`. Tauri exposes a standalone opt-in handler
  macro `nimi_shell_tauri_floating_window_commands!` (the eight
  `floating_window_*` commands only) that is deliberately excluded from the
  default runtime/auth/oauth handler families so window control is not granted
  to apps that do not opt in.
- Added `createElectronShellFileProtocolHost` (`shell/electron`): kit-owned
  `nimi-shell-file` protocol registration, path/root validation, and the
  readable-file registry for standard local-asset URL serving.
- Added Tauri standard shell-ui host hooks
  (`set_standard_shell_ui_host_hooks`): apps inject confirm-dialog, focus
  target, and window-drag policy instead of registering same-name app-local
  command forks.
- Added renderer-safe text storage helpers to `@nimiplatform/kit/core/storage-json`
  so apps can share browser storage access mechanics without moving schema
  ownership into Kit.
- Exported `emitRendererLog` from `@nimiplatform/kit/telemetry` so renderer
  bridge code can use the shared telemetry normalizer directly.
### Fixed

- Electron Runtime account metadata now pre-registers local first-party and
  developer account callers before account projection lookup, while preserving
  launch-bound installed app caller handling.
- Renderer telemetry now forwards through the installed Nimi shell runtime
  bridge/test hook when available, without importing Tauri bridge code from
  `kit/telemetry`.
- VRM emote blending (`kit/features/avatar` `createVrmEmoteState`) now
  accumulates elapsed time per blend and eases between the weight at blend
  start and the target, so a blend completes in `blendDurationSec` under
  real per-frame deltas. The previous per-frame incremental easing
  (`easeInOutCubic(dt / duration)` applied to the remaining gap) converged
  at roughly 1.7%/s at 60fps (~170s for a 0.4s blend), and its exact-float
  completion check kept finished blends in the update loop forever.

### Changed

- **Breaking (0.x):** Agent Center capability state no longer retains Runtime
  readiness reason codes. Readiness is rendered through closed human copy;
  consumers that displayed `AgentCenterCapabilityState.reasonCode` must use the
  bounded readiness state and their own admitted copy namespace instead.
- **Breaking (0.x):** Agent Center Shell preview resolution now returns
  `previewMaterialRef` only. Consumers must pass that material to an
  Avatar-owned `AgentCenterAvatarPreviewAdapter`. Appearance readiness requires
  the typed ready state, matching material and backend, a controlled preview
  image, and positive visible pixels. Preview artifact, evidence, and checksum
  receipts are no longer part of the public result.
- **Breaking (0.x):** `AgentCenterAppearanceAdapter` no longer exposes
  account-wide `removeAccountResources`. Account teardown must use the
  low-level Shell bridge from an account-scoped orchestrator; per-agent Agent
  Center transactions may only remove their own resources.
- **Breaking (0.x)**: Agent presentation mutation now requires the caller's
  canonical uint64-string `expectedRevision` and returns
  `{ profile, committedRevision }`. Migration: retain and pass the revision
  returned by the preceding read or successful mutation. Kit consumers do not
  retry revision conflicts and must not substitute `"0"` or any other fallback.
- **Breaking (0.x)**: Agent Center shell custody payloads now use strict
  discriminated scope contracts. The nine local-agent operations require
  `hostScope: 'local-agent'` plus non-empty `accountId`, `ownerUserId`,
  `runtimeSourceRef`, and `localAgentRef`; account resource cleanup requires
  `hostScope: 'account'` plus `accountId`. Migration: pass the complete Runtime
  identity scope to every local-agent custody call and an explicit account
  scope to account cleanup. Missing fields no longer reach a host as partial
  payloads and fail closed as `invalid-payload`. Tauri-only `select` and
  `displayName` import inputs and `selected` results are removed; consumers
  must not send renderer-owned selection/display mutations or read local
  selection truth from custody results.
- **Breaking (0.x)**: Electron `standardShellHost` storage root input moved
  from a plain `dataRoot: string` to the Runtime-attested
  `standardDataRootBinding` (`runtime-get-app-storage` resolved lazily by the
  host through Runtime `GetAppStorage`, or `runtime-launch-projection` with
  attested roots plus `projectionRef`). Migration: dev/acceptance hosts pass
  `{ source: 'runtime-get-app-storage' }` (or a projection binding sourced
  from an acceptance fixture root), and the Desktop installed-app host passes
  the Runtime OpenApp launch-projection roots. There is no silent
  `userData` fallback for standard storage resolution. The legacy
  `dataRoot`/`cacheRoot`/`tempRoot` host fields and the app-provided
  `resolveLocalAssetUrl` host hook are fully removed (no transitional
  compatibility): a host missing `standardDataRootBinding` fails closed with
  `electron-standard-data-root-binding-missing`, and local-asset URL serving is
  owned solely by `localAssetProtocolHost` (missing → `capability-unavailable`).
- **Breaking (0.x)**: Tauri standard data/storage commands now read managed
  `StandardAppStorageRootSlot` state resolved from `StandardDataRootBinding`
  (`StandardAppStorageRoot` removed); an unmanaged or unresolved slot fails
  closed with `tauri-standard-storage-binding-missing`. Standard storage
  payloads reject renderer-supplied root fields
  (`path`/`root`/`storageRoot`/`absolutePath`/`dataRoot`/`cacheRoot`/`tempRoot`)
  on both hosts.
- Replaced the shared `DatePicker` popover with a three-column year / month /
  day wheel selector and removed the old monthly calendar-grid panel. This is
  a 0.x interaction break: consumers that relied on `DatePickerPanel`'s old
  `displayMonth` / `onDisplayMonthChange` panel props must update to the new
  wheel-panel contract.

## [0.1.3] - 2026-05-27

### Changed

- Hard-cut archived app-specific shell/auth affordances from the public kit
  surface: `ShellMode` now admits only `desktop` and `web`, and
  `ShellAuthTheme` no longer exposes the archived `relay-dark` palette.

## [0.1.2] - 2026-05-25

### Fixed

- Included nested auth CSS theme assets in the published `dist` package so
  `@nimiplatform/kit/auth/styles.css` resolves every relative `@import`.
- Extended the kit dist package guard to fail when a published CSS file
  references a missing relative CSS asset.

## [0.1.1] - 2026-05-24

### Fixed

- Hardened npm package publishing so public subpath exports resolve to
  compiled `dist` JavaScript and declaration files instead of raw
  `src/**/*.ts` / `src/**/*.tsx` source files.
- Added a dist package guard that fails when package exports point outside
  `dist`, leak source paths, or reference missing build outputs.

## [0.1.0] - 2026-05-23

Initial public publish for the ST-L1-2 standardization work.
`@nimiplatform/kit` becomes the single cross-app toolkit package
for Nimi apps with 58 public subpath exports while remaining in a
pre-1.0 iteration phase.

### Added

- **Public exports inventory** (58 entries): 11 UI entries (`./ui`,
  `./ui/glass`, `./ui/motion`, `./ui/a11y`, `./ui/styles.css`, and six
  `./ui/themes/*` files), 3 auth entries, 6 core entries (including
  `./core/sdk-contract`), 2 renderer-shell entries, 2 telemetry entries,
  and 34 feature entries across `chat`, `avatar`, `model-picker`,
  `model-config`, `generation`, `commerce`.
- **SDK contract boundary admission** at `kit/core/src/sdk-contract.ts`:
  single audit surface for kit-to-SDK coupling. All static
  `@nimiplatform/sdk*` imports inside kit code (non-test) route through
  this file. Re-exports cover 5 admitted S-SURFACE-001 sub-paths
  (`/`, `/runtime`, `/realm`, `/types`, `/mod`).
- **a11y primitives module** (`./ui/a11y`): `FOCUS_RING_CLASS_NAME`
  applied to `Button` and `IconButton` for WCAG 2.1 AA keyboard focus
  visibility, visually hidden helper constants, focus-trap hook.
- **Motion primitives module** (`./ui/motion`): SSR-safe
  `usePrefersReducedMotion` hook and `MOTION_TIMING` tokens. Respects
  `prefers-reduced-motion: reduce`.
- **Glass primitives module** (`./ui/glass`): shared frosted-surface
  primitives extracted from prior duplicated implementations across
  feature modules.
- **Cross-feature edge documentation**: `chat → avatar` and
  `model-config → model-picker` admitted as documented one-way feature
  compositions. Documented at `kit/core/src/sdk-contract.ts` header and
  `kit/AGENTS.md` §Cross-Feature Edges.
- **Counting vocabulary** for SDK-coupling audits at `kit/AGENTS.md`
  §Counting Vocabulary: `importing-file count`, `import-statement count`,
  `export-statement count` kept distinct.
- **Semver discipline doc** at `kit/AGENTS.md` §Semver Discipline:
  pre-1.0 patch/minor/major classification rules, migration-note
  requirements for breaking 0.x minors, and directional alignment with
  `@nimiplatform/sdk`.

### Changed

- **`kit/features/chat/src/runtime/orchestration.ts`**: the dynamic
  SDK import for `getPlatformClient` now routes through
  `@nimiplatform/kit/core/sdk-contract` instead of
  `@nimiplatform/sdk` directly, eliminating the last bypass of the
  single-boundary contract.
- **`kit/README.md`**: rewritten as external-consumer documentation
  covering installation, version policy, import patterns by sub-module,
  theming integration, accessibility, motion, and the SDK contract
  boundary explanation.

### Versioning

This is the initial public publish in the 0.x line. Patch releases are
reserved for compatible fixes. Minor releases may add exports or carry
breaking changes during the pre-1.0 phase, but any breaking 0.x minor
requires a migration note. Alignment with `@nimiplatform/sdk` remains
directional until the SDK reaches 1.0.0, at which point kit must make
an explicit 1.0.0 readiness decision.

### Migration notes

None — initial release. Consumers previously building against
unpublished workspace paths should update to the npm package name
`@nimiplatform/kit` and keep `@nimiplatform/sdk` aligned with the
compatible pre-1.0 range selected by their app.

[0.1.3]: ./
[0.1.2]: ./
[0.1.1]: ./
[0.1.0]: ./
