import { useId } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@nimiplatform/kit/ui';
import { ArrowDownToLine, ArrowRight, Check, Clipboard, TriangleAlert } from 'lucide-react';
import { useCopyFeedback } from '../shared/use-copy-feedback.js';
import { macosInstaller, windowsInstaller, type DetectedPlatform } from '../shared/download-assets.js';
import { accountCopyForLocale } from './account-center-copy.js';

export function InstallNimiPanel({
  platform,
  locale,
}: {
  platform: DetectedPlatform;
  locale: 'zh' | 'en';
}) {
  const c = accountCopyForLocale(locale);
  const { copyText: copyDesktopLinkText, status: desktopCopyStatus } = useCopyFeedback(2000);
  const copiedLink = desktopCopyStatus === 'copied';
  const copyLinkFailed = desktopCopyStatus === 'error';
  const scopeId = useId();
  const warningId = useId();
  const downloadHref = '/account/download';

  async function copyDesktopLink() {
    await copyDesktopLinkText('https://nimi.ai/download');
  }

  const installer = platform === 'windows' ? windowsInstaller : platform === 'macos' ? macosInstaller : undefined;
  const scopeText = platform === 'macos' && macosInstaller
    ? c('overviewScopeMac')
    : platform === 'windows' && windowsInstaller
      ? c('overviewScopeWin')
      : platform === 'mobile'
        ? c('overviewScopeMobile')
        : platform === 'linux'
          ? c('overviewScopeLinux')
          : c('overviewScopeGeneric');

  return (
    <div className="ac-install-panel ac-install-panel--compact">
      <p id={scopeId} className="ac-install-scope">{installer ? `v${installer.version} · ` : ''}{scopeText}</p>
      {platform === 'windows' ? (
        <div id={warningId} className="ac-install-warning">
          <TriangleAlert size={15} aria-hidden="true" />
          <p>
            <strong>{c('overviewWinWarningTitle')}</strong>
            {locale === 'zh' ? '：' : ': '}
            <span>{c('overviewWinWarning')}</span>
          </p>
        </div>
      ) : null}
      <div className="ac-actions ac-install-actions">
        {installer ? (
          <>
            <Button asChild tone="primary" size="sm" className="whitespace-normal py-1" leadingIcon={<ArrowDownToLine size={16} aria-hidden="true" />}>
              <a href={installer.url} aria-describedby={platform === 'windows' ? `${scopeId} ${warningId}` : scopeId}>
                {c(platform === 'windows' ? 'overviewDownloadWin' : 'overviewDownloadMac')}
              </a>
            </Button>
            <Button asChild tone="secondary" size="sm" trailingIcon={<ArrowRight size={15} aria-hidden="true" />}>
              <Link to={downloadHref}>{c('overviewAllPlatforms')}</Link>
            </Button>
          </>
        ) : platform === 'mobile' ? (
          <>
            <Button
              tone="primary"
              size="sm"
              onClick={() => void copyDesktopLink()}
              leadingIcon={copiedLink ? <Check size={16} aria-hidden="true" /> : <Clipboard size={16} aria-hidden="true" />}
            >
              {c(copiedLink ? 'overviewCopiedDesktopLink' : 'overviewCopyDesktopLink')}
            </Button>
            <Button asChild tone="secondary" size="sm">
              <Link to={downloadHref}>{c('overviewAllPlatforms')}</Link>
            </Button>
            <span className="sr-only" role="status" aria-live="polite">
              {copiedLink ? c('overviewCopiedDesktopLink') : copyLinkFailed ? c('copyLinkFailed') : ''}
            </span>
            {copyLinkFailed ? <p className="ac-feedback ac-feedback--error" role="alert">{c('copyLinkFailed')}</p> : null}
          </>
        ) : (
          <Button asChild tone="primary" size="sm" leadingIcon={<ArrowDownToLine size={16} aria-hidden="true" />}>
            <Link to={downloadHref}>{c('overviewGoDownload')}</Link>
          </Button>
        )}
      </div>
    </div>
  );
}
