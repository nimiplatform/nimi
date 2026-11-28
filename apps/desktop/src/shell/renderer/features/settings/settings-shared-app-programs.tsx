import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog } from '@nimiplatform/kit/ui';
import { ReasonCode, type SharedAppProgram } from '@nimiplatform/sdk/runtime/wire-types';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { Card, Section } from './settings-layout-components.js';

// @nimi-authority: rule.nimi.runtime.app-surface.r045
export function SharedAppProgramsSection() {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const [programs, setPrograms] = useState<readonly SharedAppProgram[] | null>(null);
  const [selected, setSelected] = useState<SharedAppProgram | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async (remove?: SharedAppProgram) => {
    setBusy(true);
    setError('');
    try {
      const client = sdk.machineProduct().apps;
      if (remove) {
        const result = await client.removeSharedAppPackage({ launchSelector: new Uint8Array(), payloadDigest: remove.payloadDigest });
        if (result.reasonCode !== ReasonCode.ACTION_EXECUTED) throw new Error(t('Apps.actionFailed'));
        setSelected(null);
      }
      const result = await client.listSharedAppPrograms({});
      if (result.reasonCode !== ReasonCode.ACTION_EXECUTED) throw new Error(t('Apps.actionFailed'));
      setPrograms(result.programs);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSelected(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={t('DataManagement.sharedAppPrograms.title')}>
      <Card>
        <Button tone="secondary" loading={busy} onClick={() => void load()}>
          {t(programs === null ? 'DataManagement.sharedAppPrograms.show' : 'Common.refresh')}
        </Button>
        {programs?.length === 0 ? <p className="mt-2 text-sm">{t('DataManagement.sharedAppPrograms.empty')}</p> : null}
        {programs?.map(program => (
          <div key={program.payloadDigest} className="mt-3 flex items-center justify-between gap-3">
            <div className="min-w-0 break-words text-sm">
              <span>{program.displayName || program.payloadDigest}</span>
              {program.version ? <span className="ml-2 text-[var(--nimi-text-secondary)]">{program.version} · {program.targetId}</span> : null}
            </div>
            <Button tone="secondary" disabled={busy} onClick={() => setSelected(program)}>{t('Apps.action.removeFiles')}</Button>
          </div>
        ))}
        {error ? <p role="alert" className="mt-2 text-sm">{error}</p> : null}
      </Card>
      <ConfirmDialog open={selected !== null} title={t('Apps.action.removeFiles')}
        message={t('Apps.confirm.removeFiles', { app: selected?.displayName || selected?.payloadDigest })}
        confirmLabel={t('Apps.action.removeFiles')} cancelLabel={t('Common.cancel')} confirmTone="danger" pending={busy}
        onConfirm={() => { if (selected) void load(selected); }} onClose={() => setSelected(null)} />
    </Section>
  );
}
