import React, { useId, useState, type ReactNode } from 'react';
import { Globe2, Info, Monitor, SearchX, ShieldCheck } from 'lucide-react';
import { Button, NimiText, SearchField } from '@nimiplatform/kit/ui';
import { HomeRecessedWell } from './stage.js';

export function HomeDeviceSummary({ label, title, subject, description, control, children, phase, ready }: {
  label: string;
  title: string;
  subject?: string;
  description: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  phase?: string;
  ready?: boolean;
}) {
  return (
    <section aria-label={label} className="home-device" data-host-phase={phase} data-ready={ready || undefined}>
      <div className="home-device-row">
        <span className="home-device-icon" aria-hidden="true"><Monitor size={22} /></span>
        <div className="home-device-copy">
          <div><h2>{title}</h2>{subject && <span>{subject}</span>}</div>
          <p>{description}</p>
        </div>
        {control}
      </div>
      {children}
    </section>
  );
}

export function HomeDeviceControl({ label, status, tone, children }: {
  label: string;
  status: string;
  tone?: 'success' | 'warning' | 'muted';
  children?: ReactNode;
}) {
  return (
    <div className="home-device-control">
      <div>
        <div>{label}</div>
        <div className="home-device-status" data-tone={tone} role="status">{status}</div>
      </div>
      {children}
    </div>
  );
}

type AccessSource = {
  clientId: string;
  appId: string;
  displayName: string;
  origin: string;
  officialManager: boolean;
  state: number;
};
type AccessFilter = 'all' | 'pending' | 'connected' | 'paused';

export function useHomeAccessSources<Source extends AccessSource, Connection extends { clientId: string }>(
  sources: readonly Source[],
  connections: readonly Connection[],
  states: { PENDING: number; CHANGED: number; PAUSED: number },
  locale: string,
) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AccessFilter>('all');
  const connectionsBySource = new Map<string, Connection[]>();
  for (const connection of connections) {
    const group = connectionsBySource.get(connection.clientId);
    if (group) group.push(connection);
    else connectionsBySource.set(connection.clientId, [connection]);
  }
  const isPendingSource = (source: Source) => source.state === states.PENDING || source.state === states.CHANGED;
  const connected = (source: Source) => connectionsBySource.has(source.clientId);
  const matches = {
    all: () => true,
    pending: isPendingSource,
    connected,
    paused: (source: Source) => source.state === states.PAUSED,
  };
  const counts = {
    all: sources.length,
    pending: sources.filter(isPendingSource).length,
    connected: sources.filter(connected).length,
    paused: sources.filter(matches.paused).length,
  };
  const keyword = search.trim().toLocaleLowerCase(locale);
  const visible = sources.filter((source) => matches[filter](source) && (
    !keyword || [source.displayName, source.origin, source.appId].some((value) => value.toLocaleLowerCase(locale).includes(keyword))
  ));
  return {
    connectionsBySource,
    isPendingSource,
    visiblePending: visible.filter(isPendingSource),
    visibleManaged: visible.filter((source) => !isPendingSource(source)).sort((a, b) => Number(connected(b)) - Number(connected(a))),
    controls: { counts, search, setSearch, filter, setFilter },
  };
}

