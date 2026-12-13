# Create a voice and use it for speech

To narrate a passage with a built-in voice, use a preset ID in a `speech-synthesize` job (`audio.synthesize`). For a custom narrator, first use `voice.create` with a description or reference recording. Save the resulting `voiceAssetId` and check that the voice is active and compatible with the synthesis model before using it again.

## Voice Creation Sources

On the wire (`proto/runtime/v1/voice.proto`), `VoiceCreationSource` defines two creation modes:

| Wire Enum (`VoiceCreationSource`) | SDK `creationSource` | Required Inputs | Typical Use Case |
| --- | --- | --- | --- |
| `VOICE_CREATION_SOURCE_TEXT_DESCRIPTION` | `'text-description'` | `instructionText`, `previewText`, `language`, `preferredName` | Designing a new voice timbre from natural language |
| `VOICE_CREATION_SOURCE_REFERENCE_AUDIO` | `'reference-audio'` | Uploaded reference audio artifact (`inputs`), `preferredName`, `languageHints`, `text` (`""` when no transcript is supplied) | Cloning a voice from a reference recording |

Created `VoiceAsset` records track `persistence` (`PROVIDER_PERSISTENT` or `SESSION_EPHEMERAL`), `status` (`ACTIVE`, `EXPIRED`, `DELETED`, or `FAILED`), and provider/model compatibility (`model_id`, `target_model_id`). Provider-owned raw handles (`provider_voice_ref`) remain Runtime-private—ordinary Apps must pass only `preset` or `voice-asset` references.

## Step 1: Submit a `voice-create` Job

Persist a unique `clientSubmissionId` in App storage before submitting so interrupted calls can be recovered with `client.ai.scenarioJobs.lookupSubmission(clientSubmissionId)`.

<<< ../../examples/sdk/07-voice-create.ts#submit

## Step 2: Poll Until Completion & Extract `voiceAssetId`

Once `job.status === 'completed'`, inspect `voiceReference` and `asset` on the Job response:

| Result Field | Shape & Meaning |
| --- | --- |
| `asset.voiceAssetId` | Unique Runtime-managed ID for the created voice |
| `asset.creationSource` | `'text-description'` or `'reference-audio'` |
| `asset.status` | `'active'`, `'expired'`, `'deleted'`, or `'failed'` |
| `voiceReference` | Job result descriptor `{ kind: 'voice_asset_id', voiceAssetId }` |

<<< ../../examples/sdk/07-voice-create.ts#poll-result

## Step 3: List & Delete Custom Voice Assets

Use `client.ai.voiceAssets` to inspect or remove custom voices owned by your App, and `client.aiConfig.listOptions({ kind: 'preset-voices' })` to discover built-in preset voices supported by the active `audio.synthesize` target.

<<< ../../examples/sdk/07-voice-create.ts#manage-assets

## Step 4: Bind `voiceRef` in Speech Synthesis

`voiceReference` is the `voice-create` result shape; `speech-synthesize` expects `voiceRef` shaped as `{ type: 'voice-asset', id }` or `{ type: 'preset', id }`. Do not pass `voiceReference` verbatim.

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function synthesizeWithVoiceAsset(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  voiceAssetId: string,
  text: string,
  slotId?: string,
) {
  return client.ai.scenarioJobs.submit(
    {
      type: 'speech-synthesize',
      text,
      language: 'en',
      audioFormat: 'wav',
      emotion: '',
      voiceRef: { type: 'voice-asset', id: voiceAssetId },
      timingMode: 'word',
      voiceRenderHints: null,
    },
    {
      clientSubmissionId,
      ...(slotId ? { selection: { slotId } } : {}),
    },
  );
}
```

Runtime validates that the selected `voiceRef` is compatible with the configured `audio.synthesize` target and returns an audio artifact upon Job completion. `voiceAssetId` selects a voice for synthesis—it is not a generic audio file download handle.

For `VoiceOutputMode` on streaming speech and LocalAgent voice orchestration, Runtime explicitly distinguishes `NATIVE_STREAM`, `SIMULATED_STREAM`, `BATCH_FINAL_ARTIFACT`, and `TEXT_ONLY` in `proto/runtime/v1/voice.proto` so consumers never guess stream capability from event shape.

## Related Documentation

- [Multimodal Capabilities & Media Custody](/runtime/multimodal)
- [Streaming, Scenario Jobs & Live Sessions](/runtime/streaming)
- [LocalAgents, Presentation & Cognition Memory](/runtime/agents-and-memory)

## Source Basis

- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/runtime/model-catalog.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/model-catalog.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`proto/runtime/v1/voice.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/voice.proto)
- [`examples/sdk/07-voice-create.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/07-voice-create.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai.ts)
