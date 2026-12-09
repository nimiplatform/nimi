import { describe, expect, it } from 'vitest';

import {
  DEFAULT_AVATAR_PHASE_LABELS,
  resolveAvatarPhaseLabel,
} from '../src/phase-label.js';

describe('shared avatar phase labels', () => {
  it('provides defaults for every presentation phase', () => {
    expect(DEFAULT_AVATAR_PHASE_LABELS.idle).toBe('Idle');
    expect(resolveAvatarPhaseLabel('idle')).toBe('Idle');
    expect(resolveAvatarPhaseLabel('thinking')).toBe('Thinking');
    expect(resolveAvatarPhaseLabel('listening')).toBe('Listening');
    expect(resolveAvatarPhaseLabel('speaking')).toBe('Speaking');
    expect(resolveAvatarPhaseLabel('transitioning')).toBe('Transitioning');
  });

  it('applies partial injected label maps over English defaults', () => {
    const labels = { idle: '待命', speaking: '正在说话' };
    expect(resolveAvatarPhaseLabel('idle', labels)).toBe('待命');
    expect(resolveAvatarPhaseLabel('speaking', labels)).toBe('正在说话');
    expect(resolveAvatarPhaseLabel('thinking', labels)).toBe('Thinking');
  });
});
