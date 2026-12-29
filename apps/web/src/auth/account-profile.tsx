import { startTransition, useEffect, useRef, useState } from 'react';
import { ArrowRight, Copy, Eye, Pencil, Shield } from 'lucide-react';
import { Link, type Blocker } from 'react-router-dom';
import {
  buildHomeProfileDraft, formatCountryName, formatProfileLanguages,
  HomeProfileBasics, HomeProfileDirtyBar, HomeProfileIdentity, HomeProfileLeaveDialog, HomeProfileOptionalDetails, HomeProfilePreview,
  HomeSettingsHeading as AccountHeading, PROFILE_LIMITS, profileChangedFields, profileDraftFieldErrors,
  profileDraftFields, profileDraftPatch, type HomeProfileDraft,
} from '@nimiplatform/home-shell-ui';
import { useTranslation } from 'react-i18next';
import {
  Avatar, Button, getAvatarMonogram, FieldShell, IconButton, TextField, Tooltip,
  renderAvatarMeshPresetFile,
  useNimiTheme,
  type AvatarMeshPaletteId,
} from '@nimiplatform/kit/ui';
import { uploadNimiRealmResourceFile, type RealmModel } from '@nimiplatform/sdk/realm';
import { createWebAccountRealm } from './browser-realm.js';
import {
  accountHandle,
  evaluateHandleDraft,
  normalizeHandleInput,
} from './account-center-model.js';
import { AccountDraftDialog, AccountFeedback } from './account-center-layout.js';
import { accountReadProblem, useAccountCopy } from './account-center-copy.js';

const acceptedTypes = ['image/jpeg', 'image/png', 'image/webp'];

const genderLabels = {
  MALE: ['Male', '男'],
  FEMALE: ['Female', '女'],
  NONBINARY: ['Nonbinary', '非二元性别'],
  PREFER_NOT_SAY: ['Prefer not to say', '不愿透露'],
} as const;

type HandleDraftState = 'idle' | 'editing' | 'dirty';

