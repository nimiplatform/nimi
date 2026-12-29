import { useEffect, useMemo, useRef, useState } from 'react';
import type { PersonalClient } from './use-home-partners.js';

export type PersonalSession = Awaited<ReturnType<PersonalClient['list']>>['items'][number];
export type WorkDetail = NonNullable<Awaited<ReturnType<PersonalClient['get']>>>;
type Delta = ReturnType<PersonalClient['watch']> extends AsyncIterable<infer T> ? T : never;
type SessionRef = { workSessionRef: string };
type Overview<S, A> = {
  sessions: readonly S[];
  attentionItems: A[];
  carrierOnline: boolean;
  inventoryRevision?: number;
  retry?: () => void;
};
export type HomeWorkOverview = Overview<PersonalSession, Delta['attentionItems'][number]>;
const STABLE_SUBSCRIPTION_MS = 30_000;

function personalWork(session: PersonalSession) {
  return session.sessionKind === 'pc_work';
}

export function useHomeWorkOverview(personal: PersonalClient | null, visible = true) {
  const watch = useMemo(() => personal && visible
    ? (signal: AbortSignal) => personal.watch({}, { signal }) : null, [personal, visible]);
  return useHomeSessionFeed(watch, personalWork);
}

// The SDK projects each authorized view separately. Both consume one baseline,
// ordered changes and the current attention list, scoped to the active reader.
export function useHomeSessionFeed<S extends SessionRef, A extends SessionRef>(
  watch: ((signal: AbortSignal) => AsyncIterable<Omit<Delta, 'upsertedSessions' | 'attentionItems'> & {
    upsertedSessions: S[]; attentionItems: A[];
  }>) | null,
  includes: (session: S) => boolean,
) {
  const [current, setCurrent] = useState<{ watch: typeof watch; work: Overview<S, A> }>();
  const [revision, setRevision] = useState(0);
  const inventoryRevision = useRef(0);
  useEffect(() => {
    setCurrent(undefined);
    if (!watch) return;
    const controller = new AbortController();
    const { signal } = controller;
    const subscribe = watch;
    let retried = false;
    let baselineAt: number | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    async function observe() {
      baselineAt = undefined;
      const sessions = new Map<string, S>();
      let lastSeq: bigint | undefined;
      for await (const delta of subscribe(signal)) {
        if (signal.aborted) return;
        const seq = BigInt(delta.overviewSeq);
        if (!delta.fullBaseline && (lastSeq === undefined || seq !== lastSeq + 1n)) return;
        lastSeq = seq;
        if (delta.fullBaseline) {
          baselineAt ??= performance.now();
          sessions.clear();
        }
        if (delta.fullBaseline || delta.inventoryChanged) inventoryRevision.current++;
        for (const id of delta.removedWorkSessionRefs) sessions.delete(id);
        for (const item of delta.upsertedSessions) {
          if (includes(item)) sessions.set(item.workSessionRef, item);
          else sessions.delete(item.workSessionRef);
        }
        setCurrent({ watch, work: {
          inventoryRevision: inventoryRevision.current,
          sessions: [...sessions.values()], carrierOnline: delta.carrierOnline,
          attentionItems: delta.attentionItems.filter(item => sessions.has(item.workSessionRef)),
        } });
      }
    }
    // A quiet watch can be healthy, and a stream that overflows repeatedly
    // may send changes before failing. Measure stability from the baseline.
    async function follow() {
      let temporary = false;
      let recoverable = true;
      try {
        await observe();
      } catch (error) {
        const reason = (error as { reasonCode?: string } | null)?.reasonCode;
        temporary = reason === 'RUNTIME_GRPC_UNAVAILABLE' || reason === 'RUNTIME_GRPC_DEADLINE_EXCEEDED'
          || reason === 'SDK_RUNTIME_REMOTE_UNAVAILABLE' || reason === 'electron-runtime-endpoint-unavailable'
          || reason === 'runtime-service-unavailable';
        // WatchSessionOverview reports a subscriber overflow as a conflict
        // only after the baseline. Earlier conflicts are not interruptions.
        recoverable = temporary || (baselineAt !== undefined && reason === 'AGENT_SESSION_CONFLICT');
      }
      if (signal.aborted) return;
      const stable = baselineAt !== undefined && performance.now() - baselineAt >= STABLE_SUBSCRIPTION_MS;
      if (recoverable && (!retried || stable)) {
        retried = true;
        setCurrent(undefined);
        if (temporary) reconnect = setTimeout(follow, 500);
        else void follow();
        return;
      }
      setCurrent({ watch, work: {
        sessions: [], attentionItems: [], carrierOnline: false,
        retry: () => setRevision(value => value + 1),
      } });
    }
    void follow();
    return () => {
      clearTimeout(reconnect);
      controller.abort();
    };
  }, [watch, includes, revision]);
  return current?.watch === watch ? current.work : null;
}

export function useWorkDetail(client: PersonalClient | null, ref: string | undefined, overview: HomeWorkOverview | null, visible: boolean) {
  const [current, setCurrent] = useState<{ client: PersonalClient; ref: string; task: WorkDetail | null }>();
  const summary = overview?.sessions.find(item => item.workSessionRef === ref);
  const needsAttention = overview?.attentionItems.some(item => item.workSessionRef === ref);
  const retry = overview?.retry;
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!client || !ref || !visible || retry) {
      setCurrent(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void client.get(ref, { signal }).then(task => {
      if (!signal.aborted) setCurrent({ client, ref, task: task?.sessionKind === 'pc_work' ? task : null });
    }, () => {
      if (!signal.aborted) setCurrent({ client, ref, task: null });
    });
    return () => controller.abort();
  }, [client, ref, summary, needsAttention, revision, visible, retry]);
  const task = current?.client === client && current.ref === ref ? current.task : undefined;
  return { task, refresh: () => setRevision(value => value + 1) };
}
