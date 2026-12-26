import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, OverlayShell } from '@nimiplatform/kit/ui';
import { Check, Copy } from 'lucide-react';

function FeishuPermissions() {
  const { t } = useTranslation();
  const scopes = t('Integrations.feishuScopeHelp', { returnObjects: true }) as unknown as readonly {
    label: string;
    scope: string;
  }[];
  const [result, setResult] = useState<{ scope: string; copied: boolean } | null>(null);

  async function copy(scope: string) {
    try {
      await navigator.clipboard.writeText(scope);
      setResult({ scope, copied: true });
    } catch {
      setResult({ scope, copied: false });
    }
  }

  return (
    <ul className="mt-2 divide-y divide-[var(--nimi-border-subtle)] rounded-xl border border-[var(--nimi-border-subtle)] px-3">
      {scopes.map(({ label, scope }) => {
        const feedback = result?.scope === scope ? result : null;
        const action = t('Integrations.feishuCopyScope', { label });
        return (
          <li key={scope} className="py-1.5">
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2">
                <span className="text-xs">{label}</span>
                <code className="select-text break-all text-xs text-[var(--nimi-text-primary)]">{scope}</code>
              </div>
              <IconButton
                size="sm"
                aria-label={action}
                title={action}
                onClick={() => void copy(scope)}
                icon={feedback?.copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              />
            </div>
            <span role="status" className={feedback?.copied ? 'sr-only' : 'text-xs'}>
              {feedback && (feedback.copied
                ? t('Integrations.feishuScopeCopied', { label })
                : t('Integrations.feishuScopeCopyFailed'))}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function FeishuSetupGuide() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="sm"
        tone="ghost"
        className="-ml-2 px-2 text-[var(--nimi-action-primary-bg)] underline underline-offset-4"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t('Integrations.feishuGuideLink')}
      </Button>
      <OverlayShell
        open={open}
        size="sm"
        title={t('Integrations.feishuGuideTitle')}
        closeLabel={t('Integrations.close')}
        onClose={() => setOpen(false)}
        contentClassName="space-y-5 pb-6 text-sm leading-relaxed text-[var(--nimi-text-secondary)]"
      >
        <section>
          <h3 className="font-semibold text-[var(--nimi-text-primary)]">{t('Integrations.feishuGuideBefore')}</h3>
          <ol className="mt-2 list-decimal space-y-3 pl-5">
            <li>{t('Integrations.feishuGuideBot')}</li>
            <li>
              {t('Integrations.feishuGuidePermissions')}
              <FeishuPermissions />
            </li>
            <li>{t('Integrations.feishuGuidePublish')}</li>
          </ol>
        </section>
        <section>
          <h3 className="font-semibold text-[var(--nimi-text-primary)]">{t('Integrations.feishuGuideAfter')}</h3>
          <ol className="mt-2 list-decimal space-y-3 pl-5">
            <li>{t('Integrations.feishuGuideReceive')}</li>
            <li>{t('Integrations.feishuGuideEvent')}</li>
          </ol>
        </section>
      </OverlayShell>
    </>
  );
}
