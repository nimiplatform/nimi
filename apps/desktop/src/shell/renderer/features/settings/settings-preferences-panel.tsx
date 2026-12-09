import { useSettingsSaveGuard } from './use-settings-save-guard.js';
import { ExecutionNotificationSetting } from '../home/execution-notices.js';
import { useEffect, useRef, useState } from 'react';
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
import { MailIcon } from './settings-assets.js';
import { HomeMessagesSettingsSection } from './settings-home-messages-section.js';
import {
  BellIcon,
} from './settings-preferences-panel-parts.js';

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
  const [directMessages, setDirectMessages] = useState(true);
  const [baseline, setBaseline] = useState(true);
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
    const next = settingsQuery.data.activity.directMessages;
    setDirectMessages(next);
    setBaseline(next);
  }, [settingsQuery.data]);

  useEffect(() => () => {
    autosaveTimerRef.current?.();
    autosaveTimerRef.current = null;
  }, []);

  const hasChanges = directMessages !== baseline;

  const applyUserEdit = (directMessages: boolean) => {
    editVersionRef.current += 1;
    setSaveStatus('idle');
    setDirectMessages(directMessages);
  };

  const performSave = async (isCurrent: () => boolean, { silentSuccess = true }: { silentSuccess?: boolean } = {}) => {
    if (!hasChanges) {
      setFeedback({ kind: 'info', message: t('Notifications.noChanges') });
      return true;
    }
    setSaving(true);
    setSaveStatus('saving');
    const saveSnapshot = editVersionRef.current;
    const savedForm = directMessages;
    try {
      await updateNimiRealmUserNotificationSettings(bindings.sdk.realm(), { activity: { directMessages: savedForm } });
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
  }, [bindings.clock, directMessages, hasChanges, saving, saveStatus, settingsQuery.isError, settingsQuery.isPending]);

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
            checked={directMessages}
            onChange={applyUserEdit}
          />
        </Card>
      </Section>
    </PageShell>
  );
}
