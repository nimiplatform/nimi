import { StatusBadge } from '@nimiplatform/kit/ui';
import type { ZhiyuEvidence } from './evidence';
import {
  formatZhiyuCompanionEmotionLabel,
} from '../agent/companion-emotion';

export function formatReasonLabel(ready: boolean, reasonCode: string): string {
  if (ready) {
    return '已就绪';
  }
  if (/missing|required|unavailable|blocked|not[_-]projected|not[_-]admitted/i.test(reasonCode)) {
    if (/ai-config|capability[-_]intent/i.test(reasonCode)) {
      return '需要模型设置';
    }
    if (/local-agent|agent|required|source/i.test(reasonCode)) {
      return '需要伙伴';
    }
    return '需要处理';
  }
  if (/failed|error|denied|revoked/i.test(reasonCode)) {
    return '需要处理';
  }
  return '同步中';
}

export function CompanionEmotionStatus({ companion }: { readonly companion: ZhiyuEvidence['companion'] }) {
  const label = formatZhiyuCompanionEmotionLabel(companion);
  const tone = companion.emotionViolation
    ? 'warning'
    : companion.currentEmotionCue
      ? 'success'
      : 'neutral';
  return (
    <span
      className="zhiyu-chat-canvas__labeled-chip"
      data-zhiyu-region="companion"
      data-zhiyu-companion-current-emotion-id={companion.currentEmotionId ?? 'not_projected'}
      data-zhiyu-companion-current-emotion-cue={companion.currentEmotionCue ?? 'not_projected'}
      data-zhiyu-companion-current-emotion-intensity={companion.currentEmotionIntensity ?? 'not_projected'}
      data-zhiyu-companion-emotion-violation={companion.emotionViolation ? 'true' : 'false'}
      data-zhiyu-companion-emotion-violation-reason={companion.emotionViolation?.reasonCode ?? 'none'}
      data-zhiyu-companion-current-emotion-label={label}
    >
      <span className="zhiyu-chat-canvas__chip-label">相处</span>
      <StatusBadge tone={tone} shape="dot">
        {label}
      </StatusBadge>
      {companion.statusText && !companion.currentEmotionId && !companion.emotionViolation ? (
        <span
          className="max-w-[180px] truncate text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]"
          data-nimi-semantic-id="zhiyu-companion-status"
          title={companion.statusText}
        >
          {companion.statusText}
        </span>
      ) : null}
    </span>
  );
}
