import { expect, it } from 'vitest';
import { createAssistantOutputCollector, toAssistantTurnItems } from '../src/runtime/assistant-output.js';

const kind = 'gemini.generate_content.thought';

it.each([78_269, 131_072])('stores and replays the exact %i carrier bytes beside visible text', (size) => {
  const payload = Uint8Array.from({ length: size }, (_, i) => i % 256);
  const collector = createAssistantOutputCollector();
  collector.continuity({ kind, version: 1, payload }, 0);
  collector.text('answer', 1);
  const stored = collector.complete()!;
  expect(stored[0]).toEqual({ type: 'reasoning-continuity', kind, version: 1,
    payloadBase64: Buffer.from(payload).toString('base64') });
  const [first] = toAssistantTurnItems('answer', JSON.parse(JSON.stringify(stored)));
  if (first.type !== 'output' || first.output.type !== 'reasoning-continuity') throw new Error('missing carrier');
  expect(Buffer.from(first.output.carrier.payload).equals(Buffer.from(payload))).toBe(true);
});

it('rejects an oversized payload in both directions despite the identical base64 length', () => {
  const payload = new Uint8Array(131_073);
  const encoded = Buffer.from(payload).toString('base64');
  expect(encoded.length).toBe(Buffer.from(payload.subarray(1)).toString('base64').length);
  expect(() => createAssistantOutputCollector().continuity({ kind, version: 1, payload }, 0)).toThrow(/continuity/);
  expect(() => toAssistantTurnItems('answer', [
    { type: 'reasoning-continuity', kind, version: 1, payloadBase64: encoded },
    { type: 'text', text: 'answer' },
  ])).toThrow(/continuity/);
});

it('charges the aggregate assistant budget before base64 expansion', () => {
  const collector = createAssistantOutputCollector();
  collector.continuity({ kind, version: 1, payload: new Uint8Array(131_072) }, 0);
  collector.text('a'.repeat(131_072), 1);
  expect(collector.complete()).toHaveLength(2);
  collector.text('b', 1);
  expect(() => collector.complete()).toThrow(/budget/);
});
