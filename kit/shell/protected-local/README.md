# Protected local Runtime transport

This Rust crate connects Nimi hosts on Windows and macOS to Runtime. If you are building a native Electron App, start with the [Electron host](../electron/README.md). Read this guide to diagnose native admission, process verification or a transport failure.

## Choose the connection

- Desktop control supports account operations, Developer Mode, product controls and the specific Runtime requests used by Home.
- The Local App connection supports verified third-party Apps. It checks the active profile's endpoint and live Runtime process, sends an empty `OpenLocalAppSession` request, and keeps the process, channel and Runtime boot epoch private.

Production uses the installed service. Source development uses a per-user Runtime with current-user pipes or sockets. Both offer the two connections above.

## Verify the platform and profile

On macOS, the trust boundary relies on the fixed root-owned Runtime path and socket,
`LOCAL_PEERTOKEN` / `LOCAL_PEERPID`, exact PID/EUID/start and exit/exec liveness, and
strict SecCode validation. Installed builds use the fixed service with the compiled Team ID,
Apple trust anchor, Developer ID and notarization requirements. Source development
uses the interactive user's supervised Runtime and its per-user socket.

Windows source D2 derives owner-only named-pipe endpoints from the current OS
user, binds the pipe server to Desktop's exact child Runtime process, and keeps
production service, installer, signing, and update trust unchanged outside that
feature. Native profile choice adds no App access or reason semantics.

The published macOS Local App carrier also supports installed Apps supervised
by a source-development Home. It consumes the Host's exact Runtime executable
observation, derives the current user's fixed local-App socket, and runs the same
per-user native peer checks as the development carrier. The Host strips workspace
carrier overrides, so the App continues to load its admitted package bytes.
A missing observation defaults to the production Local App profile; an invalid
observation or mismatched peer fails closed without a production/source fallback.
This does not redirect production Desktop control or bypass Runtime's independent
installed-source, session, or App Access admission.

Windows production unsigned Beta uses the compiled Platform product public key
to authenticate the installed Home and Runtime inventory in the
fixed administrative non-reparse Program Files product tree. The native carrier
retains the exact live SCM Runtime process and locked executable, verifies all
inventory bytes and ACLs, then opens the protected channel. Runtime independently
admits the matching Home product release and source revision while retaining its
fixed service SID, session, and protected-data custody checks. An unsigned PE or
development certificate carries no product identity. The Host-only updater query
has no arguments and returns the fixed admitted helper and public-key projection;
it never replaces code, selects a release, or controls the service.

## Local App operations

Local App operations include session status, three
protected principal-partitioned JSON storage operations, exact WorldCore
list/create, the selected RuntimeAgent conversation operations, bounded
Runtime-selected foreground text candidates, owner-free whole-object App
AIConfig get/overwrite, shared LocalAgent-subsystem AIConfig get/overwrite,
Agent autonomy snapshot/update, and Agent presentation snapshot/commit.
Runtime derives both AIConfig owners from the protected Local App session. The
shared Agent AIConfig surface carries no individual Agent handle; autonomy and
presentation accept only an opaque session-scoped handle and independent
revision CAS. Presentation commit projects the previous profile needed for
restore. Exact App-owned Artifact upload and read operations retain Runtime's
ownership, size, and lifetime checks; they do not expose arbitrary local paths
or unscoped Artifact access. AI profile mutation is not exposed. The
[native package guide](../protected-local-node/README.md) describes the public
carrier and its target profiles; consuming a source-only contract requires the
matching Runtime, SDK, Kit, and native builds.

### Tasks and integrations

Independent `agent.work` requests use business Agent references, execution IDs,
ordered bounded events, and tool-result handoff. No work input or tool result is
accepted by Conversation. Fixed Integration methods carry dynamic descriptors
and operation data while Runtime retains identity, resource permission, and
credential custody. The native boundary exposes no dynamic Runtime method
selector; Home management is revalidated by its protected Runtime owner.

### Displaying a selected companion

The `agent.local` operation `RequestLocalAppDisplay` lets a sender prepare a
receiver selection. The user confirms the exact receiver before Runtime
permits it to obtain materials. A cold receiver can require a Desktop launch.
Only Runtime can resolve that pending request to an installed or development
registration. An open process does not establish visibility.

A receiver uses its own protected session with `agent.embodiment` and
`ReceiveLocalAppDisplay`. It polls for an assignment, reads the selected body
and optional motion, then activates or rejects that assignment. Every read
checks the display identifier and current work. Runtime limits each response
to 1 MiB. Automatic speech also requires current playback eligibility and
the matching voice identifier. A receiver must stop its media when hidden,
muted or released. Revocation prevents future reads. A recipient can retain
bytes already disclosed.

The display permission grants no Agent listing, message, attachment, memory
or configuration operations. Apps needing those use their separately admitted
operations. The `agent.local` snapshot and ordered subscription remain available
for activity, emotion, semantic posture and voice timing.

### Activity and opening the source App

The `app.activity` operations carry `RuntimeAppActivityService` put, list,
change subscription, mark-read, source open, and the source App's open-request
subscription and completion. Records project Runtime's trusted source, user
view, and change sequence; publisher `dataJson` stays opaque text. The source
open stream yields at most one Host-private open request id, consumed by the
Kit Host for the Desktop launch and never forwarded to renderer code, followed
by the typed Runtime result; dropping the stream cancels the pending request.
Unknown enums or missing Runtime messages fail closed as untrusted.

### Deadlines and cancellation

Synchronous Scenario execution carries the caller deadline as the call's
`grpc-timeout` and a local timer (at most 120 seconds); its expiry is the typed
`timeout` reason and never drops the cached App session. The text-decide variant
is validated against the public bounds before transport, keeps JSON content as
the caller's text, and its answers must match the submitted questions exactly.
The Node binding cancels one call by its Host-generated identity and bounds the
outstanding identities.

## What stays private

The crate never exposes a generic method-id/bytes proxy, endpoint, credential,
portable session proof, principal, record, grant, launch lease, process tuple,
account identity, or Runtime boot epoch. Runtime independently admits each
local-development or verified-installed source and binds the exact
Desktop-launched process before opening a Local App session. Carrier selection
does not replace package verification or convert one source's admission into
another's. Linux remains compile-only and fails closed until its native trust
carrier is admitted.
