/**
 * Voice asset lifecycle: submit `voice-create` with `clientSubmissionId`,
 * poll until completion to read `voiceAssetId`, then list or delete assets.
 */

import type {
  NimiAppRuntimeClient,
  NimiLocalAppVoiceAsset,
  NimiLocalAppVoiceAssetsListResult,
} from '@nimiplatform/sdk/app';
import { waitWithAbort } from './05-scenario-job.ts';

export type SubmitVoiceDescriptionOptions = {
  readonly language?: string;
  readonly preferredName?: string;
  readonly slotId?: string;
};

// #region submit
/** Save `clientSubmissionId` in App storage before calling; recover the original Job by it. */
export async function submitVoiceDescription(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  instructionText: string,
  previewText: string,
  options: SubmitVoiceDescriptionOptions = {},
) {
  return client.ai.scenarioJobs.submit(
    {
      type: 'voice-create',
      creationSource: 'text-description',
      instructionText,
      previewText,
      language: options.language ?? 'en',
      preferredName: options.preferredName ?? 'Custom voice',
    },
    {
      clientSubmissionId,
      ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
    },
  );
}
// #endregion submit

// #region poll-result
export type CreatedVoiceResult = {
  readonly voiceAssetId: string;
  readonly asset: NimiLocalAppVoiceAsset;
};

/** Poll the submitted `voice-create` Job until it produces a usable `voiceAssetId`. */
export async function waitForCreatedVoice(
  client: NimiAppRuntimeClient,
  jobId: string,
  observationSignal?: AbortSignal,
  pollIntervalMs = 1_000,
): Promise<CreatedVoiceResult> {
  for (;;) {
    observationSignal?.throwIfAborted();
    const response = await client.ai.scenarioJobs.get(jobId);
    observationSignal?.throwIfAborted();
    if (response.observationIssue) {
      throw Object.assign(new Error(`Could not observe voice Job ${jobId}.`), {
        jobId,
        observationIssue: response.observationIssue,
      });
    }
    const { job, asset, voiceReference } = response;
    if (job.status === 'completed') {
      const voiceAssetId = voiceReference?.voiceAssetId ?? asset?.voiceAssetId;
      if (!asset || !voiceAssetId) {
        throw new Error(`Completed voice-create Job ${jobId} returned no voice asset.`);
      }
      return { voiceAssetId, asset };
    }
    if (job.status === 'failed' || job.status === 'canceled' || job.status === 'timeout') {
      throw Object.assign(new Error(`voice-create Job ${jobId} ended as ${job.status}.`), {
        jobId,
        reasonCode: job.reasonCode,
      });
    }
    await waitWithAbort(pollIntervalMs, observationSignal);
  }
}
// #endregion poll-result

// #region manage-assets
export async function listVoiceAssets(
  client: NimiAppRuntimeClient,
  pageSize = 20,
): Promise<NimiLocalAppVoiceAssetsListResult> {
  return client.ai.voiceAssets.list({ pageSize });
}

export async function deleteVoiceAsset(
  client: NimiAppRuntimeClient,
  voiceAssetId: string,
): Promise<{ readonly deleted: true }> {
  return client.ai.voiceAssets.delete(voiceAssetId);
}
// #endregion manage-assets
