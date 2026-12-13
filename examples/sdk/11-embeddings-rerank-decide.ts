/**
 * Synchronous non-chat AI primitives through `client.ai.scenario.execute`:
 * `text-embed` (vectors), `text-rerank` (relevance ordering), and
 * `text-decide` (calibrated choice/boolean/score decisions).
 */

import type {
  NimiAppRuntimeClient,
  NimiLocalAppTextDecisionAnswer,
} from '@nimiplatform/sdk/app';

// #region embed
export async function embedDocuments(
  client: NimiAppRuntimeClient,
  inputs: readonly string[],
  options: {
    readonly purpose?: 'retrieval-document' | 'retrieval-query';
    readonly dimensions?: number;
    readonly slotId?: string;
    readonly signal?: AbortSignal;
  } = {},
): Promise<{ readonly vectors: readonly (readonly number[])[]; readonly spaceId: string; readonly traceId: string }> {
  const executeOptions = {
    ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const response = await client.ai.scenario.execute(
    {
      type: 'text-embed',
      inputs,
      ...(options.purpose ? { purpose: options.purpose } : {}),
      ...(options.dimensions !== undefined ? { dimensions: options.dimensions } : {}),
    },
    Object.keys(executeOptions).length > 0 ? executeOptions : undefined,
  );
  if (response.output.type !== 'text-embed') {
    throw new Error('Unexpected non-embedding scenario response.');
  }
  return {
    vectors: response.output.vectors,
    spaceId: response.output.spaceId,
    traceId: response.traceId,
  };
}
// #endregion embed

// #region rerank
export type RankedDocument = {
  readonly index: number;
  readonly document: string;
  readonly relevanceScore: number;
};

export async function rerankDocuments(
  client: NimiAppRuntimeClient,
  query: string,
  documents: readonly string[],
  options: { readonly slotId?: string; readonly signal?: AbortSignal } = {},
): Promise<readonly RankedDocument[]> {
  const executeOptions = {
    ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const response = await client.ai.scenario.execute(
    { type: 'text-rerank', query, documents },
    Object.keys(executeOptions).length > 0 ? executeOptions : undefined,
  );
  if (response.output.type !== 'text-rerank') {
    throw new Error('Unexpected non-rerank scenario response.');
  }
  return response.output.results.map((row) => ({
    index: row.index,
    document: documents[row.index] ?? '',
    relevanceScore: row.relevanceScore,
  }));
}
// #endregion rerank

// #region decide
export async function classifySupportTicket(
  client: NimiAppRuntimeClient,
  ticketText: string,
  options: { readonly slotId?: string; readonly signal?: AbortSignal } = {},
): Promise<{ readonly answers: readonly NimiLocalAppTextDecisionAnswer[]; readonly traceId: string }> {
  const executeOptions = {
    ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const response = await client.ai.scenario.execute(
    {
      type: 'text-decide',
      state: { text: ticketText },
      questions: [
        {
          id: 'priority',
          kind: 'choice',
          instructions: { text: 'Select the triage priority for this customer ticket.' },
          candidates: [
            { id: 'urgent', description: { text: 'Service outage, data loss, or security issue.' } },
            { id: 'normal', description: { text: 'Functional bug with a workaround.' } },
            { id: 'low', description: { text: 'General question or feature request.' } },
          ],
        },
        {
          id: 'needs_human',
          kind: 'boolean',
          instructions: { text: 'Does this ticket require immediate human escalation?' },
          trueCriterion: { text: 'Billing dispute, account lockout, or safety incident.' },
          falseCriterion: { text: 'Routine troubleshooting answerable from documentation.' },
        },
      ],
    },
    Object.keys(executeOptions).length > 0 ? executeOptions : undefined,
  );
  if (response.output.type !== 'text-decide') {
    throw new Error('Unexpected non-decision scenario response.');
  }
  return { answers: response.output.answers, traceId: response.traceId };
}
// #endregion decide
