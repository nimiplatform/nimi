import type { ReactNode } from 'react';
import { Globe, Info, Mail, User, Zap } from 'lucide-react';
import { NimiText, SegmentedControl } from '@nimiplatform/kit/ui';
import { HomeRecessedWell } from '../stage.js';
import { HomeSettingRow, HomeSettingsSection } from './sections.js';

type VisibilityValue = 'PUBLIC' | 'FRIENDS' | 'PRIVATE';
type VisibilityMode = 'OPEN' | 'FRIENDS_ONLY' | 'STRICT';

// Mode presets
type ModePresets = Record<VisibilityMode, HomePrivacyForm>;

export const HOME_PRIVACY_PRESETS: ModePresets = {
  OPEN: {
    profileVisibility: 'PUBLIC',
    friendRequestVisibility: 'PUBLIC',
    friendListVisibility: 'FRIENDS',
    onlineStatusVisibility: 'PUBLIC',
    dmVisibility: 'PUBLIC',
  },
  FRIENDS_ONLY: {
    profileVisibility: 'PUBLIC',
    friendRequestVisibility: 'PUBLIC',
    friendListVisibility: 'FRIENDS',
    onlineStatusVisibility: 'FRIENDS',
    dmVisibility: 'FRIENDS',
  },
  STRICT: {
    profileVisibility: 'FRIENDS',
    friendRequestVisibility: 'PRIVATE',
    friendListVisibility: 'PRIVATE',
    onlineStatusVisibility: 'PRIVATE',
    dmVisibility: 'FRIENDS',
  },
};

export type HomePrivacyForm = {
  profileVisibility: VisibilityValue;
  friendRequestVisibility: 'PUBLIC' | 'PRIVATE';
  friendListVisibility: VisibilityValue;
  onlineStatusVisibility: VisibilityValue;
  dmVisibility: VisibilityValue;
};

export const HOME_PRIVACY_FIELDS = [
  'profileVisibility',
  'friendRequestVisibility',
  'friendListVisibility',
  'onlineStatusVisibility',
  'dmVisibility',
] as const;

type PrivacyLabel =
  | 'visibilitySectionTitle' | 'visibilitySectionDescription'
  | 'ssotDefaultsTitle' | 'ssotDefaultsDescription'
  | 'tagProfile' | 'tagRequests' | 'tagSocial' | 'tagDirectMessage'
  | 'visibilityModeTitle' | 'visibilityModeDescription' | 'customModeHint'
  | 'modeOpen' | 'modeFriendsOnly' | 'modeStrict'
  | 'visibilityPublic' | 'visibilityFriends' | 'visibilityPrivate'
  | 'requestsAllowed' | 'requestsClosed'
  | 'messagingSectionTitle' | 'messagingSectionDescription'
  | `${'profile' | 'friendRequest' | 'friendList' | 'onlineStatus' | 'directMessage'}Visibility${'Label' | 'Helper'}`;

export function HomePrivacySettings({
  form, onEdit, label, disabled, privateMessageLabel, children,
}: {
  form: Partial<HomePrivacyForm>;
  onEdit: (patch: Partial<HomePrivacyForm>) => void;
  label: (key: PrivacyLabel) => string;
  disabled?: boolean;
  privateMessageLabel?: string;
  children?: ReactNode;
}) {
  const mode = Object.entries(HOME_PRIVACY_PRESETS).find(([, preset]) =>
    HOME_PRIVACY_FIELDS.every((key) => form[key] === preset[key]),
  )?.[0];

  function row(key: keyof HomePrivacyForm) {
    const prefix = key === 'dmVisibility' ? 'directMessageVisibility' : key;
    const title = label(`${prefix}Label`);
    const choices = key === 'friendRequestVisibility' ? [
      { value: 'PUBLIC', label: label('requestsAllowed') },
      { value: 'PRIVATE', label: label('requestsClosed') },
    ] : [
      { value: 'PUBLIC', label: label('visibilityPublic') },
      { value: 'FRIENDS', label: label('visibilityFriends') },
      { value: 'PRIVATE', label: key === 'dmVisibility' && privateMessageLabel
        ? privateMessageLabel : label('visibilityPrivate') },
    ];
    return (
      <HomeSettingRow
        key={key}
        title={title}
        description={label(`${prefix}Helper`)}
        control={(
          <SegmentedControl
            ariaLabel={title}
            size="sm"
            className="max-w-full"
            items={choices.map((choice) => ({ ...choice, disabled }))}
            value={form[key] ?? ''}
            onValueChange={(value) => onEdit({ [key]: value })}
          />
        )}
      />
    );
  }
  return (
    <>
      <HomeSettingsSection title={label('visibilitySectionTitle')} description={label('visibilitySectionDescription')}>
        <HomeRecessedWell>
          <div className="flex flex-col gap-2">
            <div>
              <NimiText role="card-title">{label('visibilityModeTitle')}</NimiText>
              <NimiText role="helper" className="mt-0.5">{label('visibilityModeDescription')}</NimiText>
            </div>
            <div>
              <SegmentedControl
                ariaLabel={label('visibilityModeTitle')}
                className="max-w-full"
                items={[
                  { value: 'OPEN', label: label('modeOpen'), disabled },
                  { value: 'FRIENDS_ONLY', label: label('modeFriendsOnly'), disabled },
                  { value: 'STRICT', label: label('modeStrict'), disabled },
                ]}
                value={mode ?? ''}
                onValueChange={(value) => onEdit(HOME_PRIVACY_PRESETS[value as VisibilityMode])}
              />
            </div>
            {!mode && <NimiText role="caption">{label('customModeHint')}</NimiText>}
          </div>
          <div className="my-2 h-px bg-[var(--nimi-border-subtle)]" />
          <div className="divide-y divide-[color:var(--nimi-border-subtle)]">
            {HOME_PRIVACY_FIELDS.filter((key) => key !== 'dmVisibility').map(row)}
          </div>
        </HomeRecessedWell>
      </HomeSettingsSection>
      <HomeSettingsSection title={label('messagingSectionTitle')} description={label('messagingSectionDescription')}>
        <HomeRecessedWell>{row('dmVisibility')}</HomeRecessedWell>
      </HomeSettingsSection>
      <HomeRecessedWell>
        <div className="flex gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center text-[var(--nimi-text-muted)]">
            <Info size={20} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <NimiText role="card-title">{label('ssotDefaultsTitle')}</NimiText>
            <NimiText role="helper" className="mt-1">{label('ssotDefaultsDescription')}</NimiText>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {([
                ['tagProfile', Globe], ['tagRequests', User],
                ['tagSocial', Zap], ['tagDirectMessage', Mail],
              ] as const).map(([key, Icon]) => (
                <span key={key} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-3 py-1 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]">
                  <Icon size={14} aria-hidden="true" />{label(key)}
                </span>
              ))}
              {children}
            </div>
          </div>
        </div>
      </HomeRecessedWell>
    </>
  );
}
