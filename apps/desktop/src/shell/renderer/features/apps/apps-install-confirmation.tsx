import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@nimiplatform/kit/ui';
import type { AppsInstallIntentSnapshot } from './apps-install-intent.js';
import { AppsSafetyDeclarationDiff, AppsSafetyDeclarationSummary } from './apps-safety-declaration.js';

// @nimi-authority: rule.nimi.desktop.shell-ui.r053

export function AppsInstallConfirmationDialog({
  intent,
  pending,
  onConfirm,
  onClose,
}: {
  readonly intent: AppsInstallIntentSnapshot | null;
  readonly pending: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={intent !== null}
      title={intent?.update ? t('Apps.update.confirmTitle', { app: intent.displayName }) : t(intent?.os === 'macos' ? 'Apps.catalog.macosConfirmTitle' : 'Apps.catalog.unsignedConfirmTitle')}
      message={intent ? (
        <div className="space-y-3">
          <p>{t('Apps.catalog.registryApproved')}</p>
          {intent.update ? <p>{t('Apps.update.confirmMessage', { from: intent.update.installedVersion, to: intent.version })}</p> : null}
          {intent.update ? <p>{t('Apps.update.confirmAvailability', { version: intent.update.installedVersion })}</p> : null}
          {intent.os === 'any' ? <p>{t('Apps.catalog.managedWebPosture')}</p> : null}
          {intent.windowsCodeSigning === 'unsigned' ? <>
            <p>{t('Apps.catalog.unsignedConfirmMessage')}</p>
            <p>{t('Apps.catalog.unsignedConfirmInstall')}</p>
          </> : null}
          {intent.os === 'macos' && intent.macosNotarization === 'absent' ? <p>{t(intent.observedSigningSubject ? 'Apps.catalog.macosUnnotarizedConfirmMessage' : 'Apps.catalog.macosUnsignedConfirmMessage')}</p> : null}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-xs">
            <dt>{t('Apps.catalog.publisher')}</dt>
            <dd className="break-all text-right">{intent.displayName} · @{intent.publisherGithubNamespace}</dd>
            <dt>{t('LocalDevelopment.field.app')}</dt>
            <dd className="break-all text-right">{intent.appId}@{intent.version}</dd>
            <dt>{t('Apps.catalog.target')}</dt>
            <dd className="break-all text-right">{intent.targetId}</dd>
            <dt>{t('Apps.catalog.capabilities')}</dt>
            <dd className="break-all text-right">{intent.capabilityContractRefs.join(', ') || t('Apps.catalog.none')}</dd>
            <dt>{t('Apps.catalog.appAccess')}</dt>
            <dd className="break-all text-right">{intent.appAccess.join(', ') || t('Apps.catalog.none')}</dd>
            <dt>{t('Apps.catalog.asset')}</dt>
            <dd className="break-all text-right">{intent.assetName} · {t('Apps.catalog.assetSizeBytes', { size: intent.assetSize })}</dd>
          </dl>
          {intent.windowsCodeSigning === 'unsigned' ? <p className="text-xs">{t('Apps.catalog.unsignedConfirmVerification')}</p> : null}
          {intent.update && intent.update.installedSafetyDeclaration !== undefined
            ? <AppsSafetyDeclarationDiff before={intent.update.installedSafetyDeclaration} after={intent.safetyDeclaration ?? null} afterVersion={intent.version} />
            : <AppsSafetyDeclarationSummary declaration={intent.safetyDeclaration ?? null} source="registry" version={intent.version} />}
        </div>
      ) : ''}
      confirmLabel={t(intent?.update ? 'Apps.update.confirmAction' : 'Apps.catalog.unsignedConfirmAction')}
      cancelLabel={t(intent?.update ? 'Apps.update.cancelAction' : 'Common.cancel')}
      loading={pending}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}
