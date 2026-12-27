import type { ReactNode } from 'react';
import { Button, NimiText } from '@nimiplatform/kit/ui';
import { HomeSettingsSection } from './sections.js';
import { HomeRecessedWell } from '../stage.js';

type LoginSession = {
  id: string;
  current: boolean;
  createdAt: string;
  authenticatedAt?: string | null;
};

export function HomeLoginSessionList<T extends LoginSession>({
  title, description, rows, busy, loading, labels, onSelect, onRefresh, onMore, children,
}: {
  title: string;
  description: string;
  rows: readonly T[];
  busy: boolean;
  loading: boolean;
  labels: {
    current: string;
    other: string;
    created: (date: string) => string;
    verified: (date: string) => string;
    revokeCurrent: string;
    revoke: string;
    refresh: string;
    more: string;
    revokeOthers: string;
  };
  onSelect: (selection: T | 'others') => void;
  onRefresh: () => void;
  onMore?: () => void;
  children?: ReactNode;
}) {
  const sessions = [...new Map(rows.map((row) => [row.id, row])).values()];
  const current = sessions.find((row) => row.current);
  const others = sessions.filter((row) => !row.current);
  return (
    <HomeSettingsSection title={title} description={description}>
      <HomeRecessedWell>
        {children}
        <ul className="divide-y divide-[var(--nimi-border-subtle)]">
          {(current ? [current, ...others] : others).map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex min-w-0 flex-col gap-1">
                <NimiText role="label">{row.current ? labels.current : labels.other}</NimiText>
                <NimiText role="caption">{labels.created(row.createdAt)}</NimiText>
                {row.authenticatedAt && (
                  <NimiText role="caption">{labels.verified(row.authenticatedAt)}</NimiText>
                )}
              </div>
              <Button tone="secondary" size="sm" disabled={busy} onClick={() => onSelect(row)}>
                {row.current ? labels.revokeCurrent : labels.revoke}
              </Button>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button tone="ghost" size="sm" disabled={busy || loading} onClick={onRefresh}>
            {labels.refresh}
          </Button>
          {onMore && (
            <Button tone="secondary" size="sm" disabled={busy || loading} onClick={onMore}>
              {labels.more}
            </Button>
          )}
          {(others.length > 0 || onMore) && (
            <Button tone="secondary" size="sm" disabled={busy} onClick={() => onSelect('others')}>
              {labels.revokeOthers}
            </Button>
          )}
        </div>
      </HomeRecessedWell>
    </HomeSettingsSection>
  );
}
