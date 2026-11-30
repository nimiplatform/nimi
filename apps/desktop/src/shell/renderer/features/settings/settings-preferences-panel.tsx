import { useSettingsSaveGuard } from './use-settings-save-guard.js';
import { ExecutionNotificationSetting } from '../home/execution-notices.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';
import { updateNimiRealmUserNotificationSettings } from '@nimiplatform/sdk/realm';
import { useTranslation } from 'react-i18next';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { useRealmNotificationSettings } from '../notification/use-realm-notification-settings.js';
import { NimiText } from '@nimiplatform/kit/ui';
import {
  Card,
  FormFeedback,
  PageShell,
  Section,
  StatusBadge,
  ToggleRow,
} from './settings-layout-components.js';
import { InfoIcon, MailIcon, MonitorIcon } from './settings-assets.js';
import { HomeMessagesSettingsSection } from './settings-home-messages-section.js';
import {
  BellIcon,
  UserPlusIcon,
} from './settings-preferences-panel-parts.js';

type UpdateUserNotificationSettingsDto = RealmModel<'UpdateUserNotificationSettingsDto'>;
type UserNotificationSettingsDto = RealmModel<'UserNotificationSettingsDto'>;

export type NotificationForm = {
  directMessages: boolean;
  friendRequests: boolean;
  inApp: boolean;
  push: boolean;
  email: boolean;
};

export const DEFAULT_NOTIFICATION_FORM: NotificationForm = {
  directMessages: true,
  friendRequests: true,
  inApp: true,
  push: false,
  email: true,
};

function isEnabled(input: Array<boolean | null | undefined>, fallback = true): boolean {
  const definedValues = input.filter((value): value is boolean => typeof value === 'boolean');
  if (definedValues.length === 0) {
    return fallback;
  }
  return definedValues.every((value) => value === true);
}

