import { useEffect, useState } from 'react';
import type { PersonalClient } from './use-home-partners.js';

export type PersonalSession = Awaited<ReturnType<PersonalClient['list']>>['items'][number];
export type WorkDetail = NonNullable<Awaited<ReturnType<PersonalClient['get']>>>;
type Delta = ReturnType<PersonalClient['watch']> extends AsyncIterable<infer T> ? T : never;
export type HomeWorkOverview = {
  sessions: readonly PersonalSession[];
  attentionItems: Delta['attentionItems'];
  carrierOnline: boolean;
};

// A stream starts with its own baseline. Each delta supplies the full current
// attention list, even when only an approval or receiver lease changed.
export function useHomeWorkOverview(personal: PersonalClient | null, visible = true) {
  const [current, setCurrent] = useState<{ client: PersonalClient; work: HomeWorkOverview }>();
  useEffect(() => {
    if (!personal || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    const sessions = new Map<string, PersonalSession>();
    const client = personal;
    async function observe() {
      for await (const delta of client.watch({}, { signal })) {
        if (signal.aborted) return;
        if (delta.fullBaseline) sessions.clear();
        for (const id of delta.removedWorkSessionRefs) sessions.delete(id);
        for (const item of delta.upsertedSessions) {
          if (item.sessionKind === 'pc_work') sessions.set(item.workSessionRef, item);
        }
        setCurrent({ client, work: {
          sessions: Array.from(sessions.values()), attentionItems: delta.attentionItems, carrierOnline: delta.carrierOnline,
        } });
      }
    }
    void observe().catch(() => { if (!signal.aborted) setCurrent(undefined); });
    return () => controller.abort();
  }, [personal, visible]);
  return current?.client === personal ? current.work : null;
}

export function useWorkDetail(client: PersonalClient | null, ref: string | undefined, overview: HomeWorkOverview | null, visible: boolean) {
  const [current, setCurrent] = useState<{ client: PersonalClient; ref: string; task: WorkDetail | null }>();
  const summary = overview?.sessions.find(item => item.workSessionRef === ref);
  const needsAttention = overview?.attentionItems.some(item => item.workSessionRef === ref);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!client || !ref || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    void client.get(ref, { signal }).then(task => {
      if (!signal.aborted) setCurrent({ client, ref, task: task?.sessionKind === 'pc_work' ? task : null });
    }, () => {
      if (!signal.aborted) setCurrent({ client, ref, task: null });
    });
    return () => controller.abort();
  }, [client, ref, summary, needsAttention, revision, visible]);
  const task = current?.client === client && current.ref === ref ? current.task : undefined;
  return { task, refresh: () => setRevision(value => value + 1) };
}
