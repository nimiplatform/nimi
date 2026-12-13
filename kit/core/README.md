# Kit Core

Reuse framework-independent utilities in App code, workers or UI adapters. Supply App-specific storage, credentials and network access through the appropriate clients. These modules have no CSS or React hooks.

## Pick a subpath

Append the subpath to `@nimiplatform/kit/core/` as in `@nimiplatform/kit/core/audio`.

| Task | Entry and behavior |
| --- | --- |
| Keep navigation in one window | `navigation` exports `createNimiNavigation` with typed destinations, immutable snapshots, push, replace, back and forward. It supports one pending leave policy, explicit reset or disposal and up to 100 history entries. |
| Register shortcuts | `app-commands` exports `createNimiAppCommandSet`. Avoid the reserved `nimi.` prefix. Duplicate IDs, conflicting shortcuts and unknown references are rejected. |
| Parse a Desktop open request | `desktop-open` supplies `parseNimiDesktopOpenIntentEnvelope` and `composeNimiDesktopOpenIntentEnvelope`. |
| Store and compare JSON | `storage-json` offers renderer helpers. `json-value` exposes `jsonValuesEqual` for structural comparisons. |
| Store App records | `app-record-storage` uses an injected asset client. Each ID publishes atomically, with a 16 MiB document limit. Listings can change while you read them. Your App controls schema, retention and which IDs to remove. |
| Preview private media | `app-asset-media` reads through a supplied asset reader and creates a revocable Blob URL without exposing a file path. Your App supplies download controls. |
| Read, mix or export PCM | [`audio`](#canonical-audio) supports windowed reads, waveforms, mixing and streaming WAV output. |
| Detect the environment or coordinate reconnects | `shell-mode`, `oauth` and `offline-coordinator` let the App supply the actual host and connectivity state. |
| Display notifications | `notifications` covers filters, badges and action eligibility. |
| Inspect known capabilities | `runtime-capabilities` exports `CANONICAL_CAPABILITY_CATALOG`, `CANONICAL_CAPABILITY_IDS` and `CANONICAL_CAPABILITY_DEFERRED` from `config/platform-canonical-capability-catalog.yaml`. A listing alone cannot establish model readiness. |
| Share SDK types within Kit | `sdk-contract` exposes the SDK types and helpers available to Kit modules. |
| Work with OpenAI-compatible messages | `openai-compat` supplies codecs and normalizes usage, finish reasons and error envelopes for the loopback bridge. |

## Canonical Audio

- **Header inspection (`inspectCanonicalWav`)**: Validates RIFF chunks, `float32` format, `fact` frames, and complete byte extent. Note that this is a header check only—it does not perform a full finite-sample scan or grant Runtime artifact authorization.
- **Windowed frame reading (`readPcmFrames`)**: Verifies each requested window. Implement `PcmByteSource.read` using protected asset byte ranges, and verify the returned SHA, byte size, and MIME type against the pinned asset on every call. The WAV reader maintains a bounded 1 MiB read-ahead per source with at most one in-flight source read, while PCM processing operates on blocks of at most 16,384 frames. This avoids repeating full-asset integrity checks on every small DSP block without dropping validation or allocating a full-song buffer.
- **Waveforms & mixing (`buildPcmWaveform`, `mixPcmBlock`)**: `buildPcmWaveform` outputs at most 65,536 min/max bins. `mixPcmBlock` combines up to 8 pre-aligned blocks within the same sample-rate and channel domain (the consuming App positions tracks and requests explicit resampled derivatives from Runtime when needed). Over-range peaks are reported rather than silently clipped.
- **Streaming encode (`encodePcmWav`)**: Pipe `encodePcmWav` into an atomic streamed asset write; missing frames, extra frames, or cancellation must never produce a saved version.

### Worker Integration

Bundle a dedicated Worker in the consuming App:

```ts
import { executePcmWorkerRequest, pcmWorkerReplyTransfers } from '@nimiplatform/kit/core/audio';
self.onmessage = event => {
  const reply = executePcmWorkerRequest(event.data);
  self.postMessage(reply, { transfer: pcmWorkerReplyTransfers(reply) });
};
```

Pass the Worker to `createPcmWorkerClient`, `await` each block, and call `close()` in a `finally` block:

- Sample buffers are transferred to the Worker and must not be reused by the caller.
- Each client processes one request at a time and terminates upon cancellation, failure, or a 30-second per-block deadline.
- The audio module opens no files, selects no models, and owns no project state. Successful PCM operations do not certify synthesis or listening quality.

## Verification

- `pnpm --filter @nimiplatform/kit build`
- `pnpm check:nimi-kit`
