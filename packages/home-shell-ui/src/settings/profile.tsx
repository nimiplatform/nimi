import { useRef, useState, type ReactNode, type Ref } from 'react';
import { Camera, Globe, MapPin } from 'lucide-react';
import {
  AVATAR_MESH_PALETTES, Button, ConfirmDialog, FieldShell, OverlayShell, SelectField, StatusBadge, TextareaField, TextField,
  cn, getAvatarMonogram, type AvatarMeshPaletteId,
} from '@nimiplatform/kit/ui';
import { HomeRecessedWell } from '../stage.js';
import { HomeSettingsSection } from './sections.js';
import { ProfileCountryField } from './profile-country-field.js';
import { ProfileLanguageInput, ProfileTagInput } from './profile-chip-fields.js';
import { PROFILE_GENDERS, PROFILE_LIMITS, type HomeProfileDraft } from './profile-draft.js';

export function HomeProfilePreview({
  avatar, displayName, formattedHandle, bio, emptyBio, location, formattedLanguages, tags, tagsLabel,
  visibility, draftLabel, copyButton, testId, onOpenFullProfile, fullProfileLabel,
}: {
  avatar: ReactNode;
  displayName: string;
  formattedHandle: string;
  bio?: string | null;
  emptyBio: string;
  location: string;
  formattedLanguages: string;
  tags: readonly string[];
  tagsLabel: string;
  visibility?: string | null;
  draftLabel?: string;
  copyButton?: ReactNode;
  testId: string;
  onOpenFullProfile?: () => void;
  fullProfileLabel?: string;
}) {
  return (
    <HomeRecessedWell className="overflow-hidden p-0">
      <div data-testid={testId}>
        <div className="flex h-12 items-start justify-end border-b border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,var(--nimi-surface-panel))] px-3 py-2">
          {visibility ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-2 py-0.5 text-xs text-[var(--nimi-text-secondary)]">
              {visibility}
            </span>
          ) : null}
        </div>
        <div className="px-4 pb-4">
          <div className="-mt-7 mb-2.5 flex items-end justify-between gap-2">
            {avatar}
            {draftLabel && <StatusBadge tone="info">{draftLabel}</StatusBadge>}
          </div>
          <h3 className="[overflow-wrap:anywhere] text-base font-semibold text-[var(--nimi-text-primary)]">
            {displayName}
          </h3>
          {formattedHandle ? (
            <p className="mt-0.5 [overflow-wrap:anywhere] font-mono text-xs text-[var(--nimi-text-secondary)]">{formattedHandle}</p>
          ) : null}
          <p
            className={cn(
              'mt-3 whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-relaxed',
              bio ? 'text-[var(--nimi-text-primary)]' : 'text-[var(--nimi-text-muted)]',
            )}
          >
            {bio || emptyBio}
          </p>
          {location ? (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-[var(--nimi-text-secondary)]">
              <MapPin size={13} className="shrink-0 text-[var(--nimi-text-muted)]" aria-hidden="true" />
              <span className="[overflow-wrap:anywhere]">{location}</span>
            </p>
          ) : null}
          {formattedLanguages ? (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-[var(--nimi-text-secondary)]">
              <Globe size={13} className="shrink-0 text-[var(--nimi-text-muted)]" aria-hidden="true" />
              <span className="[overflow-wrap:anywhere]">{formattedLanguages}</span>
            </p>
          ) : null}
          {tags.length ? (
            <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={tagsLabel}>
              {tags.map((tag) => (
                <li
                  key={tag}
                  className="max-w-full [overflow-wrap:anywhere] rounded-full bg-[var(--nimi-surface-active)] px-2.5 py-0.5 text-xs text-[var(--nimi-text-secondary)]"
                >
                  {tag}
                </li>
              ))}
            </ul>
          ) : null}
          {onOpenFullProfile || copyButton ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--nimi-border-subtle)] pt-3">
              {onOpenFullProfile ? (
                <button
                  type="button"
                  onClick={onOpenFullProfile}
                  className="rounded-sm text-xs font-medium text-[var(--nimi-status-info-soft-text)] transition-[transform,color] duration-150 hover:underline active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
                >
                  {fullProfileLabel}
                </button>
              ) : <span />}
              {copyButton}
            </div>
          ) : null}
        </div>
      </div>
    </HomeRecessedWell>
  );
}

