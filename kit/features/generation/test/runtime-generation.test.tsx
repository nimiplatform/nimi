import { describe, expect, it } from 'vitest';
import {
  ReasonCode,
  ScenarioJobStatus,
  createNimiError,
} from '@nimiplatform/kit/core/sdk-contract';
import {
  copyArtifactBytesToArrayBuffer,
  scenarioJobStatusLabel,
  scenarioJobStatusToGenerationStatus,
  runtimeScenarioJobNonSuccessReasonFromError,
} from '../src/runtime.js';

describe('generation runtime helpers', () => {
  it('maps Runtime statuses without owning submission', () => {
    expect(scenarioJobStatusToGenerationStatus(ScenarioJobStatus.SUBMITTED)).toBe('pending');
    expect(scenarioJobStatusToGenerationStatus(ScenarioJobStatus.RUNNING)).toBe('running');
    expect(scenarioJobStatusToGenerationStatus(ScenarioJobStatus.COMPLETED)).toBe('completed');
    expect(scenarioJobStatusToGenerationStatus(ScenarioJobStatus.TIMEOUT)).toBe('timeout');
    expect(scenarioJobStatusToGenerationStatus(ScenarioJobStatus.CANCELED)).toBe('canceled');
    expect(scenarioJobStatusToGenerationStatus(999 as ScenarioJobStatus)).toBe('failed');
  });

  it('returns readable Runtime labels', () => {
    expect(scenarioJobStatusLabel(ScenarioJobStatus.SUBMITTED)).toBe('Submitted to Runtime');
    expect(scenarioJobStatusLabel(ScenarioJobStatus.RUNNING)).toBe('Generating output');
    expect(scenarioJobStatusLabel(999 as ScenarioJobStatus)).toBe('Failed');
  });

  it.each([
    ['FAILED', 'runtime-call-failed'],
    ['CANCELED', 'runtime-canceled'],
    ['TIMEOUT', 'runtime-timeout'],
  ] as const)('maps Scenario job %s errors through shared typed diagnostics', (status, expected) => {
    const error = createNimiError({
      message: `Runtime job ${status.toLowerCase()}`,
      reasonCode: ReasonCode.RUNTIME_CALL_FAILED,
      actionHint: 'inspect_runtime_scenario_job',
      source: 'runtime',
      details: { scenarioJobStatus: status },
    });
    expect(runtimeScenarioJobNonSuccessReasonFromError(error)).toBe(expected);
  });

  it('copies artifact bytes into a detached ArrayBuffer', () => {
    const buffer = copyArtifactBytesToArrayBuffer(new Uint8Array([1, 2, 3]));
    expect(buffer).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(buffer!))).toEqual([1, 2, 3]);
  });
});
