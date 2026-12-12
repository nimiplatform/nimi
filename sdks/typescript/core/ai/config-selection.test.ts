import assert from 'node:assert/strict';
import test from 'node:test';
import type { NimiCapabilityProfile } from './capability-profile';
import { modelConfigReasoningSelection } from './config-selection';

test('slot reasoning choices keep native activation separate from clearing and preserve other defaults', () => {
  const profile: NimiCapabilityProfile = {
    wireDialect: 'test', inputRoles: [], silentIgnoreFields: [],
    detail: { oneofKind: 'text', text: {
      supportsStreaming: true, acceptedAttachmentMimes: [],
      reasoning: {
        followsModelDefault: true, supportsRequired: false, supportsAdaptive: true, supportsDisabled: true,
        supportsBudget: true, efforts: ['model-default', 'low', 'xhigh', 'maximum'], presentations: ['hidden'],
      },
    } },
  };
  const previous = { temperature: 0, reasoning: { activation: 'required', effort: 'high' } };
  const result = modelConfigReasoningSelection(profile, previous)!;
  assert.equal(result.selected, 'high');
  assert.ok(result.incompatible);
  assert.equal(previous.reasoning.effort, 'high');
  assert.deepEqual(result.options.map((o) => o.level), ['default', 'disabled', 'model-default', 'low', 'xhigh', 'maximum']);
  assert.deepEqual(result.options[0].defaults, { temperature: 0 });
  assert.deepEqual(result.options[1].defaults, { temperature: 0, reasoning: { activation: 'disabled' } });
  assert.deepEqual(result.options[2].defaults, { temperature: 0, reasoning: { activation: 'adaptive', effort: 'model_default' } });
  assert.deepEqual(result.options.at(-1)?.defaults, { temperature: 0, reasoning: { activation: 'adaptive', effort: 'maximum' } });
  assert.equal(modelConfigReasoningSelection(profile, { reasoning: { activation: 'adaptive' } })?.selected, 'model-default');
  assert.equal(modelConfigReasoningSelection(undefined, previous)?.incompatible, false);
  assert.equal(modelConfigReasoningSelection(undefined), undefined);
});

test('a model that can only turn thinking off honors saved off without adding a control by default', () => {
  const profile: NimiCapabilityProfile = {
    wireDialect: 'test', inputRoles: [], silentIgnoreFields: [],
    detail: { oneofKind: 'text', text: {
      supportsStreaming: true, acceptedAttachmentMimes: [],
      reasoning: {
        followsModelDefault: true, supportsRequired: false, supportsAdaptive: false, supportsDisabled: true,
        supportsBudget: false, efforts: [], presentations: ['hidden'],
      },
    } },
  };
  assert.equal(modelConfigReasoningSelection(profile), undefined);
  const off = modelConfigReasoningSelection(profile, { reasoning: { activation: 'disabled' } })!;
  assert.equal(off.selected, 'disabled');
  assert.equal(off.incompatible, false);
  const on = modelConfigReasoningSelection(profile, { reasoning: { activation: 'required' } })!;
  assert.equal(on.incompatible, true);
  assert.deepEqual(on.options.map((option) => option.level), ['default', 'disabled']);
});
