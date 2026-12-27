import type { useTranslation } from 'react-i18next';
import type { describeCharacterPrimaryAction } from '../explore/character-source-materialization';

type TranslationFn = ReturnType<typeof useTranslation>['t'];

export function worldCharacterPrimaryActionLabel(
  action: ReturnType<typeof describeCharacterPrimaryAction>,
  t: TranslationFn,
): string {
  if (action.action === 'become_partner') {
    return t('SourceDetail.worldCharacter.primaryActionMaterialize', {
      defaultValue: action.label,
    });
  }
  return action.label;
}

export function uniqueStrings(values: readonly (string | null | undefined)[]): string[] {
  const result: string[] = [];
  for (const value of values) {
    const normalized = String(value || '').trim();
    if (normalized && !result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}