export function AccountProfile({
  user,
  onSaved,
  onDirty,
  blocker,
}: {
  user: Record<string, unknown>;
  onSaved: (user: Record<string, unknown>) => void;
  onDirty: (dirty: boolean, saving: boolean) => void;
  blocker: Blocker;
}) {
  const c = useAccountCopy();
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage || i18n.language || '').startsWith('zh');
  const { scheme } = useNimiTheme();
  const [preview, setPreview] = useState(false);
  const [touchedName, setTouchedName] = useState(false);
  const [visibility, setVisibility] = useState<RealmModel<'UserSettingsDto'>['profileVisibility']>();
  const [baseline, setBaseline] = useState(() => buildHomeProfileDraft(user));
  const [draft, setDraft] = useState(baseline);
  const [pendingPresetId, setPendingPresetId] = useState<AvatarMeshPaletteId | null>(null);
  const [uploadedPreset, setUploadedPreset] = useState<{
    paletteId: AvatarMeshPaletteId;
    resourceId: string;
    monogram: string;
    scheme: 'light' | 'dark';
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [handleDraft, setHandleDraft] = useState<HandleDraftState>('idle');
  const active = useRef(true);
  const upload = useRef<AbortController | null>(null);
  const photoUrl = useRef<string | null>(null);
  const pendingPhoto = useRef<{ accountId: string; requestId: string; resourceId: string } | null>(null);
  const busy = saving || uploading;
  const changed = profileChangedFields(baseline, draft, Boolean(pendingPresetId));
  const dirty = changed.length > 0;
  const hasDraft = dirty || handleDraft === 'dirty' || uploading;
  const avatarDirty = changed.includes('avatar');
  const errors = profileDraftFieldErrors(draft);
  useEffect(() => {
    let current = true;
    void createWebAccountRealm(String(user.id)).account.getMySettings({ path: {} })
      .then((settings) => { if (current && !upload.current) setVisibility(settings.profileVisibility); })
      .catch(() => { if (current && !upload.current) setVisibility(undefined); });
    return () => { current = false; };
  }, [user.id]);
  useEffect(() => {
    onDirty(hasDraft, saving);
  }, [hasDraft, saving, onDirty]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      upload.current?.abort();
      if (photoUrl.current) URL.revokeObjectURL(photoUrl.current);
      onDirty(false, false);
    };
  }, [onDirty]);

  function edit(patch: Partial<HomeProfileDraft>) {
    setDraft((previous) => ({ ...previous, ...patch }));
    setError(null);
    setMessage(null);
  }

  function clearPhotoPreview() {
    if (photoUrl.current) URL.revokeObjectURL(photoUrl.current);
    photoUrl.current = null;
  }

  const cancellationFailed = isZh
    ? '未能确认取消上次上传。未使用的图片到期后将自动撤下。'
    : 'Cancellation was not confirmed. Unused uploads are withdrawn after expiry.';

  async function abandonPhoto(): Promise<boolean> {
    const pending = pendingPhoto.current;
    pendingPhoto.current = null;
    if (!pending || pending.accountId !== String(user.id)) return true;
    const receipt = await createWebAccountRealm(pending.accountId).resources.cancelResourceUpload({
      path: { resourceId: pending.resourceId },
      body: { requestId: pending.requestId },
    }, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    const operation = receipt?.deliveryStatus.upload;
    const confirmed = receipt?.id === pending.resourceId
      && operation?.requestId === pending.requestId && operation.state === 'CANCELED';
    if (!confirmed && active.current) setError(cancellationFailed);
    return confirmed;
  }

  async function discardAndLeave() {
    if (blocker.state !== 'blocked') return;
    upload.current?.abort();
    if (pendingPhoto.current) {
      setSaving(true);
      const confirmed = await abandonPhoto();
      if (!active.current) return;
      setSaving(false);
      if (!confirmed) {
        // Reset the blocker and the draft together. A clean draft with an active
        // blocker would otherwise resume the very navigation we just canceled.
        startTransition(() => {
          blocker.reset();
          reset(baseline);
          setError(cancellationFailed);
        });
        return;
      }
    }
    blocker.proceed();
  }

  function reset(next: HomeProfileDraft) {
    setBaseline(next);
    setDraft(next);
    setPreview(false);
    setTouchedName(false);
    setPendingPresetId(null);
    setError(null);
    setMessage(null);
    clearPhotoPreview();
  }

  async function uploadAvatar(file: File) {
    const controller = new AbortController();
    upload.current = controller;
    const realm = createWebAccountRealm(String(user.id));
    // Privacy may have changed in another tab since the preview loaded.
    const { profileVisibility } = await realm.account.getMySettings({ path: {} }, { signal: controller.signal });
    controller.signal.throwIfAborted();
    setVisibility(profileVisibility);
    if (!profileVisibility) throw new Error(c('unavailable'));
    const result = await uploadNimiRealmResourceFile(realm, {
      kind: 'image',
      file,
      fileName: file.name,
      deliveryAccess: profileVisibility === 'PUBLIC' ? 'PUBLIC' : 'SIGNED',
      destination: { kind: 'profile', objectId: String(user.id), purpose: 'avatar' },
      options: { signal: controller.signal },
    });
    if (active.current) {
      void abandonPhoto();
      pendingPhoto.current = { accountId: String(user.id), requestId: result.session.requestId, resourceId: result.resourceId };
    }
    return result.resourceId;
  }

  async function uploadPhoto(file: File) {
    if (!acceptedTypes.includes(file.type)) {
      setError(c('invalidImage'));
      return;
    }
    setUploading(true);
    setError(null);
    setMessage(null);
    try {
      const resourceId = await uploadAvatar(file);
      if (!active.current) return;
      clearPhotoPreview();
      photoUrl.current = URL.createObjectURL(file);
      setPendingPresetId(null);
      edit({ avatarUrl: photoUrl.current, avatarResourceId: resourceId });
      setMessage(c('avatarPending'));
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : c('unavailable'));
    } finally {
      if (active.current) setUploading(false);
    }
  }

  const locale = i18n.resolvedLanguage || i18n.language;
  const fields = profileDraftFields(draft);
  const displayName = fields.displayName || baseline.displayName || String(user.handle || 'N');
  const handle = accountHandle(user.handle);
  const monogram = getAvatarMonogram(displayName);
  const draftPreset = uploadedPreset?.resourceId === draft.avatarResourceId ? uploadedPreset : null;
  const selectedPresetId = pendingPresetId ?? draftPreset?.paletteId;
  const matchingPresetId = draftPreset?.monogram === monogram && draftPreset.scheme === scheme
    ? draftPreset.paletteId
    : null;
  const avatar = {
    alt: displayName,
    seed: String(user.id),
    meshPalette: selectedPresetId,
    src: avatarDirty && selectedPresetId ? null : draft.avatarUrl,
  };
  const fieldLabels = {
    avatar: isZh ? '头像' : 'Profile picture',
    displayName: c('name'),
    bio: isZh ? '简介' : 'Bio',
    countryCode: isZh ? '国家或地区' : 'Country or region',
    city: c('city'),
    gender: isZh ? '性别' : 'Gender',
    languages: isZh ? '语言' : 'Languages',
    tags: isZh ? '标签' : 'Tags',
  };
  const changedLabels = new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' })
    .format(changed.map((key) => fieldLabels[key]));
  const languageLimit = isZh ? '语言最多 20 项，每项不超过 32 个字符。' : 'Use at most 20 languages, with up to 32 characters each.';
  const tagLimit = isZh ? '标签最多 20 项，每项不超过 64 个字符。' : 'Use at most 20 tags, with up to 64 characters each.';
  const lengthError = isZh ? '有内容超出长度限制，请缩短后重试。' : 'One or more fields exceed the character limit. Shorten them and try again.';
  const nameError = errors.displayName === 'name' ? (isZh ? '请填写显示名称。' : 'Enter a display name.') : lengthError;

  async function save() {
    if (!dirty || busy) return;
    if (Object.keys(errors).length) {
      setPreview(false);
      setTouchedName(true);
      setError(errors.displayName ? nameError : errors.bio || errors.city ? lengthError : errors.languages ? languageLimit : tagLimit);
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      let submission = draft;
      if (avatarDirty && selectedPresetId && selectedPresetId !== matchingPresetId) {
        const file = await renderAvatarMeshPresetFile({ name: displayName, paletteId: selectedPresetId, scheme });
        if (!active.current) return;
        const resourceId = await uploadAvatar(file);
        if (!active.current) return;
        clearPhotoPreview();
        submission = { ...draft, avatarUrl: null, avatarResourceId: resourceId };
        setDraft(submission);
        setUploadedPreset({ paletteId: selectedPresetId, resourceId, monogram, scheme });
        setPendingPresetId(null);
      }
      const body = profileDraftPatch(baseline, submission);
      if (!Object.keys(body).length) return;
      const updated = await createWebAccountRealm(String(user.id)).account.updateMe({ path: {}, body });
      if (!active.current) return;
      const next = { ...updated };
      pendingPhoto.current = null;
      reset(buildHomeProfileDraft(next));
      onSaved(next);
      setMessage(c('saved'));
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : c('unavailable'));
    } finally {
      if (active.current) setSaving(false);
    }
  }

  const visibilityLabel = visibility === 'PUBLIC' ? (isZh ? '公开' : 'Public')
    : visibility === 'FRIENDS' ? (isZh ? '好友' : 'Friends')
      : visibility === 'PRIVATE' ? c('onlyMe') : undefined;
  const previewLabel = isZh ? '预览' : 'Preview';
  const previewCard = (
    <HomeProfilePreview
      testId={preview ? 'profile-draft-preview' : 'profile-live-preview'}
      avatar={(
        <Avatar
          key={avatar.src}
          {...avatar}
          className="h-14 w-14 border-2 border-[var(--nimi-surface-card)] ring-1 ring-[var(--nimi-border-subtle)]"
          fallbackClassName="text-xl font-semibold"
        />
      )}
      displayName={displayName}
      formattedHandle={handle ? `@${handle}` : ''}
      bio={fields.bio}
      emptyBio={isZh ? '还没有填写简介。' : 'No bio yet.'}
      location={[draft.city.trim(), formatCountryName(draft.countryCode, locale)].filter(Boolean).join(', ')}
      formattedLanguages={formatProfileLanguages(fields.languages, locale)}
      tags={fields.tags}
      tagsLabel={fieldLabels.tags}
      visibility={visibilityLabel}
      draftLabel={dirty ? (isZh ? '含未保存草稿' : 'Unsaved draft') : undefined}
    />
  );

  return (
    <>
      <AccountHeading
        title={preview ? previewLabel : c('profile')}
        description={preview ? (isZh ? '这是当前草稿的预览。保存后会更新个人资料。' : 'Preview your draft. Saving updates your profile.') : c('profileIntro')}
        action={(
          <>
            <Button tone="secondary" size="sm" asChild>
              <Link to="/account/privacy">
                <Shield size={13} aria-hidden="true" className="shrink-0 text-[var(--nimi-text-muted)]" />
                {visibilityLabel && (
                  <span className="font-normal text-[var(--nimi-text-secondary)]">
                    {isZh ? `资料可见性：${visibilityLabel}` : `Profile visibility: ${visibilityLabel}`}
                  </span>
                )}
                <span className="text-[var(--nimi-status-info-soft-text)]">{isZh ? '调整隐私' : 'Adjust privacy'}</span>
              </Link>
            </Button>
            <Button
              size="sm"
              tone="secondary"
              className={preview ? '' : 'xl:hidden'}
              disabled={busy}
              leadingIcon={preview ? <Pencil size={15} /> : <Eye size={15} />}
              onClick={() => setPreview(!preview)}
            >
              {preview ? c('keepEditing') : previewLabel}
            </Button>
          </>
        )}
      />
      <AccountFeedback error={error} message={message} />
      {preview && <div className="mx-auto w-full max-w-md">{previewCard}</div>}
      <div className={preview ? 'hidden' : 'grid min-w-0 grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px]'}>
        <div className="flex min-w-0 flex-col gap-5">
          <HomeProfileIdentity
            acceptedTypes={acceptedTypes}
            avatar={<Avatar key={avatar.src} {...avatar} className="h-20 w-20 ring-1 ring-[var(--nimi-border-subtle)]" fallbackClassName="text-3xl font-semibold" />}
            displayName={displayName}
            busy={busy}
            labels={{
              change: c('avatar'),
              remove: isZh ? '移除头像' : 'Remove photo',
              removeTitle: isZh ? '移除头像？' : 'Remove profile photo?',
              removeMessage: isZh ? '将从草稿中清除当前头像，保存资料后会对外生效。' : 'Your current photo will be cleared from the draft. Save your profile to apply the change.',
              cancel: c('cancel'),
              action: uploading ? c('uploading') : c('avatar'),
              hint: c('avatarHint'),
              presets: c('avatarPresets'),
              color: (palette) => isZh ? palette.labelZh : palette.labelEn,
              apply: (color) => `${c('avatarPresetApply')} ${color}`,
            }}
            selectedPresetId={selectedPresetId}
            pendingLabel={avatarDirty ? (isZh ? '头像待保存' : 'Photo not saved') : undefined}
            onRemove={pendingPresetId || draft.avatarUrl || draft.avatarResourceId ? () => {
              void abandonPhoto();
              clearPhotoPreview();
              setPendingPresetId(null);
              edit({ avatarUrl: null, avatarResourceId: null });
            } : undefined}
            onUpload={uploadPhoto}
            onPreset={(id) => {
              if (pendingPhoto.current && id !== matchingPresetId) {
                void abandonPhoto();
                clearPhotoPreview();
                setUploadedPreset(null);
                edit({ avatarUrl: baseline.avatarUrl, avatarResourceId: baseline.avatarResourceId });
              }
              setPendingPresetId(id === matchingPresetId ? null : id);
              setError(null);
              setMessage(null);
            }}
          >
            <UsernameEditor
              key={String(user.handle)}
              user={user}
              onSaved={onSaved}
              onDraftChange={setHandleDraft}
            />
          </HomeProfileIdentity>

          <fieldset className="flex min-w-0 flex-col gap-5" disabled={busy}>
            <HomeProfileBasics
              title={isZh ? '基本信息' : 'Basic Information'}
              labels={{
                name: fieldLabels.displayName,
                namePlaceholder: isZh ? '你的显示名称' : 'Your display name',
                bio: fieldLabels.bio,
                bioPlaceholder: c('bioHint'),
                count: `${draft.bio.length}/${PROFILE_LIMITS.bio}${isZh ? ' 字' : ' characters'}`,
              }}
              draft={draft}
              nameErrorText={touchedName && errors.displayName ? nameError : undefined}
              bioErrorText={errors.bio ? lengthError : undefined}
              onNameBlur={() => setTouchedName(true)}
              onNameChange={(displayName) => edit({ displayName })}
              onBioChange={(bio) => edit({ bio })}
            />
            <HomeProfileOptionalDetails
              labels={{
                optionalDetails: isZh ? '可选资料' : 'Optional details',
                optionalDetailsHint: isZh ? '只填写你愿意在资料可见范围内分享的信息。' : 'Only add details you’re comfortable sharing. Who can see them depends on your profile visibility settings.',
                country: fieldLabels.countryCode,
                notSpecified: isZh ? '不填写' : 'Not specified',
                countrySearchPlaceholder: isZh ? '搜索国家、地区或代码（如 CN / 美国）…' : 'Search country, region, or code (e.g. US)…',
                countryNoResults: isZh ? '未找到匹配的国家或地区' : 'No matching countries or regions',
                city: fieldLabels.city,
                cityPlaceholder: isZh ? '例如：上海、Columbus' : 'e.g. Shanghai, Columbus',
                gender: fieldLabels.gender,
                genderOption: (value) => genderLabels[value][isZh ? 1 : 0],
                languages: fieldLabels.languages,
                languagesInputPlaceholder: isZh ? '选择或输入语言，按回车添加…' : 'Choose a language or type and press Enter…',
                languagesSuggestionsHint: isZh ? '常用语言（点击快速添加，也可直接输入自定义语言回车）' : 'Common languages (click to add, or press Enter for a custom entry)',
                tags: fieldLabels.tags,
                tagsInputPlaceholder: isZh ? '输入标签，按回车或逗号添加…' : 'Type a tag and press Enter or comma…',
                removeChip: (item) => `${isZh ? '移除' : 'Remove'} ${item}`,
                chipDuplicate: isZh ? '该项已存在' : 'Already added',
              }}
              draft={draft}
              locale={locale}
              busy={busy}
              cityErrorText={errors.city ? lengthError : undefined}
              languagesErrorText={errors.languages ? languageLimit : undefined}
              tagsErrorText={errors.tags ? tagLimit : undefined}
              edit={edit}
            />
            {!dirty && (
              <p className="px-1 text-xs text-[var(--nimi-text-muted)]">
                {isZh ? '本页资料更改需点击「保存更改」才会对外更新。' : 'Changes on this page won’t appear on your profile until you save.'}
              </p>
            )}
          </fieldset>
        </div>
        {!preview && (
          <aside className="hidden space-y-2 xl:sticky xl:top-4 xl:block">
            <div className="px-0.5 text-xs font-semibold text-[var(--nimi-text-muted)]">
              {isZh ? '他人看到的资料预览' : 'Live preview'}
            </div>
            {previewCard}
          </aside>
        )}
      </div>
      <div className="sticky bottom-0 z-10">
        <HomeProfileDirtyBar
          summary={saving ? c('saving') : isZh
            ? `有 ${changed.length} 项未保存的修改（${changedLabels}）`
            : `${changed.length} unsaved changes (${changedLabels})`}
          dirty={dirty}
          saving={saving}
          busy={busy}
          labels={{
            save: c('save'),
            discard: isZh ? '放弃更改' : 'Discard changes',
            discardTitle: c('discard'),
            discardMessage: isZh ? '未保存的编辑将被撤销，恢复为上次保存的个人资料。' : 'Your unsaved edits will be reverted to your last saved profile.',
            keepEditing: c('keepEditing'),
          }}
          onDiscard={() => { void abandonPhoto(); reset(baseline); }}
          onSave={errors.languages || errors.tags ? undefined : save}
        />
      </div>
      <AccountDraftDialog blocker={blocker} dirty={hasDraft} saving={saving} onDiscard={discardAndLeave}>
        {blocker.state === 'blocked' && dirty && handleDraft === 'idle' && !uploading && !Object.keys(errors).length && (
          <HomeProfileLeaveDialog
            open
            labels={{
              close: isZh ? '关闭' : 'Close',
              title: isZh ? '保存资料修改？' : 'Save your profile changes?',
              description: isZh ? '修改尚未发布。你可以保存、放弃修改，或继续编辑。' : 'Your changes have not been published. Save them, discard them, or continue editing.',
              keepEditing: isZh ? '继续编辑' : 'Continue editing',
              discardAndLeave: isZh ? '放弃并离开' : 'Discard and leave',
              saveAndLeave: isZh ? '保存并离开' : 'Save and leave',
            }}
            saving={saving}
            error={error}
            onCancel={blocker.reset}
            onLeave={discardAndLeave}
            onSaveAndLeave={save}
          />
        )}
      </AccountDraftDialog>
    </>
  );
}