export function HomeAccessSection({ title, helpLabel, help, controls, labels, showCounts = true, action, children }: {
  title: string;
  helpLabel: string;
  help: string;
  controls?: ReturnType<typeof useHomeAccessSources>['controls'];
  labels?: Record<AccessFilter | 'filterByAccessStatus' | 'clearSearch' | 'searchAppsOrOrigins' | 'searchAccessSources', string>;
  showCounts?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const helpId = useId();
  const showFilters = controls && labels && controls.counts.all > 0;
  return (
    <section className="home-access" aria-label={title}>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex min-w-0 flex-wrap items-center gap-3.5">
          <div className="flex flex-wrap items-center gap-1">
            <NimiText as="h3" role="section-title" className="text-[0.9375rem]">{title}</NimiText>
            <Button
              tone="ghost"
              size="sm"
              leadingIcon={<Info size={14} aria-hidden="true" />}
              aria-expanded={open}
              aria-controls={helpId}
              onClick={() => setOpen(!open)}
              className="px-2 text-xs text-[var(--nimi-text-secondary)]"
            >
              {helpLabel}
            </Button>
          </div>
          {showFilters ? (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label={labels.filterByAccessStatus}>
              {(['all', 'pending', 'connected', 'paused'] as const).map((key) => (
                <Button
                  key={key}
                  tone={controls.filter === key ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={controls.filter === key}
                  onClick={() => controls.setFilter(key)}
                  className="min-h-7 px-2.5 text-xs font-medium"
                >
                  {key === 'pending' && controls.counts[key] > 0 ? (
                    <span className="size-1.5 rounded-full bg-[var(--nimi-status-warning)]" aria-hidden="true" />
                  ) : null}
                  <span>{labels[key]}</span>
                  {showCounts && <span className="text-[0.6875rem] tabular-nums text-[var(--nimi-text-muted)]">{controls.counts[key]}</span>}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
        {action || showFilters ? (
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
            {action}
            {showFilters ? (
              <div className="w-full sm:w-52">
                <SearchField
                  value={controls.search}
                  onChange={(event) => controls.setSearch(event.target.value)}
                  onClear={() => controls.setSearch('')}
                  clearLabel={labels.clearSearch}
                  placeholder={labels.searchAppsOrOrigins}
                  aria-label={labels.searchAccessSources}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <p id={helpId} hidden={!open} className="px-1 text-sm leading-relaxed text-[var(--nimi-text-secondary)]">{help}</p>
      {children}
    </section>
  );
}

export function HomeAccessEmpty({ kind, title, description, children }: {
  kind: 'empty' | 'locked' | 'no-match';
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  const Icon = kind === 'locked' ? ShieldCheck : kind === 'empty' ? Globe2 : SearchX;
  return (
    <HomeRecessedWell padding="none" className="flex flex-col items-center gap-2.5 px-6 py-8 text-center">
      <div className={`flex size-10 items-center justify-center rounded-[var(--nimi-radius-md)] ${kind === 'locked'
        ? 'bg-[var(--nimi-surface-card)] text-[var(--nimi-text-muted)]'
        : 'bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_10%,transparent)] text-[var(--home-device-accent)]'}`}>
        <Icon size={18} aria-hidden="true" />
      </div>
      <NimiText role="label">{title}</NimiText>
      {description && <NimiText role="helper" className="max-w-sm">{description}</NimiText>}
      {children}
    </HomeRecessedWell>
  );
}

const SOURCE_AVATAR_TONES = [
  { bg: 'color-mix(in srgb, var(--nimi-action-primary-bg) 12%, transparent)', fg: 'var(--home-device-accent)' },
  { bg: 'color-mix(in srgb, var(--nimi-status-success) 13%, transparent)', fg: 'var(--nimi-status-success-soft-text)' },
  { bg: 'color-mix(in srgb, var(--nimi-color-indigo) 13%, transparent)', fg: 'var(--nimi-color-indigo)' },
  { bg: 'color-mix(in srgb, var(--nimi-status-info) 13%, transparent)', fg: 'var(--nimi-status-info-soft-text)' },
] as const;

function pickSourceTone(seed: string, officialManager: boolean, pending: boolean) {
  if (pending) {
    return {
      bg: 'var(--nimi-status-warning-soft-bg)',
      fg: 'var(--nimi-status-warning-soft-text)',
    };
  }
  if (officialManager) {
    return SOURCE_AVATAR_TONES[0];
  }
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return SOURCE_AVATAR_TONES[hash % SOURCE_AVATAR_TONES.length]!;
}

function sourceInitial(displayName: string) {
  const trimmed = displayName.trim();
  return trimmed ? Array.from(trimmed)[0]!.toUpperCase() : '?';
}

function formatOriginHost(origin: string) {
  return origin.replace(/^https?:\/\//i, '');
}

export function HomeAccessSourceHeader({
  source, status, managerLabel, appLabel, pending, paused, live, sessionLabel, children,
}: {
  source: AccessSource;
  status: string;
  managerLabel: string;
  appLabel?: string;
  pending?: boolean;
  paused?: boolean;
  live?: boolean;
  sessionLabel?: string;
  children: ReactNode;
}) {
  const tone = pickSourceTone(source.clientId, source.officialManager, Boolean(pending));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-[1_1_220px] items-center gap-3.5">
        <div
          aria-hidden="true"
          style={paused ? undefined : { backgroundColor: tone.bg, color: tone.fg }}
          className={`flex size-10 shrink-0 items-center justify-center rounded-[var(--nimi-radius-md)] text-sm font-semibold ${
            paused ? 'bg-[var(--nimi-surface-card)] text-[var(--nimi-text-muted)]' : ''
          }`}
        >
          {source.officialManager ? <ShieldCheck size={18} /> : sourceInitial(source.displayName)}
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <NimiText as="h4" role="label" className={paused ? 'text-[var(--nimi-text-muted)]' : 'text-[var(--nimi-text-primary)]'}>
              {source.displayName}
            </NimiText>
            {pending ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--nimi-status-warning-soft-text)]">
                <span className="size-1.5 shrink-0 rounded-full bg-[var(--nimi-status-warning)]" aria-hidden="true" />
                {status}
              </span>
            ) : source.officialManager ? (
              <span className="text-xs font-medium text-[var(--home-device-accent)]">{managerLabel}</span>
            ) : null}
            {sessionLabel && <span className="text-xs font-medium text-[var(--nimi-text-secondary)]">{sessionLabel}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--nimi-text-muted)]">
            <span className="font-mono break-all select-text">{formatOriginHost(source.origin)}</span>
            <span className="text-[var(--nimi-border-subtle)]" aria-hidden="true">·</span>
            {pending ? (
              <span>{source.officialManager ? managerLabel : appLabel}</span>
            ) : live && !paused ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--nimi-status-success-soft-text)]">
                <span className="size-1.5 rounded-full bg-[var(--nimi-status-success)]" aria-hidden="true" />
                {status}
              </span>
            ) : (
              <span className={paused ? undefined : 'text-[var(--nimi-text-secondary)]'}>{status}</span>
            )}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">{children}</div>
    </div>
  );
}
