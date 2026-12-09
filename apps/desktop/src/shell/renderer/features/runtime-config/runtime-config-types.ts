import type { RuntimeConfigState } from './runtime-config-state-types';

export type RuntimeConfigStateUpdater = (
  updater: (prev: RuntimeConfigState) => RuntimeConfigState,
) => void;