type AvailabilityState =
  | { status: 'idle' }
  | { status: 'checking'; handle: string }
  | { status: 'available'; handle: string }
  | { status: 'taken'; handle: string; detail?: string }
  | { status: 'error'; handle: string };

function RuleItem({ state, text }: { state: 'idle' | 'pass' | 'fail'; text: string }) {
  const icon = state === 'pass' ? '✓' : state === 'fail' ? '×' : '○';
  const modifier = state === 'pass' ? ' ac-handle-rule--pass' : state === 'fail' ? ' ac-handle-rule--fail' : '';
  return (
    <li className={`ac-handle-rule${modifier}`}>
      <span className="ac-handle-rule-icon" aria-hidden="true">{icon}</span>
      <span>{text}</span>
    </li>
  );
}

function UsernameEditor({
  user,
  onSaved,
  onDraftChange,
}: {
  user: Record<string, unknown>;
  onSaved: (user: Record<string, unknown>) => void;
  onDraftChange: (state: HandleDraftState) => void;
}) {
  const { i18n } = useTranslation();
  const isZh = i18n.language.startsWith('zh');
  const c = useAccountCopy();
  const [rule, setRule] = useState<RealmModel<'HandleChangeEligibilityDto'> | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [handle, setHandle] = useState('');
  const [normalizeNote, setNormalizeNote] = useState<string | null>(null);
  const [availability, setAvailability] = useState<AvailabilityState>({ status: 'idle' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef(true);

  const currentHandle = accountHandle(rule?.handle ?? user.handle);
  const candidate = handle.trim();
  const evaluation = rule
    ? evaluateHandleDraft(candidate, rule)
    : { touched: false, lengthOk: false, patternOk: false, differentOk: false, formatValid: false };

  useEffect(() => {
    onDraftChange(!editing ? 'idle' : candidate && candidate !== currentHandle ? 'dirty' : 'editing');
    return () => onDraftChange('idle');
  }, [editing, candidate, currentHandle, onDraftChange]);

  const load = () =>
    createWebAccountRealm(String(user.id)).account.getMyHandleChangeEligibility({ path: {} })
      .then((value) => {
        if (active.current) {
          setRule(value);
          setError(null);
        }
      })
      .catch((reason) => {
        if (active.current) setError(accountReadProblem(reason, c));
      });

  useEffect(() => {
    active.current = true;
    void load();
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    if (!editing || !rule || !evaluation.formatValid) {
      setAvailability({ status: 'idle' });
      return;
    }
    const controller = new AbortController();
    setAvailability({ status: 'checking', handle: candidate });
    const timer = window.setTimeout(() => {
      void createWebAccountRealm(String(user.id))
        .generated.checkHandle({ path: {}, query: { handle: candidate } }, { signal: controller.signal })
        .then((result) => {
          if (!active.current || controller.signal.aborted) return;
          if (result.available) {
            setAvailability({ status: 'available', handle: candidate });
          } else {
            setAvailability({ status: 'taken', handle: candidate, detail: result.message });
          }
        })
        .catch(() => {
          if (!active.current || controller.signal.aborted) return;
          setAvailability({ status: 'error', handle: candidate });
        });
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [editing, rule, evaluation.formatValid, candidate]);

  const canProceed = Boolean(
    rule
    && evaluation.formatValid
    && availability.status !== 'checking'
    && availability.status !== 'taken',
  );

  const lengthRuleText = rule
    ? isZh
      ? `长度为 ${rule.minLength}–${rule.maxLength} 个字符`
      : `Use ${rule.minLength}–${rule.maxLength} characters`
    : '';

  const availabilityRuleState: 'idle' | 'pass' | 'fail' =
    availability.status === 'available'
      ? 'pass'
      : availability.status === 'taken'
        ? 'fail'
        : 'idle';

  const availabilityRuleText =
    availability.status === 'checking'
      ? c('usernameChecking')
      : availability.status === 'available'
        ? isZh
          ? `@${availability.handle} 可以使用`
          : `@${availability.handle} is available`
        : availability.status === 'taken'
          ? availability.detail || (isZh ? `@${availability.handle} 已被其他用户使用` : `@${availability.handle} is already taken`)
          : availability.status === 'error'
            ? c('usernameCheckFailed')
            : c('usernameAvailabilityIdle');

  const statusBadgeText =
    availability.status === 'checking'
      ? c('usernameChecking')
      : availability.status === 'available'
        ? c('usernameAvailable')
        : availability.status === 'taken'
          ? c('usernameTaken')
          : '';

  const statusBadgeClass =
    availability.status === 'available'
      ? 'ac-handle-status ac-handle-status--ok'
      : availability.status === 'taken'
        ? 'ac-handle-status ac-handle-status--error'
        : 'ac-handle-status';

  const resetEdit = () => {
    setEditing(false);
    setConfirming(false);
    setHandle('');
    setNormalizeNote(null);
    setAvailability({ status: 'idle' });
    setError(null);
  };

  const commitChange = async () => {
    if (!canProceed || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (!active.current) return;
      const updated = await createWebAccountRealm(String(user.id)).account.updateMyHandle({
        path: {},
        body: { handle: candidate },
      });
      if (active.current) {
        resetEdit();
        onDraftChange('idle');
        onSaved({ ...updated });
        setMessage(c('usernameSaved'));
        void load();
      }
    } catch (reason) {
      if (active.current) {
        setConfirming(false);
        setError(reason instanceof Error ? reason.message : c('unavailable'));
        void load();
      }
    } finally {
      if (active.current) setBusy(false);
    }
  };

  return (
    <section id="username" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[var(--nimi-text-secondary)]">{c('username')}</span>
            <span className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">@{currentHandle}</span>
            <Tooltip content={c('copy')} placement="top">
              <IconButton
                size="sm"
                tone="ghost"
                className="h-7 w-7 min-h-0"
                aria-label={c('copy')}
                icon={<Copy size={14} />}
                onClick={() => {
                  void navigator.clipboard.writeText(`@${currentHandle}`)
                    .then(() => { if (active.current) setMessage(c('copied')); })
                    .catch(() => { if (active.current) setError(c('copyFailed')); });
                }}
              />
            </Tooltip>
          </div>
          <p className="text-xs text-[var(--nimi-text-muted)]">{c('usernameHint')}</p>
        </div>
        {!editing && (rule?.canChange ? (
          <Button
            tone="secondary"
            size="sm"
            onClick={() => {
              setEditing(true);
              setConfirming(false);
              setHandle('');
              setNormalizeNote(null);
              setError(null);
              setMessage(null);
            }}
          >
            {c('changeUsername')}
          </Button>
        ) : rule?.nextEligibleAt ? (
          <span className="ac-muted">{c('usernameLater')} {new Date(rule.nextEligibleAt).toLocaleDateString()}</span>
        ) : null)}
      </div>
      {!editing ? null : confirming ? (
        <div>
          <p className="ac-muted ac-handle-confirm-intro">{c('usernameConfirmIntro')}</p>
          <div className="ac-handle-diff" data-testid="web-handle-confirm-diff">
            <s>@{currentHandle}</s>
            <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" className="ac-handle-diff-arrow" />
            <strong>@{candidate}</strong>
          </div>
          <div className="ac-actions">
            <Button
              tone="primary"
              disabled={busy}
              onClick={() => { void commitChange(); }}
            >
              {busy ? c('saving') : `${c('usernameConfirmAction')} @${candidate}`}
            </Button>
            <Button
              tone="secondary"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              {c('usernameBackToEdit')}
            </Button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (canProceed && !busy) setConfirming(true);
          }}
        >
          <div className="ac-handle-notice">
            <strong>{c('usernameBeforeChanging')}</strong>
            <ul>
              <li>{c('usernameNoticeSync')}</li>
              <li>{c('usernameNoticeFriends')}</li>
              <li>{c('usernameNoticeCooldown')}</li>
            </ul>
          </div>

          <FieldShell
            className="my-4"
            label={(
              <span className="flex w-full items-center justify-between gap-2">
                <span>{c('newUsername')}</span>
                {rule && <span className="text-xs tabular-nums">{candidate.length} / {rule.maxLength}</span>}
              </span>
            )}
            message={normalizeNote && <span role="status">{normalizeNote}</span>}
          >
            <TextField
              id="ac-new-username-input"
              tone={availability.status === 'taken' ? 'danger' : 'default'}
              leading={<span aria-hidden="true">@</span>}
              trailing={statusBadgeText && <span className={statusBadgeClass}>{statusBadgeText}</span>}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={handle}
              maxLength={rule?.maxLength}
              disabled={busy}
              placeholder={c('usernameInputPlaceholder')}
              onChange={(event) => {
                const allowUppercase = Boolean(rule && /A-Z/.test(rule.pattern));
                const normalized = normalizeHandleInput(event.target.value, allowUppercase);
                setHandle(normalized.value);
                setError(null);
                if (normalized.strippedAt && normalized.lowercased) {
                  setNormalizeNote(c('usernameStrippedAndLowercased'));
                } else if (normalized.strippedAt) {
                  setNormalizeNote(c('usernameStrippedAt'));
                } else if (normalized.lowercased) {
                  setNormalizeNote(c('usernameLowercased'));
                } else if (!normalized.value) {
                  setNormalizeNote(null);
                }
              }}
            />
          </FieldShell>

          {rule ? (
            <ul className="ac-handle-rules" aria-live="polite">
              <RuleItem
                state={!evaluation.touched ? 'idle' : evaluation.lengthOk ? 'pass' : 'fail'}
                text={lengthRuleText}
              />
              <RuleItem
                state={!evaluation.touched ? 'idle' : evaluation.patternOk ? 'pass' : 'fail'}
                text={c('usernameRuleChars')}
              />
              <RuleItem
                state={!evaluation.touched ? 'idle' : evaluation.differentOk ? 'pass' : 'fail'}
                text={c('usernameRuleDifferent')}
              />
              <RuleItem state={availabilityRuleState} text={availabilityRuleText} />
            </ul>
          ) : null}

          <div className="ac-actions">
            <Button tone="primary" type="submit" disabled={busy || !canProceed}>
              {c('usernameReviewChange')}
            </Button>
            <Button
              tone="secondary"
              type="button"
              disabled={busy}
              onClick={resetEdit}
            >
              {c('cancel')}
            </Button>
          </div>
        </form>
      )}
      <AccountFeedback error={error} message={message} />
      {!rule && error ? (
        <button className="ac-text-button" onClick={() => void load()}>
          {c('retry')}
        </button>
      ) : null}
    </section>
  );
}
