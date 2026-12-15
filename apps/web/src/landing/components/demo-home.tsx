import { useState, type Ref } from 'react';
import { Bell, Cpu, Filter, Search } from 'lucide-react';
import { Button, Popover, PopoverContent, PopoverTrigger } from '@nimiplatform/kit/ui';
import type { HeroDemo, HeroDemoSurface } from '../content/landing-content.js';
import type { DemoHomeMessage } from '../content/home-demo-content.js';
import { AppArtworkIcon } from './demo-app-artwork.js';
import { DemoHomeComposer } from './demo-home-composer.js';
import { demoText } from './demo-home-ui.js';
import { useHeroDemoSession } from './hero-demo-context.js';

export type DemoNavigate = (surface: HeroDemoSurface, target?: string) => void;
export type DemoMessageProps = {
  demo: HeroDemo;
  messages: DemoHomeMessage[];
  onNavigate: DemoNavigate;
  onRead: (id: string) => void;
  onHide: (id: string) => void;
};

type HomeActions = {
  onNavigate: DemoNavigate;
  onOpenApp: (appId: string) => void;
  onOpenChat: (id: string, text?: string) => void;
};

function DemoQuickJump({ demo, onOpenApp, onOpenChat, onNavigate, onClose }: HomeActions & {
  demo: HeroDemo;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const destinations = [
    ...demo.chat.agents.map(agent => ({
      label: agent.name, group: demo.home.partners, open: () => onOpenChat(agent.id),
    })),
    ...Object.entries(demo.nav).map(([surface, label]) => ({
      label, group: demo.windowTitle, open: () => onNavigate(surface as HeroDemoSurface),
    })),
    ...demo.apps.items.map(app => ({
      label: app.name, group: demo.nav.apps, open: () => onOpenApp(app.id),
    })),
    ...demo.home.capabilities.map(item => ({
      label: item.label, group: demo.nav.runtime, open: () => onNavigate('runtime', item.id),
    })),
  ].filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  const jump = (item: typeof destinations[number]) => {
    onClose();
    item.open();
  };
  return (
    <>
      <input type="search" value={query} aria-label={demo.home.search} placeholder={demo.home.searchHint}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && destinations[0]) jump(destinations[0]);
        }} />
      {destinations.map(item => (
        <button type="button" key={`${item.group}-${item.label}`} onClick={() => jump(item)}>
          {item.label}<small className="ml-auto">{item.group}</small>
        </button>
      ))}
      {!destinations.length && <p className="p-3">{demo.home.noResults}</p>}
    </>
  );
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r015
export function DemoHomeSurface({
  demo, messages, onNavigate, onRead, onHide, onOpenChat, openChatRef, partnerId, guideHighlightAppId, onOpenApp,
}: DemoMessageProps & HomeActions & {
  openChatRef?: Ref<HTMLButtonElement>;
  partnerId?: string;
  guideHighlightAppId?: string;
}) {
  const c = demo.home;
  const t = demoText(demo);
  const { recentApps, preferences } = useHeroDemoSession();
  const [searchOpen, setSearchOpen] = useState(false);
  const pending = messages.filter(item => item.pending).length;
  const ready = c.capabilities.filter(item => item.ready).length;
  const connections = c.integrations.reduce((sum, item) => sum + item.connections, 0);
  const dockIds = new Set(['nimi.zhiyu', ...recentApps, ...demo.apps.items.map(item => item.id)]);
  const dock = [...dockIds].slice(0, 7).map(id => demo.apps.items.find(item => item.id === id)!);
  const receivers = demo.apps.items.filter(app => app.access.some(access => access === 'agent.body.pc'));

  return (
    <div className="demo-home" data-demo-home onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
    }}>
      <header className="demo-home-header">
        <span>{c.date}</span>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="demo-home-notifications">
              <Bell size={14} />
              {pending ? t(`${pending} 项待确认 · 消息`, `${pending} pending · Messages`) : c.messages}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="demo-home-inbox" data-demo-nested-dialog data-demo-theme={preferences.theme}>
            <DemoMessages demo={demo} messages={messages} onNavigate={onNavigate} onRead={onRead} onHide={onHide} />
          </PopoverContent>
        </Popover>
        <Popover open={searchOpen} onOpenChange={setSearchOpen}>
          <PopoverTrigger asChild>
            <button type="button" aria-keyshortcuts="Control+k Meta+k" aria-label={c.quickJump} title={c.quickJump}>
              <Search size={13} /><kbd>Ctrl+K</kbd>
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="demo-home-picker demo-home-jump" data-demo-nested-dialog data-demo-theme={preferences.theme}>
            <DemoQuickJump demo={demo} onNavigate={onNavigate} onOpenApp={onOpenApp} onOpenChat={onOpenChat}
              onClose={() => setSearchOpen(false)} />
          </PopoverContent>
        </Popover>
      </header>
      <section className="demo-home-center">
        <h1>{c.greeting}</h1>
        <DemoHomeComposer
          demo={demo}
          partnerId={partnerId}
          openChatRef={openChatRef}
          onOpenChat={onOpenChat}
          onAllPartners={() => onNavigate('explore', 'partners')}
        />
        <div className="demo-home-shortcuts">
          <div className="demo-home-apps">
            <h2>{c.frequentApps}</h2>
            {dock.map(app => (
              <button type="button" key={app.id} title={app.name} aria-label={app.name}
                className={guideHighlightAppId === app.id ? 'is-guide-target' : undefined}
                data-hero-guide-target={app.id === 'nimi.zhiyu' ? 'open-zhiyu' : undefined}
                onClick={() => onOpenApp(app.id)}>
                <AppArtworkIcon item={app} size="xs" />
              </button>
            ))}
            <button type="button" className="demo-dock-more" onClick={() => onNavigate('apps')}
              aria-label={c.allApps} title={c.allApps}>
              +{demo.apps.items.length - dock.length}
            </button>
          </div>
          <label className="demo-home-receiver">
            {c.workReceiver}
            <select defaultValue={receivers[0]?.id}>
              <option value="">{c.noReceiver}</option>
              {receivers.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
            </select>
          </label>
        </div>
      </section>
      <footer className="demo-home-status">
        <button type="button" onClick={() => onNavigate('diagnostics')}>
          <i className="demo-status-dot" />{c.engineReady}
        </button>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={() => onNavigate('runtime')}>
          {t(`${ready} 项本机 AI 就绪`, `${ready} local AI ready`)}
        </button>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={() => onNavigate('diagnostics', 'usage')}>{c.activity}</button>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={() => onNavigate('integrations')}>
          {t(`已连 ${connections} 个外部通道`, `${connections} integrations active`)}
        </button>
      </footer>
    </div>
  );
}

