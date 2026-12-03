import { studioJobRecoverySignal } from '../../ai-studio-core/job-recovery.js';
import type { StudioCapabilityRuntimeContext } from '../../ai-studio-core/runtime.js';
import type { StudioCapabilityRunResult } from '../../ai-studio-core/runtime-types.js';

export async function runTextRerank(context: StudioCapabilityRuntimeContext): Promise<StudioCapabilityRunResult> {
  const { capability, host, input } = context;
  const [query, ...documents] = input.prompt.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (!query || !documents.length) return host.nonSuccess(capability, 'input-invalid', host.translate('CapabilityTests.textRerank.hint'));
  const signal = studioJobRecoverySignal(input);
  const response = await host.client.ai.scenario.execute({ type: 'text-rerank', query, documents }, { signal });
  signal.throwIfAborted();
  if (response.output.type !== 'text-rerank') return host.nonSuccess(capability, 'runtime-call-failed', host.translate('CapabilityTests.textRerank.missing'));
  const rows = response.output.results.map(row => ({ ...row, text: documents[row.index] }));
  return {
    ok: true, capabilityId: capability.id, capabilityLabel: capability.label,
    message: host.translate('CapabilityTests.textRerank.completed', { count: rows.length }),
    output: { kind: 'text', text: JSON.stringify(rows, null, 2), finishReason: 'completed', streamed: false },
    ...(response.traceId ? { trace: { traceId: response.traceId } } : {}),
  };
}
