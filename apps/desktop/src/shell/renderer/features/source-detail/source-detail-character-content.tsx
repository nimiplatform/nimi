import { ExploreSourceLifeEvents } from '@nimiplatform/home-shell-ui/explore';
import { useTranslation } from 'react-i18next';
import type { SourceDetailData } from './source-detail-model.js';
import { sourceDetailDisplayText } from './source-detail-world-character-copy.js';

export function CharacterLifeEventsSection({ lifeEvents }: {
  lifeEvents: SourceDetailData['characterProfile']['milestones'];
}) {
  const { i18n } = useTranslation();
  const display = (text: string) => sourceDetailDisplayText(text, i18n.resolvedLanguage ?? i18n.language);
  return (
    <ExploreSourceLifeEvents locale={i18n.language.startsWith('zh') ? 'zh' : 'en'}
      lifeEvents={lifeEvents.map(event => ({
        id: event.id, title: display(event.title),
        summary: event.summary && display(event.summary),
        timeLabel: event.timeLabel && display(event.timeLabel),
      }))}
    />
  );
}
