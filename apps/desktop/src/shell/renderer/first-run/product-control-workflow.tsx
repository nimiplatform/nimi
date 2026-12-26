import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  isNimiProductControlPhaseTransient,
  projectNimiProductControlFirstRunScreen,
  type NimiProductControlRecordProjection,
  type NimiProductControlState,
} from '@nimiplatform/sdk/runtime';

import { FirstRunWizardChrome } from './first-run-wizard-chrome.js';
import { ProductControlWorkflowScreen } from './product-control-workflow-screen.js';
import { InlineFeedback, type InlineFeedbackState } from '../ui/feedback/inline-feedback.js';
import { toDesktopErrorFeedback, toDesktopUserFacingError } from '../ui/feedback/user-facing-error.js';
import type { DesktopRendererFirstRunPort } from '../renderer/first-run-port.js';

type ProductControlWorkflowProps = {
  readonly firstRun: DesktopRendererFirstRunPort;
  readonly projection: NimiProductControlRecordProjection | null;
  readonly onProjectionChange: (projection: NimiProductControlRecordProjection) => void;
};

type FirstRunTranslate = (
  key: string,
  options: { readonly defaultValue: string },
) => string;

export function productControlDataRootErrorMessage(
  error: unknown,
  translate: FirstRunTranslate,
): string {
  const reasonCode = error && typeof error === 'object' && 'reasonCode' in error
    ? String(error.reasonCode || '').trim()
    : '';
  if (reasonCode === 'invalid-payload') {
    return translate('FirstRun.errors.dataRootUnavailable', {
      defaultValue: 'This folder cannot be used for nimi_data. Choose an absolute non-root folder that Nimi can create and write data in.',
    });
  }
  return translate('FirstRun.errors.dataRootRecordFailed', {
    defaultValue: 'Could not save the selected Nimi data folder. Please try again.',
  });
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-cold-014b
export function ProductControlWorkflow(props: ProductControlWorkflowProps): ReactElement {
  const { t } = useTranslation();
  const firstRun = props.firstRun;
  const notifyProjectionChange = props.onProjectionChange;
  const state: NimiProductControlState = props.projection?.state ?? 'config_missing';
  const screen = projectNimiProductControlFirstRunScreen(state);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<InlineFeedbackState | null>(null);
  const [pickedPath, setPickedPath] = useState<string | null>(
    props.projection?.record?.dataRoot?.path ?? null,
  );
  const busy = pendingAction !== null;
  const projectionErrorFeedback = props.projection?.error
    ? toDesktopErrorFeedback(
        props.projection.error,
        t('FirstRun.errors.finalizationRequestFailed', {
          defaultValue: 'Could not complete setup verification. Please try again.',
        }),
        t,
      )
    : null;
  const errorFeedback = actionError ?? projectionErrorFeedback;
  const error = errorFeedback?.message ?? null;

  useEffect(() => {
    const recordedPath = props.projection?.record?.dataRoot?.path;
    if (recordedPath) setPickedPath(recordedPath);
  }, [props.projection?.record?.dataRoot?.path]);

  useEffect(() => {
    if (state !== 'config_missing' || !firstRun.available()) return;
    let disposed = false;
    setPendingAction('create-product-control-record');
    setActionError(null);
    void firstRun.ensureRecordCreated()
      .then((next) => {
        if (!disposed) notifyProjectionChange(next);
      })
      .catch((nextError) => {
        if (!disposed) {
          setActionError(toDesktopErrorFeedback(
            nextError,
            t('FirstRun.errors.productControlCreateFailed', {
              defaultValue: 'Could not initialize Nimi local setup. Please try again.',
            }),
            t,
          ));
        }
      })
      .finally(() => {
        if (!disposed) setPendingAction(null);
      });
    return () => {
      disposed = true;
    };
  }, [firstRun, notifyProjectionChange, state, t]);

  const chooseDataRootFolder = useCallback(async (): Promise<void> => {
    setPendingAction('pick-data-root');
    setActionError(null);
    try {
      const picked = await firstRun.pickDataRootDirectory();
      if (picked) setPickedPath(picked);
    } catch (nextError) {
      setActionError(toDesktopErrorFeedback(
        nextError,
        t('FirstRun.errors.dataRootPickFailed', {
          defaultValue: 'Could not open the folder picker. Please try again.',
        }),
        t,
      ));
    } finally {
      setPendingAction(null);
    }
  }, [firstRun, t]);

  const confirmDataRoot = useCallback(async (): Promise<void> => {
    const candidate = (pickedPath ?? '').trim();
    if (!candidate) {
      setActionError({
        kind: 'error',
        message: t('FirstRun.errors.dataRootMissing', {
          defaultValue: 'Choose a folder for Nimi before continuing.',
        }),
      });
      return;
    }
    setPendingAction('select-data-root');
    setActionError(null);
    try {
      notifyProjectionChange(await firstRun.selectDataRoot(candidate));
    } catch (nextError) {
      const fallback = productControlDataRootErrorMessage(nextError, t);
      const projected = toDesktopUserFacingError(nextError, fallback, t);
      setActionError({
        kind: 'error',
        message: fallback,
        ...(projected.technicalDetail ? { technicalDetail: projected.technicalDetail } : {}),
      });
    } finally {
      setPendingAction(null);
    }
  }, [firstRun, notifyProjectionChange, pickedPath, t]);

  const changeDataRootFolder = useCallback(async (): Promise<void> => {
    setPendingAction('change-data-root');
    setActionError(null);
    try {
      const picked = await firstRun.pickDataRootDirectory();
      if (!picked) return;
      setPickedPath(picked);
      notifyProjectionChange(await firstRun.selectDataRoot(picked));
    } catch (nextError) {
      const fallback = productControlDataRootErrorMessage(nextError, t);
      const projected = toDesktopUserFacingError(nextError, fallback, t);
      setActionError({
        kind: 'error',
        message: fallback,
        ...(projected.technicalDetail ? { technicalDetail: projected.technicalDetail } : {}),
      });
    } finally {
      setPendingAction(null);
    }
  }, [firstRun, notifyProjectionChange, t]);

  const requestAdmission = useCallback(async (): Promise<void> => {
    setPendingAction('admit-ready-for-use');
    setActionError(null);
    try {
      notifyProjectionChange(await firstRun.admitReadyForUse());
    } catch (nextError) {
      setActionError(toDesktopErrorFeedback(
        nextError,
        t('FirstRun.errors.finalizationRequestFailed', {
          defaultValue: 'Could not complete setup verification. Please try again.',
        }),
        t,
      ));
    } finally {
      setPendingAction(null);
    }
  }, [firstRun, notifyProjectionChange, t]);

  return (
    <section
      data-testid="product-first-run-workflow"
      data-product-state={state}
      data-pending-action={pendingAction ?? ''}
      aria-busy={busy || undefined}
      className="flex h-full min-h-0 flex-1 flex-col"
    >
      <FirstRunWizardChrome activePhase={screen.kind === 'phase' ? screen.phase : null}>
        {screen.kind === 'phase' && errorFeedback ? (
          <InlineFeedback
            className="mb-5"
            feedback={errorFeedback}
          />
        ) : null}
        <ProductControlWorkflowScreen
          busy={busy}
          error={error}
          onChangeDataRootFolder={() => void changeDataRootFolder()}
          onChooseDataRootFolder={() => void chooseDataRootFolder()}
          onConfirmDataRoot={() => void confirmDataRoot()}
          onRequestAdmission={() => void requestAdmission()}
          pickedPath={pickedPath}
          projection={props.projection}
          screen={screen}
          state={state}
          storageTransient={isNimiProductControlPhaseTransient(state)}
        />
      </FirstRunWizardChrome>
    </section>
  );
}
