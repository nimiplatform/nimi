import assert from 'node:assert/strict';
import test from 'node:test';

import { createUiSlice } from '../src/shell/renderer/app-shell/providers/ui-slice';
import type {
  AppStoreSet,
  AppStoreState,
} from '../src/shell/renderer/app-shell/providers/store-types';
import { INITIAL_RUNTIME_FIELDS } from '../src/shell/renderer/app-shell/providers/store-types';

function createUiSliceHarness(): { getState: () => AppStoreState } {
  let state = {
    runtimeFields: { ...INITIAL_RUNTIME_FIELDS },
  } as AppStoreState;

  const set: AppStoreSet = (updater) => {
    const patch = typeof updater === 'function' ? updater(state) : updater;
    state = {
      ...state,
      ...patch,
    };
  };

  state = {
    ...state,
    ...createUiSlice(set),
  } as AppStoreState;

  return {
    getState: () => state,
  };
}

test('human conversation view choices stay scoped to their selected contact', () => {
  const harness = createUiSliceHarness();
  harness.getState().setChatViewMode('human', 'friend-a', 'stage');
  harness.getState().setChatViewMode('human', 'friend-b', 'chat');
  assert.deepEqual(harness.getState().viewModeBySourceTarget, { 'human:friend-a': 'stage', 'human:friend-b': 'chat' });
});
