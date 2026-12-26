import { createInstance } from 'i18next';
import en from '../locales/en/68-SystemEntry.json';
import zh from '../locales/zh/68-SystemEntry.json';
import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';
// Keep the independent overview's development graph limited to its ten icons.
// The package barrel prebundles the entire icon catalog into this renderer.
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.mjs';
import ArrowUpRight from 'lucide-react/dist/esm/icons/arrow-up-right.mjs';
import Bell from 'lucide-react/dist/esm/icons/bell.mjs';
import BellOff from 'lucide-react/dist/esm/icons/bell-off.mjs';
import CheckCircle2 from 'lucide-react/dist/esm/icons/circle-check.mjs';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.mjs';
import Download from 'lucide-react/dist/esm/icons/download.mjs';
import MoreHorizontal from 'lucide-react/dist/esm/icons/ellipsis.mjs';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.mjs';
import X from 'lucide-react/dist/esm/icons/x.mjs';
import type {
  SystemEntryAction,
  SystemEntryBridge,
  SystemEntryItem,
  SystemEntryLocale,
  SystemEntrySection,
  SystemEntrySnapshot,
  SystemEntryUsage,
} from '../../shared/system-entry-types.js';
import { isSystemEntryLocalOnlyUsage } from '../../shared/system-entry-types.js';

declare global { interface Window { nimiSystemEntry?: SystemEntryBridge } }
const logo = new URL('../assets/logo.png', import.meta.url).href;

// This isolated renderer only loads the strings it displays.
const entryI18n = createInstance();
void entryI18n.init({ resources: { en: { translation: { SystemEntry: en } }, zh: { translation: { SystemEntry: zh } } }, fallbackLng: 'en', initAsync: false });


