import type { HeroDemo } from './landing-content.js';

export const STORY_APPS = ['nimi.parentos', 'ai.nimi.videolingo', 'io.github.nimiplatform.next-ai-draw-io'] as const;
export const DEFAULT_STORY_AGENT = 'demo:emberware-court:character-0';
export const wrapGalleryIndex = (index: number, size: number) => ((index % size) + size) % size;
export function galleryDragSelection(index: number, deltaX: number, width: number, size: number) {
  return wrapGalleryIndex(index - Math.round(deltaX / Math.max(90, width * 0.25)), size);
}
export type GalleryPointerSample = { readonly x: number; readonly t: number };
const GALLERY_VELOCITY_WINDOW_MS = 90;
const GALLERY_RELEASE_STALE_MS = 80;
export function computeGalleryReleaseVelocity(
  samples: readonly GalleryPointerSample[],
  releaseTimeMs: number,
  releaseX?: number,
): number {
  const last = samples[samples.length - 1];
  if (!last) return 0;
  const idleMs = releaseTimeMs - last.t;
  if (idleMs >= GALLERY_RELEASE_STALE_MS) return 0;
  const recent = samples.filter((sample) => releaseTimeMs - sample.t <= GALLERY_VELOCITY_WINDOW_MS);
  const end = releaseX !== undefined && releaseTimeMs > last.t
    ? { x: releaseX, t: releaseTimeMs }
    : recent[recent.length - 1];
  const first = recent[0];
  if (!first || !end || first === end) return 0;
  const dtSec = Math.max(0.008, (end.t - first.t) / 1000);
  return (end.x - first.x) / dtSec;
}
export function storyAgent(demo: HeroDemo, id: string) {
  return demo.chat.agents.find(agent => agent.id === id) ?? demo.chat.agents[0]!;
}
// Copied from the public App Tools quickstart and generic starter; identifiers stay immutable.
export const CREATE_APP_COMMAND = 'pnpm dlx --package @nimiplatform/app-tools nimi-app create --dir my-editor-app --carrier managed-web --app-id com.example.editor --version 0.1.0 --title "Example Editor" --package-name example-editor --author "Your Team"';
export const SDK_EXAMPLE = `import { waitForNimiShell } from '@nimiplatform/app-shell';
import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import { textPart } from '@nimiplatform/sdk/contracts';

const shell = await waitForNimiShell();
const scope = shell.scope;
if (!scope) throw new Error('Connect in Nimi Center first.');

const model = createNimiLocalAppTextModel(scope.client.ai, {
  slotId: 'main',
});
const { text } = await model.generateText({
  messages: [{ role: 'user', content: [textPart('Summarize today’s notes.')] }],
});`;

export const VERCEL_AI_EXAMPLE = `import { isStepCount, streamText } from 'ai';
import { waitForNimiShell } from '@nimiplatform/app-shell';
import { createNimiLocalAppVercelLanguageModel } from '@nimiplatform/sdk-adapter-vercel-ai';

const shell = await waitForNimiShell();
const scope = shell.scope;
if (!scope) throw new Error('Connect in Nimi Center first.');

const model = createNimiLocalAppVercelLanguageModel({
  ai: scope.client.ai,
  executionMode: 'stream',
  slotId: 'main',
});
const result = streamText({
  model,
  prompt: 'Summarize today’s notes.',
  stopWhen: isStepCount(5),
});`;
export function kitExample(action: string, result: string) {
  return `import { useState } from 'react';
import { Button } from '@nimiplatform/kit/ui';

export function MyApp() {
  const [active, setActive] = useState(false);
  return <div>
    <Button tone="primary" onClick={() => setActive(!active)}>
      {${JSON.stringify(action)}}
    </Button>
    {active && <p>{${JSON.stringify(result)}}</p>}
  </div>;
}`;
}
