import { CLOUD_ONLY_STUDIO_PARAMETER, defineStudioParameters } from '../../ai-studio-core/parameters.js';

export type SoundEffectEvents = { timing?: string; duration?: number };
export const labSoundEffectParameters = defineStudioParameters<SoundEffectEvents>({
  initial: () => ({ duration: 3 }),
  routeMatrix: { timing: CLOUD_ONLY_STUDIO_PARAMETER, duration: CLOUD_ONLY_STUDIO_PARAMETER },
  summarize: ({ duration, timing }) => ({
    ...(duration !== undefined ? { duration: String(duration) } : {}),
    ...(timing ? { events: String(timing.split(/\r?\n/).filter(Boolean).length) } : {}),
  }),
  hasAlternativeInput: (p) => Boolean(p.timing?.trim()),
});
export function parseSoundEffectEvents(text: string, duration: number) {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((line) => {
      const [start, end, ...description] = line.split(',');
      const startSeconds = Number(start),
        endSeconds = Number(end),
        prompt = description.join(',').trim();
      if (
        !start?.trim() ||
        !end?.trim() ||
        !Number.isFinite(startSeconds) ||
        !Number.isFinite(endSeconds) ||
        startSeconds < 0 ||
        endSeconds <= startSeconds ||
        endSeconds > duration ||
        !prompt
      )
        return null;
      return { startSeconds, endSeconds, prompt };
    });
}