export function HomeProfileIdentity({
  acceptedTypes, avatar, displayName, labels, busy, pendingLabel, onRemove, selectedPresetId,
  onUpload, onPreset, children,
}: {
  acceptedTypes: readonly string[];
  avatar: ReactNode;
  displayName: string;
  labels: {
    change: string;
    remove: string;
    removeTitle: string;
    removeMessage: string;
    cancel: string;
    action: string;
    hint: string;
    presets: string;
    color: (palette: typeof AVATAR_MESH_PALETTES[number]) => string;
    apply: (color: string) => string;
  };
  busy: boolean;
  pendingLabel?: string;
  onRemove?: () => void;
  selectedPresetId?: AvatarMeshPaletteId | null;
  onUpload: (file: File) => void;
  onPreset: (id: AvatarMeshPaletteId) => void;
  children: ReactNode;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const monogram = getAvatarMonogram(displayName);
  const fileInput = useRef<HTMLInputElement>(null);
  const [draggingAvatar, setDraggingAvatar] = useState(false);
  return (
    <HomeRecessedWell className="space-y-4">
      <div className="flex flex-wrap items-center gap-4">
        <input
          ref={fileInput}
          type="file"
          accept={acceptedTypes.join(',')}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onUpload(file);
          }}
          className="hidden"
        />
        <button
          type="button"
          disabled={busy}
          aria-label={labels.change}
          onClick={() => fileInput.current?.click()}
          onDragOver={(event) => { event.preventDefault(); if (!busy) setDraggingAvatar(true); }}
          onDragLeave={() => setDraggingAvatar(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDraggingAvatar(false);
            const file = event.dataTransfer.files[0];
            if (!busy && file) onUpload(file);
          }}
          className={cn(
            'group relative h-20 w-20 shrink-0 overflow-hidden rounded-full transition-transform duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]',
            draggingAvatar && 'ring-2 ring-[var(--nimi-focus-ring-color)]',
          )}
        >
          {avatar}
          <span
            aria-hidden="true"
            className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-black/45 text-xs font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          >
            <Camera size={16} />
          </span>
        </button>

        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-base font-semibold text-[var(--nimi-text-primary)]">
              {displayName}
            </h3>
            {pendingLabel && <StatusBadge tone="info">{pendingLabel}</StatusBadge>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              tone="secondary"
              size="sm"
              disabled={busy}
              leadingIcon={<Camera size={15} />}
              onClick={() => fileInput.current?.click()}
            >
              {labels.action}
            </Button>
            {onRemove && (
              <Button tone="ghost" size="sm" disabled={busy} onClick={() => setConfirmRemove(true)}>
                {labels.remove}
              </Button>
            )}
          </div>
          <p className="text-xs text-[var(--nimi-text-muted)]">{labels.hint}</p>
        </div>
      </div>

      <div
        data-testid="profile-avatar-preset-picker"
        className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--nimi-border-subtle)] pt-3"
      >
        <span className="text-xs font-medium text-[var(--nimi-text-secondary)]">
          {labels.presets}
        </span>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={labels.presets}>
          {AVATAR_MESH_PALETTES.map((palette) => {
            const colorLabel = labels.color(palette);
            const selected = selectedPresetId === palette.id;
            return (
              <button
                key={palette.id}
                type="button"
                disabled={busy}
                data-testid={`profile-avatar-preset-${palette.id}`}
                aria-label={labels.apply(colorLabel)}
                aria-pressed={selected}
                title={colorLabel}
                onClick={() => onPreset(palette.id)}
                className={cn(
                  'relative inline-flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-semibold transition-transform hover:scale-105 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] disabled:pointer-events-none disabled:opacity-50',
                  selected && 'ring-2 ring-[var(--nimi-action-primary-bg)]',
                )}
              >
                <span
                  aria-hidden="true"
                  data-nimi-avatar-mesh={palette.id}
                  className="flex h-full w-full items-center justify-center rounded-full tracking-[-0.02em]"
                >
                  {monogram}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="h-px bg-[var(--nimi-border-subtle)]" />
      {children}
      <ConfirmDialog
        open={confirmRemove}
        title={labels.removeTitle}
        message={labels.removeMessage}
        confirmLabel={labels.remove}
        cancelLabel={labels.cancel}
        confirmTone="danger"
        onClose={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false);
          onRemove?.();
        }}
      />
    </HomeRecessedWell>
  );
}

