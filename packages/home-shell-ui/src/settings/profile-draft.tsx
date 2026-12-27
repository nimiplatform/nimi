export const PROFILE_LIMITS = { displayName: 500, bio: 2000, city: 100, items: 20, language: 32, tag: 64 } as const;
export const PROFILE_GENDERS = ['MALE', 'FEMALE', 'NONBINARY', 'PREFER_NOT_SAY'] as const;
export type ProfileGender = typeof PROFILE_GENDERS[number] | '';

export type HomeProfileDraft = {
  displayName: string;
  bio: string;
  city: string;
  countryCode: string;
  gender: ProfileGender;
  languages: string[];
  languageInput: string;
  tags: string[];
  tagInput: string;
  avatarUrl: string | null;
  avatarResourceId: string | null;
};

export type ProfileDraftFieldKey =
  | 'avatar'
  | 'displayName'
  | 'bio'
  | 'countryCode'
  | 'city'
  | 'gender'
  | 'languages'
  | 'tags';

export type ProfileDraftFieldErrors = Partial<{
  displayName: 'name' | 'displayNameLength';
  bio: 'bioLength';
  city: 'cityLength';
  languages: 'languages';
  tags: 'tags';
}>;

export function buildHomeProfileDraft(profile: Record<string, unknown>): HomeProfileDraft {
  return {
    displayName: String(profile.displayName ?? ''),
    bio: String(profile.bio ?? ''),
    city: String(profile.city ?? ''),
    countryCode: String(profile.countryCode ?? ''),
    gender: PROFILE_GENDERS.find((value) => value === profile.gender) || '',
    languages: Array.isArray(profile.languages) ? profile.languages.map(String) : [],
    languageInput: '',
    tags: Array.isArray(profile.tags) ? profile.tags.map(String) : [],
    tagInput: '',
    avatarUrl: typeof profile.avatarUrl === 'string' ? profile.avatarUrl : null,
    avatarResourceId: typeof profile.avatarResourceId === 'string' ? profile.avatarResourceId : null,
  };
}

export function parseProfileList(value: string): string[] {
  return [...new Set(value.split(/[,，、\n]/u).map((item) => item.trim()).filter(Boolean))];
}

// A browser history action or keyboard save can happen before the chip field blurs.
export function profileChipDraft(items: readonly string[], input: string, maxLength: number) {
  const values = [...new Set(items.map((item) => item.trim()).filter(Boolean))];
  const existing = new Set(values.map((value) => value.toLocaleLowerCase()));
  const tokens = parseProfileList(input);
  const count = values.length;
  for (const token of tokens) {
    const key = token.toLocaleLowerCase();
    if (existing.has(key)) continue;
    existing.add(key);
    values.push(token);
  }
  return {
    values,
    duplicate: tokens.length > 0 && values.length === count,
    invalid: values.length > PROFILE_LIMITS.items || values.some((item) => item.length > maxLength),
  };
}

export function profileDraftFields(draft: HomeProfileDraft) {
  return {
    displayName: draft.displayName.trim(),
    bio: draft.bio.trim() || null,
    city: draft.city.trim() || null,
    countryCode: draft.countryCode || null,
    gender: draft.gender || null,
    languages: profileChipDraft(draft.languages, draft.languageInput, PROFILE_LIMITS.language).values,
    tags: profileChipDraft(draft.tags, draft.tagInput, PROFILE_LIMITS.tag).values,
  };
}

type ProfilePatch = Partial<ReturnType<typeof profileDraftFields> & Pick<HomeProfileDraft, 'avatarResourceId' | 'avatarUrl'>>;

// Updating one field must not replay the editor's old copy of other fields.
export function profileDraftPatch(baseline: HomeProfileDraft, draft: HomeProfileDraft): ProfilePatch {
  const before = profileDraftFields(baseline);
  const after = profileDraftFields(draft);
  const patch: ProfilePatch = {};
  if (before.displayName !== after.displayName) patch.displayName = after.displayName;
  if (before.bio !== after.bio) patch.bio = after.bio;
  if (before.countryCode !== after.countryCode) patch.countryCode = after.countryCode;
  if (before.city !== after.city) patch.city = after.city;
  if (before.gender !== after.gender) patch.gender = after.gender;
  for (const key of ['languages', 'tags'] as const) {
    if (before[key].length !== after[key].length || after[key].some((value, i) => value !== before[key][i])) {
      patch[key] = after[key];
    }
  }
  if (
    baseline.avatarResourceId !== draft.avatarResourceId
    || (!draft.avatarResourceId && baseline.avatarUrl !== draft.avatarUrl)
  ) {
    if (draft.avatarResourceId) patch.avatarResourceId = draft.avatarResourceId;
    else {
      patch.avatarResourceId = null;
      patch.avatarUrl = draft.avatarUrl;
    }
  }
  return patch;
}

