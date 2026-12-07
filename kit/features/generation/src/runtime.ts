import {
  ScenarioJobStatus,
} from '@nimiplatform/kit/core/sdk-contract';

export * from './runtime-ai-consume.js';
export * from './runtime-image-generate.js';
export * from './runtime-music-generate.js';
export * from './runtime-music-transcribe.js';
export * from './runtime-voice-convert.js';
export * from './runtime-audio-separation.js';
export * from './runtime-identity.js';
export * from './runtime-speech-synthesize.js';
export * from './runtime-speech-transcribe.js';
export * from './runtime-video-generate.js';
export * from './runtime-voice-catalog.js';
export {
  createRuntimeExecutionUnavailableError,
  describeRuntimeGenerationError,
  executionDiagnosticFromError,
  runtimeGenerationNonSuccessReasonFromError,
  runtimeScenarioJobNonSuccessReasonFromError,
} from './runtime-diagnostics.js';
export type {
  RuntimeExecutionUnavailable,
  RuntimeGenerationNonSuccessReason,
  RuntimeScenarioJobNonSuccessReason,
} from './runtime-diagnostics.js';

export type RuntimeGenerationMappedStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'timeout'
  | 'canceled';

export function scenarioJobStatusToGenerationStatus(
  status: ScenarioJobStatus,
): RuntimeGenerationMappedStatus {
  switch (status) {
    case ScenarioJobStatus.SUBMITTED:
    case ScenarioJobStatus.QUEUED:
      return 'pending';
    case ScenarioJobStatus.RUNNING:
      return 'running';
    case ScenarioJobStatus.COMPLETED:
      return 'completed';
    case ScenarioJobStatus.TIMEOUT:
      return 'timeout';
    case ScenarioJobStatus.CANCELED:
      return 'canceled';
    case ScenarioJobStatus.FAILED:
    default:
      return 'failed';
  }
}

export function scenarioJobStatusLabel(status: ScenarioJobStatus): string {
  switch (status) {
    case ScenarioJobStatus.SUBMITTED:
      return 'Submitted to Runtime';
    case ScenarioJobStatus.QUEUED:
      return 'Queued by Runtime';
    case ScenarioJobStatus.RUNNING:
      return 'Generating output';
    case ScenarioJobStatus.COMPLETED:
      return 'Completed';
    case ScenarioJobStatus.TIMEOUT:
      return 'Timed out';
    case ScenarioJobStatus.CANCELED:
      return 'Canceled';
    case ScenarioJobStatus.FAILED:
    default:
      return 'Failed';
  }
}

export function copyArtifactBytesToArrayBuffer(
  bytes: Uint8Array | undefined,
): ArrayBuffer | null {
  if (!bytes?.byteLength) {
    return null;
  }
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}