export function formatSystemEntryCount(value: string | null, locale: SystemEntryLocale): string {
  if (value === null) return '—';
  try { return new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US').format(BigInt(value)); }
  catch { return '—'; }
}

function SourceStatus({ section, empty, locale }: { section: SystemEntrySection; empty: string; locale: SystemEntryLocale }) {
  const t = entryI18n.getFixedT(locale);
  const message = section.status === 'loading' ? t('SystemEntry.loading') : section.status === 'unavailable' ? t('SystemEntry.unavailable') : section.status === 'partial' ? t('SystemEntry.partial') : empty;
  return <p className="se-source-status">{message}</p>;
}

function Item({ item, act, busy, attention }: { item: SystemEntryItem; act: (action: SystemEntryAction) => void; busy: boolean; attention?: boolean }) {
  const content = <><span className="se-item-icon">{attention ? <AlertCircle size={17} aria-hidden="true" /> : <ChevronRight size={17} aria-hidden="true" />}</span><span className="se-item-body"><strong>{item.title}</strong>{item.detail ? <small>{item.detail}</small> : null}</span>{item.action ? <ArrowUpRight size={15} aria-hidden="true" /> : null}</>;
  return item.action
    ? <button className="se-item" disabled={busy} onClick={() => item.action && act(item.action)}>{content}</button>
    : <div className="se-item">{content}</div>;
}

function Section({ label, section, limit, empty, locale, act, busy, action, attention }: { label: string; section: SystemEntrySection; limit: number; empty: string; locale: SystemEntryLocale; act: (action: SystemEntryAction) => void; busy: boolean; action?: SystemEntryAction; attention?: boolean }) {
  const t = entryI18n.getFixedT(locale);
  return <section className={`se-section${attention ? ' se-attention' : ''}`} aria-label={label}>
    <div className="se-section-heading"><h2>{label}</h2>{section.total !== null ? <span className="se-count">{section.total}</span> : null}{action ? <button className="se-text-action" aria-label={`${t('SystemEntry.all')} · ${label}`} disabled={busy} onClick={() => act(action)}>{t('SystemEntry.all')}</button> : null}</div>
    {section.items.length > 0 && section.status !== 'unavailable'
      ? section.items.slice(0, limit).map(item => <Item key={item.id} item={item} act={act} busy={busy} attention={attention} />)
      : <SourceStatus section={section} empty={empty} locale={locale} />}
    {section.items.length > 0 && section.status === 'partial' ? <p className="se-source-status">{t('SystemEntry.partial')}</p> : null}
  </section>;
}

export function SystemEntryUsageView({ usage, locale, onOpen, busy = false }: { usage: SystemEntryUsage; locale: SystemEntryLocale; onOpen?: () => void; busy?: boolean }) {
  const t = entryI18n.getFixedT(locale);
  const available = usage.status === 'available' || usage.status === 'partial';
  const counts = [
    { label: t('SystemEntry.attempts'), value: formatSystemEntryCount(usage.attempts, locale) },
    { label: t('SystemEntry.local'), value: formatSystemEntryCount(usage.localAttempts, locale) },
    { label: t('SystemEntry.cloud'), value: formatSystemEntryCount(usage.cloudAttempts, locale) },
  ];
  // A third of the tray fits up to seven digits plus grouping separators.
  const useRows = counts.some(({ value }) => value.length > 9);
  return <section className="se-usage" aria-label={t('SystemEntry.usage')}>
    <div className="se-section-heading">
      <h2>{t('SystemEntry.usage')}</h2>
      {onOpen && <button className="se-text-action" onClick={onOpen} disabled={busy}>
        {t('SystemEntry.usageDetails')}<ArrowUpRight size={14} aria-hidden="true" />
      </button>}
    </div>
    <div className="se-usage-context">
      <span>{t('SystemEntry.usageScope')}</span>
      <span>{usage.periodLabel}</span>
    </div>
    {available ? <div className="se-usage-summary">
      <dl className={useRows ? 'se-usage-rows' : 'se-usage-counts'}>
        {counts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <div className="se-usage-cost">
        {usage.costs.length > 0 || isSystemEntryLocalOnlyUsage(usage) ? <>
          <span>{t('SystemEntry.estimate')}</span>{' '}
          <strong>{usage.costs.length ? usage.costs.map(cost => (
            <span key={cost.currency}>{cost.currency} {cost.estimate}</span>
          )) : '0'}</strong>
        </> : t('SystemEntry.noPrice')}
      </div>
    </div> : <p className="se-source-status">{usage.status === 'loading' ? t('SystemEntry.loading') : t('SystemEntry.unavailable')}</p>}
    {available && (usage.partial || usage.note) && <div className="se-usage-notice">
      <span className="se-usage-flag">
        <AlertCircle size={14} aria-hidden="true" />
        {usage.partial && t('SystemEntry.partial')}
      </span>
      {usage.note && <span className="se-usage-note">{usage.note}</span>}
    </div>}
  </section>;
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.home-system-activity
// @nimi-authority: rule.nimi.desktop.bridge-ipc.system-entry-isolation
export function SystemEntryApp() {
  const bridge = window.nimiSystemEntry;
  const [snapshot, setSnapshot] = useState<SystemEntrySnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locale = snapshot?.locale ?? (navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en');
  const t = entryI18n.getFixedT(locale);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    let pushed = false;
    const off = bridge.onSnapshot(next => { pushed = true; if (alive) setSnapshot(next); });
    // An owner invalidation delivered while the initial read is in flight
    // must never be overwritten by that read's former-account projection.
    void bridge.getSnapshot().then(next => { if (alive && !pushed) setSnapshot(next); }, () => { if (alive && !pushed) setError('unavailable'); });
    return () => { alive = false; off(); };
  }, [bridge]);
  useEffect(() => { document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'; }, [locale]);
  useEffect(() => {
    // Home resolves both its explicit preference and system changes. The
    // isolated overview receives only that display value, never its store.
    document.documentElement.style.colorScheme = snapshot?.colorScheme ?? 'light dark';
  }, [snapshot?.colorScheme]);
  useEffect(() => {
    if (!bridge) return;
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      void bridge.close().catch(() => setError('unavailable'));
    };
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [bridge]);

  const act = useCallback((action: SystemEntryAction) => {
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    void bridge.act({ action, generation: snapshot?.admission.generation ?? 'unavailable', revision: snapshot?.revision ?? 0 })
      .catch(failure => setError(String(failure).includes('stale') ? 'stale' : 'unavailable'))
      .finally(() => setBusy(false));
  }, [bridge, busy, snapshot]);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([hidden])')];
    const first = buttons[0], last = buttons.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  const data = snapshot?.admission.state === 'ready' && snapshot.observation === 'current' ? snapshot.projection : null;
  const gateTitle = snapshot?.admission.state === 'login-required' ? t('SystemEntry.login') : snapshot?.admission.state === 'recovery-required' ? t('SystemEntry.recovery') : snapshot?.admission.state === 'locked' ? t('SystemEntry.locked') : t('SystemEntry.unknown');
  const service = data?.service === 'running' ? t('SystemEntry.ready') : data?.service === 'degraded' ? t('SystemEntry.degraded') : data?.service === 'starting' ? t('SystemEntry.starting') : data?.service === 'stopped' ? t('SystemEntry.stopped') : t('SystemEntry.serviceUnavailable');
  const paused = Boolean(data && data.notificationsPausedUntil > Date.now());
  const notificationLabel = !data?.notificationsEnabled ? t('SystemEntry.notificationSettings') : paused ? t('SystemEntry.resume') : t('SystemEntry.pause');
  const notificationAction: SystemEntryAction = { kind: !data?.notificationsEnabled ? 'notification-settings' : paused ? 'resume-notifications' : 'pause-notifications' };

  return <div className="se-root" onKeyDown={keyDown}>
    <header className="se-header"><img src={logo} alt="" /><h1>Nimi</h1><button className="se-icon-button" aria-label={t('SystemEntry.more')} onClick={() => void bridge?.openMenu().catch(() => setError('unavailable'))}><MoreHorizontal size={20} /></button><button className="se-icon-button" aria-label={t('SystemEntry.close')} onClick={() => void bridge?.close().catch(() => setError('unavailable'))}><X size={18} /></button></header>
    <main className="se-body">
      {!bridge && <p className="se-empty">{t('SystemEntry.nativeOnly')}</p>}
      {bridge && data && <>
        <div className="se-service">{data.service === 'running' ? <CheckCircle2 size={15} aria-hidden="true" /> : <AlertCircle size={15} aria-hidden="true" />}<span>{service}</span></div>
        {(data.attention.items.length > 0 || data.attention.status === 'unavailable' || data.attention.status === 'partial') && <Section label={t('SystemEntry.attention')} section={data.attention} limit={2} empty={t('SystemEntry.noAttention')} locale={locale} act={act} busy={busy} action={{ kind: 'messages' }} attention />}
        <Section label={t('SystemEntry.work')} section={data.work} limit={3} empty={t('SystemEntry.noWork')} locale={locale} act={act} busy={busy} action={{ kind: 'activity' }} />
        <Section label={t('SystemEntry.recent')} section={data.recent} limit={2} empty={t('SystemEntry.noRecent')} locale={locale} act={act} busy={busy} action={{ kind: 'chat' }} />
        <Section label={t('SystemEntry.apps')} section={data.apps} limit={2} empty={t('SystemEntry.noApps')} locale={locale} act={act} busy={busy} action={{ kind: 'apps' }} />
        {(data.downloads.items.length > 0 || data.downloads.status === 'unavailable') && <Section label={t('SystemEntry.downloads')} section={data.downloads} limit={1} empty={t('SystemEntry.unavailable')} locale={locale} act={act} busy={busy} action={{ kind: 'downloads' }} />}
        <SystemEntryUsageView usage={data.usage} locale={locale} busy={busy} onOpen={() => act({ kind: 'usage' })} />
      </>}
      {bridge && !data && <div className="se-empty" role="status"><AlertCircle size={25} aria-hidden="true" /><h2>{snapshot?.admission.state === 'ready' ? t('SystemEntry.disconnected') : gateTitle}</h2><p>{snapshot?.admission.state === 'ready' ? snapshot.observation === 'waiting' ? t('SystemEntry.loadingDetail') : t('SystemEntry.disconnectedDetail') : t('SystemEntry.gateDetail')}</p><button className="se-secondary" disabled={busy} onClick={() => act({ kind: 'refresh' })}><RefreshCw size={15} aria-hidden="true" />{t('SystemEntry.refresh')}</button></div>}
    </main>
    <footer className="se-footer">
      {(error || snapshot?.actionError) && <p className="se-error" role="alert">
        <AlertCircle size={15} aria-hidden="true" />
        {error === 'stale' ? t('SystemEntry.stale') : t('SystemEntry.failed')}
      </p>}
      <div className="se-actions">
        <button className="se-primary" disabled={!bridge || busy} onClick={() => act({ kind: 'home' })}>{t('SystemEntry.openHome')}</button>
        {data && <button className="se-icon-button" disabled={busy} aria-label={notificationLabel} title={notificationLabel} onClick={() => act(notificationAction)}>
          {paused || !data.notificationsEnabled ? <BellOff size={18} /> : <Bell size={18} />}
        </button>}
        <button className="se-icon-button" disabled={!bridge || busy} aria-label={t('SystemEntry.downloads')} title={t('SystemEntry.downloads')} onClick={() => act({ kind: 'downloads' })} hidden={!data}>
          <Download size={18} />
        </button>
      </div>
    </footer>
  </div>;
}
