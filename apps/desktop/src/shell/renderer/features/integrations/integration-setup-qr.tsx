import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import QRCode from 'qrcode';

function VerificationLink({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation();
  const [browser, setBrowser] = useState<'idle' | 'opening' | 'failed'>('idle');

  async function openVerification() {
    if (browser === 'opening') return;
    setBrowser('opening');
    try {
      const { opened } = await openExternalUrl(value);
      setBrowser(opened ? 'idle' : 'failed');
    } catch {
      setBrowser('failed');
    }
  }

  return (
    <>
      <a
        className="mt-2 rounded-sm text-xs text-[var(--nimi-action-primary-bg)] underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
        href={value}
        rel="noreferrer"
        aria-busy={browser === 'opening'}
        onClick={(event) => {
          event.preventDefault();
          void openVerification();
        }}
      >
        {label}
      </a>
      {browser === 'failed' ? (
        <p role="alert" className="mt-2 text-center text-xs">
          {t('Integrations.verifyLinkFailed')}
        </p>
      ) : null}
    </>
  );
}

// The protocol returns a verification link, not an image resource. Encode it
// locally so Home never needs a third-party QR generation service.
export function IntegrationSetupQr({ value, adapter }: { value: string; adapter: string }) {
  const { t } = useTranslation();
  const [qr, setQr] = useState<{ status: 'loading' | 'failed' } | { status: 'ready'; src: string }>(
    { status: 'loading' },
  );

  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(value, { width: 256, margin: 2, errorCorrectionLevel: 'M' })
      .then((result) => {
        if (live) setQr({ status: 'ready', src: result });
      })
      .catch(() => {
        if (live) setQr({ status: 'failed' });
      });
    return () => { live = false; };
  }, [value]);

  // Weixin's browser page only repeats the QR code.
  const weixin = adapter === 'weixin';
  return (
    <div className="flex flex-col items-center pt-1">
      {qr.status === 'ready' ? (
        <img className="mt-3 h-64 w-64 rounded-lg" src={qr.src} alt={t('Integrations.scanQr')} />
      ) : qr.status === 'failed' ? (
        <p role="status" className="mt-3 text-center text-xs text-[var(--nimi-text-secondary)]">
          {t('Integrations.qrUnavailableFallback')}
        </p>
      ) : (
        <div
          aria-busy="true"
          aria-label={t('Integrations.scanQr')}
          className="mt-3 h-64 w-64 animate-pulse motion-reduce:animate-none rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)]"
        />
      )}
      {!weixin || qr.status === 'failed' ? (
        <VerificationLink value={value} label={t(weixin ? 'Integrations.openQrInBrowser' : 'Integrations.verifyLink')} />
      ) : null}
    </div>
  );
}
