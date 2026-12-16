// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DevelopersPage } from '../src/pages/developers-page.js';
import { DualWindowDemo } from '../src/pages/developers-dual-window.js';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function button(selector: string) {
  const element = host.querySelector<HTMLButtonElement>(selector);
  expect(element, selector).toBeTruthy();
  return element!;
}

it('requires a new summary after switching between local and cloud models', () => {
  act(() => root.render(<DualWindowDemo locale="en" />));
  const summary = () => host.querySelector('[data-dw-summary-box]')?.textContent;
  act(() => button('[data-dual-a-summarize]').click());
  expect(summary()).toContain('local model');
  act(() => button('[data-dual-a-mode="cloud"]').click());
  expect(summary()).toBeUndefined();
  act(() => button('[data-dual-a-summarize]').click());
  expect(summary()).toContain('cloud model');
});

it('cancels the pending summary when the route changes mid-request', () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  act(() => root.render(<DualWindowDemo locale="zh" />));
  act(() => button('[data-dual-a-summarize]').click());
  expect(button('[data-dual-a-summarize]').getAttribute('aria-busy')).toBe('true');
  act(() => button('[data-dual-a-mode="cloud"]').click());
  act(() => vi.runAllTimers());
  expect(button('[data-dual-a-summarize]').getAttribute('aria-busy')).toBe('false');
  expect(host.querySelector('[data-dw-summary-box]')).toBeNull();
});

it('copies the keyboard-selected tab and ignores late clipboard results from a previous tab', async () => {
  let resolveFirst!: () => void;
  const first = new Promise<void>((resolve) => { resolveFirst = resolve; });
  const writeText = vi.fn().mockReturnValueOnce(first).mockRejectedValueOnce(new Error('denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  act(() => root.render(
    <MemoryRouter initialEntries={['/developers?lang=en']}><DevelopersPage /></MemoryRouter>,
  ));
  const copy = button('#dev-launchpad-panel [data-copy-status]');
  const audit = button('[data-launchpad-tab="audit"]');
  act(() => copy.click());
  expect(writeText.mock.calls[0]?.[0]).toContain('strictly read-only');
  act(() => {
    audit.focus();
    audit.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  expect(document.activeElement).toBe(button('[data-launchpad-tab="adapt"]'));
  await act(async () => copy.click());
  expect(writeText.mock.calls[1]?.[0]).toContain('adapt this project');
  expect(copy.dataset.copyStatus).toBe('error');
  await act(async () => resolveFirst());
  expect(copy.dataset.copyStatus).toBe('error');
  act(() => button('[data-launchpad-tab="code"]').click());
  expect(copy.dataset.copyStatus).toBe('idle');
});
