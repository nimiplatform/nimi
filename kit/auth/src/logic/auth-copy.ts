import { getI18n } from 'react-i18next';
import { authMessages } from './auth-messages.js';

export const MIN_NEW_PASSWORD_LENGTH = 12;

export function authMessage(key: keyof typeof authMessages, provider?: string): string {
  const i18n = getI18n();
  const locale = i18n?.language || (typeof document === 'undefined' ? 'en' : document.documentElement.lang);
  const template = authMessages[key][locale.toLowerCase().startsWith('zh') ? 1 : 0];
  return i18n?.isInitialized
    ? i18n.t(`Auth.${key}`, { defaultValue: template, provider })
    : template.replace('{{provider}}', provider ?? '');
}
