# Native bindings for Electron main

Use `@nimiplatform/kit/shell/electron/main` in the App. It loads this Node-API binding to reach the [native Runtime transport](../protected-local/README.md). For renderer UI, use [the renderer bridge](../renderer/README.md).

## Platform & Build Profiles

Check the active host and package together before investigating individual RPC calls.

- On [macOS arm64](npm/darwin-arm64/README.md), a published App uses the binary in its own payload. A source-development Home can supervise an installed App by supplying an exact Runtime process observation. Native peer verification and Runtime admission still apply. If verification fails, the host cannot switch profiles to recover. Stop source Home before updating the supervisor binary. Desktop stages the supervisor separately from the Kit build.
- On [Windows x64](npm/win32-x64/README.md), production uses the Windows Runtime service and signed product inventory. Building the production carrier requires the Platform public key. Local development uses the separate `windows-source-local-development` Cargo feature and its own process and source checks.
- For diagnostics, set `NIMI_PROTECTED_LOCAL_DIAGNOSTICS=1`. The binding writes the control-invalidation reason and available numeric gRPC status to stderr without sensitive metadata or status messages.

## Operations for a Local App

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
- `localAppDisplayRequest` for `agent.local` display selection and confirmation
- `localAppDisplayReceive` for target-scoped `agent.embodiment` polling,
  material reads, activation, visibility, mute and release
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
Display reads return the work revision as a decimal string and at most 1 MiB
of data as standard base64. Electron decodes the data into a byte array before
returning it to the App. The optional `signals` field contains the current
embodiment snapshot. It does not convey the authority to read a conversation.
Receiver code owns rendering, playback position and lip sync.

## Additional operations for Nimi Desktop

- `desktopMachineProductUnary` and `desktopMachineProductStreamOpen`
- `desktopAccountProductUnary` and `desktopAccountProductStreamOpen`
- Request-keyed `desktopFirstPartyProductUnaryCancel` for active machine, account, and bundled Zhiyu unary work
- Internal `desktopFirstPartyProductUnaryRelease` cleanup after the Node promise has observed completion
- Shared opaque `desktopFirstPartyProductStreamNext` / `Close` lifecycle calls

Each method is converted to the generated profile-and-kind-specific native enum
before the verified channel opens. Machine and account profile markers are fixed
by the named native entrypoint; renderer input cannot select them. Unrelated,
wrong-profile, and wrong-kind Runtime methods fail closed.

## Read a result

Every call returns either `{ status: "ok", value }` or
`{ status: "error", reasonCode, retryable, reasonMetadata? }`. Error metadata is
a bounded allowlisted diagnostic projection; unclassified bare gRPC failures carry
the numeric `grpc_status_code` without exposing the status message. The addon has no arbitrary Runtime
proxy and never returns an endpoint, token, principal, record, permission decision, launch,
process, session proof, account identifier, or Runtime boot epoch.
