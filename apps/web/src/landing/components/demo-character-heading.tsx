import { Pause, Play } from 'lucide-react';
import { Button } from '@nimiplatform/kit/ui';
import type { ExploreCharacter } from '../content/explore-demo-data.js';
import type { HeroDemo } from '../content/landing-content.js';
import { demoText } from './demo-home-ui.js';
import { useVoiceSample } from './story/use-voice-sample.js';

export function DemoCharacterHeading({ demo, person }: { demo: HeroDemo; person: ExploreCharacter }) {
  const t = demoText(demo);
  const voice = useVoiceSample();
  const { name, voiceUrl, voiceDuration } = person;
  if (!voiceUrl) return <h1>{name}</h1>;
  const playing = voice.playingUrl === voiceUrl;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <h1>{name}</h1>
      <Button tone="secondary" size="sm" aria-pressed={playing} onClick={() => voice.toggle(voiceUrl)}>
        {playing ? <Pause size={14} /> : <Play size={14} />}
        {playing ? t('暂停试听', 'Pause voice') : t('声音试听', 'Play voice')}
        <span>{t(`${voiceDuration} 秒`, `${voiceDuration}s`)}</span>
      </Button>
      {voice.failedUrl && <span role="alert">{t('声音暂时无法播放。', 'Voice preview unavailable.')}</span>}
    </div>
  );
}
