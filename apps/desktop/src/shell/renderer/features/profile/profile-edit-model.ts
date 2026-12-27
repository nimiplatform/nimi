import { buildHomeProfileDraft, profileDraftFields, type HomeProfileDraft } from '@nimiplatform/home-shell-ui';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';
import type { HumanProfileData } from './profile-model.js';

export type EditableProfileDraft = HomeProfileDraft & {
  avatarMedia: RealmModel<'MediaDeliveryDto'> | null;
};

export function buildEditableProfileDraft(profile: HumanProfileData): EditableProfileDraft {
  return { ...buildHomeProfileDraft(profile), avatarMedia: profile.avatarMedia ?? null };
}

export function previewProfileDraft(profile: HumanProfileData, draft: EditableProfileDraft): HumanProfileData {
  const fields = profileDraftFields(draft);
  return {
    ...profile,
    ...fields,
    avatarUrl: draft.avatarUrl,
    avatarResourceId: draft.avatarResourceId,
    avatarMedia: draft.avatarMedia,
    displayName: fields.displayName || profile.displayName,
  };
}
