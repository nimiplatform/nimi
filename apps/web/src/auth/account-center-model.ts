import { readRuntimeConnectRequest, runtimeConnectSearch } from './runtime-connect-request.js';
import { withLocaleQuery } from '../landing/config/landing-links.js';

export const accountDestinations = [
  '/account',
  '/account/apps',
  '/account/explore',
  '/account/profile',
  '/account/friends',
  '/account/privacy',
  '/account/security',
  '/account/sessions',
  '/account/runtime',
  '/account/download',
  '/account/connect',
  '/account/data',
  '/account/delete',
] as const;
export type AccountDestination = (typeof accountDestinations)[number];

const APP_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function accountHandle(value: unknown): string {
  return String(value ?? '').trim().replace(/^@+/, '');
}

export type HandleNormalizationResult = {
  value: string;
  strippedAt: boolean;
  lowercased: boolean;
};

export function normalizeHandleInput(
  raw: string,
  allowUppercase = false,
): HandleNormalizationResult {
  let value = raw.trimStart();
  let strippedAt = false;
  if (value.startsWith('@')) {
    value = value.replace(/^@+/, '');
    strippedAt = true;
  }
  let lowercased = false;
  if (!allowUppercase && /[A-Z]/.test(value)) {
    value = value.toLowerCase();
    lowercased = true;
  }
  return { value, strippedAt, lowercased };
}

export type HandleRuleEvaluation = {
  touched: boolean;
  lengthOk: boolean;
  patternOk: boolean;
  differentOk: boolean;
  formatValid: boolean;
};

export function evaluateHandleDraft(
  value: string,
  rule: { handle: string; minLength: number; maxLength: number; pattern: string },
): HandleRuleEvaluation {
  const candidate = value.trim();
  const touched = candidate.length > 0;
  const lengthOk = candidate.length >= rule.minLength && candidate.length <= rule.maxLength;
  let patternOk = false;
  if (touched) {
    try {
      patternOk = new RegExp(rule.pattern).test(candidate);
    } catch {
      patternOk = false;
    }
  }
  const differentOk = touched && candidate !== accountHandle(rule.handle);
  return {
    touched,
    lengthOk,
    patternOk,
    differentOk,
    formatValid: lengthOk && patternOk && differentOk,
  };
}

