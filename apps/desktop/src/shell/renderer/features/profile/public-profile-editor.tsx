import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  Button,
  IconButton,
  Tooltip,
  getAvatarMonogram,
  renderAvatarMeshPresetFile,
  useNimiTheme,
  type AvatarMeshPaletteId,
  type RenderAvatarMeshPresetOptions,
} from '@nimiplatform/kit/ui';
import { Check, Copy, ExternalLink, Eye, Pencil, Shield } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';
import { EntityAvatar } from '../../components/entity-avatar.js';
import { useDesktopReducedMotion } from '../../ui/motion/desktop-motion.js';
import { FormFeedback, PageShell } from '../settings/settings-layout-components.js';
import type { InlineFeedbackState } from '../../ui/feedback/inline-feedback.js';
import { toDesktopErrorFeedback } from '../../ui/feedback/user-facing-error.js';
import {
  formatCountryName, formatProfileLanguages, HomeProfileBasics, HomeProfileIdentity,
  HomeProfileDirtyBar, HomeProfileLeaveDialog, HomeProfileOptionalDetails, HomeProfilePreview,
  profileChangedFields, profileDraftFieldErrors, profileDraftPatch, PROFILE_LIMITS, type ProfileDraftFieldKey,
} from '@nimiplatform/home-shell-ui';
import type { HumanProfileData } from './profile-model.js';
import { buildEditableProfileDraft, previewProfileDraft, type EditableProfileDraft } from './profile-edit-model.js';

export type ProfileVisibilitySummary = 'PUBLIC' | 'FRIENDS' | 'PRIVATE';

type AvatarUpload = Pick<EditableProfileDraft, 'avatarUrl' | 'avatarMedia'> & {
  avatarResourceId: string;
  cancel: () => Promise<boolean>;
};

export type ProfileEditorProps = {
  profile: HumanProfileData;
  profileVisibility?: ProfileVisibilitySummary | null;
  onSave: (patch: ReturnType<typeof profileDraftPatch>) => Promise<HumanProfileData | null>;
  onUploadAvatar: (file: File) => Promise<AvatarUpload | null>;
  onRenderAvatarPreset?: (options: RenderAvatarMeshPresetOptions) => Promise<File>;
  onCopyHandle?: (handle: string) => Promise<void>;
  onManageUsernameInWeb?: () => Promise<void>;
  onOpenPrivacy?: () => void;
  onOpenFullProfile?: () => void;
};

const ACCEPTED_AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function formatHandle(handle: string): string {
  const clean = handle.trim().replace(/^@+/, '');
  return clean ? `@${clean}` : '';
}

function formatVisibilityLabel(
  visibility: ProfileVisibilitySummary,
  t: (key: string) => string,
): string {
  if (visibility === 'PUBLIC') return t('PrivacySettings.visibilityPublic');
  if (visibility === 'FRIENDS') return t('PrivacySettings.visibilityFriends');
  return t('PrivacySettings.visibilityPrivate');
}

