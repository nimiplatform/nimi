/**
 * Durable async Scenario Jobs: submit with `clientSubmissionId`, recover via
 * `lookupSubmission`, observe progress with `subscribe` + authoritative `get`,
 * abort polling without timer leaks, and cancel explicitly on user request.
 */

import type {
  NimiAppRuntimeClient,
  NimiLocalAppScenarioJob,
  NimiLocalAppScenarioJobEvent,
  NimiLocalAppScenarioJobGetResult,
  NimiLocalAppTextAnnotationDocument,
} from '@nimiplatform/sdk/app';
import { createNimiClientId } from '@nimiplatform/sdk/types';

const TERMINAL_STATUSES: ReadonlySet<NimiLocalAppScenarioJob['status']> = new Set([
  'completed', 'failed', 'canceled', 'timeout',
]);

// #region abort-delay
/** Abort-safe delay: clears its timer and listener immediately when aborted. */
export function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
// #endregion abort-delay

// #region submit
export type AnnotateOptions = {
  readonly clientSubmissionId?: string;
  readonly slotId?: string;
  readonly observationSignal?: AbortSignal;
  readonly pollIntervalMs?: number;
  readonly onPrepared?: (clientSubmissionId: string) => void | Promise<void>;
};

export async function annotateEnglish(
  client: NimiAppRuntimeClient,
  texts: readonly string[],
  onSubmitted: (jobId: string) => void | Promise<void>,
  optionsOrSignal?: AbortSignal | AnnotateOptions,
): Promise<readonly NimiLocalAppTextAnnotationDocument[]> {
  const options: AnnotateOptions = optionsOrSignal instanceof AbortSignal
    ? { observationSignal: optionsOrSignal }
    : (optionsOrSignal ?? {});
  options.observationSignal?.throwIfAborted();

  // Persist clientSubmissionId before submitting so a crash or dropped
  // response can recover the original Job with `lookupSubmission`.
  const clientSubmissionId = options.clientSubmissionId ?? createNimiClientId('job');
  await options.onPrepared?.(clientSubmissionId);
  options.observationSignal?.throwIfAborted();

  const { job } = await client.ai.scenarioJobs.submit(
    { type: 'text-annotate', language: 'en', texts },
    {
      clientSubmissionId,
      ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
    },
  );
  try {
    await onSubmitted(job.jobId);
    return await readEnglishAnnotation(
      client,
      job.jobId,
      options.observationSignal,
      options.pollIntervalMs,
    );
  } catch (cause) {
    throw Object.assign(
      new Error(`Observe the original Job ${job.jobId}; do not submit again.`, { cause }),
      { jobId: job.jobId, clientSubmissionId },
    );
  }
}
// #endregion submit

// #region recover
/** Recover an uncertain submission using the saved `clientSubmissionId`. */
export async function recoverSubmittedJob(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
): Promise<NimiLocalAppScenarioJobGetResult> {
  return client.ai.scenarioJobs.lookupSubmission(clientSubmissionId);
}
// #endregion recover

// #region observe
/**
 * Stream optional live progress hints for UI display, then confirm final state
 * via `get(jobId)`. Events are hints only and never replace authoritative `get`.
 */
export async function subscribeJobProgress(
  client: NimiAppRuntimeClient,
  jobId: string,
  onEvent: (event: NimiLocalAppScenarioJobEvent) => void,
  observationSignal?: AbortSignal,
): Promise<NimiLocalAppScenarioJobGetResult> {
  observationSignal?.throwIfAborted();
  const subscription = await client.ai.scenarioJobs.subscribe(jobId);
  let cancellation: Promise<void> | undefined;
  const cancel = () => cancellation ??= subscription.cancel();
  const stop = () => {
    void cancel().catch(() => {});
  };
  observationSignal?.addEventListener('abort', stop, { once: true });
  try {
    observationSignal?.throwIfAborted();
    for await (const event of subscription) {
      observationSignal?.throwIfAborted();
      onEvent(event);
      observationSignal?.throwIfAborted();
      if (TERMINAL_STATUSES.has(event.job.status)) {
        break;
      }
    }
  } finally {
    observationSignal?.removeEventListener('abort', stop);
    await cancel();
  }
  observationSignal?.throwIfAborted();
  const result = await client.ai.scenarioJobs.get(jobId);
  observationSignal?.throwIfAborted();
  return result;
}

/** Resume observation after reopening the App; never submits or cancels work. */
export async function readEnglishAnnotation(
  client: NimiAppRuntimeClient,
  jobId: string,
  observationSignal?: AbortSignal,
  pollIntervalMs = 1_000,
): Promise<readonly NimiLocalAppTextAnnotationDocument[]> {
  for (;;) {
    observationSignal?.throwIfAborted();
    const response = await client.ai.scenarioJobs.get(jobId);
    observationSignal?.throwIfAborted();
    if (response.observationIssue) {
      // An observation problem is not a fabricated failed Job.
      throw Object.assign(new Error(`Could not refresh Job ${jobId}.`), {
        jobId,
        observationIssue: response.observationIssue,
      });
    }
    const { job } = response;
    if (TERMINAL_STATUSES.has(job.status)) {
      if (job.status !== 'completed' || job.scenarioType !== 'text-annotate' || !job.textAnnotation) {
        throw Object.assign(new Error(`text-annotate Job ${jobId} ended as ${job.status}.`), {
          jobId,
          reasonCode: job.reasonCode,
        });
      }
      return job.textAnnotation.documents;
    }
    // Aborting observation stops polling immediately; it never sends execution Cancel.
    await waitWithAbort(pollIntervalMs, observationSignal);
  }
}
// #endregion observe

// #region cancel
/** Wire to an explicit user Cancel action, then inspect the returned Job status. */
export async function cancelScenarioJob(
  client: NimiAppRuntimeClient,
  jobId: string,
  reason = 'user-requested',
): Promise<NimiLocalAppScenarioJob> {
  const { job } = await client.ai.scenarioJobs.cancel(jobId, reason);
  return job;
}
// #endregion cancel
