import { describe, expect, it } from 'vitest';
import { resolveModelConfigCurrentMachineLocalActionCopy } from '@nimiplatform/kit/features/model-config/headless';
import { MODEL_CONFIG_CURRENT_MACHINE_LOCAL_ACTION_COPY } from '../src/current-machine-local-action-copy.js';

describe('Model Config current-machine Local action copy', () => {
  it('ships matching complete English and Chinese Kit-owned state catalogs', () => {
    expect(Object.keys(MODEL_CONFIG_CURRENT_MACHINE_LOCAL_ACTION_COPY.zh).sort()).toEqual(
      Object.keys(MODEL_CONFIG_CURRENT_MACHINE_LOCAL_ACTION_COPY.en).sort(),
    );
    expect(Object.values(MODEL_CONFIG_CURRENT_MACHINE_LOCAL_ACTION_COPY.en).every(Boolean)).toBe(true);
    expect(Object.values(MODEL_CONFIG_CURRENT_MACHINE_LOCAL_ACTION_COPY.zh).every(Boolean)).toBe(true);
  });

  it('names the scope affected by the action for each owner', () => {
    expect(resolveModelConfigCurrentMachineLocalActionCopy('en', 'account-default-ai-config').hint).toContain('account defaults');
    expect(resolveModelConfigCurrentMachineLocalActionCopy('zh', 'account-default-ai-config').hint).toContain('账号默认');
    expect(resolveModelConfigCurrentMachineLocalActionCopy('en', 'shared-local-agent-ai-config').hint).toContain('all partners and Apps');
    expect(resolveModelConfigCurrentMachineLocalActionCopy('zh', 'shared-local-agent-ai-config').hint).toContain('共享伙伴');
    expect(resolveModelConfigCurrentMachineLocalActionCopy('en', 'app-ai-config:app-a').hint).toContain('this app');
  });

  it('resolves Chinese language tags and the English base', () => {
    expect(resolveModelConfigCurrentMachineLocalActionCopy('zh-CN').label).toBe('一键应用');
    expect(resolveModelConfigCurrentMachineLocalActionCopy('zh-CN').title).toBe('本机模型');
    expect(resolveModelConfigCurrentMachineLocalActionCopy('en-US').label).toBe('Apply');
    expect(resolveModelConfigCurrentMachineLocalActionCopy('en-US').title).toBe('On-device models');
    expect(resolveModelConfigCurrentMachineLocalActionCopy('zh').retryLabel).toBe('重试');
  });
});
