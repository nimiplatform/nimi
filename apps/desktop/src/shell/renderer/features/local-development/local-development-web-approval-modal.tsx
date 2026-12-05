import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineAlert, NimiText, OverlayShell } from '@nimiplatform/kit/ui';
import type { AuthStatus } from '../../app-shell/providers/app-store.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import type { LocalDevelopmentWebApproval } from './local-development-types.js';

export function LocalDevelopmentWebApprovalModal({ authStatus }: { readonly authStatus: AuthStatus }) {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const available = bindings.app.projection.localDevelopmentAvailable();
  const signedIn = authStatus === 'authenticated' || authStatus === 'refresh-pending';
  const [developerModeEnabled, setDeveloperModeEnabled] = useState(
    () => bindings.app.projection.developerModeEnabled(),
  );
  const [approvals, setApprovals] = useState<LocalDevelopmentWebApproval[]>([]);
  const [submittingId, setSubmittingId] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setDeveloperModeEnabled(bindings.app.projection.developerModeEnabled());
    return bindings.app.events.subscribeDeveloperMode((enabled) => {
      setDeveloperModeEnabled(enabled);
      if (!enabled) setApprovals([]);
    });
  }, [bindings.app.events, bindings.app.projection]);

  const listApprovals = bindings.app.commands.listLocalDevelopmentWebApprovals;
  const resolveApproval = bindings.app.commands.resolveLocalDevelopmentWebApproval;
  const subscribeApprovalsChanged = bindings.app.events.subscribeLocalDevelopmentWebApprovalsChanged;

  useEffect(() => {
    if (!available || !signedIn || !developerModeEnabled || !listApprovals) {
      setApprovals([]);
      return;
    }
    let active = true;
    let inFlight = false;
    let pendingRefresh = false;
    const load = async () => {
      if (inFlight) {
        pendingRefresh = true;
        return;
      }
      inFlight = true;
      try {
        do {
          pendingRefresh = false;
          try {
            const pending = await listApprovals();
            if (active) setApprovals(pending);
          } catch {
            // Transient IPC/Runtime unavailability leaves the modal idle until the next update.
          }
        } while (active && pendingRefresh);
      } finally {
        inFlight = false;
      }
    };
    if (subscribeApprovalsChanged) {
      const unsubscribe = subscribeApprovalsChanged(() => {
        if (active) void load();
      });
      void load();
      return () => {
        active = false;
        unsubscribe();
      };
    }
    let cancelNext: (() => void) | null = null;
    const poll = async () => {
      await load();
      if (!active) return;
      cancelNext = bindings.clock.schedule(1_000, (result) => {
        cancelNext = null;
        if (result.ok) void poll();
      });
    };
    void poll();
    return () => {
      active = false;
      cancelNext?.();
    };
  }, [available, bindings.clock, developerModeEnabled, listApprovals, signedIn, subscribeApprovalsChanged]);

  const current = approvals[0] ?? null;
  if (!available || !signedIn || !developerModeEnabled || !current || !resolveApproval) return null;

  const busy = submittingId === current.requestId;
  const decide = async (approved: boolean) => {
    if (busy) return;
    setSubmittingId(current.requestId);
    setError('');
    try {
      await resolveApproval(current.requestId, approved);
      setApprovals((items) => items.filter((item) => item.requestId !== current.requestId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSubmittingId('');
    }
  };

  return (
    <OverlayShell
      open
      size="sm"
      data-testid="local-development-web-approval-dialog"
      onClose={() => { void decide(false); }}
      closeLabel={t('Common.close')}
      title={t('LocalDevelopment.webApproval.title')}
      footer={(
        <div className="flex justify-end gap-3">
          <Button
            tone="secondary"
            disabled={busy}
            data-testid="local-development-web-approval-deny"
            onClick={() => { void decide(false); }}
          >
            {t('LocalDevelopment.webApproval.deny')}
          </Button>
          <Button
            tone="primary"
            loading={busy}
            data-testid="local-development-web-approval-allow"
            onClick={() => { void decide(true); }}
          >
            {t('LocalDevelopment.webApproval.allow')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <NimiText role="body" className="text-sm text-[var(--nimi-text-secondary)]">
          {t('LocalDevelopment.webApproval.description')}
        </NimiText>
        {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
        <dl className="grid gap-2.5 text-sm">
          <div>
            <dt className="text-xs font-medium text-[var(--nimi-text-muted)]">{t('LocalDevelopment.field.app')}</dt>
            <dd className="mt-0.5 text-[var(--nimi-text-primary)]">
              <span className="font-medium">{current.displayName}</span>
              <span className="ml-2 font-mono text-xs text-[var(--nimi-text-muted)]">{current.appId}</span>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-[var(--nimi-text-muted)]">{t('LocalDevelopment.field.origin')}</dt>
            <dd className="mt-0.5 break-all font-mono text-xs text-[var(--nimi-text-primary)]">{current.origin}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-[var(--nimi-text-muted)]">{t('LocalDevelopment.field.projectRoot')}</dt>
            <dd className="mt-0.5 break-all font-mono text-xs text-[var(--nimi-text-secondary)]">{current.canonicalProjectRoot}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-[var(--nimi-text-muted)]">{t('LocalDevelopment.field.account')}</dt>
            <dd className="mt-0.5 text-[var(--nimi-text-primary)]">{current.accountDisplayName}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-[var(--nimi-text-muted)]">{t('LocalDevelopment.field.appAccess')}</dt>
            <dd className="mt-1 flex flex-wrap gap-1.5">
              {current.appAccess.length === 0 ? (
                <NimiText role="caption">{t('LocalDevelopment.field.noAppAccess')}</NimiText>
              ) : current.appAccess.map((domain) => (
                <code key={domain} className="rounded-md bg-[var(--nimi-surface-active)] px-2 py-0.5 text-xs text-[var(--nimi-text-secondary)]">
                  {domain}
                </code>
              ))}
            </dd>
          </div>
        </dl>
      </div>
    </OverlayShell>
  );
}
