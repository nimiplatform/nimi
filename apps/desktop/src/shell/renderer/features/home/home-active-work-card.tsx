import type { DesktopAIExecution } from '@nimiplatform/sdk/runtime/generated';
import { HOME_FOCUS_APP_WINDOW, type SystemEntryFocusSource } from '../../../shared/system-entry-types.js';
import { invokeChecked } from '../../bridge/runtime-bridge/invoke.js';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import type { SystemEntryAIState } from '../system-entry/system-entry-ai-model.js';

export type HomeActiveDownloadItem = Readonly<{
  id: string;
  title: string;
  bytesReceived: number;
  bytesTotal: number | null;
  speedBytesPerSec: number | null | undefined;
}>;

export async function focusRunningDesktopApp(entry: DesktopAppsEntry, generation: string | null): Promise<void> {
  if (!generation || entry.run?.state !== 'running') throw new Error('home-app-focus-unavailable');
  let source: SystemEntryFocusSource;
  if (entry.localDevelopment) {
    source = { kind: 'local-development', selector: entry.localDevelopment.selector };
  } else if (entry.committedRelease) {
    source = { kind: 'installed', launchSelector: [...entry.committedRelease.launchSelector] };
  } else {
    throw new Error('home-app-focus-unavailable');
  }
  await invokeChecked(HOME_FOCUS_APP_WINDOW, { payload: { generation, source } }, (value) => {
    if (!value || typeof value !== 'object' || Object.keys(value).join('|') !== 'focused'
      || !('focused' in value) || value.focused !== true) throw new Error('home-app-focus-failed');
  });
}

export function activeExecutionsFromAI(ai: SystemEntryAIState | null): readonly DesktopAIExecution[] {
  if (ai?.activity.status !== 'ready' || !ai.activity.value) return [];
  return ai.activity.value.executions.slice(0, 3);
}
