# Talk with a companion in real time

Use `AgentRealtimeEntry` to let a user choose a companion, start microphone capture and interrupt a spoken reply. Supply the current App's `agentRealtime` client and a host media adapter. For playback of a saved conversation message, see [Chat](../chat/README.md).

## Public Surfaces

- `@nimiplatform/kit/features/agent-realtime`
- `@nimiplatform/kit/features/agent-realtime/headless`
- `@nimiplatform/kit/features/agent-realtime/ui`
- `@nimiplatform/kit/features/agent-realtime/types`

## Entry and Session Behavior

Pass the following inputs to `AgentRealtimeEntry`.

- A formal App client narrowed to `agents` and `agentRealtime`
- An optional Host-supplied `initialAgentHandle`
- An optional Runtime-issued conversation anchor
- A proposed input format (actual capture uses the negotiated tuple returned by Runtime)
- A Host media-mechanics port

If you omit `initialAgentHandle`, the entry lists references for the current session and waits for the user to select one. It tracks input pressure, errors, output and session changes through the headless session. Reuse the existing SDK client.

## Browser and Electron Media Port

Use `createBrowserAgentRealtimeHostMediaPort()` in a browser or Electron renderer. The adapter handles local capture and playback.

- Calls `getUserMedia` only after an explicit `requestCapture` action.
- Owns OS microphone state, PCM framing, device-loss cleanup, Web Audio scheduling, and physical playback.
- Remains strictly a media adapter—it never synthesizes capability declarations, coverage, App availability, product results, or Runtime error state.

## Output Playback and Interruption

Use matching Runtime, SDK, Kit and native builds to verify session closure.

In manual mode, call `stopCapture()` only when the user submits the utterance. Kit releases the microphone, checks the outstanding frame acknowledgement and sends buffered audio in order before committing. If a custom Host queues PCM, its capture handle's `stop(takePending)` must pass each unsent frame to the supplied callback before resolving. With no callback, discard buffered input. Closing during release discards the utterance. Device loss, overflow, rejected frames and blocked input close the affected manual session. Start another capture only after the user chooses to reconnect.

Runtime can finish generating an output track before local audio finishes playing. The Host media adapter's `finishOutputTrack` promise settles only after queued audio drains (or when interruption or session close releases it). Until then, Kit keeps the output track interruptible without blocking incoming Runtime events.

The shared entry streams the latest Runtime-projected reply text as it arrives, including when audio is unavailable or suppressed by the Runtime presentation owner. Final text replaces streaming deltas for that track, while any result continuation stays beside the earlier reply. Kit never parses private tool syntax or infers whether an intention was accepted.

- **`interruptOutput`**: Returns `null` when it only stops remaining local playback; otherwise, it returns the Runtime operation result.
- **Agent-turn interruption**: Explicit turn interruption always dispatches to Runtime against the original output request. Because a completed native response may only represent a private intention step, the user turn remains active through its result continuation.
- **Session close**: Closing explicitly interrupts any unfinished owned turn (even before an output track exists) while preserving committed intentions. Capture stopped solely due to closing is discarded rather than submitted.
- **Unconfirmed close**: A failed remote Close retains its original scope and reports `closeUnconfirmed`. Explicit retry reuses that scope, and opening a replacement session is blocked until closure of the original scope is confirmed. An unavailable old scope or lost reply is not treated as success. If retry still cannot confirm closure, stop the App in Nimi Home to release its protected session. Local input and playback remain stopped, and a Runtime terminal failure is preserved as failed.
- **Interrupted opening or observation**: Close during Open waits for the issued scope and closes it through the same confirmation path. When an event stream fails or ends, or a subscription fails, its owned scope is also closed; if cleanup fails, the scope is preserved for Retry Close. The original observation error remains visible.
- **Component updates**: Equal audio values and updated callbacks preserve the current session. Changing the Agent or actual media configuration waits for the prior session's Close first; if Close fails, Retry Close remains available for that session before switching. Each capture owns its in-flight frame gate, so a previous capture's late response cannot interfere with a new one.

## Ownership Boundary

The Runtime client remains the sole owner of negotiated media, transient pressure, speech, transcript, output-track, lifecycle, and terminal state. Kit forwards bounded PCM output to the Host and never exposes provider/model/route metadata, decoder clocks, visemes, mouth parameters, raw identities, or private Runtime ingress. Output interruption mutates the Agent turn only when the caller explicitly passes that SDK intent.
