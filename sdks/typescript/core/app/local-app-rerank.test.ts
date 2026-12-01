import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNimiAppRerankOutput, parseNimiAppRerankSpec } from './local-app-rerank.js';

test('document ranking captures distinct positions even when texts are equal', () => {
  const docs = [' 北京 ', ' 北京 '];
  const input = parseNimiAppRerankSpec({ type: 'text-rerank', query: ' 城市 ', documents: docs });
  docs.reverse();
  docs[0] = 'changed';
  assert.deepEqual(input.documents, [' 北京 ', ' 北京 ']);
  assert.equal(input.query, ' 城市 ');
  assert.throws(() => parseNimiAppRerankSpec({ type: 'text-rerank', query: '城市', documents: Array(2) }), { reasonCode: 'SDK_AI_INPUT_INVALID' });
  const results = [{ index: 1, relevanceScore: 0.75 }, { index: 0, relevanceScore: 0.75 }];
  assert.deepEqual(parseNimiAppRerankOutput({ type: 'text-rerank', results }, 2).results, results);
  for (const rows of [Array(2), results.slice(1), [results[0], results[0]], [results[1], { index: 1, relevanceScore: 2 }]]) {
    assert.throws(() => parseNimiAppRerankOutput({ type: 'text-rerank', results: rows }, 2));
  }
});
