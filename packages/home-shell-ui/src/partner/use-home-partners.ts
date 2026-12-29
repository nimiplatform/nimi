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
  sourceRef: Source['sourceRef'];
};
export type ActiveHomePartner = Partner & { agentHandle: NimiLocalAppAgentHandle };
export type HomePartnerState = ReturnType<typeof useHomePartners>;

// An established partner is remembered by correlation only, never a handle
// from a previous connection. A character awaiting first use has no handle.
function choiceOf(partner: HomePartner | null) {
  return partner?.agentBinding != null ? partner.agentBinding : partner;
}

export function useHomePartners({ client, scopeKey, draftActive, visible = true, inventoryRevision, initialDraftTarget }: {
  client: HomePartnerClient | null;
  scopeKey: string;
  draftActive: boolean;
  initialDraftTarget?: ReturnType<typeof choiceOf>;
  visible?: boolean;
  inventoryRevision?: number;
}) {
  const [inventory, setInventory] = useState<Inventory & { selected?: ReturnType<typeof choiceOf> }>();
  const [failed, setFailed] = useState(false);
  const [draftTarget, setDraftTarget] = useState<ReturnType<typeof choiceOf> | undefined>(initialDraftTarget);
  const active = useRef(client);
  const pending = useRef<InventoryRead | null>(null);
  const personal = client?.personal;
  const refresh = useCallback(() => {
    if (!personal || !client) return;
    // Focus and a pending chat lookup must observe the same inventory read.
    if (pending.current) return pending.current;
    const read: InventoryRead = personal.inventory().then(result => {
      if (pending.current !== read) return;
      setInventory(previous => {
        // A first-use pin must not displace a character chosen while the PC was preparing.
        const initialPin = previous?.pinnedAgentBinding === undefined && !previous?.partners.length && result.pinnedAgentBinding;
        return {
          ...result,
          selected: initialPin || previous?.pinnedAgentBinding === result.pinnedAgentBinding ? previous?.selected : undefined,
        };
      });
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
  }, [personal, refresh, scopeKey, visible, inventoryRevision]);

  const partners = inventory?.partners ?? [];
  const pinnedAgentBinding = inventory?.pinnedAgentBinding;
  const status = !personal ? 'offline' : failed ? 'error' : !inventory ? 'loading' : 'ready';
  const current = (choice: ReturnType<typeof choiceOf>) => {
    if (typeof choice !== 'string') return choice;
    return partners.find(item => item.agentBinding === choice && item.agentHandle) ?? null;
  };
  const chosen = inventory?.selected ?? pinnedAgentBinding ?? null;
  const target = current(draftActive && draftTarget !== undefined ? draftTarget : chosen);
  useEffect(() => {
    if (!draftActive) setDraftTarget(undefined);
    else if (draftTarget === undefined && status === 'ready' && target) setDraftTarget(choiceOf(target));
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
    const { partner } = await client.agents.connectCharacter({ sourceRef: choice.sourceRef, requestId: crypto.randomUUID() });
    if (active.current !== client) throw new Error('Partner connection changed.');
    const established = { ...partner, lifecycleStatus: 'active' as const };
    setInventory(previous => previous && ({
      ...previous,
      preparation: undefined,
      selected: previous.selected === choice ? partner.agentBinding : previous.selected,
      partners: [...previous.partners.filter(p => p.agentBinding !== partner.agentBinding), established],
    }));
    // A different draft may be open by the time the host finishes connecting.
    setDraftTarget(previous => previous === choice ? partner.agentBinding : previous);
    if (pending.current) {
      pending.current = null;
      void refresh();
    }
    return established;
  }

  async function pin(partner: HomePartner | null) {
    if (!personal) throw new Error('Partner connection is unavailable.');
    await personal.pin(partner ? (await resolve(partner)).agentHandle : null);
    if (active.current !== client) return;
    // Another terminal can change the pin before this operation's reply arrives.
    pending.current = null;
    setInventory(previous => previous && ({ ...previous, selected: undefined }));
    await refresh();
  }

  async function characters(query: string, cursor?: string) {
    if (!client) throw new Error('Partner connection is unavailable.');
    return client.agents.listCharacters({ query, cursor, pageSize: 12 });
  }
  return { status, preparation: inventory?.preparation, partners, target, pinnedAgentBinding, select, resolve, refresh, pin, characters,
    draftTarget, restoreDraftTarget: setDraftTarget } as const;
}
