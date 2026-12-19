import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@nimiplatform/kit/ui';
import { openDesktopIntent } from '@nimiplatform/kit/shell/renderer/bridge';
import { ChevronDown, ExternalLink, Plug, RefreshCw, Search } from 'lucide-react';
import { useI18n } from '../i18n.js';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import { errorText } from './harness-types.js';
import { ambiguousTarget, type Target } from '../../src-electron/shared/transfer.ts';
import { OperationPanel, DeliveryHistory } from './file-exchange-panel.js';

export function IntegrationsPanel({
  scope,
  session,
  readOnly,
}: {
  scope: NimiAppScope;
  session: string;
  readOnly: boolean;
}) {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<readonly Target[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [revision, reload] = useState(0);
  const [selected, select] = useState('');
  const request = useRef(0);
  const returning = useRef(false);

  const load = useCallback(async () => {
    returning.current = false;
    const current = ++request.current;
    setLoading(true);
    try {
      const list = await scope.client.integration.listCatalog();
      scope.signal.throwIfAborted();
      if (current !== request.current) return;
      setError('');
      setItems(
        list
          .filter(
            (item) =>
              item.integrationId !== 'ai.nimi.harness.sessions' &&
              !item.integrationId.startsWith('ai.nimi.harness.sessions.')
          )
          .sort(
            (a, b) =>
              Number(b.available) - Number(a.available) ||
              Number(!!b.permittedOperations.length) - Number(!!a.permittedOperations.length)
          )
      );
    } catch (cause) {
      if (current === request.current) setError(errorText(cause));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    void load();
    // Returning from Home may have changed the selected registration's grants.
    const refresh = () => void load();
    window.addEventListener('focus', refresh);
    return () => {
      request.current++;
      window.removeEventListener('focus', refresh);
    };
  }, [load]);

  async function openInHome() {
    try {
      returning.current = true;
      const result = await openDesktopIntent({ intent: { kind: 'open-integrations' } });
      if (result.status !== 'accepted') throw new Error(result.reasonCode);
    } catch (cause) {
      returning.current = false;
      setError(errorText(cause));
    }
  }

  const term = query.trim().toLocaleLowerCase();
  const matches = (target: Target) =>
    !term ||
    [
      target.displayName,
      target.accountLabel,
      target.skill,
      ...target.operations.flatMap((op) => [op.displayName, op.description, op.name]),
    ].some((text) => text?.toLocaleLowerCase().includes(term));

  const manage = (
    <Button
      size="sm"
      tone="secondary"
      fullWidth
      leadingIcon={<ExternalLink size={14} />}
      onClick={() => void openInHome()}
    >
      {t('integrations.manageInHome')}
    </Button>
  );
  return (
    <div
      className="harness-inspector-section"
      onPointerEnter={() => {
        // Some desktop window switches leave the renderer focused.
        if (returning.current) void load();
      }}
    >
      <div className="harness-inspector-toolbar">
        <div>
          <h3 className="harness-inspector-heading">{t('integrations.title')}</h3>
          <p className="harness-muted harness-muted--sm">{t('integrations.subtitle')}</p>
        </div>
        <Button
          size="sm"
          tone="ghost"
          leadingIcon={<RefreshCw size={13} className={loading ? 'harness-spin' : ''} />}
          onClick={() => void load()}
          aria-label={t('inspector.refresh')}
        />
      </div>

      {items.length > 0 && (
        <label className="harness-integration-filter">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t('integrations.search')}
            placeholder={t('integrations.search')}
          />
        </label>
      )}
      {items.length > 0 && !items.some(matches) && <p role="status">{t('integrations.noMatch')}</p>}

      {error && (
        <p className="harness-error" role="alert">
          {error}
        </p>
      )}

      {!loading && items.length === 0 && !error && (
        <div className="harness-empty-card">
          <Plug size={20} aria-hidden="true" />
          <strong>{t('integrations.empty')}</strong>
          <p className="harness-muted harness-muted--sm">{t('integrations.emptyHint')}</p>
        </div>
      )}

      <DeliveryHistory
        key={session}
        {...{ scope, session, revision }}
        onSettled={() => reload((n) => n + 1)}
      />
      <div className="harness-integration-list">
        {items.map((target) => {
          const expanded = selected === target.targetRef;
          const conflict = ambiguousTarget(items, target);
          const duplicate = items.some(
            (other) => other.targetRef !== target.targetRef && other.displayName === target.displayName
          );
          const visible = matches(target);
          return (
            <ProviderCard
              key={target.targetRef}
              {...{ target, duplicate, expanded, visible }}
              toggle={() => {
                select(expanded ? '' : target.targetRef);
                if (!expanded) void load();
              }}
            >
              {
                <>
                  {target.skill && (
                    <details>
                      <summary>{locale === 'zh' ? '提供方说明' : 'Provider notes'}</summary>
                      <p className="harness-muted">{target.skill}</p>
                    </details>
                  )}
                  {conflict && target.permittedOperations.length > 0 ? (
                    <p role="alert">
                      {locale === 'zh'
                        ? '同名来源均已授权，请在 Home 核对并只授权目标接收方。'
                        : 'Check matching names in Home. Leave only the intended recipient authorized.'}
                    </p>
                  ) : (
                    target.kind === 'app' &&
                    target.available &&
                    expanded && (
                      <OperationPanel
                        key={session}
                        {...{ scope, target, session, readOnly, revision }}
                        onPendingChange={() => reload((n) => n + 1)}
                        onSaved={() => reload((n) => n + 1)}
                      />
                    )
                  )}
                  {target.kind === 'app' && target.permittedOperations.length < target.operations.length && (
                    <p className="harness-muted">
                      {t('integrations.grantHint')} {t('integrations.checkOrigin')}
                    </p>
                  )}
                  <div className="harness-provider__manage">
                    {manage}
                    <Button size="sm" tone="ghost" disabled={loading} onClick={() => void load()}>
                      {t('integrations.refreshAccess')}
                    </Button>
                  </div>
                  <details>
                    <summary>
                      {locale === 'zh' ? '操作与授权' : 'Operations and access'} ·{' '}
                      {target.permittedOperations.length}/{target.operations.length}
                    </summary>
                    <ul className="harness-integration-ops">
                      {target.operations.map((op) => (
                        <li key={op.name} className="harness-integration-op">
                          <div className="harness-integration-op__row">
                            <span
                              className={`harness-pill harness-pill--${op.effect === 'write' ? 'warning' : 'info'}`}
                            >
                              {op.effect === 'write' ? t('decision.writeBadge') : t('decision.readBadge')}
                            </span>
                            <code>{op.displayName || op.name}</code>
                            {!target.permittedOperations.includes(op.name) && (
                              <span>{locale === 'zh' ? '未授权' : 'Not granted'}</span>
                            )}
                          </div>
                          {op.description && (
                            <p className="harness-muted harness-muted--xs">{op.description}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                </>
              }
            </ProviderCard>
          );
        })}
      </div>
      {!items.some((item) => item.targetRef === selected && matches(item)) && manage}
    </div>
  );
}

function ProviderCard({
  target,
  duplicate,
  expanded,
  visible,
  toggle,
  children,
}: {
  target: Target;
  duplicate: boolean;
  expanded: boolean;
  visible: boolean;
  toggle(): void;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const id = useId();
  const granted = target.permittedOperations.length;
  const total = target.operations.length;
  const names = target.operations.map((op) => op.displayName || op.name);
  return (
    <section className="harness-integration-card" hidden={!visible}>
      <button
        type="button"
        className="harness-provider"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={toggle}
      >
        <span className="harness-integration-card__header">
          <strong>
            {target.displayName}
            {duplicate && <small> #{target.targetRef.slice(-8)}</small>}
          </strong>
          <ChevronDown size={15} aria-hidden="true" />
        </span>
        <span className="harness-provider__actions">
          {names.slice(0, 3).join(' · ')}
          {names.length > 3 && ' …'}
        </span>
        <span className="harness-provider__access">
          <span className={`harness-pill harness-pill--${target.available ? 'success' : 'neutral'}`}>
            {target.available ? t('integrations.online') : t('integrations.offline')}
          </span>
          {!!total && (
            <span>
              {!granted
                ? t('integrations.needsAccess')
                : granted < total
                  ? t('integrations.partlyGranted')
                  : t('integrations.granted')}{' '}
              {granted}/{total}
            </span>
          )}
        </span>
      </button>
      <div id={id} hidden={!expanded} className="harness-provider__body">
        {children}
      </div>
    </section>
  );
}
