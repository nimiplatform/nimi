import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, ChevronRight, Monitor, Pin, RotateCw } from 'lucide-react';
import type { NimiDisplaySelection } from '@nimiplatform/sdk/app';
import { Button, IconButton, InlineAlert, Tooltip } from '@nimiplatform/kit/ui';
import { AppArtworkIcon } from '../apps/apps-card-visuals.js';
import { appPresentationKey, type DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import { useAppsOverview } from '../apps/use-apps-overview.js';
import { formatDisplayReceiverName as receiverName, supportsDisplayAppearance as supportsAppearance, type DisplayReceiver } from '@nimiplatform/kit/features/avatar/headless';

const P = 'runtimeConfig.partners.avatar';

function receiverArtwork(entries: readonly DesktopAppsEntry[], receiver: DisplayReceiver) {
  const matches = entries.filter(a => a.identity.appId === receiver.appId && a.identity.sourceClass === receiver.source);
  const [first] = matches;
  if (!first?.iconUrl || matches.length === 1) return first?.iconUrl ?? null;
  // A project may be registered more than once. Share only identical
  // artwork from the same project revision, never the registration itself.
  if (receiver.source !== 'local_development' || !first.localDevelopment) return null;
  const key = appPresentationKey(first);
  return matches.every(a => a.localDevelopment && appPresentationKey(a) === key && a.iconUrl === first.iconUrl)
    ? first.iconUrl : null;
}

export function DisplayChoices({ data, name, busy, quick, expanded, onExpand, onChoose, onSave, onRefresh }: {
  data: NimiDisplaySelection;
  name: string;
  busy: 'saving' | 'opening' | null;
  quick: boolean;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  onChoose: (ref: string) => void;
  onSave: (key: 'override' | 'default', ref: string) => void;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const inventory = useAppsOverview();
  const entries = inventory.data?.status === 'loaded' ? inventory.data.entries : [];
  const [picked, setPicked] = useState('');
  const matches = (ref: string) => data.receivers.find(item => item.receiverRef === ref);
  const preferred = data.currentReceiver || data.receiverRef;
  const selected = matches(picked || preferred);
  const primary = data.receivers.filter(item => item.source !== 'local_development'
    || [data.currentReceiver, data.agentReceiver, data.defaultReceiver, picked].includes(item.receiverRef));
  const dev = data.receivers.filter(item => !primary.includes(item));
  const compatible = (item: DisplayReceiver) => supportsAppearance(data, item);
  const foldable = primary.length > 0 && dev.length > 0 && (primary.some(compatible) || !dev.some(compatible));
  const opened = !foldable || expanded;
  const visible = opened ? primary.concat(dev) : primary;
  if (quick) visible.sort((a, b) => Number(b.receiverRef === preferred) - Number(a.receiverRef === preferred));
  const calling = data.state === 'recalling';
  const locked = !!busy || calling;
  const current = selected && selected.receiverRef === data.currentReceiver;
  const fixed = selected && selected.receiverRef === data.agentReceiver;
  const standard = selected && selected.receiverRef === data.defaultReceiver;
  const supported = selected && supportsAppearance(data, selected);
  const missingPartner = data.agentReceiver && !matches(data.agentReceiver);
  const missingDefault = data.defaultReceiver && !matches(data.defaultReceiver)
    && (!quick || (!data.agentReceiver && preferred === data.defaultReceiver));

  function option(receiver: DisplayReceiver) {
    const ref = receiver.receiverRef;
    const available = compatible(receiver);
    const selectable = available || (!quick && (ref === data.agentReceiver || ref === data.defaultReceiver));
    const selectedHere = !quick && selectable && ref === selected?.receiverRef;
    const showing = ref === data.currentReceiver;
    const displayStatus = calling ? 'revealing' : data.state === 'idle' ? 'concealed' : 'using';
    const savedFor = ref === data.agentReceiver ? t(`${P}.pinned`, { partner: name })
      : ref === data.defaultReceiver ? t(`${P}.account`) : '';
    const description = [t(`${P}.${receiver.source}`, { defaultValue: receiver.source }),
      t(available ? (receiver.interactive ? `${P}.interactive` : `${P}.passive`) : `${P}.incompatible`)].join(' · ');
    const action = showing ? 'recall' : data.currentReceiver ? 'shortSwitch' : 'shortOpen';
    return <button type="button" key={ref} disabled={locked || !selectable} aria-pressed={quick ? undefined : selectedHere}
      onClick={() => quick ? onChoose(ref) : setPicked(ref)}
      className={`flex min-w-0 items-center gap-3 rounded-xl border p-3 text-start transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nimi-action-primary-bg)] disabled:cursor-default ${selectedHere
        ? 'border-[var(--nimi-action-primary-bg)] bg-[var(--nimi-surface-active)]'
        : 'border-[var(--nimi-border-subtle)] hover:enabled:border-[var(--nimi-border-strong)] hover:enabled:bg-[var(--nimi-action-ghost-hover)]'}`}>
      <AppArtworkIcon appId={receiver.appId} displayName={receiver.displayName} iconUrl={receiverArtwork(entries, receiver)} size="md"
        className={available ? '' : 'grayscale opacity-50'} />
      <span className="grid min-w-0 flex-1 gap-0.5 [overflow-wrap:anywhere]">
        <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold">
          <span>{receiverName(data, receiver)}</span>
          {showing && <span className="text-xs text-[var(--nimi-text-primary)]">{t(`${P}.${displayStatus}`)}</span>}
        </span>
        <span className="text-xs leading-5 text-[var(--nimi-text-secondary)]">{description}</span>
        {savedFor && <span className="text-xs leading-5 text-[var(--nimi-text-secondary)]">{savedFor}</span>}
      </span>
      {quick ? available && <span className="flex shrink-0 items-center gap-1 text-xs font-semibold">
        {t(`${P}.${action}`)}<ChevronRight size={14} aria-hidden="true" />
      </span> : selectedHere && <Check size={17} className="shrink-0 text-[var(--nimi-action-primary-bg)]" aria-hidden="true" />}
    </button>;
  }
  const clearPartner = () => { setPicked(''); onSave('override', ''); };
  const clearDefault = () => { setPicked(''); onSave('default', ''); };
  return <div className="grid min-w-0 gap-3">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {quick ? <p className="m-0 text-xs text-[var(--nimi-text-secondary)]">{t(`${P}.quickHint`)}</p>
        : <h3 className="m-0 text-[length:var(--nimi-type-label-size)] font-semibold">{t(`${P}.title`)}</h3>}
      <div className="ml-auto flex items-center gap-1">
        {foldable && <Button size="sm" tone="ghost" aria-expanded={opened} disabled={locked} onClick={() => onExpand(!expanded)}
          trailingIcon={<ChevronDown aria-hidden="true" className={opened ? 'rotate-180' : ''} size={14} />}>
          {t(opened ? `${P}.collapse` : `${P}.devAvailable`, { count: dev.length })}
        </Button>}
        <Tooltip content={t(`${P}.retryList`)} placement="top">
          <IconButton disabled={locked} size="sm" tone="ghost" icon={<RotateCw size={14} />} aria-label={t(`${P}.retryList`)} onClick={onRefresh} />
        </Tooltip>
      </div>
    </div>
    {missingPartner && <InlineAlert tone="warning" action={!quick && <Button size="sm" disabled={locked} onClick={clearPartner}>{t(`${P}.follow`)}</Button>}>
      {t(`${P}.missingPartner`, { partner: name })}
    </InlineAlert>}
    {missingDefault && <InlineAlert tone="warning" action={!quick && <Button size="sm" disabled={locked} onClick={clearDefault}>{t(`${P}.clearDefault`)}</Button>}>
      {t(`${P}.missingDefault`)}
    </InlineAlert>}
    {picked && !selected && <InlineAlert tone="warning">{t(`${P}.unavailable`)}</InlineAlert>}
    <div className={quick ? 'grid min-w-0 gap-2 pb-3' : 'grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,196px),1fr))]'}>{visible.map(option)}</div>
    {selected && !supported && <InlineAlert tone="warning">{t(`${P}.unsupported`)}</InlineAlert>}
    {!quick && selected && <div className="flex flex-wrap items-center gap-1.5">
      <Button size="sm" tone="ghost" disabled={locked || (!fixed && !supported)} leadingIcon={<Pin size={14} />}
        onClick={() => fixed ? clearPartner() : onSave('override', selected.receiverRef)}>
        {t(fixed ? `${P}.follow` : `${P}.rememberPartner`, { partner: name })}
      </Button>
      <Tooltip content={t(`${P}.defaultNote`)}>
        <Button size="sm" tone="ghost" disabled={locked || (!standard && !supported)}
          onClick={() => standard ? clearDefault() : onSave('default', selected.receiverRef)}>
          {t(standard ? `${P}.clearDefault` : `${P}.rememberDefault`)}
        </Button>
      </Tooltip>
      <div className="ml-auto">
        <Button size="sm" tone="primary" disabled={locked || !supported} leadingIcon={<Monitor size={15} />}
          onClick={() => onChoose(selected.receiverRef)}>
          {t(calling ? `${P}.opening` : current ? `${P}.recall` : data.currentReceiver ? `${P}.switchTo` : `${P}.show`)}
        </Button>
      </div>
    </div>}
    {!quick && !selected && visible.length > 0 && <p className="m-0 text-xs text-[var(--nimi-text-secondary)]">{t(`${P}.pickHint`)}</p>}
  </div>;
}
