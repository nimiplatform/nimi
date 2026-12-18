import type { AgentCenterAppearanceProjection } from './types.js';

/** Runtime-committed appearance configuration, independent of an embedded preview. */
export function isAgentCenterAppearanceConfigured(
  appearance: AgentCenterAppearanceProjection,
): boolean {
  return Boolean(
    appearance.avatarAssetRef
    && (appearance.contentFormat === 'live2d' || appearance.contentFormat === 'vrm' || appearance.contentFormat === 'image' || appearance.contentFormat === 'glb')
    && appearance.avatarAssetValid !== false
    && appearance.status === 'ready',
  );
}
