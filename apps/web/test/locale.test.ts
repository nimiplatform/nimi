import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LANDING_LOCALE_STORAGE_KEY,
  applyLocaleToLocation,
  buildAppDetailUrl,
  buildLocaleSearch,
  normalizeLocale,
  persistLocale,
  resolveLocaleFromUrl,
  resolveInitialLocale,
  withLocaleQuery,
} from '../src/shared/locale.js';

function createMemoryStorage(initial?: Record<string, string>) {
  const state = new Map<string, string>(Object.entries(initial || {}));
  return {
    getItem(key: string) {
      return state.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      state.set(key, value);
    },
  };
}

test('resolveInitialLocale prefers storage value', () => {
  const storage = createMemoryStorage({ [LANDING_LOCALE_STORAGE_KEY]: 'zh' });
  assert.equal(resolveInitialLocale({ storage, navigatorLanguage: 'en-US' }), 'zh');
});

test('resolveInitialLocale falls back to navigator language', () => {
  assert.equal(resolveInitialLocale({ navigatorLanguage: 'zh-CN' }), 'zh');
  assert.equal(resolveInitialLocale({ navigatorLanguage: 'en-US' }), 'en');
});

test('resolveInitialLocale uses default locale when navigator is unavailable', () => {
  assert.equal(resolveInitialLocale({ navigatorLanguage: '', defaultLocale: 'zh' }), 'zh');
});

test('resolveInitialLocale prefers explicit URL locale before storage and navigator', () => {
  const storage = createMemoryStorage({ [LANDING_LOCALE_STORAGE_KEY]: 'zh' });
  assert.equal(
    resolveInitialLocale({
      search: '?lang=en',
      storage,
      navigatorLanguage: 'zh-CN',
      defaultLocale: 'zh',
    }),
    'en',
  );
  assert.equal(resolveLocaleFromUrl('?lang=zh'), 'zh');
  assert.equal(resolveLocaleFromUrl('?locale=en'), 'en');
  assert.equal(resolveLocaleFromUrl('?lang=fr'), null);
});

test('persistLocale writes storage key and normalizeLocale trims values', () => {
  const storage = createMemoryStorage();
  persistLocale('zh', storage);
  assert.equal(storage.getItem(LANDING_LOCALE_STORAGE_KEY), 'zh');
  assert.equal(normalizeLocale(' EN '), 'en');
  assert.equal(normalizeLocale('unknown'), null);
});

test('buildLocaleSearch preserves unrelated query parameters', () => {
  assert.equal(buildLocaleSearch('', 'en'), 'lang=en');
  assert.equal(buildLocaleSearch('?lang=zh', 'en'), 'lang=en');
  assert.equal(buildLocaleSearch('?from=landing&lang=zh', 'en'), 'from=landing&lang=en');
});

test('applyLocaleToLocation keeps path, other parameters, and hash', () => {
  assert.equal(
    applyLocaleToLocation({ pathname: '/', search: '?from=landing', hash: '#apps' }, 'zh'),
    '/?from=landing&lang=zh#apps',
  );
  assert.equal(
    applyLocaleToLocation({ pathname: '/download', search: '', hash: '' }, 'en'),
    '/download?lang=en',
  );
});

test('withLocaleQuery and buildAppDetailUrl preserve query parameters and hashes', () => {
  assert.equal(withLocaleQuery('/account/apps', 'zh'), '/account/apps?lang=zh');
  assert.equal(withLocaleQuery('/account/apps#installed', 'zh'), '/account/apps?lang=zh#installed');
  assert.equal(withLocaleQuery('/account?from=home', 'en'), '/account?from=home&lang=en');
  assert.equal(buildAppDetailUrl('/account/apps?lang=zh', 'parentos'), '/account/apps/parentos?lang=zh');
  assert.equal(buildAppDetailUrl('/account/apps', 'parentos'), '/account/apps/parentos');
});