export function HomeProfileBasics({
  title, labels, draft, displayNameRef, bioRef, nameErrorText, bioErrorText, onNameBlur, onNameChange, onBioChange,
}: {
  title: string;
  labels: { name: string; namePlaceholder: string; bio: string; bioPlaceholder: string; count: string };
  draft: { displayName: string; bio: string };
  displayNameRef?: Ref<HTMLInputElement>;
  bioRef?: Ref<HTMLTextAreaElement>;
  nameErrorText?: string;
  bioErrorText?: string;
  onNameBlur: () => void;
  onNameChange: (value: string) => void;
  onBioChange: (value: string) => void;
}) {
  const bioNearLimit = draft.bio.length >= Math.floor(PROFILE_LIMITS.bio * 0.9);
  return (
    <HomeSettingsSection title={title}>
      <HomeRecessedWell>
        <div className="flex flex-col gap-4">
          <FieldShell
            label={
              <span>
                {labels.name}
                <span className="ml-0.5 text-[var(--nimi-status-danger)]" aria-hidden="true">*</span>
              </span>
            }
            message={nameErrorText}
            messageTone={nameErrorText ? 'danger' : 'neutral'}
          >
            <TextField
              ref={displayNameRef}
              data-testid="profile-edit-name"
              tone={nameErrorText ? 'danger' : 'default'}
              value={draft.displayName}
              placeholder={labels.namePlaceholder}
              maxLength={PROFILE_LIMITS.displayName}
              required
              onBlur={onNameBlur}
              onChange={(event) => onNameChange(event.target.value)}
            />
          </FieldShell>

          <FieldShell
            label={
              <span className="flex w-full items-center justify-between gap-2">
                <span>{labels.bio}</span>
                <span
                  className={cn(
                    'text-[length:var(--nimi-type-caption-size)] font-normal tabular-nums',
                    bioErrorText
                      ? 'font-medium text-[var(--nimi-status-danger)]'
                      : bioNearLimit
                        ? 'font-medium text-[var(--nimi-status-warning)]'
                        : 'text-[var(--nimi-text-muted)]',
                  )}
                >
                  {labels.count}
                </span>
              </span>
            }
            message={bioErrorText}
            messageTone={bioErrorText ? 'danger' : 'neutral'}
          >
            <TextareaField
              ref={bioRef}
              id="profile-edit-bio-field"
              data-testid="profile-edit-bio"
              tone={bioErrorText ? 'danger' : 'default'}
              value={draft.bio}
              placeholder={labels.bioPlaceholder}
              rows={4}
              maxLength={PROFILE_LIMITS.bio}
              onChange={(event) => onBioChange(event.target.value)}
            />
          </FieldShell>
        </div>
      </HomeRecessedWell>
    </HomeSettingsSection>
  );
}

export function HomeProfileOptionalDetails({
  labels, draft, locale, busy, cityRef, cityErrorText, languagesErrorText, tagsErrorText, edit,
}: {
  labels: {
    optionalDetails: string;
    optionalDetailsHint: string;
    country: string;
    notSpecified: string;
    countrySearchPlaceholder: string;
    countryNoResults: string;
    city: string;
    cityPlaceholder: string;
    gender: string;
    genderOption: (value: typeof PROFILE_GENDERS[number]) => string;
    languages: string;
    languagesInputPlaceholder: string;
    languagesSuggestionsHint: string;
    tags: string;
    tagsInputPlaceholder: string;
    removeChip: (item: string) => string;
    chipDuplicate: string;
  };
  draft: HomeProfileDraft;
  locale: string;
  busy: boolean;
  cityRef?: Ref<HTMLInputElement>;
  cityErrorText?: string;
  languagesErrorText?: string;
  tagsErrorText?: string;
  edit: (patch: Partial<HomeProfileDraft>) => void;
}) {
  return (
    <HomeSettingsSection title={labels.optionalDetails} description={labels.optionalDetailsHint}>
      <HomeRecessedWell>
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
            <ProfileCountryField
              label={labels.country}
              emptyLabel={labels.notSpecified}
              searchPlaceholder={labels.countrySearchPlaceholder}
              noResultsLabel={labels.countryNoResults}
              value={draft.countryCode}
              locale={locale}
              disabled={busy}
              onChange={(countryCode) => edit({ countryCode })}
            />
            <FieldShell
              label={labels.city}
              message={cityErrorText}
              messageTone={cityErrorText ? 'danger' : 'neutral'}
            >
              <TextField
                ref={cityRef}
                tone={cityErrorText ? 'danger' : 'default'}
                value={draft.city}
                placeholder={labels.cityPlaceholder}
                maxLength={PROFILE_LIMITS.city}
                onChange={(event) => edit({ city: event.target.value })}
              />
            </FieldShell>
          </div>

          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <FieldShell label={labels.gender}>
              <SelectField
                disabled={busy}
                aria-label={labels.gender}
                value={draft.gender || 'unspecified'}
                options={[
                  { value: 'unspecified', label: labels.notSpecified },
                  ...PROFILE_GENDERS.map((value) => ({ value, label: labels.genderOption(value) })),
                ]}
                onValueChange={(value) => edit({ gender: PROFILE_GENDERS.find((gender) => gender === value) || '' })}
              />
            </FieldShell>
          </div>

          <ProfileLanguageInput
            label={labels.languages}
            value={draft.languages}
            draftText={draft.languageInput}
            locale={locale}
            maxItemLength={PROFILE_LIMITS.language}
            placeholder={labels.languagesInputPlaceholder}
            suggestionsHint={labels.languagesSuggestionsHint}
            disabled={busy}
            error={languagesErrorText}
            removeLabel={labels.removeChip}
            duplicateMessage={labels.chipDuplicate}
            testId="profile-languages-field"
            onChange={(languages, languageInput) => edit({ languages, languageInput })}
          />

          <ProfileTagInput
            label={labels.tags}
            value={draft.tags}
            draftText={draft.tagInput}
            maxItemLength={PROFILE_LIMITS.tag}
            placeholder={labels.tagsInputPlaceholder}
            disabled={busy}
            error={tagsErrorText}
            removeLabel={labels.removeChip}
            duplicateMessage={labels.chipDuplicate}
            testId="profile-tags-field"
            onChange={(tags, tagInput) => edit({ tags, tagInput })}
          />
        </div>
      </HomeRecessedWell>
    </HomeSettingsSection>
  );
}

