> Reading this history: versioned and development entries describe their recorded stage, including older dependency and shell choices. They are not current setup instructions or proof of publication. Use the current package manifest and README for setup; App release notes and the matching immutable release describe release-specific status.

# SDK migration notes

## Unreleased — 0.28.0 candidate

### Personal inventory

The PC prepares the first partner. Read `personal.inventory().preparation` during setup and
refresh inventory on a personal watch baseline or `inventoryChanged`. The inventory remains read-only.

### World selection

Use `realm.worldCore.list({ q, afterId, take })` to search eligible worlds in ascending ID order.
Continue with the last ID until a short page. Keep the selected world independently of the page.
Use the returned `canEdit` flag for editing controls. World list, detail, create and replace
responses must include it, even for read-only worlds.

### World creator replacements

Pass both `baseContentHash` and `baseContentRevision` from the same read
when replacing a world, entity, relationship, world character or Persona. Keep revision zero. The revision
stays unchanged on an identical save and advances once per content change,
including an edit that restores earlier content. On conflict, reload the
record and review the changes before saving again.
Use the optional `slot` only on reference image uploads.

### 0.28.0 — Realm chat attachments

Upgrade Realm, Runtime, the native carrier, SDK and Kit together. In chat
messages and replies, read the single resource attachment directly. Remove
the `CARD` display kind and the `title`, `subtitle` and `preview` fields
from adapters and fixtures. Use the message text or the image, video, audio
or text label. When `unavailable` is true, show an unavailable attachment
and discard cached addresses. Image renditions with purpose `card` and
audio `delivery.previewUrl` remain valid. Link references keep their titles.

For chat lists, continue with `nextCursor`. Notifications use
`page.hasNext` and `page.nextCursor`. Pass the cursor back unchanged with
the same filters. Use the notification title and body directly and remove
reads of `preview`, `actor.bio` and `actor.tiers`.

### Realm uploads

Declare the business destination when preparing an image, video or audio file.
Use `realm.resources.getResourceUpload({ path: { requestId } })` to recover
an upload for the signed-in account. Save `deliveryAccess` with the transfer
record when resuming after restart. Read attached media through the profile,
message or other object that owns it. The general resource list, details,
edit and delete methods and standalone text creation have been removed.

### Account settings

Remove `accountVisibility`, `mentionVisibility`, `showSensitiveContent` and
`nsfwChatEnabled` from settings updates. Realm rejects these keys. Older
values may still appear in reads and exports. Omit them when building a patch
from a settings response.

### PC work and Electron subscriptions

Use `includedWithHome` on a PC work receiver to show whether Home includes it.
When constructing a `PcWorkHandoffReceiver` fixture for a separate App, set
`includedWithHome` to `false`. Keep using `activitySourceRef` to confirm
the destination.

Canceling an Electron subscription before the open request now ends the
iterator without opening a stream. Pass numeric Runtime reasons in a
structured `reasonCode` field. Numbers in messages such as `HTTP 503` no
longer select an unrelated Runtime reason.

### Persona authoring

When calling `realm.personaCharacter.replace`, pass `baseContentHash` and
`baseContentRevision` from the same `getOwned` result. On conflict, read
the latest version and review the changes before submitting again. Omit
both fields on create.

Check for `realm.personaMedia` and `realm.personaCharacter.getReadiness`
before offering these desktop actions. New uploads start with signed access.
Save the Persona with the desired visibility. Realm applies that choice
to its media. Use `inspectMedia` to check delivery after saving. The SDK
no longer exposes a per-file access change.

Keep the same request ID, file, role and Persona version when recovering a
lost preparation reply. Only the original App and account can resume it.
Managed files are limited to 32 MiB. `inspectMedia` can
describe a bound Realm voice sample up to 128 MiB without transferring its
contents. The media receipt contains no playback or upload address.

## 0.27.1

TypeScript projects using NodeNext or Bundler resolution can now check the public declarations with `skipLibCheck: false` without installing the optional Node gRPC transport. Install `@grpc/grpc-js` when using that transport at runtime.

## 0.27.0 — execution and client scope

Native chat receivers handle `request.partnerConversation` in `activity.onOpenRequest`. Check for this alternative before reading an activity ID or object reference. Resolve the conversation anchor with the receiver's own session. Treat text as an unsent draft and a resource-pack request as navigation only. Return `object-unavailable` for an explicit refusal. Ordinary activity opens still carry their published object reference. Only the current account management surface can list or set the default chat receiver.

Before sending a PC work brief, call `getSelectedPcWorkHandoffReceiver({})`
on the native Agent Session client. Show the selected receiver and the
final text. Pass its `activitySourceRef` as `confirmedHandoffReceiverRef`
to `routeAndSubmitInput`. A missing or changed receiver is refused with
`AGENT_SESSION_CONFLICT`. Ask the user to confirm the updated destination.
For an uncertain submission, keep the original request ID, text and
receiver. After a reconnect, restore an in-memory draft only for the same
`senderScopeRef` and conversation. Neither reference grants access.

Use the native client for desktop display requests and receiving a display.
Portable clients can read and subscribe to display snapshots. Check the
carrier before accessing local-only methods.

`createNimiLocalAppTextModel` and the 0.11 Vercel AI adapter accept
`timeoutMs` per Runtime call. A turn declaring function tools may request up
to 300 seconds. Other turns retain their 120-second limit. A previous tool
result alone does not extend that limit.

When managing an App's models, read `allowedRoutes` for the requested slot
even before its first save. An empty list means the declaration could not
be verified. Keep edits disabled until the App source can be checked.
A saved chat receiver with `selectionUnavailable` can be cleared even when
no other receiver is available.

Use the current effective selection for each slot. A stored Cloud or
External choice can remain saved but blocked after the App starts requiring
local execution. A connector without a read-only probe reports that the
check is unsupported. An existing managed credential can still be used
when the current host has no sign-in flow to acquire a new one.

## 0.27.0 — agent life spaces

Native apps observe the active life space with `client.lifeSpace.snapshot()` and request a change with `client.lifeSpace.update()`. Replace `agent.utopia.read` and `agent.utopia.manage` with `agent.life.read` and `agent.life.manage` only where needed. Register the new manifest and obtain a new session. Read access and management remain separate. The Runtime advances life even when no viewing app is installed.

Rebuild the SDK, native host and app together. The two `RuntimeAgentService` methods are now `GetLocalAppAgentLifeSpaceSnapshot` and `UpdateLocalAppAgentLifeSpaceSettings`. Their request, result and related `LocalAppLifeSpace*` messages replace the former Utopia names. Use `NimiLifeSpace*` for the corresponding SDK types. Rename the conflict reason to `AGENT_LIFE_SPACE_REVISION_CONFLICT`. Its wire value remains 777. The editor owns the set of place archetypes and supplies a bounded slug. Existing saved habitats stay under their original account and data root.

## 0.27.0 — targeted desktop display

Rebuild native Apps with the matching SDK, Kit and App Shell. Register each desktop receiver independently with `agent.embodiment` and its `embodiment_formats`. Use `client.embodiment.request` for user selection and `receive` for the receiving session. The bundled account mode, private target RPCs, launch port and privileged preview are removed. Replace `backendKind` with `contentFormat` and include `motionAssetRef` and `workRevision` in work projections. Reimport retained originals explicitly in a clean installation. A voice selection alone no longer requests synthesis.

## 0.27.0 — managed inputs and results

Upgrade the Runtime, Home, SDK, native carrier and Apps that share files together. Replace `assetTransfer` with `files` (input count bounds and input/output media types). Callers pass ordered `files.inputs` and their own `files.outputPath`. Providers inspect `inputAssets`, accept them using `completeProvider` with `receiveInputs.destinations` and empty result and error strings, then complete the same call with JSON and any declared `output`. An accepted input receipt is not a final result. A later failure cannot recall the copies already delivered.

Rebuild affected provider registrations using the current contract, then authorize the changed operations in Home. Removed contracts and widened operations lose their grants. Stop on unreadable stored declarations and keep original works and existing deliveries. There is no in-place conversion or dual protocol. Ordinary JSON calls and unrelated permissions are unaffected.

## 0.26.0

Promote the v2 coordinated component generation from `0.26.0-rc.1` to npm `latest`: `@nimiplatform/sdk` `0.26.0`, `@nimiplatform/app-shell` `0.26.0`, `@nimiplatform/kit` and its exact-pinned native carrier packages (`win32-x64` / `darwin-arm64`) `0.26.0`, `@nimiplatform/app-tools` `0.17.0`, and `@nimiplatform/sdk-adapter-vercel-ai` `0.10.0`. Native hosts using the protected carrier crate directly continue to pair with `nimi-shell-protected-local` `0.14.0` and the updated Runtime.

## 0.26.0-rc.1

Update SDK, App Shell, Kit, and exact-pinned Kit native carrier packages (`win32-x64` / `darwin-arm64`) to `0.26.0-rc.1`, App Tools to `0.17.0-rc.1`, and the Vercel AI adapter to `0.10.0-rc.1` if used. Native hosts using the protected carrier crate directly need `nimi-shell-protected-local` `0.14.0` alongside the updated Runtime.

- Import `CloudModelTargetSource` and `TextReplayExecutionMode` in `core/ai/capability-profile` from `runtime/wire-types` so bundled App consumers share enum initialization without pulling configuration protobuf codecs.

## 0.25.0-rc.3

Update SDK and App Shell to `0.25.0-rc.3`, Kit and its native carrier to `0.25.0-rc.4`, and the Vercel AI adapter to `0.9.0-rc.3` if used. An ordinary remote App now reports an invalid or missing opening message on an open connection separately from an offline PC. Check that the installed Nimi Home and the App support the same connection protocol before reconnecting.