function ProfilePreviewCard({
  previewProfile,
  avatar,
  formattedHandle,
  locale,
  visibility,
  dirty,
  copyButton,
  testId,
  onOpenFullProfile,
}: {
  previewProfile: HumanProfileData;
  avatar: Pick<ComponentProps<typeof EntityAvatar>, 'imageUrl' | 'media' | 'meshPalette'>;
  formattedHandle: string;
  locale: string;
  visibility?: ProfileVisibilitySummary | null;
  dirty: boolean;
  copyButton?: ReactNode;
  testId: string;
  onOpenFullProfile?: () => void;
}) {
  const { t } = useTranslation();
  const localizedCountry = formatCountryName(previewProfile.countryCode, locale);
  const location = [previewProfile.city, localizedCountry].filter(Boolean).join(', ');
  const formattedLanguages = formatProfileLanguages(previewProfile.languages, locale);

  return (
    <HomeProfilePreview
      avatar={(
        <EntityAvatar
          key={avatar.imageUrl}
          {...avatar}
          name={previewProfile.displayName}
          seed={previewProfile.id || previewProfile.handle || previewProfile.displayName}
          kind="human"
          sizeClassName="h-14 w-14 shrink-0"
          className="border-2 border-[var(--nimi-surface-card)] ring-1 ring-[var(--nimi-border-subtle)]"
          fallbackClassName="text-xl font-semibold"
        />
      )}
      displayName={previewProfile.displayName}
      formattedHandle={formattedHandle}
      bio={previewProfile.bio}
      emptyBio={t('Profile.noDescription')}
      location={location}
      formattedLanguages={formattedLanguages}
      tags={previewProfile.tags}
      tagsLabel={t('Relationship.tags')}
      visibility={visibility && formatVisibilityLabel(visibility, t)}
      draftLabel={dirty ? t('Profile.previewDraftTag') : undefined}
      copyButton={copyButton}
      testId={testId}
      onOpenFullProfile={onOpenFullProfile}
      fullProfileLabel={t('Profile.viewFullProfile')}
    />
  );
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r030
// @nimi-authority: rule.nimi.desktop.product-surfaces.public-profile-editor
export function PublicProfileEditor({
  profile,
  profileVisibility = null,
  onSave,
  onUploadAvatar,
  onRenderAvatarPreset,
  onCopyHandle,
  onManageUsernameInWeb,
  onOpenPrivacy,
  onOpenFullProfile,
}: ProfileEditorProps) {
  const { t } = useTranslation();
  const i18n = useDesktopI18nResource();
  const locale = i18n.getCurrentLocale();
  const navigation = useHomeNavigation();
  const reducedMotion = useDesktopReducedMotion();
  const { scheme } = useNimiTheme();

  const [baseline, setBaseline] = useState(() => buildEditableProfileDraft(profile));
  const [draft, setDraft] = useState(baseline);
  const [touchedName, setTouchedName] = useState(false);
  const [submittedOnce, setSubmittedOnce] = useState(false);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [openingWeb, setOpeningWeb] = useState(false);
  const [pendingPresetId, setPendingPresetId] = useState<AvatarMeshPaletteId | null>(null);
  const [uploadedPreset, setUploadedPreset] = useState<{
    paletteId: AvatarMeshPaletteId;
    resourceId: string;
    monogram: string;
    scheme: 'light' | 'dark';
  } | null>(null);
  const [copiedHandle, setCopiedHandle] = useState(false);
  const [feedback, setFeedback] = useState<InlineFeedbackState | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);

  const displayNameRef = useRef<HTMLInputElement>(null);
  const bioRef = useRef<HTMLTextAreaElement>(null);
  const cityRef = useRef<HTMLInputElement>(null);
  const copyTimer = useRef<number | null>(null);
  const finishLeave = useRef<((allow: boolean) => void) | null>(null);
  const mounted = useRef(true);
  const latestOwnerProfile = useRef(profile);
  const pendingAvatar = useRef<Pick<AvatarUpload, 'avatarResourceId' | 'cancel'> | null>(null);

  const changedFields = useMemo(
    () => profileChangedFields(baseline, draft, Boolean(pendingPresetId)),
    [baseline, draft, pendingPresetId],
  );
  const dirty = changedFields.length > 0;
  const avatarDirty = changedFields.includes('avatar');
  const monogram = getAvatarMonogram(draft.displayName.trim() || profile.displayName);
  const draftPreset = uploadedPreset?.resourceId === draft.avatarResourceId ? uploadedPreset : null;
  const selectedPresetId = pendingPresetId ?? draftPreset?.paletteId;
  const matchingPresetId = draftPreset?.monogram === monogram && draftPreset.scheme === scheme
    ? draftPreset.paletteId
    : null;
  const fieldErrors = useMemo(() => profileDraftFieldErrors(draft), [draft]);
  const formattedHandle = formatHandle(profile.handle);

  const current = useRef({ dirty, saving, uploading });
  current.current = { dirty, saving, uploading };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
      finishLeave.current?.(false);
    };
  }, []);

  useEffect(() => {
    latestOwnerProfile.current = profile;
    if (!current.current.dirty && !current.current.saving && !current.current.uploading) {
      const next = buildEditableProfileDraft(profile);
      setBaseline(next);
      setDraft(next);
    }
  }, [profile]);

  useEffect(() => navigation.registerLeaveGuard(({ from, signal }) => {
    if (from.id !== 'settings' || (!current.current.dirty && !current.current.uploading)) return 'allow';
    if (current.current.saving || current.current.uploading) return 'busy';
    return new Promise<'allow' | 'cancel'>((resolve) => {
      const finish = (allow: boolean) => {
        signal.removeEventListener('abort', abort);
        finishLeave.current = null;
        if (mounted.current) setLeaveOpen(false);
        resolve(allow && !signal.aborted ? 'allow' : 'cancel');
      };
      const abort = () => finish(false);
      finishLeave.current = finish;
      signal.addEventListener('abort', abort, { once: true });
      setLeaveOpen(true);
    });
  }), [navigation]);

  const edit = (patch: Partial<EditableProfileDraft>) => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setFeedback(null);
  };

  const abandonAvatar = async () => {
    const pending = pendingAvatar.current;
    pendingAvatar.current = null;
    if (!pending || pending.avatarResourceId === baseline.avatarResourceId
      || pending.avatarResourceId === latestOwnerProfile.current.avatarResourceId) return true;
    const confirmed = await pending.cancel().catch(() => false);
    if (!confirmed && mounted.current) {
      setFeedback({ kind: 'error', message: t('Integrations.cancelFailed') });
    }
    return confirmed;
  };

  const acceptAvatar = ({ cancel, ...avatar }: AvatarUpload) => {
    void abandonAvatar();
    pendingAvatar.current = { avatarResourceId: avatar.avatarResourceId, cancel };
    return avatar;
  };

  const focusFirstInvalidField = (errors: ReturnType<typeof profileDraftFieldErrors>) => {
    const target = errors.displayName
      ? displayNameRef.current
      : errors.bio
        ? bioRef.current
        : errors.city
          ? cityRef.current
          : null;
    if (target) {
      target.scrollIntoView?.({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
      target.focus();
    }
  };

  const save = async (): Promise<boolean> => {
    if (saving || uploading) return false;
    setSubmittedOnce(true);
    const errors = profileDraftFieldErrors(draft);
    if (Object.keys(errors).length > 0) {
      const firstKey = errors.displayName === 'name'
        ? 'name'
        : (errors.displayName || errors.bio || errors.city)
          ? 'length'
          : errors.languages
            ? 'languages'
            : 'tags';
      setFeedback({ kind: 'error', message: t(`Profile.editorValidation.${firstKey}`) });
      focusFirstInvalidField(errors);
      return false;
    }
    if (!dirty) return true;
    setSaving(true);
    setFeedback(null);
    let failureMessage = t('Profile.updateError');
    try {
      let submission = draft;
      if (avatarDirty && selectedPresetId && selectedPresetId !== matchingPresetId) {
        failureMessage = t('Profile.avatarUploadFailed');
        const renderPreset = onRenderAvatarPreset ?? renderAvatarMeshPresetFile;
        const file = await renderPreset({ name: draft.displayName.trim(), paletteId: selectedPresetId, scheme });
        if (!mounted.current) return false;
        const upload = await onUploadAvatar(file);
        if (!mounted.current || !upload) return false;
        const avatar = acceptAvatar(upload);
        // Keep the uploaded resource in the draft if the profile update needs a retry.
        submission = { ...draft, ...avatar };
        setDraft(submission);
        setUploadedPreset({ paletteId: selectedPresetId, resourceId: avatar.avatarResourceId, monogram, scheme });
        failureMessage = t('Profile.updateError');
      }
      setPendingPresetId(null);
      const patch = profileDraftPatch(baseline, submission);
      if (!Object.keys(patch).length) return true;
      const updated = await onSave(patch);
      if (!mounted.current || !updated) return false;
      pendingAvatar.current = null;
      latestOwnerProfile.current = updated;
      const next = buildEditableProfileDraft(updated);
      setBaseline(next);
      setDraft(next);
      setTouchedName(false);
      setSubmittedOnce(false);
      setPreview(false);
      setFeedback({ kind: 'success', message: t('Profile.updateSuccess') });
      return true;
    } catch (error) {
      if (mounted.current) {
        setFeedback(toDesktopErrorFeedback(error, failureMessage, t));
      }
      return false;
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const discard = () => {
    const cancellation = abandonAvatar();
    const next = buildEditableProfileDraft(latestOwnerProfile.current);
    setBaseline(next);
    setDraft(next);
    setPendingPresetId(null);
    setTouchedName(false);
    setSubmittedOnce(false);
    setPreview(false);
    setFeedback(null);
    return cancellation;
  };

  const processAvatarFile = async (file: File | undefined) => {
    if (!file) return;
    if (!ACCEPTED_AVATAR_TYPES.includes(file.type)) {
      setFeedback({ kind: 'error', message: t('Profile.avatarUnsupportedFormat') });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setFeedback({ kind: 'error', message: t('Profile.avatarSizeLimit') });
      return;
    }
    setUploading(true);
    setFeedback(null);
    try {
      const upload = await onUploadAvatar(file);
      if (mounted.current && upload) {
        edit(acceptAvatar(upload));
        setPendingPresetId(null);
        setFeedback({ kind: 'success', message: t('Profile.avatarUploadSuccess') });
      }
    } catch (error) {
      if (mounted.current) {
        setFeedback(toDesktopErrorFeedback(error, t('Profile.avatarUploadFailed'), t));
      }
    } finally {
      if (mounted.current) setUploading(false);
    }
  };

  const handleCopyUsername = async () => {
    if (!formattedHandle || !onCopyHandle) return;
    try {
      await onCopyHandle(formattedHandle);
      if (!mounted.current) return;
      setCopiedHandle(true);
      if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => {
        if (mounted.current) setCopiedHandle(false);
      }, 2000);
    } catch {
      if (mounted.current) {
        setFeedback({ kind: 'error', message: t('Profile.usernameCopyFailed') });
      }
    }
  };

  const handleOpenWebUsername = async () => {
    if (!onManageUsernameInWeb || openingWeb) return;
    setOpeningWeb(true);
    setFeedback(null);
    try {
      await onManageUsernameInWeb();
    } catch (error) {
      if (mounted.current) {
        setFeedback(toDesktopErrorFeedback(error, t('Profile.manageUsernameUnavailable'), t));
      }
    } finally {
      if (mounted.current) setOpeningWeb(false);
    }
  };

  const fieldLabelForSummary = (field: ProfileDraftFieldKey): string => {
    switch (field) {
      case 'avatar': return t('Profile.sectionProfilePicture');
      case 'displayName': return t('Profile.displayName');
      case 'bio': return t('Profile.bio');
      case 'countryCode': return t('Relationship.country');
      case 'city': return t('Relationship.city');
      case 'gender': return t('Profile.gender');
      case 'languages': return t('Profile.languages');
      case 'tags': return t('Relationship.tags');
    }
  };

  const dirtySummaryText = useMemo(() => {
    if (saving) return t('Settings.statusSaving');
    const labels = changedFields.map(fieldLabelForSummary);
    let list: string;
    try {
      list = new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' }).format(labels);
    } catch {
      list = labels.join(', ');
    }
    return t('Profile.unsavedChangesSummary', { count: changedFields.length, fields: list });
  }, [changedFields, locale, saving, t]);

  const previewProfile = previewProfileDraft(profile, draft);
  // A local preset must replace both the previous photo and its responsive delivery.
  const avatar = selectedPresetId && avatarDirty
    ? { meshPalette: selectedPresetId }
    : { imageUrl: draft.avatarUrl, media: draft.avatarMedia, meshPalette: selectedPresetId };
  const copyLabel = copiedHandle ? t('Profile.usernameCopied') : t('Profile.copyUsername');
  const copyButton = onCopyHandle && formattedHandle ? (
    <Tooltip content={copyLabel} placement="top">
      <IconButton
        tone="ghost"
        size="sm"
        data-testid="profile-copy-username"
        aria-label={copyLabel}
        className="h-7 w-7 min-h-0 text-[var(--nimi-text-secondary)] hover:text-[var(--nimi-text-primary)]"
        icon={copiedHandle
          ? <Check size={14} className="text-[var(--nimi-status-success)]" aria-hidden="true" />
          : <Copy size={14} aria-hidden="true" />}
        onClick={() => { void handleCopyUsername(); }}
      />
    </Tooltip>
  ) : null;
  const busy = saving || uploading;
  const showNameError = (touchedName || submittedOnce) && fieldErrors.displayName;
  const nameErrorText = showNameError
    ? t(fieldErrors.displayName === 'name' ? 'Profile.editorValidation.name' : 'Profile.editorValidation.length')
    : undefined;
  const bioErrorText = submittedOnce && fieldErrors.bio ? t('Profile.editorValidation.length') : undefined;
  const cityErrorText = submittedOnce && fieldErrors.city ? t('Profile.editorValidation.length') : undefined;
  const languagesErrorText = fieldErrors.languages ? t('Profile.editorValidation.languages') : undefined;
  const tagsErrorText = fieldErrors.tags ? t('Profile.editorValidation.tags') : undefined;
  const chipError = languagesErrorText || tagsErrorText;

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {profileVisibility && onOpenPrivacy ? (
        <Button
          tone="secondary"
          size="sm"
          onClick={onOpenPrivacy}
          data-testid="profile-visibility-pill"
          leadingIcon={<Shield size={13} className="shrink-0 text-[var(--nimi-text-muted)]" aria-hidden="true" />}
        >
          <span className="font-normal text-[var(--nimi-text-secondary)]">
            {t('Profile.visibilityContext', {
              visibility: formatVisibilityLabel(profileVisibility, t),
            })}
          </span>
          <span className="ml-1.5 font-medium text-[var(--nimi-status-info-soft-text)]">{t('Profile.adjustPrivacy')}</span>
        </Button>
      ) : null}
      <div className={preview ? '' : 'xl:hidden'}>
        <Button
          tone="secondary"
          size="sm"
          disabled={busy}
          leadingIcon={preview ? <Pencil size={15} /> : <Eye size={15} />}
          onClick={() => setPreview((value) => !value)}
        >
          {preview ? t('Profile.continueEditing') : t('Profile.previewProfile')}
        </Button>
      </div>
    </div>
  );

  const footer = (
    <>
      <HomeProfileDirtyBar
        summary={dirtySummaryText}
        dirty={dirty}
        saving={saving}
        busy={busy}
        labels={{
          save: t('Profile.saveProfile'),
          discard: t('Profile.discardChanges'),
          discardTitle: t('Profile.discardChangesConfirmTitle'),
          discardMessage: t('Profile.discardChangesConfirmMessage'),
          keepEditing: t('Profile.continueEditing'),
        }}
        onDiscard={discard}
        onSave={chipError ? undefined : save}
      />
      <HomeProfileLeaveDialog
        open={leaveOpen}
        labels={{
          close: t('Common.close'),
          title: t(chipError ? 'Profile.unsavedChanges' : 'Profile.leaveTitle'),
          description: chipError || t('Profile.leaveDescription'),
          keepEditing: t('Profile.continueEditing'),
          discardAndLeave: t('Settings.discardAndLeave'),
          saveAndLeave: t('Profile.saveAndLeave'),
        }}
        saving={busy}
        error={feedback?.kind === 'error' ? feedback.message : undefined}
        onCancel={() => finishLeave.current?.(false)}
        onLeave={async () => {
          setUploading(true);
          const canLeave = await discard();
          if (!mounted.current) return;
          setUploading(false);
          finishLeave.current?.(canLeave);
        }}
        onSaveAndLeave={chipError ? undefined : async () => {
          if (await save()) finishLeave.current?.(true);
        }}
      />
    </>
  );

  return (
    <PageShell
      title={preview ? t('Profile.previewProfile') : t('Profile.pageTitle')}
      description={preview ? t('Profile.previewHint') : t('Profile.pageDescription')}
      status={headerActions}
      footer={footer}
    >
      <FormFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />

      {preview ? (
        <div className="mx-auto w-full max-w-md">
          <ProfilePreviewCard
            previewProfile={previewProfile}
            avatar={avatar}
            formattedHandle={formattedHandle}
            locale={locale}
            visibility={profileVisibility}
            dirty={dirty}
            copyButton={copyButton}
            testId="profile-draft-preview"
            onOpenFullProfile={onOpenFullProfile}
          />
        </div>
      ) : (
        <div className="grid min-w-0 grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-5">
            {/* Module 1: Unified Identity Header Card (Avatar + Read-Only Handle + Web Handoff) */}
            <HomeProfileIdentity
              acceptedTypes={ACCEPTED_AVATAR_TYPES}
              avatar={(
                <EntityAvatar
                  key={avatar.imageUrl}
                  {...avatar}
                  name={draft.displayName.trim() || profile.displayName}
                  seed={profile.id || profile.handle || draft.displayName.trim() || profile.displayName}
                  kind="human"
                  sizeClassName="h-20 w-20"
                  className="ring-1 ring-[var(--nimi-border-subtle)]"
                  fallbackClassName="text-3xl font-semibold"
                />
              )}
              displayName={draft.displayName.trim() || profile.displayName}
              busy={busy}
              labels={{
                change: t('Profile.changePhoto'),
                remove: t('Profile.removePhoto'),
                removeTitle: t('Profile.removePhotoConfirmTitle'),
                removeMessage: t('Profile.removePhotoConfirmMessage'),
                cancel: t('Common.cancel'),
                action: uploading ? t('Profile.avatarUploading') : t('Profile.changePhoto'),
                hint: t('Profile.uploadLimit'),
                presets: t('Profile.defaultAvatarPresets'),
                color: (palette) => t(`Profile.avatarPresetColors.${palette.id}`, {
                  defaultValue: locale.startsWith('zh') ? palette.labelZh : palette.labelEn,
                }),
                apply: (color) => t('Profile.applyAvatarPreset', { color }),
              }}
              pendingLabel={avatarDirty ? t('Profile.avatarPendingSave') : undefined}
              onRemove={pendingPresetId || draft.avatarUrl || draft.avatarResourceId ? () => {
                void abandonAvatar();
                setPendingPresetId(null);
                edit({ avatarUrl: null, avatarResourceId: null, avatarMedia: null });
              } : undefined}
              selectedPresetId={selectedPresetId}
              onUpload={processAvatarFile}
              onPreset={(id) => {
                if (pendingAvatar.current && id !== matchingPresetId) {
                  void abandonAvatar();
                  setUploadedPreset(null);
                  edit({ avatarUrl: baseline.avatarUrl, avatarResourceId: baseline.avatarResourceId, avatarMedia: baseline.avatarMedia });
                }
                setPendingPresetId(id === matchingPresetId ? null : id);
                setFeedback(null);
              }}
            >
              {/* Read-Only Handle Identity Row (No Fake Input) */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[var(--nimi-text-secondary)]">
                      {t('Profile.username')}
                    </span>
                    <span
                      data-testid="profile-readonly-handle"
                      className="font-mono text-sm font-semibold text-[var(--nimi-text-primary)]"
                    >
                      {formattedHandle}
                    </span>
                    {copyButton}
                  </div>
                  <p className="text-xs text-[var(--nimi-text-muted)]">
                    {t('Profile.usernameWebHandoffHint')}
                  </p>
                </div>
                {onManageUsernameInWeb ? (
                  <Button
                    tone="secondary"
                    size="sm"
                    disabled={openingWeb}
                    trailingIcon={<ExternalLink size={13} />}
                    onClick={() => { void handleOpenWebUsername(); }}
                  >
                    {openingWeb ? t('Profile.openingWebAccount') : t('Profile.manageUsernameInWeb')}
                  </Button>
                ) : null}
              </div>
            </HomeProfileIdentity>

            <HomeProfileBasics
              title={t('Profile.sectionBasicInfo')}
              labels={{
                name: t('Profile.displayName'),
                namePlaceholder: t('Profile.displayNamePlaceholder'),
                bio: t('Profile.bio'),
                bioPlaceholder: t('Profile.bioPlaceholder'),
                count: t('Profile.bioCharacterCount', { count: draft.bio.length, max: PROFILE_LIMITS.bio }),
              }}
              draft={draft}
              displayNameRef={displayNameRef}
              bioRef={bioRef}
              nameErrorText={nameErrorText}
              bioErrorText={bioErrorText}
              onNameBlur={() => setTouchedName(true)}
              onNameChange={(displayName) => edit({ displayName })}
              onBioChange={(bio) => edit({ bio })}
            />

            <HomeProfileOptionalDetails
              labels={{
                optionalDetails: t('Profile.optionalDetails'),
                optionalDetailsHint: t('Profile.optionalDetailsHint'),
                country: t('Relationship.country'),
                notSpecified: t('Profile.notSpecified'),
                countrySearchPlaceholder: t('Profile.countrySearchPlaceholder'),
                countryNoResults: t('Profile.countryNoResults'),
                city: t('Relationship.city'),
                cityPlaceholder: t('Profile.cityPlaceholder'),
                gender: t('Profile.gender'),
                genderOption: (value) => t(`Profile.genderOptions.${value}`),
                languages: t('Profile.languages'),
                languagesInputPlaceholder: t('Profile.languagesInputPlaceholder'),
                languagesSuggestionsHint: t('Profile.languagesSuggestionsHint'),
                tags: t('Relationship.tags'),
                tagsInputPlaceholder: t('Profile.tagsInputPlaceholder'),
                removeChip: (item) => t('Profile.removeChip', { item }),
                chipDuplicate: t('Profile.chipDuplicate'),
              }}
              draft={draft}
              locale={locale}
              busy={busy}
              cityRef={cityRef}
              cityErrorText={cityErrorText}
              languagesErrorText={languagesErrorText}
              tagsErrorText={tagsErrorText}
              edit={edit}
            />

            {!dirty && !saving ? (
              <p className="px-1 text-xs text-[var(--nimi-text-muted)]">{t('Profile.explicitSaveHint')}</p>
            ) : null}
          </fieldset>

          {/* Wide Desktop Live Preview Sidebar */}
          <aside className="hidden xl:sticky xl:top-4 xl:block space-y-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-xs font-semibold text-[var(--nimi-text-muted)]">
                {t('Profile.livePreviewTitle')}
              </span>
            </div>
            <ProfilePreviewCard
              previewProfile={previewProfile}
              avatar={avatar}
              formattedHandle={formattedHandle}
              locale={locale}
              visibility={profileVisibility}
              dirty={dirty}
              testId="profile-live-preview"
              onOpenFullProfile={onOpenFullProfile}
            />
          </aside>
        </div>
      )}
    </PageShell>
  );
}