export function HomeProfileDirtyBar({
  summary, dirty, saving, busy, labels, onDiscard, onSave,
}: {
  summary: string;
  dirty: boolean;
  saving: boolean;
  busy: boolean;
  labels: {
    save: string;
    discard: string;
    discardTitle: string;
    discardMessage: string;
    keepEditing: string;
  };
  onDiscard: () => void;
  onSave?: () => void;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  return (
    <>
      {dirty || saving ? (
        <div
          data-testid="profile-dirty-bar"
          className="border-t border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-6 py-3"
        >
          <div className="mx-auto flex max-w-[var(--nimi-home-content-max-w)] flex-wrap items-center justify-between gap-3">
            <p role="status" className="text-sm font-medium text-[var(--nimi-text-primary)]">
              {summary}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button tone="secondary" disabled={busy || !dirty} onClick={() => setConfirmDiscard(true)}>
                {labels.discard}
              </Button>
              <Button tone="primary" loading={saving} disabled={busy || !dirty || !onSave} onClick={onSave}>
                {labels.save}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirmDiscard}
        title={labels.discardTitle}
        message={labels.discardMessage}
        confirmLabel={labels.discard}
        cancelLabel={labels.keepEditing}
        confirmTone="danger"
        onClose={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          onDiscard();
        }}
      />
    </>
  );
}

export function HomeProfileLeaveDialog({
  open, labels, saving, error, onCancel, onLeave, onSaveAndLeave,
}: {
  open: boolean;
  labels: {
    close: string;
    title: string;
    description: string;
    keepEditing: string;
    discardAndLeave: string;
    saveAndLeave: string;
  };
  saving: boolean;
  error?: string | null;
  onCancel: () => void;
  onLeave: () => void;
  onSaveAndLeave?: () => void;
}) {
  return (
    <OverlayShell
      open={open}
      kind="dialog"
      onClose={() => { if (!saving) onCancel(); }}
      closeLabel={labels.close}
      title={labels.title}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button tone="secondary" disabled={saving} onClick={onCancel}>
            {labels.keepEditing}
          </Button>
          <Button tone="danger" disabled={saving} onClick={onLeave}>
            {labels.discardAndLeave}
          </Button>
          {onSaveAndLeave && (
            <Button tone="primary" loading={saving} disabled={saving} onClick={onSaveAndLeave}>
              {labels.saveAndLeave}
            </Button>
          )}
        </div>
      )}
    >
      <p className="text-sm text-[var(--nimi-text-secondary)]">{labels.description}</p>
      {error && (
        <p role="alert" className="mt-3 text-sm text-[var(--nimi-status-danger)]">{error}</p>
      )}
    </OverlayShell>
  );
}