export function DemoMessages({
  demo,
  messages,
  onNavigate,
  onRead,
  onHide,
  full = false,
}: DemoMessageProps & { full?: boolean }) {
  const c = demo.home;
  const [filter, setFilter] = useState('all');
  const [source, setSource] = useState('all');
  const [showFilters, setShowFilters] = useState(full);
  const pending = messages.filter((item) => item.pending).length;
  const visible = messages.filter(
    (item) =>
      (filter === 'all' || (filter === 'unread' ? item.unread : item.pending)) &&
      (source === 'all' || item.source === source),
  );
  return (
    <div className={full ? 'demo-message-center' : 'demo-message-column'}>
      <header className="demo-section-title">
        <h2>{full ? demo.nav.messages : c.messages}</h2>
        {pending > 0 && (
          <span className="demo-pending">
            {c.pending} {pending}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {!full && (
            <Button size="sm" tone="ghost" onClick={() => onNavigate('messages')}>
              {c.more}
            </Button>
          )}
          <button
            type="button"
            className="demo-icon-button"
            aria-label={c.sources}
            aria-expanded={showFilters}
            onClick={() => setShowFilters(!showFilters)}
          >
            <Filter size={16} />
          </button>
        </div>
      </header>
      {showFilters && (
        <div className="demo-message-filters">
          <div className="demo-tabs">
            {(['all', 'unread', 'pending'] as const).map((id) => (
              <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {c[id]}
              </button>
            ))}
          </div>
          <select aria-label={c.sources} value={source} onChange={(event) => setSource(event.target.value)}>
            <option value="all">{c.sources}</option>
            {[...new Set(messages.map((item) => item.source))].map((label) => (
              <option key={label}>{label}</option>
            ))}
          </select>
        </div>
      )}
      <div className="demo-message-list">
        {visible.map((item) => {
          const app = demo.apps.items.find((app) => app.id === item.appId);
          return (
            <article key={item.id} className="demo-message-card">
              <div className="demo-message-art">
                {app ? <AppArtworkIcon item={app} size="xs" /> : <Cpu size={22} />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="demo-muted">
                  {item.unread && <i className="demo-unread-dot" />}
                  {item.source}
                </p>
                <div className="flex items-baseline justify-between gap-2">
                  <h3>{item.title}</h3>
                  <time>{item.time}</time>
                </div>
                <p className="demo-muted mt-1">{item.detail}</p>
                {item.pending && <span className="demo-pending">{c.pending}</span>}
                <div className="demo-message-actions">
                  {item.unread && (
                    <button type="button" onClick={() => onRead(item.id)}>
                      {c.read}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onRead(item.id);
                      onNavigate(item.destination, item.appId ?? undefined);
                    }}
                  >
                    {c.open}
                  </button>
                  {full && (
                    <button type="button" onClick={() => onHide(item.id)}>
                      {c.hide}
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
        {visible.length === 0 && <p className="demo-empty">{c.empty}</p>}
      </div>
      {full && (
        <Button tone="ghost" size="sm" onClick={() => onNavigate('settings', 'notifications')}>
          {c.messageSettings}
        </Button>
      )}
    </div>
  );
}
