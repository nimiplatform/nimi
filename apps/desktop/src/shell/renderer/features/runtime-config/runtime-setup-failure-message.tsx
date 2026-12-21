import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { RuntimeSetupTaskFailure } from './runtime-setup-task-store.js';
import { formatNimiExecutionDiagnosticSummary } from './runtime-config-error-diagnostic.js';

export type RuntimeSetupFailureNotice = Pick<RuntimeSetupTaskFailure, 'message' | 'reasonCode' | 'diagnostic' | 'retryAfterSeconds'>;

// Desktop's protected Runtime carrier reports only the typed reason, so a
// Runtime failure's message is usually the bare reason code. Reasons a person
// can act on get plain guidance instead; null keeps the reported text.
function setupFailureGuidance(failure: RuntimeSetupFailureNotice, t: TFunction): string | null {
  switch (failure.reasonCode) {
    case 'RUNTIME_SETUP_DOWNLOAD_REVIEW_REQUIRED':
      return t('runtimeConfig.setupTask.downloadReviewRequired');
    case 'AI_PROVIDER_RATE_LIMITED':
      return failure.retryAfterSeconds && failure.retryAfterSeconds > 0
        ? t('runtimeConfig.setupTask.hfRateLimitedWithSeconds', { seconds: failure.retryAfterSeconds })
        : t('runtimeConfig.setupTask.hfRateLimited');
    case 'AI_LOCAL_HF_SEARCH_FAILED':
      return t('runtimeConfig.setupTask.hfSourceUnavailable');
    case 'AI_LOCAL_DOWNLOAD_HASH_MISMATCH':
      return t('runtimeConfig.setupTask.modelHashMismatch');
    case 'AI_LOADOUT_MODEL_ASSET_NOT_FOUND':
      return t('runtimeConfig.setupTask.modelFilesMissing', {
        defaultValue: 'The files for this model could not be found. They may have been deleted or moved. You can download or import them again, or choose another model.',
      });
    case 'AI_LOCAL_MODEL_STATE_OFFLINE_CONVERSION_REQUIRED':
      return t('runtimeConfig.setupTask.localModelRecordsOutdated', {
        defaultValue: "Model records on this device were saved by an earlier version of Nimi and need a format upgrade before local models can be used again. Cloud services aren't affected.",
      });
    case 'AI_LOCAL_MODEL_STORAGE_PERMISSION_DENIED':
      return t('runtimeConfig.setupTask.modelStoragePermissionDenied', {
        defaultValue: 'Nimi cannot access the model storage folder. Check its permissions for this Runtime and try again.',
      });
    case 'AI_LOCAL_MODEL_STORAGE_LINK_UNSUPPORTED':
      return t('runtimeConfig.setupTask.modelStorageLinkUnsupported', {
        defaultValue: 'Nimi could not create file links in the model storage folder. In Settings → Storage & Data, choose a writable local data folder on a filesystem that supports hard links, then retry.',
      });
    default:
      return null;
  }
}

/** One line for compact surfaces: the guidance when there is one, otherwise the reported text. */
export function runtimeSetupFailureText(failure: RuntimeSetupFailureNotice, t: TFunction): string {
  return setupFailureGuidance(failure, t) ?? failure.message;
}

/**
 * A setup failure inside an alert. Guidance keeps its reason code under
 * technical details; any other failure shows the reported text, plus its
 * reason code when that differs from the text.
 */
export function RuntimeSetupFailureMessage(props: { readonly failure: RuntimeSetupFailureNotice }) {
  const { t } = useTranslation();
  const { message, reasonCode, diagnostic } = props.failure;
  const guidance = setupFailureGuidance(props.failure, t);
  const diagnosticSummary = formatNimiExecutionDiagnosticSummary(diagnostic);
  if (!guidance) {
    const headline = reasonCode && reasonCode !== message ? `${message} (${reasonCode})` : message;
    if (!diagnosticSummary) return <div>{headline}</div>;
    return (
      <>
        <div>{headline}</div>
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer">{t('runtimeConfig.profiles.technicalDetails', { defaultValue: 'Technical details' })}</summary>
          <span className="break-all font-mono">{diagnosticSummary}</span>
        </details>
      </>
    );
  }
  return (
    <>
      <div>{guidance}</div>
      <details className="mt-1 text-xs">
        <summary className="cursor-pointer">{t('runtimeConfig.profiles.technicalDetails', { defaultValue: 'Technical details' })}</summary>
        <span className="break-all font-mono">
          {diagnosticSummary ? `${reasonCode} · ${diagnosticSummary}` : reasonCode}
        </span>
      </details>
    </>
  );
}
