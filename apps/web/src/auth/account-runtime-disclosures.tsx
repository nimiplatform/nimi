import { useEffect, useRef, useState } from 'react';
import { Globe2, ShieldCheck } from 'lucide-react';
import { HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import { Button, InlineAlert, NimiText, StatusBadge } from '@nimiplatform/kit/ui';
import type { RealmModel } from '@nimiplatform/sdk/realm';
import { createWebAccountRealm, createWebBrowserRealm } from './browser-realm.js';
import { accountReadProblem, useAccountCopy } from './account-center-copy.js';

export function AccountRuntimeDisclosures({ accountId }: { accountId: string }) {
  const c = useAccountCopy();
  const [items, setItems] = useState<readonly RealmModel<'RuntimeClientDisclosureDto'>[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const owner = useRef(0);

  useEffect(() => {
    const generation = ++owner.current;
    setItems(null);
    setError(null);
    setSelection(null);
    setBusy(false);
    void createWebBrowserRealm()
      .generated
      .listMyRuntimeClientDisclosures({ path: {}, query: { expectedAccountId: accountId } })
      .then((result) => {
        if (generation === owner.current) setItems(result.items);
      })
      .catch((reason) => {
        if (generation === owner.current) setError(accountReadProblem(reason, c));
      });
    return () => {
      owner.current += 1;
    };
  }, [accountId, attempt, c]);

  async function forget(id: string) {
    if (busy || id !== selection) return;
    const generation = owner.current;
    setBusy(true);
    setError(null);
    try {
      await createWebAccountRealm(accountId).generated.revokeMyRuntimeClientDisclosure({
        path: { disclosureId: id },
        query: { expectedAccountId: accountId },
      });
      if (generation === owner.current) {
        setItems((current) => current?.filter((item) => item.id !== id) ?? null);
        setSelection(null);
      }
    } catch (reason) {
      if (generation === owner.current) setError(accountReadProblem(reason, c));
    } finally {
      if (generation === owner.current) setBusy(false);
    }
  }

  return (
    <section className="ac-section space-y-4" aria-labelledby="ac-disclosures-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck size={18} className="text-[var(--nimi-action-primary-bg)]" aria-hidden="true" />
          <h2 id="ac-disclosures-heading" className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {c('disclosuresTitle')}
          </h2>
        </div>
        {items && items.length > 0 ? (
          <StatusBadge tone="neutral">{items.length}</StatusBadge>
        ) : null}
      </div>

      {error ? (
        <InlineAlert
          tone="danger"
          action={(
            <Button
              size="sm"
              tone="secondary"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {c('retry')}
            </Button>
          )}
        >
          {error}
        </InlineAlert>
      ) : null}

      {items === null && !error ? (
        <NimiText role="helper" aria-live="polite">
          {c('loading')}
        </NimiText>
      ) : null}

      {items?.length === 0 ? (
        <HomeRecessedWell padding="md">
          <NimiText role="helper" className="text-[var(--nimi-text-secondary)]">
            {c('disclosuresEmpty')}
          </NimiText>
        </HomeRecessedWell>
      ) : null}

      {items && items.length > 0 ? (
        <ul className="space-y-3">
          {items.map((item) => {
            const confirming = selection === item.id;
            return (
              <li key={item.id}>
                <HomeRecessedWell padding="md" className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Globe2 size={15} className="shrink-0 text-[var(--nimi-text-muted)]" aria-hidden="true" />
                        <strong className="text-sm font-semibold text-[var(--nimi-text-primary)]">
                          {item.displayName}
                        </strong>
                        <StatusBadge tone="neutral">
                          {c('disclosuresRevision')} {item.sourceRevision}
                        </StatusBadge>
                      </div>
                      <p className="break-all font-mono text-xs text-[var(--nimi-text-muted)]">
                        {item.origin}
                      </p>
                    </div>
                    {!confirming ? (
                      <Button
                        size="sm"
                        tone="secondary"
                        disabled={busy}
                        onClick={() => setSelection(item.id)}
                      >
                        {c('disclosuresForget')}
                      </Button>
                    ) : null}
                  </div>

                  {confirming ? (
                    <div className="space-y-2.5 border-t border-[var(--nimi-border-subtle)] pt-3">
                      <NimiText role="helper" className="text-[var(--nimi-text-secondary)]">
                        {c('disclosuresConsequence')}
                      </NimiText>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          tone="danger"
                          disabled={busy}
                          loading={busy}
                          onClick={() => void forget(item.id)}
                        >
                          {c('disclosuresForget')}
                        </Button>
                        <Button
                          size="sm"
                          tone="secondary"
                          disabled={busy}
                          onClick={() => setSelection(null)}
                        >
                          {c('cancel')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </HomeRecessedWell>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