export function admittedDestination(value: string | null): string {
  const input = value || '';
  const separator = input.indexOf('?');
  const path = separator < 0 ? input : input.slice(0, separator);
  const search = separator < 0 ? '' : input.slice(separator + 1);

  const appDetail = /^\/account\/apps\/([^/]+)$/.exec(path);
  if (appDetail) {
    const slug = appDetail[1] ?? '';
    return APP_SLUG_PATTERN.test(slug) ? `/account/apps/${slug}` : '/account';
  }

  const exploreDetail =
    /^\/account\/explore\/(worlds\/([^/]+)|characters\/(personaCharacter|worldCharacter)\/([^/]+)\/([^/]+))$/.exec(
      path,
    );
  if (exploreDetail) {
    const segments = exploreDetail[2]
      ? [exploreDetail[2]]
      : [exploreDetail[4]!, exploreDetail[5]!];
    try {
      const decoded = segments.map((segment) => decodeURIComponent(segment));
      if (
        decoded.some(
          (segment) =>
            !segment
            || segment === '.'
            || segment === '..'
            || /[\\/%?#\u0000-\u001f\u007f]/u.test(segment),
        )
      ) {
        return '/account';
      }
      const prefix = exploreDetail[2] ? 'worlds' : `characters/${exploreDetail[3]}`;
      return `/account/explore/${prefix}/${decoded.map(encodeURIComponent).join('/')}`;
    } catch {
      return '/account';
    }
  }

  const admitted = accountDestinations.find((item) => item === path) ?? '/account';
  if (admitted === '/account/explore') {
    const params = new URLSearchParams(search);
    const clean = new URLSearchParams();
    const tab = params.get('tab');
    if (tab === 'characters' || tab === 'worlds') clean.set('tab', tab);
    const q = params.get('q');
    if (q) clean.set('q', q);
    return clean.size ? `${admitted}?${clean.toString()}` : admitted;
  }
  if (admitted === '/account/connect') {
    const request = readRuntimeConnectRequest(search);
    return request ? `${admitted}?${runtimeConnectSearch(request)}` : '/account';
  }
  const view = new URLSearchParams(search).get('view');
  const intent = new URLSearchParams(search).get('intent');
  if (admitted === '/account/runtime') {
    const callback = new URLSearchParams(search);
    const state = callback.get('state');
    if (
      [...callback].length === 2
      && state
      && /^[A-Za-z0-9_-]{43}$/.test(state)
      && (/^[A-Za-z0-9_-]{43}$/.test(callback.get('code') || '') || callback.get('error') === 'access_denied')
    ) {
      return `${admitted}?${callback.toString()}`;
    }
  }
  if (
    admitted === '/account/runtime'
    && intent
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(intent)
  ) {
    return `${admitted}?intent=${encodeURIComponent(intent)}`;
  }
  return admitted === '/account/friends' && view && ['received', 'sent', 'blocked'].includes(view)
    ? `${admitted}?view=${view}`
    : admitted;
}

/** Ordinary account navigation is separate from an owner-issued OAuth continuation. */
export function accountReturnTo(search: string): string {
  const value = new URLSearchParams(search).get('returnTo');
  return admittedDestination(value);
}

export function postLoginAccountPath(returnTo: string | undefined, lang: string | undefined): string {
  const path = admittedDestination(returnTo ?? null);
  // Runtime consumes the exact code/state callback. Locale belongs to ordinary navigation.
  if (path.startsWith('/account/runtime?') && new URLSearchParams(path.split('?')[1]).has('state')) {
    return path;
  }
  return lang === 'zh' || lang === 'en' ? withLocaleQuery(path, lang) : path;
}

export function accountLoginUrl(path: string, search = ''): string {
  const admitted = admittedDestination(path + search);
  const params = new URLSearchParams();
  params.set('returnTo', admitted);
  const lang = new URLSearchParams(search).get('lang')?.trim().toLowerCase();
  if (lang === 'zh' || lang === 'en') {
    params.set('lang', lang);
  }
  return `/login?${params.toString()}`;
}

/** Build a hosted Web App launch URL with transparent launch hint and active locale. */
export function buildAppLaunchUrl(webUrl: string, locale: string): string {
  const url = new URL(webUrl);
  url.searchParams.set('nimi_launch', '1');
  url.searchParams.set('lang', locale.toLowerCase().startsWith('zh') ? 'zh' : 'en');
  return url.href;
}

export type WebAuthHeadingKey =
  | 'Auth.signInTitle'
  | 'Auth.signUpTitle'
  | 'Auth.runtimeSignInTitle'
  | 'Auth.connectSignInTitle'
  | 'Auth.oauthSignInTitle';

export function resolveWebAuthHeadingKey(pathname: string, search = ''): WebAuthHeadingKey {
  const params = new URLSearchParams(search);
  if (params.has('oauth_next')) return 'Auth.oauthSignInTitle';
  if (params.has('returnTo')) {
    const target = accountReturnTo(search);
    if (target.startsWith('/account/runtime?intent=')) return 'Auth.runtimeSignInTitle';
    if (target.startsWith('/account/connect?')) return 'Auth.connectSignInTitle';
  }
  if (pathname === '/register') return 'Auth.signUpTitle';
  return 'Auth.signInTitle';
}

export function profilePatch(
  original: Record<string, unknown>,
  draft: { displayName: string; bio: string; city: string; countryCode: string },
) {
  return Object.fromEntries(
    Object.entries(draft)
      .filter(([key, value]) => value !== String(original[key] ?? ''))
      .map(([key, value]) => [key, key === 'displayName' ? value.trim() : value.trim() || null]),
  );
}