export function profileChangedFields(
  baseline: HomeProfileDraft,
  draft: HomeProfileDraft,
  pendingPreset = false,
): ProfileDraftFieldKey[] {
  const patch = profileDraftPatch(baseline, draft);
  const ordered: ProfileDraftFieldKey[] = [];
  if (pendingPreset || 'avatarResourceId' in patch || 'avatarUrl' in patch) ordered.push('avatar');
  for (const key of ['displayName', 'bio', 'countryCode', 'city', 'gender', 'languages', 'tags'] as const) {
    if (key in patch) ordered.push(key);
  }
  return ordered;
}

export function profileDraftFieldErrors(draft: HomeProfileDraft): ProfileDraftFieldErrors {
  const errors: ProfileDraftFieldErrors = {};
  const trimmedName = draft.displayName.trim();
  if (!trimmedName) errors.displayName = 'name';
  else if (trimmedName.length > PROFILE_LIMITS.displayName) errors.displayName = 'displayNameLength';

  if (draft.bio.trim().length > PROFILE_LIMITS.bio) errors.bio = 'bioLength';
  if (draft.city.trim().length > PROFILE_LIMITS.city) errors.city = 'cityLength';

  if (profileChipDraft(draft.languages, draft.languageInput, PROFILE_LIMITS.language).invalid) {
    errors.languages = 'languages';
  }
  if (profileChipDraft(draft.tags, draft.tagInput, PROFILE_LIMITS.tag).invalid) {
    errors.tags = 'tags';
  }
  return errors;
}

export function profileDraftValidation(
  draft: HomeProfileDraft,
): 'name' | 'length' | 'languages' | 'tags' | null {
  const errors = profileDraftFieldErrors(draft);
  if (errors.displayName === 'name') return 'name';
  if (errors.displayName || errors.bio || errors.city) return 'length';
  if (errors.languages) return 'languages';
  if (errors.tags) return 'tags';
  return null;
}

export const COMMON_LANGUAGE_PRESETS = [
  { code: 'zh', nativeLabel: '中文' },
  { code: 'en', nativeLabel: 'English' },
  { code: 'ja', nativeLabel: '日本語' },
  { code: 'ko', nativeLabel: '한국어' },
  { code: 'fr', nativeLabel: 'Français' },
  { code: 'de', nativeLabel: 'Deutsch' },
  { code: 'es', nativeLabel: 'Español' },
  { code: 'pt', nativeLabel: 'Português' },
  { code: 'ru', nativeLabel: 'Русский' },
] as const;

const PRESET_BY_CODE = new Map<string, string>(
  COMMON_LANGUAGE_PRESETS.map((preset) => [preset.code, preset.nativeLabel]),
);

export function formatLanguageChipLabel(raw: string): string {
  const preset = PRESET_BY_CODE.get(raw.trim().toLowerCase());
  return preset ? `${preset} (${raw})` : raw;
}

export function formatProfileLanguages(languages: readonly string[], locale: string): string {
  if (!languages.length) return '';
  let displayNames: Intl.DisplayNames | null = null;
  try {
    displayNames = new Intl.DisplayNames([locale], { type: 'language' });
  } catch {
    displayNames = null;
  }
  const labels = languages.map((raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    if (/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(trimmed) && displayNames) {
      try {
        return displayNames.of(trimmed) || PRESET_BY_CODE.get(trimmed.toLowerCase()) || trimmed;
      } catch {
        return PRESET_BY_CODE.get(trimmed.toLowerCase()) || trimmed;
      }
    }
    return trimmed;
  });
  try {
    return new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' }).format(labels);
  } catch {
    return labels.join(', ');
  }
}
