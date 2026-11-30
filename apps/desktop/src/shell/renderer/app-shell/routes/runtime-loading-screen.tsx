import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { E2E_IDS } from '../../testability/e2e-ids';
import bootstrapLogoImage from '../../assets/logo.png';
import { useSlowStart } from './use-slow-start.js';

/**
 * `slowAfterMs` marks a start that is taking longer than usual: the screen
 * keeps waiting (a slow start is not a failure) and offers a reload and the
 * degraded Support entry through `slowActions`.
 */
export function RuntimeLoadingScreen(props: { slowAfterMs?: number; slowActions?: ReactNode } = {}) {
  const { t } = useTranslation();
  const slow = useSlowStart(props.slowAfterMs);

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--nimi-surface-canvas)] text-[var(--nimi-text-primary)]">
      <main
        data-testid={E2E_IDS.appLoadingScreen}
        className="relative z-10 flex h-full min-h-0 flex-1 items-center justify-center px-6 py-8"
      >
        <section className="flex w-full max-w-[420px] -translate-y-[6vh] flex-col items-center text-center">
          <img
            src={bootstrapLogoImage}
            alt="Nimi"
            data-testid="runtime-loading-logo"
            className="h-[104px] w-[104px] object-contain"
          />

          <h1 className="-mt-0.5 text-2xl font-medium leading-none">
            Nimi
          </h1>

          <div role="status" aria-label={t('Common.loading')} className="mt-[30px] flex flex-col items-center">
            <div aria-hidden="true" className="nimi-boot-dots">
              <span className="nimi-boot-dot" />
              <span className="nimi-boot-dot" />
              <span className="nimi-boot-dot" />
            </div>
          </div>
          {slow ? (
            <div data-testid="runtime-loading-slow" className="mt-6 flex max-w-[28rem] flex-col items-center gap-4">
              <p className="text-sm leading-6 text-[var(--nimi-text-secondary)]">{t('Bootstrap.stillStartingDescription')}</p>
              {props.slowActions}
            </div>
          ) : null}
        </section>
      </main>
    </div>
  );
}