Remove `response_format` and `responseFormat` from `image.generate` defaults in authored AIProfiles and configuration writes. To request a particular image encoding, set `output_format` explicitly. The local OpenAI-compatible bridge returns images as `b64_json` and rejects `url`. Audio transcription retains its own response format.

Runtime omits the retired image field when reading existing slots, account defaults and shared partner settings. The next successful save with the current revision removes it from that record. Read-only access leaves stored data unchanged. Use the returned revision for subsequent writes.

## 0.25.0-rc.2

Use SDK and App Shell `0.25.0-rc.2` with the updated Runtime. Ordinary remote App connections now wait for the opening feature frame. Native Apps need the matching Kit `0.25.0-rc.3` carrier. Update the Vercel AI adapter to `0.9.0-rc.2` if used.

Pass image background through the typed `background` option. A text request with no reasoning controls inherits the slot preference. An explicit control replaces that preference for the request. See the Cloud model source migration below before updating model pickers.

## Unreleased — 0.25 Cloud model sources

Upgrade the Runtime, SDK and native carrier together. Cloud Connector models and Cloud target options no longer expose `verificationState`. Read `targetSource` on the Connector model or `target.targetSource` on the option for the selection source, and `capabilityProfile` for available controls. Cloud effective selections omit `verificationState`. Local and External selections retain it. A model entered by ID can still match a catalog entry.

## 0.25.0-rc.1

Upgrade the SDK to `0.25.0-rc.1` and the Vercel AI adapter to `0.9.0-rc.1` together. Native hosts using the protected carrier need `nimi-shell-protected-local` `0.13.0`. See the migration notes below for streaming RPCs and unified media inputs.

## Unreleased — 0.25 Unified media inputs and visual sessions

Supply one source through `MediaUpscaleScenarioSpec.inputs` for image and video super-resolution. Use `scale` for local models and the selected cloud model’s `targetResolution` for cloud video. Video transforms now use `transformKind`. Update Runtime, SDK and the native carrier together.

## Unreleased — 0.25 Platform-managed cloud reference media

DashScope reference video and CosyVoice enrollment can consume owned Runtime artifacts through the private Realm relay. Connector setup uses the provider API key. Recreate a connection if Runtime reports that its stored credential uses the retired format. An App can import streamed video up to 256 MiB or audio up to 64 MiB from its own asset store. Inline uploads remain limited to 32 MiB.

## Unreleased — 0.25 Streaming presentation assets

`RuntimeAgentService/CommitLocalAppAgentPresentation` is now a client-streaming RPC carrying a `CommitLocalAppAgentPresentationMetadata` frame (with `AgentPresentationAssetDescriptor` items) followed by <= 1 MiB `AgentPresentationAssetChunk` frames, and `RuntimeAgentService/GetAgentPresentationAsset` is now a server-streaming RPC returning an `AgentPresentationAssetMetadata` frame followed by <= 1 MiB byte chunks. The unused unary `SetAgentPresentationProfile` RPC and its `SetAgentPresentationProfileRequest`/`SetAgentPresentationProfileResponse` messages, together with unary `GetAgentPresentationAssetResponse`, are retired. Send configuration-only edits as one metadata frame. Replace wire imports of `AgentPresentationAssetMaterial` and `ClearAgentPresentationProfile` with the streaming intent and descriptors. The Agent Center business API accepts the same inputs. Upgrade Runtime, the native carrier, Kit, and SDK together.

## Unreleased — 0.25 Runtime local audit writers

Runtime produces local audit events at the operation that owns them. Use ListLocalAudits to read those events. The public AppendInferenceAudit and AppendRuntimeAudit operations and request types are retired.

## Unreleased — 0.25 App-owned habitat activation

Replace Utopia `restore-default` with `activate-habitat` and supply your App's selected habitat document. Theme and scenery values use App-authored lowercase slugs (up to 32 characters). Remove imports of `HabitatThemeTag`, `HabitatSceneryKind`, and `LocalAppUtopiaRestoreDefaultChange`. Upgrade Runtime, the native carrier, and SDK together. Runtime retains already activated habitat documents and the offline life timeline.

## Unreleased — Connector authentication and tool helpers

Use an Anthropic developer API key for the Anthropic connector. Remove saved manual Anthropic OAuth connections or explicitly replace their credentials with an API key. Runtime rejects the retired profile before dispatch. The SDK no longer exports `@nimiplatform/sdk/features/toolkits`. Apps that run tools own their execution and approval handlers. The public tool contracts and evaluation helpers remain available.

## Unreleased — 0.25 Runtime diagnostics and session controls

Remove ExternalAgent token and gateway calls, delegated provider and approval diagnostics, and session alarm CRUD from consumers. For AI usage, read the Desktop AI usage summary, model detail and operation projections backed by Runtime telemetry. Audit events, Realm messaging, session deletion recovery, session milestones and offline recall remain available. Upgrade Runtime, the native carrier and SDK together.

## Unreleased — 0.25 Realm chat typing removal

Direct-human chat no longer publishes a typing indicator. Remove handlers for the `typing` Realm Realtime event and imports of `RealmChatTypingEvent`. Message delivery, replay, read acknowledgements, inbox activity, and presence continue to use their existing typed subscriptions. Upgrade the Realm service, Runtime, native carrier and SDK together.

Browser account forms send the account ID displayed when the form was opened in the `x-nimi-expected-account-id` header on the operations marked in the Realm OpenAPI. A changed account receives a conflict and can reload the form. Use the primary Runtime prepare and confirm operations for binding.

Write direct-message notification preferences through `updateMyNotificationSettings` with `activity.directMessages`. Use individual block and unblock operations for relationship changes. Remove personal-page slot configuration, public viewer filters, the global online-account list, and combined capability or tier queries. World creation uses the world-specific eligibility operation. Read OASIS through the ordinary WorldCore lookup with ID `OASIS` and use the public catalog for discovery.

Email onboarding verifies an OTP before the signed-in owner sets a password. The Realm OAuth provider catalog accepts Google and TikTok. The separate WeChat social platform and Desktop iLink integration remain available.

## Unreleased — Unified model access proto hard-cut (breaking)

Freezes the Pre-v1 unified model access Runtime v1 protobuf contract. Moves shared leaf types (`ImageControlType`, `AudioFrameRange`, `MusicScoreFormat`, `WorldImageProjection`) to `common.proto` and adds unified `MediaInputItem`, 2-state `VerificationState`, 6-layer `ExecutionDiagnostic`, and `InputCleanupDisposition`. Replaces untyped `provider_model_target` and `remote_model_catalog_id` with typed `CloudModelTarget` and single-source `CapabilityProfile` across `AIConfigCloudIntent`, `AIConfigEffectiveSelection`, resource projections, `ConnectorModelDescriptor`, `ConnectorSVGAuthor`, `ProviderCatalogEntry`, and `CatalogModelDetail`. Retires the four YAML overlay RPCs (`UpsertModelCatalogProvider`, `DeleteModelCatalogProvider`, `UpsertCatalogModelOverlay`, `DeleteCatalogModelOverlay`), their request/response messages, and `CatalogModelInput`/`CatalogVideoGeneration*`/`CatalogOverlayWarning`. Removes the nine duplicate `LocalApp*` scenario spec/options messages so protected requests reuse canonical `*ScenarioSpec` (with `SpeechTranscribeScenarioSpec.local_only`), unifies media spec carriers onto `repeated MediaInputItem inputs`, cleans internal `ChatContentPart` fields (`local_artifact_id`, `pdf_document`), replaces `ScenarioJob.reason_metadata` with typed `diagnostic` and `input_cleanup`, and groups Get-only terminal results (`vision_locate`, `document_layout`, `document_ocr`, paired `voice_create`) into `oneof result` while keeping `observation_issue` independent. All retired field numbers and names remain reserved. Update matching Runtime, native carrier, SDK, and Kit builds together.

## Unreleased — Local Web development

Web App Tools sets `localDev` for same-machine Runtime-client login. This enables the SDK’s loopback HTTP callback and same-origin cookie exchange for the local browser entry. Realm-backed Apps continue to use their registered callback.

## Unreleased — Pre-GA wire slimdown (breaking)

Retires three always-failing `RuntimeLocalService` first-run Product Control RPCs (`SetProductControlFirstRunInstallLevel`, `CompleteProductControlFirstRunDeviceEnvironmentScan`, `ReconcileProductControlFirstRunSetupState`) and their request messages (`SetProductControlFirstRunInstallLevelRequest`, `CompleteProductControlFirstRunDeviceEnvironmentScanRequest`, `ReconcileProductControlFirstRunSetupStateRequest`), and removes nine unreachable proto types with zero active in-repo Runtime, native, or SDK callers (`ResourceSelectors`, `ConsentRef`, `ArtifactChunk`, `MemoryDistanceMetric`, `MemoryMigrationPolicy`, `MemoryEmbeddingCloudBindingRef`, `MemoryEmbeddingProfile`, `CognitionMemoryAiJobRequest`, `CognitionMemoryAiJobResult`). `UploadArtifactChunk` and all active `CognitionMemory*` and Product Control RPCs remain unchanged. Migration: remove any named imports of those six previously exported `@nimiplatform/sdk/runtime/wire-types` types (`ResourceSelectors`, `ConsentRef`, `ArtifactChunk`, and the three `ProductControlFirstRun*Request` messages) and any dead calls to the three retired always-failing first-run RPCs — there is no direct replacement (use `UploadArtifactChunk` for artifact uploads). No local user database migration is required; update matching Runtime, native carrier, SDK, and Kit builds together.

## 0.24.0-rc.16

Protected scenario execution accepts a query and ordered candidate documents with `text-rerank`. Each result retains its input index and relevance score. Select a supported `text.rerank` route in AIConfig.

For generated sound effects, select an `audio.sound_effect.generate` route in AIConfig and submit a `sound-effect-generate` Job. Read the completed audio artifact with the same App client.

