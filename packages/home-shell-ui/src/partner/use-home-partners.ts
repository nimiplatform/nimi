import { useCallback, useEffect, useRef, useState } from 'react';
import type { NimiAppRuntimeClient, NimiLocalAppAgentHandle } from '@nimiplatform/kit/core/sdk-contract';

export type HomePartnerClient = Pick<NimiAppRuntimeClient, 'agents' | 'personal'>;
export type PersonalClient = NonNullable<HomePartnerClient['personal']>;
type Inventory = Awaited<ReturnType<PersonalClient['inventory']>>;
type InventoryRead = Promise<Inventory['partners'] | undefined>;
type Source = Awaited<ReturnType<HomePartnerClient['agents']['listCharacters']>>['items'][number];
type Partner = Inventory['partners'][number];
export type HomePartner = Partner | {
  agentHandle: null;
  agentBinding: null;
  displayName: string;
  avatarUrl: string | null;
  lifecycleStatus: 'available';
  sourceRef?: Source['sourceRef'];
};
export type ActiveHomePartner = Partner & { agentHandle: NimiLocalAppAgentHandle };
export type HomePartnerState = ReturnType<typeof useHomePartners>;

// An established partner is remembered by correlation only, never a handle
// from a previous connection. A character awaiting first use has no handle.
function choiceOf(partner: HomePartner | null) {
  return partner?.agentBinding != null ? partner.agentBinding : partner;
}

// Only Home preselects nimi. An official release supplies the complete Realm
// source reference, including world and revision. Never match a display name.
const nimi = { agentHandle: null, agentBinding: null, displayName: 'nimi', avatarUrl: null, lifecycleStatus: 'available' } satisfies HomePartner;
function officialSource(): Source['sourceRef'] | undefined {
  const ref = import.meta.env?.VITE_NIMI_HOME_CHARACTER_SOURCE;
  if (!ref) return;
  try { return JSON.parse(ref); } catch { return; }
}

export function useHomePartners({ client, scopeKey, draftActive, visible = true, initialDraftTarget }: {
  client: HomePartnerClient | null;
  scopeKey: string;
  draftActive: boolean;
  initialDraftTarget?: ReturnType<typeof choiceOf>;
  visible?: boolean;
}) {
  const [inventory, setInventory] = useState<Inventory & { nimiBinding?: string; selected?: ReturnType<typeof choiceOf> }>();
  const [failed, setFailed] = useState(false);
  const [draftTarget, setDraftTarget] = useState<ReturnType<typeof choiceOf> | undefined>(initialDraftTarget);
  const active = useRef(client);
  const pending = useRef<InventoryRead | null>(null);
  const personal = client?.personal;
  const refresh = useCallback(() => {
    if (!personal || !client) return;
    // Focus and a pending chat lookup must observe the same inventory read.
    if (pending.current) return pending.current;
    const read: InventoryRead = personal.inventory().then(async result => {
      if (pending.current !== read) return;
      // Another terminal may already have opened nimi's main conversation.
      // Exact lookup is read-only. A catalog outage must not hide the inventory.
      let nimiBinding: string | undefined;
      const sourceRef = officialSource();
      if (sourceRef && result.pinnedAgentBinding === undefined && result.partners.length) {
        const exact = await client.agents.listCharacters({ sourceRef }).catch(() => null);
        nimiBinding = exact?.items[0]?.existingPartner?.agentBinding;
      }
      if (pending.current !== read) return;
      setInventory(previous => ({
        ...result, nimiBinding,
        selected: previous?.pinnedAgentBinding === result.pinnedAgentBinding ? previous?.selected : undefined,
      }));
      setFailed(false);
      return result.partners;
    }).catch(() => {
      if (pending.current === read) setFailed(true);
      return undefined;
    }).finally(() => {
      if (pending.current === read) pending.current = null;
    });
    pending.current = read;
    return read;
  }, [client, personal]);

  useEffect(() => {
    active.current = client;
    setInventory(undefined);
    setFailed(false);
    return () => {
      active.current = null;
      pending.current = null;
    };
  }, [client, scopeKey]);

  useEffect(() => {
    if (!visible || !personal) return;
    void refresh();
    // A pin may have changed on the other terminal while Home was away.
    const resume = () => { void refresh(); };
    window.addEventListener('focus', resume);
    return () => {
      pending.current = null;
      window.removeEventListener('focus', resume);
    };
  }, [personal, refresh, scopeKey, visible]);

  const partners = inventory?.partners ?? [];
  const pinnedAgentBinding = inventory?.pinnedAgentBinding;
  const status = !personal ? 'offline' : failed ? 'error' : !inventory ? 'loading' : 'ready';
  const current = (choice: ReturnType<typeof choiceOf>) => {
    if (typeof choice !== 'string') return choice;
    return partners.find(item => item.agentBinding === choice && item.agentHandle) ?? null;
  };
  const binding = pinnedAgentBinding ?? inventory?.nimiBinding;
  const preferred = binding ?? (inventory && !partners.length ? nimi : null);
  // A local choice lasts only until the host confirms a new preference.
  // An existing draft keeps the partner it was started with.
  const chosen = inventory?.selected ?? preferred;
  const target = current(draftActive && draftTarget !== undefined ? draftTarget : chosen);
  useEffect(() => {
    if (!draftActive) setDraftTarget(undefined);
    else if (draftTarget === undefined && status === 'ready') setDraftTarget(choiceOf(target));
  }, [draftActive, draftTarget, status, target]);

  function select(partner: HomePartner) {
    const selected = choiceOf(partner);
    setInventory(previous => previous && ({ ...previous, selected }));
    if (draftActive) setDraftTarget(selected);
  }

  async function resolve(choice: HomePartner | null = target): Promise<ActiveHomePartner> {
    if (!client || !choice || status !== 'ready') throw new Error('Select an available partner.');
    if (choice.agentBinding !== null) {
      const partner = current(choice.agentBinding);
      if (!partner?.agentHandle) throw new Error('The selected partner is unavailable.');
      return { ...partner, agentHandle: partner.agentHandle };
    }
    const sourceRef = choice.sourceRef ?? officialSource();
    if (!sourceRef) throw Object.assign(new Error('The official nimi character is unavailable.'), { reasonCode: 'HOME_CHARACTER_UNAVAILABLE' });
    const { partner } = await client.agents.connectCharacter({ sourceRef, requestId: crypto.randomUUID() });
    if (active.current !== client) throw new Error('Partner connection changed.');
    pending.current = null;
    const established = { ...partner, lifecycleStatus: 'active' as const };
    setInventory(previous => previous && ({
      ...previous,
      partners: [...previous.partners.filter(p => p.agentBinding !== partner.agentBinding), established],
    }));
    if (choice === target) select(established);
    return established;
  }

  async function pin(partner: HomePartner | null) {
    if (!personal) throw new Error('Partner connection is unavailable.');
    const pinned = await personal.pin(partner ? (await resolve(partner)).agentHandle : null);
    if (active.current !== client) return;
    pending.current = null;
    setInventory(previous => previous && ({ ...previous, pinnedAgentBinding: pinned, selected: undefined }));
  }

  async function characters(query: string, cursor?: string) {
    if (!client) throw new Error('Partner connection is unavailable.');
    return client.agents.listCharacters({ query, cursor, pageSize: 12 });
  }
  return { status, partners, target, pinnedAgentBinding, select, resolve, refresh, pin, characters,
    draftTarget, restoreDraftTarget: setDraftTarget } as const;
}
