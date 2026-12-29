import { HOME_PRIVACY_PRESETS, HomePrivacySettings, type HomePrivacyForm as PrivacyForm } from '@nimiplatform/home-shell-ui';
import { useSettingsSaveGuard } from './use-settings-save-guard.js';
import { useAppStore, useAppStoreApi } from '../../app-shell/providers/app-store.js';
import { captureAccountActionScope } from '../../app-shell/providers/account-action-scope.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';
import {
  loadNimiRealmUserSettings,
  updateNimiRealmUserSettings,
} from '@nimiplatform/sdk/realm';
import { useTranslation } from 'react-i18next';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import type { DesktopRendererSdkPort } from '../../renderer/sdk-port.js';
import { useQuery } from '@tanstack/react-query';
import { InlineAlert, NimiText } from '@nimiplatform/kit/ui';
import {
  Button,
  Card,
  FormFeedback,
  PageShell,
  StatusBadge,
} from './settings-layout-components.js';
import { Globe } from 'lucide-react';
import type { InlineFeedbackState } from '../../ui/feedback/inline-feedback.js';
import { toDesktopErrorFeedback } from '../../ui/feedback/user-facing-error.js';

type UpdateUserSettingsDto = RealmModel<'UpdateUserSettingsDto'>;
type UserSettingsDto = RealmModel<'UserSettingsDto'>;
type VisibilityValue = 'PUBLIC' | 'FRIENDS' | 'PRIVATE';
const DEFAULT_FORM = HOME_PRIVACY_PRESETS.FRIENDS_ONLY;