## 0.24.0-rc.15 — Ordered image references

Image generation accepts two to fourteen ordered, App-owned image artifact IDs in `referenceImageArtifactIds`. Upload each reference with the active client and pass the IDs in composition order. Use a matching Runtime and Kit native carrier. Single-reference requests keep their existing field. Exact driver support and limits apply.

## 0.24.0-rc.14 — Recoverable Hosted Web sessions and ICE grace

`RuntimeClientSession` adds `detach()` for closing a local session handle without revoking a same-origin hosted cookie context, and `restoreRuntimeClientSession` restores a same-origin cookie session without triggering an interactive login redirect. Hosted remote connections support `expectedBindingId`, `expectedSourceRevision`, and a 4.5-second browser ICE `disconnected` grace window aligned with the Runtime peer. Realm client types include `PrimaryRuntimeBindingDto.presence` and Web runtime disclosure management endpoints.

## 0.24.0-rc.13 — Storefront release candidate

AppPackageInfo exposes optional, version-bound localized names, summaries and Markdown introductions. Home can read these for an installed or privately imported App while offline. Use the matching Runtime and package-information reader. The preceding release-candidate migration for the Realm and native carrier also applies.

## 0.24.0-rc.12 — Local candidate

The public Runtime client exposes Agent sessions and limits ordinary Apps to their admitted methods. Home reads machine inventory and detailed health through its protected machine product client. Standalone `Runtime.health()` and `Runtime.ready()` reject with `SDK_RUNTIME_METHOD_UNAVAILABLE` before dispatch. Native Apps using the retired Tauri IPC transport must migrate to the Electron integration. See the [component migration notes](https://github.com/nimiplatform/nimi/blob/ed73f969334e1bffe856c929a2debd43abe5055a/RELEASE.md#migration-for-the-next-component-releases).

### Realm foundation slimdown (0.24.0-rc.12, breaking)

Pairs with the Realm foundation slimdown domain cutover. Removes retired WalletAuth/SIWE helpers (`createNimiRealmWalletChallenge`, `loginNimiRealmWallet`, `normalizeNimiRealmWalletChallengeResult`), `AuthUserDto.wallets` decoding requirement, `Realm.transit` (`REALM_TRANSIT_METHODS`), `UserStatsDto.postsCount`, and `CreatorEligibilityResponseDto` subscription `tier`/`status` fields. Removes `REALM_CHAT_MESSAGE_TYPE_POST_REF`, `RealmChatPostRefPayload`, `RealmChatMessagePayload.post_ref`, `REALM_ATTACHMENT_TARGET_TYPE_ASSET`, and `REALM_ATTACHMENT_TARGET_TYPE_BUNDLE` from `runtime/v1/realm_realtime.proto` with all removed wire numbers and names reserved. Update matching Realm, Runtime, native carriers, SDK, and Kit builds together.

## 0.24.0-rc.11 — Remote Agent work

An ordinary App with an admitted `agent.work` declaration can use `scope.client.agentWork` to select an Agent, start bounded work, observe its execution, return App tool results and cancel. This requires a primary PC Runtime build that admits all eight Agent Work RPCs on its direct carrier. Earlier direct hosts return `LOCAL_APP_OPERATION_UNSUPPORTED`. After connection loss, read the App's saved results using the new scope and require an explicit new request before starting more work.

### Optional bounded media formats

Realm image-set descriptors can include `boundedFamily` alongside their complete `families`. A responsive renderer can offer it for slots covered at the current pixel density. Consumers using only the complete families keep their previous selection.

### Realm discovery summaries

`worldPublicControllerListCharacterCatalog` now returns summary items with `sourceRef`, `displayName`, `summary`, `worldName`, `relation`, `avatarMedia`, and `avatarUrl` alongside `id`. Use the managed avatar descriptor or the external URL for the list. Fetch a full profile by source reference when the user opens it.

Home can resolve up to 100 world summaries with `worldPublicControllerGetWorldCatalogByIds` and up to 100 relationship targets in one readable world with `worldCoreControllerGetRelationshipTargets`. Missing or unreadable items are omitted. Use the matching Runtime broker policy when updating the SDK and Home.

## 0.24.0-rc.10

- Configuration write conflicts preserve the current record reference and revision when supplied by Runtime.

## 0.24.0-rc.9

- App AIConfig can read and manage named records. Protected text steps can pin a record and require its observed revision and Local Loadout before dispatch.

## 0.24.0-rc.7 — Text context capacity

A ready text.generate effective selection can expose `contextWindowTokens` from its Local Driver and Loadout. A Cloud catalog row can supply `requestCapacityFloorTokens`, a conservative request floor that does not define a combined context limit. Missing capacity remains absent. The value describes a configuration read. Execution still captures its own resources at admission. Update the Runtime, native carrier and SDK together.

## 0.24.0-rc.5 — Protected text usage

Local App synchronous text output and stream completion preserve optional aggregate token usage through the common model binding. Missing usage remains absent and a reported zero remains zero. Update the matching Runtime and native carrier together. Cache and reasoning breakdowns and billing cost remain unreported by this projection.

## 0.24.0-rc.4 — Interrupted model steps and tool feedback

`extractNimiErrorFields` retains the Runtime interruption cause and caller resubmit disposition for typed IPC consumers. The Local App model accepts resolved call/result history after a tool is removed from the current declaration. The matching Runtime preserves schema-invalid DeepSeek tool proposals so the external Harness can return validation feedback.

## 0.24.0-rc.1 to 0.24.0-rc.3 — Pre-release development history

### Observe live Activity changes (next 0.x minor)

An optional `onLiveChange` observer on `createNimiAppActivityView` receives accepted subscription changes after the current list baseline. Initial and continuation pages still update the current view through `onUpdate`.

### Open Contacts & Conversations (next 0.x minor)

`NimiDesktopOpenIntent` admits the parameter-free `open-contacts` target in the existing v2 envelope. Use matching Kit and Desktop builds for this target. App code can request the surface without selecting an account, conversation, or recipient.

### Character discovery (next 0.x minor)

Formal App clients expose `agents.listCharacters` and `agents.connectCharacter` under the separate `agent.acquire` declaration. They return public Realm source display and ordinary current-session partner references; existing partners are reused by stable Character identity. Conversation continues to require `agent.local`. Custom standard shells must provide both methods; update Runtime, SDK, Kit and native bindings together. Remote declarations need a new admitted source revision, not an implicit grant expansion. `open-world` opens Home's exact public `worldId`. This is source work, not a release.

### Home remote connections

`accountProduct.remoteAccess.getRemoteAccessState` includes current established `connections` with source references and channel-open times. Home can end one exact connection through `disconnectRemoteConnection` with its expected primary binding. Source allowance, other connections and durable job ownership remain separate. This method is Home-only; it is not exposed to remote Apps or remote management clients. Use matching Runtime, SDK, Kit native profiles and Home builds. This is source work, not a published release.

### Home partner navigation (next 0.x minor)

Use `open-partners` with an optional display `query` to open Home partner management. The former `open-explore` / `partners` / `select-partner` pairing rejects; update App callers and the matching SDK, Kit and Desktop together. `open-agent-center` retains its Conversation correlation input and opens Home management without entering Chat. This is a source change, not a published release.

### Native Agent Utopia (next 0.x minor)

The native App client exposes `utopia.snapshot` and `utopia.update`. Custom `NimiLocalAppStandardShell` implementations must provide both methods in the `utopia` namespace. Use matching Kit, native binding and Runtime builds for protected Utopia operations.

### 0.24.0-rc.2 Integration consumer carrier

Remote App clients expose only Integration catalog/connection discovery and call invoke/get/list/cancel, retaining declaration coverage and standing resource permission. They gain neither provider nor management operations. Provider polls now require Runtime-derived `consumerRef` alongside display copy, so App handlers can bind their own progress/object references to the actual caller. Use the complete matching Runtime, SDK, Kit and native candidates. This is local candidate work, not public publication.

RC.2 projects protobuf-decoded Integration messages, including nested targets and permissions, into the plain DTOs required by the shared operation clients. RC.1 rejected real direct-carrier catalog responses because generated message prototypes are not plain shell objects. The unknown-shell validator remains strict. Existing Kit/native RC.1 bytes can be reused with this SDK repair; update the complete App dependency selection and lockfile without overwriting frozen archives.

### Runtime presence protocol (breaking, 0.23)

Use SDK, Kit and Runtime builds matching the Realm register/heartbeat/sync contract. Runtime owns lightweight presence heartbeats and on-demand authorization synchronization. The former lease/poll operations and `leaseExpiresAt` projection are removed, including the generated native binding. Update the complete package combination together; applications continue to use the public connection lifecycle rather than maintain a lease themselves.

### Android local private-use callbacks (additive, next minor)

Adds the explicitly admitted `android-dev-scheme` carrier for local non-production Realm development. It shares PKCE, context lifetime, Home source consent and the direct Runtime client with the App Link carrier. SDK callback helpers match the entire registered destination, including private-use scheme; Kit's Android adapter requires the installed debug package/signature and declared callback. Production source admission and verified App Links remain unchanged. Update the complete SDK/Kit packages and official login surface together; this is not package publication or a new permission system.

### World authoring and live activity navigation (next 0.x minor)

Remote App clients add the existing WorldCore creator operations and activity open/onOpenRequest. Realm retains independent world-creation authorization and write CAS. Activity navigation with a remote participant requires an already-online source handler; it never launches a PC app or stores a request for reconnect. Apps must stop source handlers with their connection scope.

### Remote Realm resource clients (next 0.x minor)

The shared ordinary App client adds `realm.worldCore.list/get` and the five owner `realm.personaCharacter` operations, with existing DTO validation and `toProfileInput`. They use the matching Runtime's fixed `realm.data` broker operations. No account credential, endpoint choice, general Realm invocation, world creation or publication lifecycle is exposed by this resource surface.

### Remote App activity publication (next 0.x minor)

The shared App client now includes `activity.put`. Remote connections use the existing typed publication, revision and account/publisher rules under declared `app.activity`; a matching Runtime carrier is required. Native App opening and source-open subscriptions remain unavailable remotely. No background business execution or automatic resubmission is added.

### Registered remote source preflight

Adds `readRuntimeClientSource` to `realm/runtime-client`, returning the selected public source through the existing cookie-free transport. Realm source projections include Web/Android kind and optional Android package/signing metadata; these are not device or business permissions.

### Ordinary App consumption and context invalidation

Adds the `NimiAppRuntimeClient` type for actual shared operations, excluding native actions and unsupported realtime. Context reads and connection operations now terminate their local session signal on Realm's exact `RUNTIME_CLIENT_CONTEXT_INVALID`; network uncertainty remains an error without inventing revocation.

### End missing Runtime-client contexts

`RuntimeClientSession.end()` now treats Realm's exact `RUNTIME_CLIENT_CONTEXT_INVALID` response as a terminal context, including records removed by expiry cleanup. Local use is still fenced immediately. Network failures and unrelated authorization errors remain explicit, and an explicit retry remains possible; they are not converted to successful revocation.

### Remote consumer entrypoints (additive, next minor)

Use `@nimiplatform/sdk/runtime/remote` for direct Runtime connections and
`@nimiplatform/sdk/realm/runtime-client` for the official Runtime-client login.
Both reuse existing contracts and avoid the broad Host/management import surface.
`RemoteRuntimeAppConnection` names the verified ordinary-App connection subset;
it does not fabricate a native Host or grant management operations.
Protocol codecs remain shared; this change does not promise a minimal per-method
bundle or split the SDK into platform packages. These entries require this source
build until a matching package is published.

### Direct App storage and LocalAgent clients

The next coordinated 0.x minor extends ordinary `connectRemoteRuntime` App
connections with App-private JSON storage, supported asset operations, Agent
references/introduction, Conversation, embodiment and `agentConfigure` clients.
Existing AI and self-AIConfig members remain unchanged. Use a matching Runtime
with these operations and an independently reviewed source declaration; a new
client method never grants App Access. Finite asset writes now carry up to 32 MiB
through the original Runtime client-stream handler and commit boundary. Native
file reveal and bidirectional streaming remain unavailable. The official-manager
surface is unchanged. No package publication is implied.

Low-level TypeScript client-stream methods, previously unavailable stubs, now
take `AsyncIterable<Request>` through the optional `CoreTransport.clientStream`
method. A transport without it still rejects the operation explicitly. The
direct carrier buffers a bounded request envelope; this is not a live upload
or upload-resumption contract. High-level `storage.assets.write` keeps its existing
byte, Blob and async-byte-source inputs.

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

### Current model request and replay contracts

These source changes belong to the next coordinated 0.x minor with matching
Runtime, Kit and native carriers; they do not publish a package.

- Image generation adds independent `complexity`, `outputFormat`, `markup`,
  `markupArtifactId`, `frameCount` and `frameDurationMs` controls. Exact Runtime
  targets decide supported combinations. Markup is a separate transparent PNG
  matching the source geometry and cannot be combined with a mask. SVG and GIF
  are generation-only for the admitted GPT Image 2.6 targets.
- **Mask semantics (breaking):** OpenAI edits consume the canonical opaque
  binary PNG mask: white edits, black preserves. Runtime converts it to the
  provider's alpha convention. Update callers that supplied native alpha masks.
- Native reasoning replay can contain provider reasoning text. Retain it only
  for the exact provider/model continuation; do not display it as an answer or
  reasoning summary, or describe it as encrypted/opaque. `MODEL_DEFAULT`
  preserves a provider's own reasoning-effort default when admitted.
- Video input carries up to 51 ordered content items through protected Apps,
  including owned audio/video references only where the selected target admits
  them. A wider carrier does not imply every model supports every combination.

### Explicit user relationship and account contracts

Pre-release contract updates for the next coordinated 0.x minor (no dual path or
package publication is implied):

- **Friendships & pending requests (breaking)**: Ambiguous `removeFriend` and `removeNimiRealmFriendById` are removed; use `applyNimiRealmFriendshipAction` with the relationship ID observed for the accept/reject/cancel/remove intent. Pending requests are directional cursor pages—consume their authorized minimal identity instead of reading a private profile.
- **Human Chat reads (breaking)**: Read acknowledgements now require `readThroughMessageId`.
- **Account terminal requests (breaking)**: Require `expectedAccountId` as an owner comparison, never as an owner selector.
- **Token & browser session refresh**:
  - **Breaking**: The bearer-returning `refreshToken` now requires an explicit refresh credential in its body.
  - **Additive**: Browser consumers can renew the existing HttpOnly session with `refreshBrowserSession`; its successful response contains no bearer material and does not establish recent authentication.

Regenerate from Realm OpenAPI and update affected callers together.

### Work input bounds and Agent stream cleanup

- **Work prompt bounds (breaking narrowing)**: Formal App Work prompts are limited to 16,384 UTF-8 bytes before dispatch, matching Runtime. Inputs above that limit—previously accepted by the SDK—now fail explicitly; nothing is truncated, and other field and whole-request budgets are unchanged. This narrowing belongs to the next 0.x minor source release.
- **Agent stream cleanup (compatible fix)**: Runtime Agent consume streams release their upstream iterators on projection or merge failure without canceling the business execution or replaying work.

## 0.22.2 — 2026-10-27

Fix WorldCore list/create projection to preserve Realm-owned optional
`core.narrative` and `core.discovery`, matching exact get/replace. Canonical
world settings and discovery topics no longer cause the entire list to reject.
Use Kit/native 0.22.1 and the matching Runtime for world pages above 1 MiB.

## 0.22.1 — 2026-10-27

Fix owner PersonaCharacter projection to preserve the existing Realm identity
`ageDescription`, `speciesDescription`, `bodyDescription`, `lifeStageDescription`
and `psychology.disposition` fields. Valid authored profiles no longer reject
the whole owner list. `toProfileInput` preserves these fields for editing;
malformed descriptions remain rejected. Compatible with Kit/native 0.22.0.

## 0.22.0 — 2026-10-27

Use with Kit/native 0.22.0 and Rust carriers protected-local 0.11.1 and Tauri 0.11.0 against the matching
Runtime source. This breaking 0.x minor includes the development changes
recorded below: Realm media delivery and launch surfaces, Desktop Open v2,
canonical Conversation quotations, recovery and context controls, LocalAgent
life projections and Home AI observation. Update injected shells together;
there is no old-carrier fallback. This component release does not publish a
Runtime installer or any App.

### Worlds and My partners (0.x minor)

Desktop Open envelopes require schema version 2 and an explicit Explore `productIntent`: `worlds` supports `discover-worlds` or `discover-characters`; `partners` supports `select-partner`. Version 1 and the retired Persona section reject. Upgrade SDK, Kit and native carriers together. The Realm World Public facade adds `worldPublicControllerListCharacterCatalog` for the server-paginated union of public Persona and World Character sources; rebuild Runtime with the matching broker policy. No package publication is implied.

### Canonical message quotations (0.x minor)

Protected Conversation sends may carry one exact `quote` selector (`sourceMessageId`, `format`, `startByte`, `endByte`). `conversation.readMessage` reads one currently authorized canonical source with its on-demand quotation text and a bounded navigation window. Its `readWatermark` is independent of live snapshot continuity; never hydrate or reset the live reducer from this window. Runtime validates and commits quotation text and request identity together.

This is a breaking source contract for injected shells: add the exact `readMessage` method, and include `quote: null` or the confirmed quote in every message projection. Rebuild matching Runtime, SDK, Kit and native carriers together; there is no old-shell fallback or implicit text-only substitution. No package publication or product acceptance is implied.

### 0.22.0 — Realm media delivery (development)

Agent introduction now separates `voiceSampleUrl` (original reference audio), `voiceSampleContentHash` / `voiceSampleMimeType` (verified original facts), and `voicePreviewUrl` (playback). Agent Center's reference-voice view exposes `previewUrl`; cloning continues to use the original and keys managed input by content hash, so renewing its URL does not change input identity. Rebuild native carriers with the matching protocol. Private media capabilities are omitted from durable account identity; Home uses one fenced `getMe` query for live profile/media display.

Breaking 0.x change: Resource and attachment reads carry `delivery`, explicit `externalUrl` and availability instead of provider `url`, `storageRef` or `thumbnail`. Upload preparation requires request ID, SHA-256, byte length and MIME; binary PUT is followed by asynchronous finalize and publication readiness. Profile writes store `avatarResourceId` / `profileCoverResourceId`, never temporary signed URLs. Upgrade Realm, Runtime, SDK, Kit and the native carrier together. No npm or production deployment is implied.

Kit `features/media` owns responsive images, avatars and HLS playback. Pass an authorized read-owner refresh callback for expiring media. Preserve `originalUrl` for explicit byte-exact download; `previewUrl` is an audio preview.

### Realm launch hard cut (0.x minor)

Use matching source-built Realm, Runtime, SDK, Kit and Desktop. Realm Post/feed, user/Post search and recommendations are deferred: their generated operations, handwritten SDK helpers, offline replay, Runtime broker admission and Desktop Activity entry are removed. Explore retains World and Persona catalogs and source actions. Exact-handle friend requests use `social.addFriendByHandle` and return only `requested`, `accepted` or `unchanged`; complete profile reads retain their separate privacy checks. Rebuild Runtime with the regenerated broker policy to use this operation from Desktop. Ordinary friendship, direct messaging and presence remain supported. `open-explore` accepts only `worlds` or `personas`; `activity`/`view-activity` reject. No compatibility route or automatic user-data migration is provided. This changes the next unreleased minor, not the published 0.21.0 package.

Account 2FA setup now sends the actual prepare body and requires the same-session `challengeId` when enabling; callers must retain the prepare response until successful enable.

### Home AI observation (0.x minor)

The protected Desktop account-product client adds `accountProduct.audit.getDesktopAIActivitySnapshot`, `subscribeDesktopAIActivity` and `getDesktopAIUsageSummary`. These exact read operations preserve Runtime snapshots, source/time coverage and usage uncertainty. Activity requests are bounded to 100 entries and usage reads use a non-empty half-open UTC interval of at most seven days. No request accepts an account selector; the native account purpose supplies account scope.

Use matching source-built Runtime, native carrier and SDK. Machine audit, ordinary public Runtime clients and App-purpose clients do not gain these reads; there is no generic audit or direct-network fallback. Existing generic RPC Usage remains a separate diagnostic contract, not a replacement for AI attempt accounting. No published package release or historical-data migration is implied.

### SDK 0.22.0 — LocalAgent life frames (development)

Use matching source-built Runtime, SDK, Kit, and native builds. This unreleased 0.x hard cut has no compatibility path or automatic migration. LocalAgent no longer owns user commitments, generic natural-language task controls, task timezones, or control outcomes. Existing conversations and Memory are preserved; obsolete local controls are retired only through explicitly reviewed one-time tools.

Life projections distinguish current interaction from simulated activities, leaving unknown interaction end and progress absent. Optional self-intentions commit before confirmation. Cognition activity facts now carry actual activity state, a stable change reference, and a separate self-action/object description; the old terminal-only state field is reserved. Different real changes within one intention may be remembered separately. Recall can include a bounded recent-life selection under the same bank and Forget controls.

Realtime consumers must capture the negotiated input format returned by Runtime. Runtime selects the captured Driver's native PCM rate and matching frame-byte bound before accepting audio; the proposed Open format does not promise to echo that rate. Explicit Agent Realtime close interrupts its unfinished turn—including before an output track exists—while preserving committed self-intentions.

### Unreleased — LocalAgent Conversation recovery and controls

This source-only 0.x minor hard cut requires matching Runtime, native carrier, SDK, and Kit builds. No package release, automatic migration, or old/new protocol fallback is included. AI Consume-only consumers do not gain LocalAgent management requirements.

LocalAgent Conversation snapshots now include partial messages, request/retry/input associations, regeneration eligibility, and shared follow-up state; events include `state-changed` and authoritative text activity. Keep an ongoing Conversation subscription after Send admission, including while older media completes. `send({ retryOfTurnId, requestId, ...scope })` references retained input and excludes `parts`, regenerating text without replaying prior actions. Retain an uncertain submission's original request ID and do not auto-resubmit.

For the next 0.x minor (not a patch of the published 0.21.0), `LocalAppConversationTurnAccepted` restores the formerly reserved `request_id` name at optional field 3; field 2 remains reserved. `request_id` correlates the admitted turn with the originating submission for recovery, never grants authority, and may be absent for Runtime-initiated turns. Regenerate custom carriers from the matching proto; do not reuse field 2 or mix this source set with older carriers. The published wire baseline remains unchanged.

Custom LocalAgent carriers must implement `conversation.cancelFollowUp` with its matching capability. Autonomous continuation and life expression share the Agent free-contact policy, independent of solitary life simulation. User commitment CRUD and deterministic fulfillment are retired.

Background activity output limits use `maxBackgroundOutputTokens`, where positive limits fit the text execution `int32` range. Daily token usage tracks actual reported input plus output over a fixed 24-hour window; it is not a monetary cost cap.

### Conversation context management

Use matching source-built Runtime and Kit/native contracts for this unreleased 0.x minor surface change (not a package publication).

The `agentConfigure.conversationContext.update` client applies an explicit, revision-checked context selection to the Agent's persistent Conversation (requiring `agent.configure` and rejecting busy or stale-revision updates). Manager snapshots can carry a nullable `conversationContext` projection while keeping the existing Manager action set unchanged. `open-agent-center` accepts only a Conversation anchor, which Home resolves under its own current management access.

Custom standard Shell implementations must add `agentConfigure.conversationContext.update`; ordinary App requests do not gain required fields or management permission.

## 0.21.0 — 2026-10-11

Use this release with Kit/native 0.18.0 and a Runtime that implements the same
protected App contracts. Package publication does not publish a Runtime or a
complete Nimi installer. The development entries below retain the detailed
migration history, including the changes from earlier 0.x versions.

The main migration is the unified asynchronous Job lifecycle: preserve the
original Job ID, read a full terminal Get response, and request cancellation
explicitly. Remove Job `timeoutMs` options. Embedding retrieval purpose, speech
diarization, speaker representations, and owned World image inputs require the
matching Runtime and native carriers.

## SDK 0.21.0 — Text-stream failure preservation (development)

The protected text stream and Local App text model now retain the operation
failure when stream cleanup also fails. The combined `AggregateError` keeps the
original error as `cause`, both errors in `errors`, and the primary `NimiError`
metadata (including trace and interruption disposition) on the combined error.
`isNimiError` continues to work for a typed primary failure. Repeated observation
of the same close rejection does not duplicate it; a cleanup-only failure still
rejects. This does not add automatic resubmission or change external stop proof.

## SDK 0.21.0 / Kit and native 0.18.0 — Unified asynchronous Job lifecycle (development)

This unpublished 0.x development set makes a breaking public contract change. Upgrade the matching Runtime, SDK, Kit and native carriers together; version labels alone do not identify a build. Every supported asynchronous CapabilityContract uses Submit, the original Job ID, Get, formal contract result readers and explicit Cancel regardless of its Local, synchronous remote or native task implementation. Query and result acquisition remain Runtime-owned. Public text unary/stream, speech stream and independent realtime/frame Sessions keep their own forms.

Remove Job `timeoutMs` options and automatic Job deadline UI. Old SDK keys are rejected, including zero. Legacy Job wire timeout fields accept only absent/zero; every nonzero value fails before route selection or execution. SYNC/STREAM call budgets remain; use separate callOptions for a submission or observation call. RPC timeout or observer detach does not cancel an admitted Job. An App business timer must explicitly call Cancel and is not caught up while the App is closed or asleep.

Every supported protected Job may carry an owner-scoped `clientSubmissionId`. Save the action before Submit. Recover by pure identity lookup and Get on its original ID; missing or uncertain receipts never authorize automatic Submit. Generic identity follows the Job's ordinary retention and does not extend every result to the existing retained-media 24-hour window. Configuration changes cannot create a second generation under the same retained action identity.

The generation identity builder now emits bounded ASCII action keys accepted by the protected carrier. Persisted actions and original Job IDs must not be rewritten or resubmitted during this migration. Job-head builders emit only the reserved zero wire timeout slot; their author options no longer accept a business timeout.

Consumers retain at least one full terminal Get response even when Submit returns a terminal Job, including voice resource/reference and vision result fields. Continue using the formal artifact/ScenarioOutput/resource readers. Generic observers expose caller-controlled Get cadence, including during a healthy subscription. Observation issues are response-local and do not prove failure of accepted remote work. CANCELED closes local result publication; its typed stop outcome can remain unconfirmed and never proves billing stopped.

The generation facade `get(jobId)` now returns the full Get response; read its Job from `.job`. Modality runner results also retain the full response as `.response`. The observer now performs serialized Get every `getIntervalMs` (default 1000 ms) even with a silent healthy stream. `onObservation` exposes full responses and the common SDK result retains `response`. Migration: runner `signal` explicitly requests Cancel; bind view disposal to `observationSignal`. Pure observe `signal` detaches, while optional `cancelSignal` explicitly requests Cancel. Cancel rejection retains the original Job identity and never fabricates a terminal state. Kit adds typed observe entrypoints for image/video generation, speech synthesis and transcription. These public additions and 0.x timeout-option removals are a minor change.

The unreachable synchronous protected image execute union is removed. Its request and response tag 2 and `image_generate` names are reserved, and the orphan `LocalAppImageGenerateOutput` type is removed. Use image Job submission; a remote synchronous protocol still produces a public Job. The declared wire changes must match the published-baseline findings exactly; do not replace the baseline image or source tag.

## 0.21.0 — Captured embedding retrieval purpose (development)

The unpublished matching Runtime/Kit/native 0.18.0 set adds optional `purpose: 'retrieval-document' | 'retrieval-query'` to existing `text-embed` calls. This is a minor public input widening. The exact Nomic-bert Model Contract now requires that purpose; the old unprefixed invocation is rejected, with no compatibility fallback. Drivers map the model protocol, not Apps. Unreviewed explicit-purpose compositions fail unsupported; legal native defaults of other compositions remain unchanged.

Use document purpose for indexed material and query purpose for lookup. The reviewed pair returns one compatible actual `spaceId`, separate from earlier raw vectors. Keep width/usage/cancellation/account checks and rebuild or separate derived indexes when actual spaces differ. Rebuild full SDK/Kit/native archives and reinstall matched consumers; changing version labels or a lock alone is insufficient. No public release is performed here.

## 0.21.0 — Source-local speech diarization (development)

The unpublished matching Runtime and Kit/native 0.18.0 set widens `speech-transcribe` completed results with optional `diarization: { status, durationSeconds, intervals }`. Interval labels are local to one Job; time is measured on the submitted source, retains real overlap and cannot exceed its decoded duration. A requested unsupported combination fails explicitly, including an exact short-window speaker count that the initial Sherpa path cannot execute. Persist the complete result and apply the known input-chunk offset once. App identity matching remains a separate business consumer of compatible `audio.speaker.embed` results. Upgrade complete matching packages together; earlier closed-set projections reject or omit this added result.

## 0.21.0 — Speaker representations (development)

The matching unpublished Runtime and Kit/native 0.18.0 set adds asynchronous `audio-speaker-embed` App Jobs. A completed Job carries `speakerEmbedding: { vector, spaceId }`; preserve both. Compare or average only matching actual spaces and dimensions. The result is a speaker representation, without person identity, authentication, transcription or diarization claims. Input is original audio bytes/URI or an owned audio artifact with an optional frame range. Older packages cannot project the new closed-set task, so upgrade complete matching packages together.

## SDK 0.21.0 / Kit and native 0.18.0 — Owned World image inputs (development)

The compatible input widening belongs to this unpublished minor development set. Use the newly built matching Runtime, SDK, Kit/native and Rust carrier 0.10.0 packages; a matching version label alone does not identify their contents. `world-generate` now accepts `image: { artifactId, projection }`, where projection is `ordinary` or `equirectangular-360`. Upload image bytes through the existing protected artifact upload first; prompt may be omitted when an image is present. Text-only requests still require a prompt. App paths, data URLs, provider IDs and implicit panorama detection are not inputs. Runtime captures the owned bytes before publishing the Job and performs provider upload privately. PNG/JPEG/WebP are bounded to 20 MB and 16 MP with upright orientation; panorama intent additionally requires 2:1 geometry.

World results remain portable ZIP artifacts. Persist the original App source, prompt, configuration and creation time for recovery, observe an existing Job instead of submitting again, and retain unknown submission receipts without automatic replay.

## Next minor — explicit Agent reference voice (development)

The current bound sound sample, including an opening line, can be cloned once through the existing App `voice.create` job and bound through Agent presentation CAS. No producer voice handle is imported and no shared route changes implicitly. Covered Apps pass the same canonical client to the Agent Center factory to enable the journey. The retained `clientSubmissionId` carrier and recovery-expiry projection now also admit provider-persistent Cloud `voice-create`; use matching Runtime, SDK and Kit/native builds. This is an additive next-minor capability, staged without a package publication.

## Next minor — Native Integration carrier (0.x breaking change, development)

Weixin connection setup and put input may omit `displayName`; the matching Runtime derives a nonempty display only from the confirmed platform account. Nameless same-identity refresh preserves the current stored display and existing exact grants. Other adapters retain their required names. This input widening is a 0.x minor; upgrade SDK, Kit/native and Runtime together.

Upgrade Runtime, SDK, Kit and native builds together. Connection management now requires the closed `config` object for the selected adapter: MCP uses `config: { mcp: { endpoint } }`; Telegram uses `config: { telegram: {} }`. The old top-level `endpoint` is removed and rejected. Existing local connection records require a one-time explicit reconfiguration; the product does not migrate or retry them automatically.

The protected carrier adds scope-bound connection setup and the parameter-free `open-integrations` intent. Ordinary Apps declare only `integration.consume`; verified Home owns setup, credentials and permission management. Native messaging descriptors use `weixin`, `feishu`, `qq-official` and `onebot-v11`; an unavailable handler remains unavailable. Keep Integration call history separate from AI capability history, and never resend an `unconfirmed` write automatically.

## SDK 0.21.0 / Kit and native 0.18.0 — Estimated music notes (development)

Use the complete matching Runtime, SDK 0.21.0, Kit/native 0.18.0 and Rust carrier 0.10.0 package set. `music.transcribe` adds `note-events` without changing the existing three part meanings. The public input/profile/result parsers admit its typed value; older clients cannot project this new closed-set part. Basic Pitch's exact Windows CPU profile supports MIDI, timeline or both and reports unknown completeness unless the engine supplies stronger evidence.

The timeline uses original source frames with the captured range offset once. MIDI times are relative to that selected interval, using the declared 1 ms SMPTE encoding clock; its fixed note-on value and channels are encoding conventions, not measured dynamics or instrument identity. Preserve the original audio and both artifact references. Unsupported parts and ABC fail before publication; do not silently convert or omit outputs.

## 0.20.0 — Common Reasoning and protected App summaries (development)

Use SDK 0.20.0 with Kit and native package 0.17.0, Rust carrier 0.9.0 and the matching Runtime. Omitted reasoning now preserves the selected implementation default. Callers that require reasoning off must explicitly request `activation: disabled` and handle typed refusal when the selected target has no off mapping. Required effort includes `xhigh`; the protected App model accepts the common typed controls through `parameters.reasoning`.

The protected text contract carries authorized summary deltas and separate ordered summary items, plus Runtime-owned input support projections. Persist summaries separately from final text together with the unchanged opaque continuity. Replay returned items in order; do not edit summaries or opaque bytes. HIDDEN never exposes summary text. These are 0.x public type changes: upgrade the complete package set together.

## Next pre-1.0 hard cut — Image seeds

Image requests admit `-1` for randomness and `0..2147483647` for fixed seeds. Omission retains the committed default; zero stays fixed. Other negative values and overflowing batches fail before dispatch. Successful typed image artifacts carry nonnegative concrete seeds. The local stable-diffusion.cpp image dialect is v4; old Loadouts require explicit owner preparation and commitment of their bindings and options, with no automatic migration or legacy dialect.

Use matching Runtime, SDK, Kit and native packages. This narrows an input contract and is a pre-1.0 breaking change, not a compatible type widening; the development package versions have not been publicly released by this delivery.

## Next minor (compatible additions)

The matching SDK adds `validateNimiLocalAppSpeechAlignment`; Kit re-exports it only through its SDK contract seam for the Electron Host. This new public validator is a compatible next-minor export. It validates the closed product-text structure before permitting spoken `token` fields; raw token/credential projections remain forbidden.

Protected synthesized audio artifacts now retain the existing Runtime SpeechAlignment as a dedicated typed optional field. Matching Runtime, SDK, Kit and native builds are required; WORD results cannot silently lose timing. Zero milliseconds remain present, unknown units and malformed tokens fail closed, and raw credentials remain forbidden. This is a compatible public type widening staged for the next minor; this local development delivery does not publish a new package version.

Embedding requests add optional positive integer `dimensions` in the core AI client and protected `text-embed` spec. Use matching Runtime, SDK, Kit and native builds. The selected Runtime implementation admits the requested width; the first shortening group is OpenAI `text-embedding-3-small` and `text-embedding-3-large`. Omit the field for the captured native default. Unsupported compositions and out-of-range widths fail before execution. Returned vectors must match the input count and requested width, remain finite and include their Runtime-owned `spaceId`. Missing provider usage remains unspecified.

Protected music generation adds owned videoReference, and speech synthesis adds separate identityAudio/performanceAudio with exact transcript. Consume matching Runtime, Kit and native builds. Resource input profiles explicitly declare video mode and Driver speech limits; missing declarations fail closed. Reference-conditioned VoxCPM is currently supported by the Windows standard backend, without creating a reusable VoiceAsset.

Protected text steps accept nonempty App-owned initiation/continuation context
without a user-role message. Roles and content are unchanged; no filler turn is
inserted. Empty and opaque-only input, malformed tools, media placement and
capacity violations still fail. The narrow candidate API keeps its own contract.
Use matching SDK, native and Runtime builds; exact Driver support still applies.

The protected Local App text model and Vercel factory accept an explicit
`executionMode: 'sync'`. This uses the existing cancellable Scenario execute
carrier for tasks whose tools or strict schema are admitted only in SYNC. The
default remains STREAM. In SYNC, model events carry the complete ordered result
only after execution finishes; no automatic retry or mode switching occurs.
Tool loops, request controls and continuity storage remain caller-owned.

The Local App text binding accepts ordered system messages beyond the initial
prefix and preserves their role and position. It requires matching Runtime and
Kit native carrier builds. Exact Driver admission still decides support; an
unsupported ordered-system combination fails before dispatch. Message counts,
byte limits and the requirement for a user message are unchanged.

Ready text.generate effective selections may carry `textReplay` with exact accepted carrier kind/version/execution modes. Missing facts remain unconfirmed; an empty acceptedCarriers list means no acceptance. It is informational, and each inference still validates the captured request.

These package-local notes cover the App-facing changes relevant to the current
published baseline. They are not a complete reconstruction of older releases.

## 0.19.0: upgrading from 0.15.0

0.15.0 is the last SDK published before 0.19.0. SDK 0.16.0, 0.17.0, 0.18.0 and
0.18.1 were development numbers that never reached npm, so every section above
"0.15.0" applies when upgrading from 0.15.0, including those marked "next
minor". Use SDK 0.19.0 with Kit and its native package 0.16.0, Vercel adapter
0.3.0, Rust shell crates 0.8.0 and the matching Runtime. The Conversation work
fields and `conversation.listToolCalls` / `submitToolResult` described under
0.17.0 were replaced before 0.19.0 and need no migration from 0.15.0.

Account and Connector mutation replies can carry `auditDiagnostic` while the effect remains committed. Preserve that result and do not retry the mutation because its audit record failed. Connector inventory consumers can receive these diagnostics through `onAuditDiagnostic`. Local environment plans additionally accept `{ mediaCodec: true }` for the shared audio/video component; this selector excludes capability and candidate selectors and still requires explicit plan confirmation.

Required changes from 0.15.0:

- A custom standard-shell carrier implements the exact `activity` namespace,
  `agentWork`, `integration` and `agents.getIntroduction`, carries Integration
  call `targetDisplayName` and `accountLabel`, and carries Local-App media bytes
  as `Uint8Array` (0.16.0, 0.19.0 and next-minor sections). Kit 0.16.0 is the
  carrier that does this.
- Pass and read Local-App media bytes as `Uint8Array`; JSON `number[]`,
  `Float64Array` and `DataView` are rejected (Local-App media bytes).
- Adopt the typed `musicGeneration` result; the old prior-audio extension is
  rejected (0.16.0).
- LocalAgent references carry the required `agentBinding` and
  `activityAgentRef`. Persist a binding only to match a fresh
  `agents.listReferences()` result and use its fresh `agentHandle` (0.17.0,
  0.19.0).
- Declare `app.activity` before using `client.activity`, and register the
  `agent.work` declaration before using `agentWork` (0.16.0, 0.19.0).
- A host that signed in the retired Codex Connector implements the new
  connector auth acquisition host, and `deleteConnector()` callers or
  implementations use its result (ChatGPT plan sign-in).

## Typed text failures (next minor, development)

- `runNimiTextTurn`, `runNimiTextGenerate` and `streamNimiTextResponse` report
  a failure under the owner's typed `reasonCode`. Before, an error from the
  standard-shell carrier was reported under the carrier's transport category
  in `code`, so a Runtime refusal such as `ai-text-behavior-unsupported` read
  as `runtime-permission-denied`.
- `streamNimiTextResponse` rethrows an owner `NimiError` unchanged, keeping
  its `traceId`, `retryable`, `actionHint` and interruption. It creates a new
  `NimiError` only for other failures, and then keeps their `actionHint` and
  Runtime or Realm source.

## ChatGPT plan sign-in (next minor, development)

- The only browser-managed Connector profile is `openai_chatgpt_plan`, signed
  in with Sign in with ChatGPT: dynamic client registration, a loopback
  callback on `127.0.0.1`, PKCE with state and nonce, and ID-token
  verification against OpenAI's published keys. The Codex device-code profile
  and the `openai_codex` provider are removed; an existing `openai_codex`
  Connector stays listed only so it can be deleted, and every other use fails
  typed.
- `NimiConnectorAuthAcquisitionNativeHost` changes shape. `proxyHttp`
  carries only the `authorization_code_exchange` POST to the profile token URL
  and the `jwks` GET to the profile key URL, and never follows a redirect.
  `oauthTokenExchange` and `sleep` are removed, with the
  `NimiConnectorAuthAcquisitionTokenExchangeInput` and `...Result` types.
  Hosts add `startAuthorizationCallback(request, signal)`,
  `hostIdentifier()` and optional `crypto`, and keep `openExternalUrl`,
  `now` and `log`.
- `NimiManagedConnectorCredentialRuntime` also needs `getConnector`. It reads
  only the issued client ID and account label for an explicit sign-in again.
- The acquisition request is `{ profileId, connectorId?, label? }`; omit
  `connectorId` to create the Connector on the first sign-in. The pending state
  is `{ authorizationUrl, expiresInSeconds }`, and the result adds
  `accountLabel`. Failures throw `NimiConnectorAuthAcquisitionError` with a
  typed `code`: `AUTHORIZATION_DENIED`, `PLAN_USAGE_NOT_GRANTED`,
  `AUTHORIZATION_INVALID`, `REGISTRATION_UNAVAILABLE` or
  `BROWSER_UNAVAILABLE`.
- Connector projections add `accountLabel` from the Runtime
  `oauth_registration` projection. No token material crosses.
- Runtime renews the plan credential itself, and the SDK never refreshes it.
  An ended sign-in fails with `AI_CONNECTOR_CREDENTIAL_MISSING` and action hint
  `NIMI_CHATGPT_PLAN_REAUTHORIZE_ACTION_HINT`; a plan usage limit fails with
  `AI_PROVIDER_RATE_LIMITED` and `NIMI_CHATGPT_PLAN_MANAGE_USAGE_ACTION_HINT`.
  Use `nimiProviderUsesChatGPTPlan(provider)` to say near model choice that
  usage counts toward the plan, and link people to
  `NIMI_CHATGPT_PLAN_USAGE_URL`.
- `connectorInventory.deleteConnector()` resolves to `{ actionHint }` instead
  of `void`. `NIMI_CHATGPT_PLAN_REVOCATION_UNCONFIRMED_ACTION_HINT` means the
  Connector and its saved sign-in were deleted but OpenAI did not confirm the
  sign-out. Implementations of `NimiRuntimeConnectorInventoryClient` return the
  new result.

## Runtime maintenance mode (next minor, development)

- `ReasonCode.RUNTIME_STORED_DATA_UNSUPPORTED` (767) is new. Runtime returns
  it when an owner refused the stored data in the selected data root. In that
  state Runtime serves only its maintenance surface and leaves that root
  unchanged.
- The host-only `RuntimeServiceControlService.GetRuntimeServiceState` is new.
  It reports `RUNTIME_SERVICE_MODE_ORDINARY` or
  `RUNTIME_SERVICE_MODE_MAINTENANCE` with that reason. Ordinary Apps never
  reach it.
- `NimiProductControlActivation` adds `reasonCode: 'DATA_ROOT_NOT_EMPTY'` and
  `actionHint: 'choose_new_empty_root'`. Only the maintenance replacement
  returns them, because it accepts only an absent or empty folder. Exhaustive
  switches over these unions need the new cases.

## Loadout recipe context fit (next minor, development)

- `NimiLoadoutRecipe.recommendedOptions` is new and always present. It holds
  the options of the device recommendation: `defaultOptions`, plus the
  Driver's explicit context size when the model's own context capacity does
  not fit this device's memory.
- Recipe slots add optional `recommendedContextFit` for the recommended
  model, and offers add optional `contextFit`
  (`authoredContextSize`, `recommendedContextSize`, `recommendedOptions`).
  They are absent when a model has no context evidence or does not fit.
  Write `recommendedOptions` as given; do not build Driver option keys.
- Omitted context size still means the model's automatic capacity, and saved
  Loadouts are unchanged. Recipe fixtures typed as `NimiLoadoutRecipe` need
  the new `recommendedOptions` field.

## Local-App media bytes (next minor, development)

- Local-App media bytes are exact `Uint8Array` views on the standard shell:
  inline Job audio (`speech-transcribe` and `audio-separate` `audioSource`,
  `voice-create` `referenceAudio`), `NimiLocalAppScenarioArtifact.bytes`,
  artifact upload and read, Conversation attachment upload, artifact read and
  voice transcription. JSON `number[]` bytes, `Float64Array`, `DataView` and
  other views are rejected; there is no compatibility path. Pass the audio
  you already hold as a `Uint8Array` and read artifact bytes as one.
- The SDK sends a detached copy of the view's own byte range, so a view into a
  larger buffer does not carry that buffer across IPC and later writes do not
  change a submitted request. Size limits are unchanged.
- Custom standard-shell carriers must accept and return these fields as
  `Uint8Array`. `isNimiLocalAppByteView`, `copyNimiLocalAppBytes` and
  `exactNimiLocalAppBytes` are exported for that check. Realtime audio frames
  (up to 64 KiB) and text continuity carriers keep their current shape.
- Rebuild SDK, Kit and the native carrier together.

## Embedding space identity (next minor, development)

- Direct `embedText` now returns the required Runtime-issued `spaceId` beside
  `embeddings` and rejects a result without a valid space ID. Indexing callers
  must keep this ID with each vector set and rebuild or isolate an index when
  the space changes; equal dimensions alone do not make vectors comparable.
- Typed result fixtures must add `spaceId`. The protected Local App carrier
  already included it; Kit's public result type now reflects that existing
  wire value.

## Shared Agent introduction (next minor, development)

- Add `agents.getIntroduction({ agentHandle })` under `agent.local` for every
  covered App, including Home. Rebuild Runtime, SDK, Kit and native carriers
  together; custom standard-shell implementations must supply this method.
- The result contains optional display facts and safe static media, without
  source identity. Source detail is not an App-side substitute for this call.
- Kit exports the shared introduction reader, display mapping and component.
  Home and Zhiyu now use the same projection; no Conversation is opened or
  generated to read the introduction.

## 0.19.0 — Integration and independent Agent work (development)

- Replace `conversation.send({ work })`, `conversation.listToolCalls` and
  `conversation.submitToolResult` with `agentWork.listReferences`, `start`,
  `get`, `status`, `listToolCalls`, `submitToolResult`, `cancel` and `subscribe`.
  Work uses an execution ID, never a Conversation anchor. The old fields and
  methods are rejected. Register the `agent.work` declaration and use fresh
  business Agent references after a real session change; work does not confer
  access to chat history.
- Add `integration` typed discovery, calls, provider and management methods.
  `invoke` returns an accepted call; query that call until its actual outcome,
  and cancel it when the consumer stops. An unconfirmed write must not be
  resent. Management remains restricted to the trusted Home owner.
- Integration call projections include `targetDisplayName` and `accountLabel`
  alongside the captured consumer name, timestamps and call ID. Empty display
  fields mean the name was not recorded; consumers must not replace historical
  attribution with a currently selected connection. Custom carriers and test
  fixtures must include both string fields.
- Agent references add required `activityAgentRef`, an account-scoped display
  correlation for Activity filters. It is never an Agent selector or permission.
- Upgrade Runtime, SDK 0.19, Kit/native npm 0.16 and Rust carriers 0.8 together.
  These local candidate versions do not claim public publication or product acceptance.

## 0.18.1 (development)

- Keep observing the Runtime activity-open stream while Desktop launches the
  source App. Source confirmation or the Runtime deadline can now finish the
  operation even if the launch acknowledgement remains pending; a launch result
  alone still never proves the source object opened. No API change.

## 0.18.0 (development)

- Add optional `conversation.interruptTurn({ expectedTurnId })`. Runtime atomically
  refuses `AGENT_TURN_NOT_ACTIVE` when that turn is no longer active, preserving
  any newer work from another App. Work-item stop controls should pass their
  recorded turn ID and refresh the snapshot on rejection. Omitting the field
  retains explicit current-Conversation interruption. Upgrade SDK 0.18, Kit and
  matching native 0.15 together before using the field.

## 0.17.0 (development)

- Breaking (0.x minor): LocalAgent references add the required `agentBinding`.
  Persist it only to match a fresh `agents.listReferences()` result after reopen;
  continue to use its fresh `agentHandle` for every operation. Bindings differ
  between registered Apps and accounts and never grant access.
- `conversation.send` accepts optional `work: { workId, instructions, sources,
  tools }`. Sources contain `sourceId`, `title`, `content`; tools contain `name`,
  `description`, `inputSchemaJson`. Runtime owns the selected LocalAgent's
  bounded tool loop and final Conversation commit. Poll
  `conversation.listToolCalls({ agentHandle, conversationAnchorId, turnId })`
  while the turn runs; dispatch each returned `callId` once and submit
  `{ ...scope, callId, resultJson, isError }` with `submitToolResult`.
  Only the initiating current session may receive or complete these calls.
  Never replay effects after reconnect or an indeterminate submission.
- Custom standard-shell implementations must add both Conversation methods.
  Upgrade SDK, Kit 0.14 and its matching native carrier together. Work is
  bounded to 64 KiB, 16 sources/tools, eight rounds and 32 KiB per tool result;
  interruption, expired sessions and invalid or incomplete batches fail closed.

## 0.16.0 (development)

- Add the synchronous `text-decide` execute variant (`NimiLocalAppTextDecideSpec`,
  `NimiLocalAppTextDecideResult`) with exact validation of the submitted questions
  and returned probability distributions. `ai.scenario.execute(spec, options)` now
  accepts `{ signal, timeoutMs }` for every variant: an abort settles as
  `OPERATION_ABORTED`, an elapsed deadline as `OPERATION_TIMEOUT`, and neither
  projects a late result. Add `AI_INPUT_LIMIT_EXCEEDED` and carrier helpers
  (`validateNimiLocalAppTextDecideShellSpec`, `validateNimiLocalAppTextDecideOutput`,
  `nimiLocalAppTextDecideSpecFromShell`). Host shells receive the carrier spec, whose
  JSON content is the SDK's `JSON.stringify` text. New exports (minor); update
  Runtime, SDK, Kit and the native carrier as one cohort.

- Add typed `audio.voice.convert` Local App spec and conversion projection with
  exact source/target identity checks, nested target reference ranges, the
  reported length relation (`EXACT` or `MODEL_FRAME_ROUNDING`) and duration
  delta. Canonical audio preparation may now name an explicit channel mode
  (`PRESERVE`, `MONO_TO_STEREO`, `STEREO_TO_MONO`) alongside the target sample
  rate; this is the only sanctioned rate or channel change. New exports (minor).

- Extend the protected `audio.separate` projection with owned-artifact sources
  and instrument parts (`DRUMS`, `BASS`, `OTHER`) beside vocals and background.
  Submission identity (`clientSubmissionId`) stays rejected for separation.

- Preserve asset-stream cancellation before the first chunk and during a pending
  read. Each returned body has one consumer; call its iterator's `return()` when
  abandoning an opened read, including after an App-level metadata mismatch.
  Update Kit with the corresponding native-stream close forwarding fix.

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

- Add `clientSubmissionId` to protected music Job submit options and
  `ai.scenarioJobs.lookupSubmission(id)` to recover a lost submission response
  without resubmitting. Runtime binds the full request to the current account
  and registered App, rejects conflicting reuse, and persists that binding
  with the Job. This minor widening requires matching Kit/native and Runtime;
  terminal music Jobs carrying this identity expose `recoveryExpiresAt` and
  retain the Job and actual outputs for 24 hours. Canonical audio uploads now
  require an `expiresAt` result from the matching Runtime. New work fails with
  `AI_MUSIC_RECOVERY_CAPACITY_EXCEEDED` when the 1024-record, 16-GiB temporary
  budget or disk headroom is exhausted; reads do not renew either lifetime.

- Add canonical audio preparation to the existing protected artifact upload.
  Apps may supply inline audio or an owned App asset / canonical artifact
  reference, receive measured sample-rate, channel, frame-count and duration
  facts, and use artifact adoption for results larger than the inline limit.
  Reference carriers require `audioPreparation: { profile: 'canonical-pcm-v1' }`;
  explicit resampling requires an already canonical WAV source. Basic inline
  uploads retain their existing size and MIME semantics.
- Export the finite upload carrier validators and audio input/result types.
  This compatible public API widening requires a minor release and matching
  Runtime plus Kit/native delivery. Source builds do not make older published
  packages support these inputs. Job retention and music model capabilities
  are separate changes, not implied by audio preparation.

- Breaking (0.x minor): the host-injected local-app `standardShell` now requires
  an exact `activity` namespace (`put`, `list`, `subscribe`, `markRead`, `open`,
  `openRequests.subscribe/complete`). Pair this SDK only with Kit 0.12.0 and the
  matching Runtime; custom carriers must implement the namespace and carry
  publisher `data` as opaque `dataJson` text.
- Add `client.activity` for the `app.activity` App Access domain: publish or
  update revisioned activity and todos in the App's own partition, list with
  baseline paging, subscribe to account changes, mark the displayed revision
  read, open a record's source object, and register `onOpenRequest` to confirm
  navigation in the source App. Only the handler's confirmation yields `opened`;
  a Host whose Desktop launch or focus fails still waits
  `NIMI_APP_ACTIVITY_LAUNCH_FAILURE_GRACE_MS` for a running source's confirmation.
- Add `createNimiAppActivityView` and `NimiAppActivityMergeState`: a filtered
  projection that merges pages and changes by the highest change sequence,
  keeps removed or filtered-out ids from resurrecting, and recovers every ended
  subscription with a fresh listing baseline, immediately clearing the prior
  session's records and rejecting its in-flight pages. It never marks anything read.
  Listing pauses after `maxRecords` records per step: the snapshot then reports
  `hasMore: true` and `complete: false`, and `loadMore()` continues the same
  baseline.
- Declare `app.activity` in `nimi.app.yaml` `app_access` before using the
  client; undeclared calls fail closed.

## 0.15.0

Published as SDK 0.15.0 with Kit and its native packages 0.11.0 and Rust shell
crates 0.6.0. These notes were drafted as 0.14.0; SDK 0.14.0, Kit/native 0.10.0
and Vercel adapter 0.2.0 named below were never published.

- Preserve multiline transcription text through Local App Job projections,
  including empty pending/no-speech content, without relaxing metadata or NUL
  validation.

- Raise annotation capacity to 512 KiB input, 65536 tokens and a 16 MiB result
  without splitting the caller's document. The matching Runtime also admits
  DeepSeek V4 JSON-object generation through the existing App text interface.

- Add the Local `text-annotate` Job and immutable `textAnnotation` result:
  batch source documents, Unicode scalar token offsets, POS/dependency labels,
  head indices and sentence spans. Requires the matching Runtime and Kit/native
  candidate; older 0.14.0 development tarballs do not contain this addition.

- Add the Local `audio-separate` Job and paired `audioSeparation` artifact
  identities. Large output uses the existing owned artifact adoption and App
  asset streams. The initial Runtime Driver is HTDemucs; read its documented
  duration/input limits before composing long media.

- Carry typed speech transcription through Local App jobs, Runtime scenario
  adapters and generation results. Preserve original text, detected language,
  actual alignment units and explicit no-speech results. See the package README
  for resource limits, supported controls and chunk offsets.
- Requires matching Runtime, Kit/native 0.10.0 and Rust shell crates 0.6.0.
  Custom carriers must preserve the optional `transcription` projection. Empty
  no-speech text is valid only with the explicit typed no-speech result; an
  empty inference response is not success. `transcriptionText` remains derived
  from the same result for existing text-only consumers.
- These are local development package versions. Publication is a separate step
  after consumer acceptance. Vercel adapter 0.2.0 updates its SDK peer to 0.14.0;
  its text model behavior is unchanged.

## 0.13.0

- Local App model turns accept ordered user text and image URL/artifact parts.
  Use `filePart` with HTTP(S) image URLs or upload local image bytes through
  `client.ai.artifacts.upload` and pass an `artifact-ref`. Inline data URLs,
  file paths, non-image media and media in assistant/system messages are not
  admitted by this binding. The narrow text-candidate API is unchanged.
- This widens the public Local App contract and requires Kit/native 0.9.0,
  Rust shell crates 0.5.0 and the matching Runtime. Custom carriers must retain
  optional user `parts`; older carriers cannot provide image support.
- The Vercel AI SDK 6 adapter uses the independent
  `@nimiplatform/sdk-adapter-vercel-ai` 0.1.0 package. Its Local App factory
  preserves tool loops and opaque continuity through framework message history.
- Include the public App integration guide and these migration notes in the
  npm package, so consumers can discover the supported surfaces without a
  Nimi source checkout.

## 0.12.0

- Add `createNimiLocalAppTextModel` from `@nimiplatform/sdk/ai` over the protected
  App text client. Requires Kit/native 0.8.0 and the matching Runtime contract.
- Support function tools, ordered output/ToolCall/ToolResult transcript, tool
  choice and structured response formats for this text-only Local App input.
- Preserve opaque reasoning continuity through stream events and later turns.
  Custom collectors must retain its order and bytes without exposing it as
  display reasoning; use the standard collector when no custom one is needed.
- `generateText` collects one cancellable stream. Neither it nor `streamText`
  executes App tools or owns a multi-step workflow. Update exhaustive event
  handling for complete tool calls, continuity and the required item indices.
- App AIConfig selects an eligible execution configuration. Unsupported input,
  interrupted streams and incomplete output remain explicit failures.

See the [0.12.0 source tag](https://github.com/nimiplatform/nimi/tree/sdk/v0.12.0)
and the installed declaration files for the exact versioned API.
