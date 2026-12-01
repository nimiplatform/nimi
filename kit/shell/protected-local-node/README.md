# nimi-shell-protected-local-node

Host-only Node-API projection of the shared Nimi protected carrier for Electron
main processes.

Starting in 0.19.2, the public macOS native package supports both the production Local
App service and explicitly Desktop-supervised installed Apps in a source Runtime
environment. Installed Apps keep this package in their own payload; Desktop
provides only the exact source Runtime observation. Native peer verification and
Runtime-owned installed-source/session admission remain required. A failed check
never selects another Runtime profile, and production Desktop control is unchanged.

On macOS, building the App npm package writes only to the Kit build and package directories. Desktop stages the source-development App Supervisor during its own native preparation. Stop the source Home before preparing an updated supervisor. An identical binary can be prepared while Home is running.

For Host diagnostics, setting `NIMI_PROTECTED_LOCAL_DIAGNOSTICS=1` writes the exact
admitted control-invalidation reason and any available numeric gRPC status to stderr.
It does not log status messages or other error metadata.

The 0.19 production candidate builds the public Windows npm artifact for the
formal Runtime service and its Platform-signed complete-product inventory.
The admitted Platform public key is sealed into that carrier; an absent key
refuses the build. The release workflow does not substitute a D2 artifact.

The previously published 0.18.1 Windows artifact uses the separate
`windows-source-local-development` Cargo feature for D2 Runtime. Existing D2
projects retain their explicit dependency combination. Its process, App Access,
and source-admission checks remain distinct from formal service admission.

The addon exposes exact Local App operations:

- Session status, same-scope renewal, and explicit Host-private rebind
- App AIConfig reads and revision-checked configuration
- Narrow text candidate generation, and model turns with tools, structured
  output, ordered continuity, and user image parts
- Realm world-core list and create
- App storage read, write, and remove
- Session-scoped Agent reference listing
- Independent `agentWork` references, bounded execution, status, result,
  ordered events, and single tool-result handoff without Conversation access
- Fixed Integration discovery, call, provider, and trusted-management operations
  (provider polls have a 25-second maximum and never become a workflow owner)
- Typed Conversation open, send, attachments, interrupt, snapshot, and stream lifecycle
- Source-contract message reads with a bounded navigation window, independent read watermark, and exact canonical quotation selectors and projections; these require matching Runtime, SDK, Kit and rebuilt native packages.
- App-owned Artifact upload and reads
- Bounded `agent.local` embodiment snapshot and ordered stream lifecycle
- App activity put, list, change subscription, mark-read, source open, and the
  source App's open-request subscription and completion, with streams pulled
  through `localAppRealtimeStreamNext` / `Close` (the source-open stream's
  Host-private open request id stays in the Electron main process)
- Shared LocalAgent-subsystem AIConfig read and overwrite
- Agent autonomy snapshot/update and presentation snapshot/commit with independent revision CAS

Runtime derives the App AIConfig owner and every Agent authority input from the
authenticated Local App process binding. Agent operations accept only opaque
session-scoped handles and typed configuration inputs. The shared AIConfig
surface carries no Agent handle, while presentation commit returns the bounded
previous profile needed for restore. Image model inputs use HTTP(S) URLs or
owned Artifact references, not inline data URLs or local paths. Runtime checks
the current protected App owner before reading an Artifact. These are exact
purpose-specific methods, never a generic Runtime or messaging proxy.
Embodiment results carry only Runtime-owned activity, emotion, semantic
posture, provenance, and bounded voice-timing correlation; renderer motion,
lipsync, audio clock, replay, and backend diagnostics are not native exports.

For Nimi Desktop, it additionally exposes generated first-party product families:

- `desktopMachineProductUnary` and `desktopMachineProductStreamOpen`
- `desktopAccountProductUnary` and `desktopAccountProductStreamOpen`
- Request-keyed `desktopFirstPartyProductUnaryCancel` for active machine, account, and bundled Avatar unary work
- Internal `desktopFirstPartyProductUnaryRelease` cleanup after the Node promise has observed completion
- Shared opaque `desktopFirstPartyProductStreamNext` / `Close` lifecycle calls

Each method is converted to the generated profile-and-kind-specific native enum
before the verified channel opens. Machine and account profile markers are fixed
by the named native entrypoint; renderer input cannot select them. Unrelated,
wrong-profile, and wrong-kind Runtime methods fail closed.

Every call returns either `{ status: "ok", value }` or
`{ status: "error", reasonCode, retryable, reasonMetadata? }`. Error metadata is
a bounded allowlisted diagnostic projection; unclassified bare gRPC failures carry
the numeric `grpc_status_code` without exposing the status message. The addon has no arbitrary Runtime
proxy and never returns an endpoint, token, principal, record, permission decision, launch,
process, session proof, account identifier, or Runtime boot epoch.
