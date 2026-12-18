import { describe, expect, it } from 'vitest';
import { isAgentCenterAppearanceConfigured } from '../src/headless.js';

describe('Agent Center saved work', () => {
  it.each(['vrm', 'live2d', 'image'])('accepts a saved %s body independently of a running receiver', (contentFormat) => {
    expect(isAgentCenterAppearanceConfigured({ status: 'ready', contentFormat, avatarAssetRef: 'body' })).toBe(true);
  });

  it('does not treat a motion, a missing body or a rejected selection as configured', () => {
    const body = { status: 'ready' as const, avatarAssetRef: 'body', contentFormat: 'vrm' };
    expect(isAgentCenterAppearanceConfigured({ ...body, contentFormat: 'vrma' })).toBe(false);
    expect(isAgentCenterAppearanceConfigured({ ...body, avatarAssetRef: null })).toBe(false);
    expect(isAgentCenterAppearanceConfigured({ ...body, status: 'invalid' })).toBe(false);
    expect(isAgentCenterAppearanceConfigured({ ...body, avatarAssetValid: false })).toBe(false);
  });
});