export function toNotificationForm(input: UserNotificationSettingsDto | null | undefined): NotificationForm {
  const activity = input?.activity;
  const channels = input?.channels;
  return {
    directMessages: isEnabled([activity?.directMessages], DEFAULT_NOTIFICATION_FORM.directMessages),
    friendRequests: isEnabled([activity?.friendRequests], DEFAULT_NOTIFICATION_FORM.friendRequests),
    inApp: isEnabled([channels?.inApp], DEFAULT_NOTIFICATION_FORM.inApp),
    push: isEnabled([channels?.push], DEFAULT_NOTIFICATION_FORM.push),
    email: isEnabled([channels?.email], DEFAULT_NOTIFICATION_FORM.email),
  };
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r018
export function toNotificationPayload(form: NotificationForm): UpdateUserNotificationSettingsDto {
  return {
    activity: {
      directMessages: form.directMessages,
      friendRequests: form.friendRequests,
    },
    channels: {
      inApp: form.inApp,
      push: form.push,
      email: form.email,
    },
  };
}

export function notificationsEqual(left: NotificationForm, right: NotificationForm): boolean {
  return (
    left.directMessages === right.directMessages
    && left.friendRequests === right.friendRequests
    && left.inApp === right.inApp
    && left.push === right.push
    && left.email === right.email
  );
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const next = error.message.trim();
    if (next) {
      return next;
    }
  }
  return fallback;
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export function NotificationsPage() {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const [form, setForm] = useState<NotificationForm>({ ...DEFAULT_NOTIFICATION_FORM });
  const [baseline, setBaseline] = useState<NotificationForm>({ ...DEFAULT_NOTIFICATION_FORM });
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [feedback, setFeedback] = useState<{
    kind: 'info' | 'success' | 'warning' | 'error';
    message: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
  const autosaveTimerRef = useRef<(() => void) | null>(null);
  // Monotonic counter bumped on every user edit; a save snapshots it so that
  // server data landing after the save can be ignored when newer edits exist.
  const editVersionRef = useRef(0);
  const saveSnapshotRef = useRef<number | null>(null);

  const settingsQuery = useRealmNotificationSettings();

  useEffect(() => {
    if (!settingsQuery.data) {
      return;
    }
    const armedSnapshot = saveSnapshotRef.current;
    if (armedSnapshot !== null) {
      if (editVersionRef.current !== armedSnapshot) {
        // Newer edits landed while this save/refetch was in flight; they win.
        return;
      }
      saveSnapshotRef.current = null;
    }
    const next = toNotificationForm(settingsQuery.data);
    setForm(next);
    setBaseline(next);
  }, [settingsQuery.data]);

  useEffect(() => () => {
    autosaveTimerRef.current?.();
    autosaveTimerRef.current = null;
  }, []);

  const hasChanges = useMemo(() => !notificationsEqual(form, baseline), [form, baseline]);

  const applyUserEdit = (patch: Partial<NotificationForm>) => {
    editVersionRef.current += 1;
    setSaveStatus('idle');
    setForm((previous) => ({ ...previous, ...patch }));
  };

  const performSave = async (isCurrent: () => boolean, { silentSuccess = true }: { silentSuccess?: boolean } = {}) => {
    if (!hasChanges) {
      if (!hasChanges) {
        setFeedback({
          kind: 'info',
          message: t('Notifications.noChanges'),
        });
      }
      return true;
    }
    setSaving(true);
    setSaveStatus('saving');
    const saveSnapshot = editVersionRef.current;
    const savedForm = form;
    try {
      await updateNimiRealmUserNotificationSettings(bindings.sdk.realm(), toNotificationPayload(savedForm));
      if (!isCurrent()) return false;
      saveSnapshotRef.current = saveSnapshot;
      await settingsQuery.refetch();
      if (!isCurrent()) return false;
      if (editVersionRef.current === saveSnapshot) {
        // No newer edits arrived in flight; the saved form is the new baseline
        // even when the refetch returns structurally identical data.
        setBaseline(savedForm);
      }
      setSaveStatus('saved');
      if (!silentSuccess) {
        setFeedback({
          kind: 'success',
          message: t('Notifications.updateSuccess'),
        });
      }
      return true;
    } catch (error) {
      saveSnapshotRef.current = null;
      setSaveStatus('error');
      setFeedback({
        kind: 'error',
        message: toErrorMessage(error, t('Notifications.updateError')),
        actionLabel: t('Common.retry'), onAction: () => { void handleSave(); },
      });
      return false;
    } finally {
      setSaving(false);
    }
  };
  const { save: handleSave, dialog: leaveDialog } = useSettingsSaveGuard({
    dirty: hasChanges, revision: editVersionRef.current, currentRevision: () => editVersionRef.current,
    cancelScheduled: () => { autosaveTimerRef.current?.(); autosaveTimerRef.current = null; },
    commit: isCurrent => performSave(isCurrent),
  });


  useEffect(() => {
    if (saving || saveStatus === 'error' || !hasChanges || settingsQuery.isPending || settingsQuery.isError) {
      autosaveTimerRef.current?.();
      autosaveTimerRef.current = null;
      return;
    }

    autosaveTimerRef.current?.();
    autosaveTimerRef.current = bindings.clock.schedule(700, (result) => {
      autosaveTimerRef.current = null;
      if (!result.ok) {
        setSaveStatus('error');
        setFeedback({
          kind: 'error',
          message: result.error,
        });
        return;
      }
      void handleSave();
    });

    return () => {
      autosaveTimerRef.current?.();
      autosaveTimerRef.current = null;
    };
  }, [bindings.clock, form, hasChanges, saving, saveStatus, settingsQuery.isError, settingsQuery.isPending]);

  const statusNode = saveStatus === 'saving'
    ? <StatusBadge status="info" text={t('Settings.statusSaving')} />
    : saveStatus === 'saved'
      ? <StatusBadge status="success" text={t('Settings.statusSaved')} />
      : saveStatus === 'error'
        ? <StatusBadge status="error" text={t('Settings.statusFailed')} />
        : null;

  // Home messages are Desktop display preferences with their own storage and
  // status; they stay usable whatever state the Realm settings read is in.
  const homeMessages = <><HomeMessagesSettingsSection /><ExecutionNotificationSetting /></>;

  if (settingsQuery.isPending) {
    return (
      <PageShell footer={leaveDialog} title={t('Notifications.pageTitle')} description={t('Notifications.pageDescription')}>
        {homeMessages}
        <Card>
          <div className="flex items-center gap-3">
            <BellIcon className="h-5 w-5 text-[var(--nimi-text-muted)]" />
            <NimiText role="body">{t('Notifications.loading')}</NimiText>
          </div>
        </Card>
      </PageShell>
    );
  }

  if (settingsQuery.isError) {
    return (
      <PageShell footer={leaveDialog} title={t('Notifications.pageTitle')} description={t('Notifications.pageDescription')}>
        {homeMessages}
        <FormFeedback
          feedback={{ kind: 'error', message: t('Notifications.loadError') }}
          title={t('Notifications.pageTitle')}
        />
      </PageShell>
    );
  }

  return (
    <PageShell footer={leaveDialog}
      title={t('Notifications.pageTitle')}
      description={t('Notifications.pageDescription')}
      status={statusNode}
    >
      {homeMessages}
      <FormFeedback feedback={feedback} onDismiss={() => setFeedback(null)} title={t('Notifications.pageTitle')} />
      {/* Activity Notifications */}
      <Section
        title={t('Notifications.sectionActivity')}
        description={t('Notifications.sectionActivityDescription')}
      >
        <Card className="divide-y divide-[var(--nimi-border-subtle)]">
          <ToggleRow
            icon={<MailIcon className="h-5 w-5" />}
            title={t('Notifications.directMessages')}
            description={t('Notifications.directMessagesDescription')}
            checked={form.directMessages}
            onChange={(value) => applyUserEdit({ directMessages: value })}
          />
          <ToggleRow
            icon={<UserPlusIcon className="h-5 w-5" />}
            title={t('Notifications.friendRequests')}
            description={t('Notifications.friendRequestsDescription')}
            checked={form.friendRequests}
            onChange={(value) => applyUserEdit({ friendRequests: value })}
          />
        </Card>
      </Section>

      {/* Channel Notifications */}
      <Section
        title={t('Notifications.sectionChannels')}
        description={t('Notifications.sectionChannelsDescription')}
      >
        <Card className="divide-y divide-[var(--nimi-border-subtle)]">
          <ToggleRow
            icon={<BellIcon className="h-5 w-5" />}
            title={t('Notifications.inApp')}
            description={t('Notifications.inAppDescription')}
            checked={form.inApp}
            onChange={(value) => applyUserEdit({ inApp: value })}
          />
          <ToggleRow
            icon={<MonitorIcon className="h-5 w-5" />}
            title={t('Notifications.push')}
            description={t('Notifications.pushDescription')}
            checked={form.push}
            onChange={(value) => applyUserEdit({ push: value })}
          />
          <ToggleRow
            icon={<MailIcon className="h-5 w-5" />}
            title={t('Notifications.emailChannel')}
            description={t('Notifications.emailChannelDescription')}
            checked={form.email}
            onChange={(value) => applyUserEdit({ email: value })}
          />
        </Card>
      </Section>

      {/* SSOT Note */}
      <Card>
        <div className="flex gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--nimi-radius-md)] text-[var(--nimi-action-primary-bg)]">
            <InfoIcon className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <NimiText role="card-title">{t('Notifications.ssotNoteTitle')}</NimiText>
            <NimiText role="helper" className="mt-0.5">
              {t('Notifications.ssotNoteDescription')}
            </NimiText>
          </div>
        </div>
      </Card>
    </PageShell>
  );
}
