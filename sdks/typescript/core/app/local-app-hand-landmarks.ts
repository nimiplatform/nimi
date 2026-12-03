import { asRecord, assertExactProjectionKeys, localAppProjectionError } from './local-app-runtime-platform-validation.js';

export type NimiLocalAppHandLandmarks = Readonly<{
  imageArtifactId: string;
  width: number;
  height: number;
  hands: readonly { readonly joints: readonly { readonly x: number; readonly y: number }[] }[];
}>;

// @nimi-authority: rule.nimi.runtime.ai-provider.hand-landmarks-job
export function validateNimiLocalAppHandLandmarks(value: unknown): NimiLocalAppHandLandmarks {
  const result = asRecord(value);
  assertExactProjectionKeys(result, ['imageArtifactId', 'width', 'height', 'hands'], 'hand landmarks');
  const { width, height } = result;
  if (typeof width !== 'number' || !Number.isSafeInteger(width) || width < 1 || typeof height !== 'number' || !Number.isSafeInteger(height) || height < 1) localAppProjectionError('hand image dimensions');
  if (width * height > 16777216 || !Array.isArray(result.hands) || result.hands.length > 2016) localAppProjectionError('hand observation bounds');
  const hands = result.hands.map(raw => {
    const hand = asRecord(raw);
    assertExactProjectionKeys(hand, ['joints'], 'hand observation');
    if (!Array.isArray(hand.joints) || hand.joints.length !== 21) localAppProjectionError('hand joints');
    const joints = hand.joints.map(raw => {
      const joint = asRecord(raw);
      assertExactProjectionKeys(joint, ['x', 'y'], 'hand joint');
      if (typeof joint.x !== 'number' || typeof joint.y !== 'number' || !Number.isFinite(joint.x) || !Number.isFinite(joint.y)) localAppProjectionError('hand coordinates');
      return Object.freeze({ x: joint.x, y: joint.y });
    });
    return Object.freeze({ joints: Object.freeze(joints) });
  });
  const id = result.imageArtifactId;
  if (typeof id !== 'string' || !id || id.length > 128 || id.trim() !== id || /[\u0000-\u001f\u007f]/u.test(id)) localAppProjectionError('hand source image artifact');
  return Object.freeze({ imageArtifactId: id, width, height, hands: Object.freeze(hands) });
}