export function toPrivacyForm(settings: UserSettingsDto): PrivacyForm {
  const visibility = (value: unknown): VisibilityValue => {
    if (value === 'PUBLIC' || value === 'FRIENDS' || value === 'PRIVATE') return value;
    throw new Error('Privacy settings are unavailable. Please reload.');
  };
  const request = settings.friendRequestVisibility;
  if (request !== 'PUBLIC' && request !== 'PRIVATE') throw new Error('Friend request settings are unavailable. Please reload.');
  return {
    profileVisibility: visibility(settings.profileVisibility),
    friendRequestVisibility: request,
    friendListVisibility: visibility(settings.friendListVisibility),
    onlineStatusVisibility: visibility(settings.onlineStatusVisibility),
    dmVisibility: visibility(settings.dmVisibility),
  };
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r018
export function toUpdatePayload(form: PrivacyForm, baseline: PrivacyForm): UpdateUserSettingsDto {
  const changed: Record<string, VisibilityValue> = {};
  for (const key of Object.keys(form) as (keyof PrivacyForm)[]) {
    if (form[key] !== baseline[key]) changed[key] = form[key];
  }
  return changed;

}

function formsEqual(left: PrivacyForm, right: PrivacyForm): boolean {
  return (
    left.profileVisibility === right.profileVisibility
    && left.friendRequestVisibility === right.friendRequestVisibility
    && left.friendListVisibility === right.friendListVisibility
    && left.onlineStatusVisibility === right.onlineStatusVisibility
    && left.dmVisibility === right.dmVisibility
  );
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function privacySettingsOptions(sdk: DesktopRendererSdkPort, realmBaseUrl: string, accountId: string) {
  return {
    queryKey: ['settings-privacy', realmBaseUrl, accountId],
    queryFn: async () => toPrivacyForm(await loadNimiRealmUserSettings(sdk.realm())),
  };
}

export function PrivacyPage() {
  const accountId = useAppStore(state => String(state.auth.user?.id || ''));
  const realmBaseUrl = useAppStore(state => String(state.runtimeDefaults?.realm.realmBaseUrl || ''));
  return <AccountPrivacyPage key={realmBaseUrl + '|' + accountId} accountId={accountId} realmBaseUrl={realmBaseUrl} />;
}

function AccountPrivacyPage({ accountId, realmBaseUrl }: { accountId: string; realmBaseUrl: string }) {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const store = useAppStoreApi();
  const activeOperation = useRef<ReturnType<typeof captureAccountActionScope>>(null);
  const [form, setForm] = useState<PrivacyForm>({ ...DEFAULT_FORM });
  const [baseline, setBaseline] = useState<PrivacyForm>({ ...DEFAULT_FORM });
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [feedback, setFeedback] = useState<InlineFeedbackState | null>(null);
  const autosaveTimerRef = useRef<(() => void) | null>(null);
  // Edit-version race guard: every user edit bumps editVersionRef; a save
  // snapshots it on start. When the save+refetch resolves, the server-data
  // effect only resets form/baseline when the counter still equals the
  // snapshot — otherwise newer local edits win and only the baseline moves.
  const editVersionRef = useRef(0);
  const saveStartVersionRef = useRef<number | null>(null);
  // A failed save pins the edit version it tried to persist. Autosave does not
  // retry that same version; an explicit retry or a new edit schedules again,
  // and the unsaved form stays in place meanwhile.
  const failedEditVersionRef = useRef<number | null>(null);

  const saving = saveState === 'saving';

  const applyUserEdit = (patch: Partial<PrivacyForm>) => {
    editVersionRef.current += 1;
    setSaveState('idle');
    setFeedback(null);
    setForm((previous) => ({ ...previous, ...patch }));
  };

  const settingsQuery = useQuery(privacySettingsOptions(bindings.sdk, realmBaseUrl, accountId));

  useEffect(() => {
    if (!settingsQuery.data) {
      return;
    }
    const next = settingsQuery.data;
    const saveStartVersion = saveStartVersionRef.current;
    if (saveStartVersion !== null && editVersionRef.current !== saveStartVersion) {
      // A save+refetch resolved while the user kept editing: newer local edits
      // win, so the form is left untouched and only the baseline adopts the
      // persisted server data.
      setBaseline(next);
      return;
    }
    setForm(next);
    setBaseline(next);
  }, [settingsQuery.data]);

  useEffect(() => () => {
    autosaveTimerRef.current?.();
    autosaveTimerRef.current = null;
    activeOperation.current?.dispose();
  }, []);

  const hasChanges = useMemo(() => !formsEqual(form, baseline), [form, baseline]);

  const performSave = async (isCurrent: () => boolean) => {
    if (!hasChanges) {
      return true;
    }
    const persistedForm = form;
    saveStartVersionRef.current = editVersionRef.current;
    failedEditVersionRef.current = null;
    setSaveState('saving');
    setFeedback(null);
    const scope = captureAccountActionScope(store);
    activeOperation.current = scope;
    try {
      if (!scope) throw new Error(t('Profile.accountUnavailable'));
      await updateNimiRealmUserSettings(bindings.sdk.realm(), toUpdatePayload(persistedForm, baseline));
      if (!isCurrent() || !scope.isCurrent()) return false;
      await settingsQuery.refetch();
      if (!isCurrent() || !scope.isCurrent()) return false;
      // The baseline must reflect exactly what was persisted, even when the
      // refetch returns deep-equal data and the server-data effect above does
      // not re-run.
      setBaseline(persistedForm);
      setSaveState('saved');
      return true;
    } catch (error) {
      if (scope && !scope.isCurrent()) return false;
      failedEditVersionRef.current = saveStartVersionRef.current;
      setFeedback(toDesktopErrorFeedback(error, t('PrivacySettings.updateError'), t, {
        allowLocalizedErrorMessage: true,
        actionLabel: t('Common.retry', { defaultValue: 'Retry' }),
        onAction: () => { void handleSaveRef.current(); },
      }));
      setSaveState('error');
      return false;
    } finally {
      scope?.dispose();
      if (activeOperation.current === scope) activeOperation.current = null;
    }
  };
  const { save: handleSave, dialog: leaveDialog } = useSettingsSaveGuard({
    dirty: hasChanges, revision: editVersionRef.current, currentRevision: () => editVersionRef.current,
    cancelScheduled: () => { autosaveTimerRef.current?.(); autosaveTimerRef.current = null; },
    commit: isCurrent => performSave(isCurrent),
  });


  // The retry action always saves the current form, not the failed render's.
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;

  useEffect(() => {
    const failedThisEdit = saveState === 'error' && failedEditVersionRef.current === editVersionRef.current;
    if (saving || !hasChanges || failedThisEdit || settingsQuery.isPending || settingsQuery.isError) {
      autosaveTimerRef.current?.();
      autosaveTimerRef.current = null;
      return;
    }

    autosaveTimerRef.current?.();
    autosaveTimerRef.current = bindings.clock.schedule(700, (result) => {
      autosaveTimerRef.current = null;
      if (!result.ok) {
        setFeedback(toDesktopErrorFeedback(result.error, t('PrivacySettings.updateError'), t));
        return;
      }
      void handleSave();
    });

    return () => {
      autosaveTimerRef.current?.();
      autosaveTimerRef.current = null;
    };
  }, [bindings.clock, form, hasChanges, saveState, saving, settingsQuery.isError, settingsQuery.isPending]);

  const saveStatus = saveState === 'saving'
    ? <StatusBadge status="info" text={t('Settings.statusSaving')} />
    : saveState === 'saved'
      ? <StatusBadge status="success" text={t('Settings.statusSaved')} />
      : saveState === 'error'
        ? <StatusBadge status="error" text={t('Settings.statusFailed')} />
        : null;

  if (settingsQuery.isPending) {
    return (
      <PageShell footer={leaveDialog}
        title={t('PrivacySettings.pageTitle')}
        description={t('PrivacySettings.pageDescription')}
      >
        <Card>
          <div className="flex items-center gap-3">
            <Globe className="h-5 w-5 text-[var(--nimi-text-muted)]" aria-hidden />
            <NimiText role="body">{t('PrivacySettings.loading')}</NimiText>
          </div>
        </Card>
      </PageShell>
    );
  }

  if (settingsQuery.isError) {
    return (
      <PageShell footer={leaveDialog}
        title={t('PrivacySettings.pageTitle')}
        description={t('PrivacySettings.pageDescription')}
      >
        <InlineAlert tone="danger">{t('PrivacySettings.loadError')}</InlineAlert>
        <div>
          <Button variant="secondary" size="sm" onClick={() => { void settingsQuery.refetch(); }}>
            {t('Common.retry')}
          </Button>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell footer={leaveDialog}
      title={t('PrivacySettings.pageTitle')}
      description={t('PrivacySettings.pageDescription')}
      status={saveStatus}
    >
      <FormFeedback feedback={feedback} onDismiss={() => setFeedback(null)} title={t('PrivacySettings.pageTitle')} />
      <HomePrivacySettings
        form={form}
        label={(key) => t(`PrivacySettings.${key}`)}
        onEdit={applyUserEdit}
      />
    </PageShell>
  );
}
