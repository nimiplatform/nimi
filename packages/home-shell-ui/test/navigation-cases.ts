import assert from 'node:assert/strict';

const commonDestinations = [
  ['home', 'Home', '首页'],
  ['explore', 'Explore', '探索'],
  ['apps', 'Apps', '应用'],
  ['connections', 'Connections & access', '连接与接入'],
] as const;

export function assertHomeNavigation(
  root: ParentNode,
  layout: 'desktop-rail' | 'mobile-tabs',
  locale: 'en' | 'zh',
  selected: typeof commonDestinations[number][0] | null,
) {
  const navs = root.querySelectorAll('nav[aria-label="Nimi Home"]');
  assert.equal(navs.length, 1);
  const nav = navs[0]!;
  assert.equal(nav.closest('.nimi-home-shell')?.getAttribute('data-nimi-density'),
    layout === 'mobile-tabs' ? 'regular' : 'compact');
  assert.equal(nav.getAttribute('data-testid'), 'home-shell-' + layout);
  const items = Array.from(nav.querySelectorAll<HTMLElement>('[data-home-destination]'))
    .filter(element => commonDestinations.some(([id]) => element.dataset.homeDestination === id));
  assert.deepEqual(items.map(item => item.dataset.homeDestination), commonDestinations.map(([id]) => id));
  commonDestinations.forEach(([id, en, zh], index) => {
    const item = items[index]!;
    assert.equal(item.getAttribute('aria-label')?.split(' · ')[0], locale === 'zh' ? zh : en);
    assert.equal(item.getAttribute('aria-current'), selected === id ? 'page' : null);
    if (id === 'home') assert.ok(item.querySelector('img'), 'the logo itself returns to Home');
  });
  assert.equal(root.querySelectorAll('.home-stage-card').length, 1);
  return nav;
}
