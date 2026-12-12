import { act, useState } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  EmptyState,
  FieldShell,
  IconButton,
  InlineAlert,
  LoadingSkeleton,
  NimiThemeProvider,
  NimiOverlayContainer,
  NimiTabs,
  NimiText,
  NumberStepper,
  OverlayShell,
  OVERLAY_SHELL_SIZE_WIDTH,
  PillTabs,
  Popover,
  PopoverContent,
  ProgressIndicator,
  SearchField,
  SelectField,
  SegmentedControl,
  SidebarAffordanceBadge,
  SidebarAffordanceChevron,
  SidebarAffordanceStatusDot,
  SidebarHeader,
  SettingsCard,
  SettingsPageShell,
  SettingsSectionTitle,
  SidebarItem,
  SidebarResizeHandle,
  SidebarSearch,
  SidebarSection,
  SidebarShell,
  StatusBadge,
  Surface,
  TextField,
  TextareaField,
  Toggle,
  Tooltip,
  TooltipProvider,
  ActionMenu,
  AccountPanel,
  Slider,
  BackLink,
  AppCardSurface,
  Breadcrumb,
  PageDetailLayout,
  CompactAction,
  DataList,
  DataTable,
  FieldTrigger,
  IconToggleAction,
  Pagination,
  ScrollArea,
  ScrollShell,
  STATE_TONE_CLASS,
  Statistic,
  StatisticGroup,
  Steps,
  Timeline,
  TimelineDivider,
  TimelineGroup,
  cn,
  downgradeSurfaceMaterial,
} from '../src/index.js';

(
  globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  }
).IS_REACT_ACT_ENVIRONMENT = true;

if (!window.HTMLElement.prototype.scrollIntoView) {
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
}

const hasClass = (html: string, name: string) =>
  new RegExp(`class="[^"]*\\b${name}\\b[^"]*"`, 'u').test(html);

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function flush() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
      await flush();
    });
  }
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
});

test('surface, button, field, and status primitives render', () => {
  const html = renderToStaticMarkup(
    <div>
      <Surface tone="card" elevation="floating" material="glass-thick" transparency="reduced" interactive active>card</Surface>
      <SettingsCard>settings-card</SettingsCard>
      <SettingsPageShell contentClassName="px-2 py-2">
        <SettingsSectionTitle description="Shared settings section">Preferences</SettingsSectionTitle>
      </SettingsPageShell>
      <Button tone="primary" loading active leadingIcon={<span />} trailingIcon={<span />}>save</Button>
      <IconButton tone="ghost" size="sm" active icon={<span />} aria-label="Icon action" />
      <SearchField placeholder="Search" />
      <StatusBadge tone="success" shape="dot">ready</StatusBadge>
    </div>,
  );

  expect(html).toMatch(/card/);
  expect(html).toMatch(/settings-card/);
  expect(html).toMatch(/Preferences/);
  expect(html).toMatch(/Shared settings section/);
  expect(html).toMatch(/save/);
  expect(html).toMatch(/Search/);
  expect(html).toMatch(/ready/);
  expect(hasClass(html, 'nimi-surface')).toBe(true);
  expect(hasClass(html, 'nimi-surface--card')).toBe(true);
  expect(hasClass(html, 'nimi-surface--elevation-floating')).toBe(true);
  expect(hasClass(html, 'nimi-surface--interactive')).toBe(true);
  expect(hasClass(html, 'nimi-surface--active')).toBe(true);
  expect(hasClass(html, 'nimi-surface--transparency-reduced')).toBe(true);
  expect(hasClass(html, 'nimi-material-glass-chrome')).toBe(true);
  expect(hasClass(html, 'nimi-material-solid')).toBe(true);
  expect(hasClass(html, 'nimi-action')).toBe(true);
  expect(hasClass(html, 'nimi-action--primary')).toBe(true);
  expect(hasClass(html, 'nimi-action--ghost')).toBe(true);
  expect(hasClass(html, 'nimi-action--active')).toBe(true);
  expect(hasClass(html, 'nimi-action--loading')).toBe(true);
  expect(hasClass(html, 'nimi-action--size-sm')).toBe(true);
  expect(hasClass(html, 'nimi-action--size-md')).toBe(true);
  expect(hasClass(html, 'nimi-action--icon')).toBe(true);
  expect(hasClass(html, 'whitespace-nowrap')).toBe(true);
  expect(hasClass(html, 'shrink-0')).toBe(true);
  expect(hasClass(html, 'nimi-action__leading')).toBe(true);
  expect(hasClass(html, 'nimi-action__trailing')).toBe(true);
  expect(hasClass(html, 'nimi-action__icon')).toBe(true);
  expect(hasClass(html, 'nimi-action__spinner')).toBe(true);
  expect(html).toMatch(/nimi-action__leading[^"]*pointer-events-none/);
  expect(html).toMatch(/nimi-action__trailing[^"]*pointer-events-none/);
  expect(html).toMatch(/nimi-action__icon[^"]*pointer-events-none/);
  expect(html).toMatch(/nimi-action__spinner[^"]*pointer-events-none/);
  expect(html).toMatch(/pointer-events-none[^"]*min-w-0[^"]*text-ellipsis[^"]*block/);
  expect(hasClass(html, 'nimi-status-badge')).toBe(true);
  expect(hasClass(html, 'nimi-status-badge--success')).toBe(true);
  expect(hasClass(html, 'nimi-status-badge--dot')).toBe(true);
  expect(hasClass(html, 'nimi-status-badge__dot')).toBe(true);
});

test('button asChild slots button chrome and decorations onto the child element itself', () => {
  const html = renderToStaticMarkup(
    <Button asChild tone="primary" size="sm" active leadingIcon={<span>Leading</span>} trailingIcon={<span>Trailing</span>}>
      <a href="/reminders">查看全部</a>
    </Button>,
  );

  // Decorations belong inside the single slotted child, alongside its text.
  expect(html).toMatch(/^<a /);
  expect(html).toMatch(/<a [^>]*class="[^"]*\bnimi-action\b[^"]*\bnimi-action--primary\b[^"]*\bnimi-action--size-sm\b[^"]*\bnimi-action--active\b[^"]*"/);
  expect(html).toContain('href="/reminders"');
  expect(html).toContain('查看全部');
  expect(html).toContain('nimi-action__leading');
  expect(html).toContain('nimi-action__trailing');
  expect(html).not.toContain('nimi-action__spinner');
});

test('button asChild retains loading feedback inside the child', () => {
  const html = renderToStaticMarkup(<Button asChild loading><a href="/reminders">Loading</a></Button>);
  expect(html).toMatch(/^<a /);
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('nimi-action__spinner');
  expect(html).toContain('Loading');
});

test('loading button spins at full color while plain disabled buttons fade', () => {
  const classTokens = (html: string, pattern: RegExp): string[] =>
    (pattern.exec(html)?.[1] ?? '').split(/\s+/u);
  const loading = renderToStaticMarkup(<Button loading>Starting</Button>);
  const spinner = classTokens(loading, /<span class="(nimi-action__spinner[^"]*)"/u);
  expect(spinner).toContain('animate-spin');
  // Reduced motion stops the loop; the label and aria-busy still carry the state.
  expect(spinner).toContain('motion-reduce:animate-none');
  expect(loading).toContain(' disabled=""');
  const loadingButton = classTokens(loading, /<button[^>]*\bclass="([^"]*)"/u);
  expect(loadingButton).toContain('disabled:opacity-100');
  expect(loadingButton).toContain('disabled:cursor-wait');
  expect(loadingButton).not.toContain('disabled:opacity-[var(--nimi-opacity-disabled)]');
  expect(loadingButton).not.toContain('disabled:cursor-not-allowed');

  const disabledButton = classTokens(
    renderToStaticMarkup(<Button disabled>Launch</Button>),
    /<button[^>]*\bclass="([^"]*)"/u,
  );
  expect(disabledButton).toContain('disabled:opacity-[var(--nimi-opacity-disabled)]');
  expect(disabledButton).not.toContain('disabled:opacity-100');
});

test('pill tabs render sliding-indicator slots, radiogroup roles, and active state', () => {
  const html = renderToStaticMarkup(
    <PillTabs
      ariaLabel="Section"
      size="sm"
      value="orthodontic"
      onValueChange={() => {}}
      items={[
        { value: 'history', label: '口腔记录' },
        { value: 'orthodontic', label: '正畸治疗' },
      ]}
    />,
  );

  expect(hasClass(html, 'nimi-pill-tabs')).toBe(true);
  expect(hasClass(html, 'nimi-pill-tabs__indicator')).toBe(true);
  expect(hasClass(html, 'nimi-pill-tabs__tab')).toBe(true);
  expect(hasClass(html, 'nimi-pill-tabs__tab--active')).toBe(true);
  expect(html).toMatch(/role="radiogroup"/);
  expect(html).toMatch(/role="radio"/);
  expect(html).toMatch(/aria-checked="true"/);
  expect(html).toMatch(/正畸治疗/);
});

test('surface material transparency downgrade converges toward solid deterministically', () => {
  expect(downgradeSurfaceMaterial('glass-thin', 'reduced')).toBe('glass-regular');
  expect(downgradeSurfaceMaterial('glass-regular', 'reduced')).toBe('glass-thick');
  expect(downgradeSurfaceMaterial('glass-thick', 'reduced')).toBe('glass-chrome');
  expect(downgradeSurfaceMaterial('glass-chrome', 'reduced')).toBe('solid');
  expect(downgradeSurfaceMaterial('solid', 'reduced')).toBe('solid');
  expect(downgradeSurfaceMaterial('glass-chrome', 'solid')).toBe('solid');
  expect(downgradeSurfaceMaterial('glass-regular', 'default')).toBe('glass-regular');
});

test('EmptyState and SettingsCard default to solid material and ScrollArea supports fadeEdges', () => {
  const emptyHtml = renderToStaticMarkup(<EmptyState title="Empty" />);
  expect(emptyHtml).toMatch(/data-nimi-material="solid"/);
  const glassEmptyHtml = renderToStaticMarkup(<EmptyState title="Empty" material="glass-thin" />);
  expect(glassEmptyHtml).toMatch(/data-nimi-material="glass-thin"/);
  const settingsHtml = renderToStaticMarkup(<SettingsCard>card</SettingsCard>);
  expect(settingsHtml).toMatch(/data-nimi-material="solid"/);
  const scrollHtml = renderToStaticMarkup(<ScrollArea fadeEdges="bottom">content</ScrollArea>);
  expect(scrollHtml).toMatch(/data-fade-edges="bottom"/);
});

test('text field danger tone applies danger chrome and auto-sets aria-invalid', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <div>
        <TextField tone="danger" data-testid="tf-danger" />
        <TextField tone="danger" aria-invalid={false} data-testid="tf-danger-explicit-false" />
        <TextField tone="danger" aria-invalid={true} data-testid="tf-danger-explicit-true" />
      </div>,
    );
    await flush();
  });

  const autoInput = document.querySelector('[data-testid="tf-danger"]') as HTMLInputElement | null;
  expect(autoInput).toBeTruthy();
  expect(autoInput!.getAttribute('aria-invalid')).toBe('true');
  const autoLabel = autoInput!.closest('label') as HTMLLabelElement | null;
  expect(autoLabel).toBeTruthy();
  expect(autoLabel!.className).toMatch(/nimi-field--danger/);
  expect(autoLabel!.className).toMatch(/border-\[var\(--nimi-status-danger\)\]/);
  expect(autoLabel!.className).toMatch(/focus-within:border-\[var\(--nimi-status-danger\)\]/);
  expect(autoLabel!.className).toMatch(/focus-within:shadow-\[0_0_0_3px_color-mix\(in_srgb,var\(--nimi-status-danger\)_16%,transparent\)\]/);

  const explicitFalseInput = document.querySelector('[data-testid="tf-danger-explicit-false"]') as HTMLInputElement | null;
  expect(explicitFalseInput).toBeTruthy();
  expect(explicitFalseInput!.getAttribute('aria-invalid')).toBe('false');

  const explicitTrueInput = document.querySelector('[data-testid="tf-danger-explicit-true"]') as HTMLInputElement | null;
  expect(explicitTrueInput).toBeTruthy();
  expect(explicitTrueInput!.getAttribute('aria-invalid')).toBe('true');
});

test('search field uses consistent typography and clears from its internal action', async () => {
  function SearchHarness() {
    const [query, setQuery] = useState('world');
    return <SearchField
      data-testid="search-filled"
      clearButtonTestId="search-clear"
      clearLabel="Clear search"
      placeholder="Search worlds"
      value={query}
      onChange={(event) => setQuery(event.target.value)}
      onClear={() => setQuery('')}
    />;
  }

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<><SearchHarness /><SearchField data-testid="search-empty" value="" onChange={() => {}} onClear={() => {}} clearLabel="Clear search" /></>);
    await flush();
  });

  const input = document.querySelector('[data-testid="search-filled"]') as HTMLInputElement;
  expect(input.type).toBe('search');
  expect(input.className).toMatch(/text-sm/);
  expect(document.querySelector('[data-testid="search-empty"]')?.closest('label')?.querySelector('button')).toBeNull();
  const clear = document.querySelector('[data-testid="search-clear"]') as HTMLButtonElement;
  expect(clear.getAttribute('aria-label')).toBe('Clear search');
  await act(async () => {
    clear.click();
    await flush();
  });
  expect(input.value).toBe('');
  expect(document.activeElement).toBe(input);
  expect(document.querySelector('[data-testid="search-clear"]')).toBeNull();
});

test('disabled search field prevents clearing until it is enabled', async () => {
  const onClear = vi.fn();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const render = async (disabled: boolean) => act(async () => {
    root?.render(<SearchField value="model" onChange={() => {}} onClear={onClear} disabled={disabled} clearLabel="Clear search" />);
  });

  await render(true);
  const input = container.querySelector('input')!;
  const clear = container.querySelector('button')!;
  expect(input.disabled).toBe(true);
  expect(clear.disabled).toBe(true);
  await act(async () => clear.click());
  expect(onClear).not.toHaveBeenCalled();

  await render(false);
  expect(clear.disabled).toBe(false);
  await act(async () => clear.click());
  expect(onClear).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(input);
});

test('textarea field danger tone applies danger chrome and auto-sets aria-invalid', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <div>
        <TextareaField tone="danger" data-testid="ta-danger" />
        <TextareaField tone="danger" aria-invalid={false} data-testid="ta-danger-explicit-false" />
      </div>,
    );
    await flush();
  });

  const autoTextarea = document.querySelector('[data-testid="ta-danger"]') as HTMLTextAreaElement | null;
  expect(autoTextarea).toBeTruthy();
  expect(autoTextarea!.getAttribute('aria-invalid')).toBe('true');
  const autoLabel = autoTextarea!.closest('label') as HTMLLabelElement | null;
  expect(autoLabel).toBeTruthy();
  expect(autoLabel!.className).toMatch(/nimi-field--danger/);
  expect(autoLabel!.className).toMatch(/border-\[var\(--nimi-status-danger\)\]/);

  const explicitFalseTextarea = document.querySelector('[data-testid="ta-danger-explicit-false"]') as HTMLTextAreaElement | null;
  expect(explicitFalseTextarea).toBeTruthy();
  expect(explicitFalseTextarea!.getAttribute('aria-invalid')).toBe('false');
});

test('embedded select stays inside its root and preserves the disabled option and change contract', async () => {
  container = document.createElement('div');
  document.body.append(container);
  const shadow = container.attachShadow({ mode: 'open' });
  const mount = document.createElement('div');
  const portals = document.createElement('div');
  shadow.append(mount, portals);
  root = createRoot(mount);
  const onValueChange = vi.fn();
  await act(async () => {
    root?.render(
      <NimiOverlayContainer value={portals}>
        <SelectField aria-label="Effort" value="saved" onValueChange={onValueChange}
          options={[{ value: 'saved', label: 'High', disabled: true }, { value: 'default', label: 'Default' }]} />
      </NimiOverlayContainer>,
    );
  });
  const field = shadow.querySelector('select')!;
  expect(field.value).toBe('saved');
  expect(field.selectedOptions[0].disabled).toBe(true);
  field.value = 'default';
  act(() => { field.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(onValueChange).toHaveBeenCalledWith('default');
  expect(document.body.style.pointerEvents).toBe('');
});

test('overlay shell connects its visible title and description to dialog semantics', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <OverlayShell
        open
        title={<span>Allow this development project?</span>}
        description={<span>Review the project identity and requested capabilities.</span>}
        data-testid="semantic-dialog"
      >
        Content
      </OverlayShell>,
    );
    await flush();
  });

  const panel = document.querySelector('[data-testid="semantic-dialog"]') as HTMLElement | null;
  expect(panel).toBeTruthy();
  const titleId = panel!.getAttribute('aria-labelledby');
  const descriptionId = panel!.getAttribute('aria-describedby');
  expect(titleId).toBeTruthy();
  expect(descriptionId).toBeTruthy();
  expect(document.getElementById(titleId!)?.textContent).toBe('Allow this development project?');
  expect(document.getElementById(descriptionId!)?.textContent).toBe(
    'Review the project identity and requested capabilities.',
  );
});

test('overlay shell moves, traps, and restores focus for modal dialogs', async () => {
  function FocusHarness() {
    const [open, setOpen] = useState(false);
    const [closeCount, setCloseCount] = useState(0);
    return (
      <div data-testid="focus-harness">
        <button type="button" data-testid="open-overlay" onClick={() => setOpen(true)}>
          Open
        </button>
        <output data-testid="escape-close-count">{closeCount}</output>
        <OverlayShell
          open={open}
          title="Focus contract"
          description="Focus remains inside this modal until it closes."
          data-testid="focus-dialog"
          onClose={() => {
            setCloseCount((current) => current + 1);
            setOpen(false);
          }}
        >
          <input data-testid="first-focus-target" aria-label="First target" />
          <button type="button" data-testid="last-focus-target">Last target</button>
        </OverlayShell>
      </div>
    );
  }

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(<FocusHarness />);
    await flush();
  });

  const trigger = document.querySelector('[data-testid="open-overlay"]') as HTMLButtonElement;
  trigger.focus();
  await act(async () => {
    trigger.click();
    await flush();
  });

  const panel = document.querySelector('[data-testid="focus-dialog"]') as HTMLElement;
  const close = document.querySelector('[data-testid="nimi-overlay-close"]') as HTMLButtonElement;
  const first = document.querySelector('[data-testid="first-focus-target"]') as HTMLInputElement;
  const last = document.querySelector('[data-testid="last-focus-target"]') as HTMLButtonElement;
  expect(panel.getAttribute('role')).toBe('dialog');
  expect(panel.getAttribute('aria-modal')).toBe('true');
  expect(panel.contains(document.activeElement)).toBe(true);
  expect(close).toBeTruthy();
  expect(document.activeElement).toBe(first);
  expect(container.getAttribute('aria-hidden')).toBe('true');

  last.focus();
  last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  expect(document.activeElement).toBe(close);

  close.focus();
  close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  expect(document.activeElement).toBe(last);

  await act(async () => {
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    await flush();
  });

  // AnimatePresence runs the spring exit before unmount; wait for it.
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="focus-dialog"]')).toBeNull();
  });
  expect(document.querySelector('[data-testid="escape-close-count"]')?.textContent).toBe('1');
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(trigger);
  });
  expect(container.hasAttribute('aria-hidden')).toBe(false);
});

test('overlay shell closes once from the backdrop and can keep the backdrop inert', async () => {
  function BackdropHarness() {
    const [open, setOpen] = useState(true);
    const [closeCount, setCloseCount] = useState(0);
    const [closeOnBackdrop, setCloseOnBackdrop] = useState(false);
    return (
      <div>
        <button type="button" data-testid="allow-backdrop" onClick={() => setCloseOnBackdrop(true)}>
          Allow backdrop close
        </button>
        <output data-testid="close-count">{closeCount}</output>
        <OverlayShell
          open={open}
          title="Backdrop contract"
          closeOnBackdrop={closeOnBackdrop}
          data-testid="backdrop-dialog"
          onClose={() => {
            setCloseCount((current) => current + 1);
            setOpen(false);
          }}
        >
          <button type="button">Inside</button>
        </OverlayShell>
      </div>
    );
  }

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(<BackdropHarness />);
    await flush();
  });

  let backdrop = document.querySelector('.nimi-overlay-backdrop') as HTMLElement;
  await act(async () => {
    backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    backdrop.click();
    await flush();
  });
  expect(document.querySelector('[data-testid="backdrop-dialog"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="close-count"]')?.textContent).toBe('0');

  await act(async () => {
    (document.querySelector('[data-testid="allow-backdrop"]') as HTMLButtonElement).click();
    await flush();
  });
  backdrop = document.querySelector('.nimi-overlay-backdrop') as HTMLElement;
  await act(async () => {
    backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    backdrop.click();
    await flush();
    await flush();
  });
  // AnimatePresence runs the spring exit before unmount; wait for it.
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="backdrop-dialog"]')).toBeNull();
  });
  expect(document.querySelector('[data-testid="close-count"]')?.textContent).toBe('1');
});

test('select field ignores empty option values reserved by Radix', () => {
  let html = '';
  expect(() => {
    html = renderToStaticMarkup(
      <SelectField
        value=""
        placeholder="Select a connector"
        options={[
          { value: '', label: 'Invalid empty option' },
          { value: 'connector.openai', label: 'OpenAI' },
        ]}
      />,
    );
  }).not.toThrow();
  expect(html).toContain('enabled:hover:border-[var(--nimi-border-strong)]');
  expect(html).toContain('focus-visible:border-[var(--nimi-field-focus)]');
  expect(html).not.toContain('enabled:hover:border-[var(--nimi-field-focus)]');
});

test('select field keeps a long value inside its trigger', () => {
  const label = 'Gemma 4 2B · Q8_0 · gemma-4-E2B-it-Q8_0-complete.gguf';
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(
    <SelectField value="long" aria-label="Model" options={[{ value: 'long', label }]} />,
  );
  // Radix Value drops className, so the truncating element must be one Kit renders itself.
  const value = host.querySelector('[role="combobox"] > .truncate');
  expect(value?.classList.contains('min-w-0')).toBe(true);
  expect(value?.classList.contains('flex-1')).toBe(true);
  expect(value?.textContent).toBe(label);
});

test('select field retains content until its symmetric exit completes', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

  const renderSelect = (open: boolean, value = 'connector.openai') => (
    <SelectField
      open={open}
      value={value}
      aria-label="Connector"
      contentLayer="dialog"
      options={[{ value: 'connector.openai', label: 'OpenAI' }]}
    />
  );

  await act(async () => {
    root?.render(renderSelect(true));
    await flush();
  });
  expect(document.querySelector('[role="listbox"]')).toBeTruthy();
  expect(document.querySelector('.nimi-overlay-panel--popover')).toBeTruthy();
  expect(document.querySelector('[data-nimi-select-layer="dialog"]')?.className)
    .toContain('z-[calc(var(--nimi-z-dialog)+1)]');

  await act(async () => {
    root?.render(renderSelect(true, ''));
    await flush();
    root?.render(renderSelect(true));
    await flush();
  });
  expect(consoleError.mock.calls.some(([message]) => (
    String(message).includes('Cannot use a ref on a React element as a container')
  ))).toBe(false);
  consoleError.mockRestore();

  await act(async () => {
    root?.render(renderSelect(false));
    await flush();
  });
  expect(document.querySelector('[role="listbox"]')).toBeTruthy();
  expect(document.querySelector('.nimi-overlay-panel--popover')).toBeTruthy();

  await vi.waitFor(() => {
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });
  expect(document.querySelector('[role="combobox"]')?.textContent).toContain('OpenAI');
});

test('toggle primitive renders canonical switch slots and states', () => {
  const html = renderToStaticMarkup(
    <div>
      <Toggle checked onValueChange={() => {}} />
      <Toggle checked={false} onValueChange={() => {}} disabled />
    </div>,
  );

  expect(hasClass(html, 'nimi-toggle')).toBe(true);
  expect(hasClass(html, 'nimi-toggle__thumb')).toBe(true);
  expect(html).toMatch(/data-state="checked"/);
  expect(html).toMatch(/data-state="unchecked"/);
  expect(html).toMatch(/disabled=""/);
});

test('toggle primitive is a local button switch without Radix ref state', async () => {
  const changes: boolean[] = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(<Toggle checked={false} onValueChange={(next) => changes.push(next)} />);
    await flush();
  });

  const toggle = container.querySelector('button[role="switch"]');
  expect(toggle).toBeTruthy();
  expect(toggle?.getAttribute('aria-checked')).toBe('false');
  expect(toggle?.getAttribute('data-state')).toBe('unchecked');

  await act(async () => {
    (toggle as HTMLButtonElement).click();
    await flush();
  });

  expect(changes).toEqual([true]);
});

test('number stepper step buttons keep default labels, accept overrides, and carry the focus ring', () => {
  const html = renderToStaticMarkup(
    <div>
      <NumberStepper value={2} onValueChange={() => {}} ariaLabel="Worlds" />
      <NumberStepper
        value={2}
        onValueChange={() => {}}
        ariaLabel="Worlds"
        decreaseLabel="减少世界数量"
        increaseLabel="增加世界数量"
      />
    </div>,
  );

  expect(html).toMatch(/aria-label="Decrease Worlds"/);
  expect(html).toMatch(/aria-label="Increase Worlds"/);
  expect(html).toMatch(/aria-label="减少世界数量"/);
  expect(html).toMatch(/aria-label="增加世界数量"/);
  expect(hasClass(html, 'focus-visible:outline-none')).toBe(true);
});

test('tooltip closes when the pointer leaves the trigger', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <TooltipProvider delayDuration={0}>
        <Tooltip content="Runtime hint">
          <button type="button">Runtime</button>
        </Tooltip>
      </TooltipProvider>,
    );
    await flush();
  });

  const trigger = container.querySelector('button') as HTMLButtonElement | null;
  expect(trigger).toBeTruthy();

  await act(async () => {
    trigger?.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    await flush();
    await flush();
  });

  expect(trigger?.getAttribute('aria-describedby')).toBeTruthy();
  expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain('Runtime hint');

  await act(async () => {
    trigger?.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    await flush();
    await flush();
  });

  expect(trigger?.getAttribute('aria-describedby')).toBeNull();
});

test('tooltip trigger is keyboard focusable and focus opens the tooltip', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <TooltipProvider delayDuration={0}>
        <Tooltip content="Keyboard hint">
          <span>target</span>
        </Tooltip>
      </TooltipProvider>,
    );
    await flush();
  });

  const trigger = container.querySelector('[tabindex="0"]') as HTMLElement | null;
  expect(trigger).toBeTruthy();
  expect(trigger?.className).toContain('focus-visible:ring');
  expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

  await act(async () => {
    trigger?.focus();
    await flush();
    await flush();
  });

  const tooltip = document.body.querySelector('[role="tooltip"]');
  expect(tooltip?.textContent).toContain('Keyboard hint');
});

test('tooltip uses an interactive child as the only keyboard stop', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <TooltipProvider delayDuration={0}>
        <Tooltip content="Action hint">
          <button type="button">Action</button>
        </Tooltip>
      </TooltipProvider>,
    );
    await flush();
  });

  const buttons = container.querySelectorAll('button');
  expect(buttons).toHaveLength(1);
  expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(0);
  expect(buttons[0]?.textContent).toBe('Action');
});

test('tooltip gives a disabled action one wrapper focus stop and exposes its hint', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <TooltipProvider delayDuration={0}>
        <Tooltip content="Add a compatible account first">
          <IconButton disabled aria-label="Add friend" icon={<span aria-hidden>+</span>} />
        </Tooltip>
      </TooltipProvider>,
    );
    await flush();
  });

  const trigger = container.querySelector('[role="button"][aria-disabled="true"]') as HTMLElement | null;
  const disabledButton = container.querySelector('button:disabled');
  expect(trigger?.getAttribute('tabindex')).toBe('0');
  expect(trigger?.getAttribute('aria-label')).toBe('Add friend');
  expect(trigger?.className).toContain('focus-visible:ring');
  expect(disabledButton?.getAttribute('tabindex')).toBe('-1');
  expect(disabledButton?.className).toContain('pointer-events-none');

  await act(async () => {
    trigger?.focus();
    await flush();
    await flush();
  });

  expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain('Add a compatible account first');
});

test('tooltip renders unified bubble chrome and works without an explicit TooltipProvider', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <Tooltip content="Unified hint" defaultOpen>
        <button type="button">Target</button>
      </Tooltip>,
    );
    await flush();
    await flush();
  });

  const bubble = document.body.querySelector('.nimi-tooltip-bubble');
  expect(bubble).toBeTruthy();
  expect(bubble?.className).toContain('rounded-[var(--nimi-radius-md)]');
  expect(bubble?.className).toContain('px-2.5');
  expect(bubble?.className).toContain('py-1.5');
  expect(bubble?.className).toContain('font-medium');
  expect(bubble?.className).toContain('text-[var(--nimi-text-primary)]');
  expect(bubble?.className).toContain('pointer-events-none');
});

test('tooltip preserves plain text and multiple children when the hint is empty', () => {
  const html = renderToStaticMarkup(
    <div>
      <Tooltip content={undefined}>Plain text</Tooltip>
      <Tooltip content=" "><strong>First</strong><em>Second</em></Tooltip>
    </div>,
  );
  expect(html).toBe('<div>Plain text<strong>First</strong><em>Second</em></div>');
});

test('confirm dialog uses governed overlay and action primitives', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <ConfirmDialog
        open
        title="Delete this world?"
        message="This action cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        loading
        pendingLabel="Deleting"
        onConfirm={() => {}}
        onClose={() => {}}
      />,
    );
    await flush();
  });

  const html = document.body.innerHTML;
  expect(html).toMatch(/Delete this world/);
  expect(html).toMatch(/This action cannot be undone/);
  expect(html).toMatch(/Deleting/);
  expect(hasClass(html, 'nimi-overlay-backdrop')).toBe(true);
  expect(hasClass(html, 'nimi-overlay-panel--dialog')).toBe(true);
  expect(hasClass(html, 'nimi-overlay-title')).toBe(true);
  expect(hasClass(html, 'nimi-overlay-footer')).toBe(true);
  expect(hasClass(html, 'nimi-action--danger')).toBe(true);
});

test('confirm dialog loading state renders spinner, aria-busy, and disabled', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <ConfirmDialog
        open
        title="Delete this world?"
        message="This action cannot be undone."
        confirmLabel="Delete"
        loading
        pendingLabel="Deleting"
        onConfirm={() => {}}
        onClose={() => {}}
      />,
    );
    await flush();
  });

  const html = document.body.innerHTML;
  expect(html).toMatch(/Deleting/);
  expect(hasClass(html, 'nimi-action__spinner')).toBe(true);
  expect(hasClass(html, 'nimi-action--loading')).toBe(true);
  expect(html).toMatch(/aria-busy="true"/);

  const confirmButton = document.body.querySelector('.nimi-action--danger');
  expect(confirmButton).toBeTruthy();
  expect((confirmButton as HTMLButtonElement).disabled).toBe(true);
  const cancelButton = Array.from(document.body.querySelectorAll('button'))
    .find((button) => button.textContent === 'Cancel');
  expect(cancelButton?.disabled).toBe(true);
});

test('theme provider applies semantic scheme without accent attributes or app truth', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <NimiThemeProvider defaultScheme="dark">
        <Surface tone="panel">theme</Surface>
      </NimiThemeProvider>,
    );
    await flush();
  });

  expect(document.documentElement.dataset.nimiScheme).toBe('dark');
  expect(document.documentElement.dataset.nimiAccent).toBeUndefined();
  expect(document.documentElement.classList.contains('dark')).toBe(true);
  expect(
    Array.from(document.documentElement.classList).some((className) => className.startsWith('nimi-theme-accent--')),
  ).toBe(false);

  await act(async () => {
    root?.render(
      <NimiThemeProvider scheme="light">
        <Surface tone="panel">theme</Surface>
      </NimiThemeProvider>,
    );
    await flush();
  });

  expect(document.documentElement.dataset.nimiScheme).toBe('light');
  expect(document.documentElement.dataset.nimiAccent).toBeUndefined();
  expect(document.documentElement.classList.contains('dark')).toBe(false);
  expect(
    Array.from(document.documentElement.classList).some((className) => className.startsWith('nimi-theme-accent--')),
  ).toBe(false);
});

test('cn utility merges classes correctly', () => {
  expect(cn('foo', 'bar')).toBe('foo bar');
  expect(cn('p-4', false, null, 'text-sm')).toBe('p-4 text-sm');
  expect(cn('p-4', 'p-6')).toBe('p-6');
});

test('back-link asChild merges visual onto child element (router-friendly)', () => {
  const html = renderToStaticMarkup(
    <BackLink asChild>
      <a href="/profile" data-testid="custom-link">
        返回档案
      </a>
    </BackLink>,
  );
  expect(html).toMatch(/data-testid="custom-link"/);
  expect(html).toMatch(/href="\/profile"/);
  expect(html).toMatch(/返回档案/);
  expect(hasClass(html, 'nimi-back-link')).toBe(true);
});

test('drawer overlay offsets backdrop and panel below native titlebar height while keeping explicit overrides mergeable', async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <OverlayShell open kind="drawer" title="Connect service" data-testid="titlebar-safe-drawer">
        Drawer body
      </OverlayShell>,
    );
    await flush();
  });

  const backdrop = document.body.querySelector('.nimi-overlay-backdrop--drawer') as HTMLElement | null;
  const panel = document.body.querySelector('[data-testid="titlebar-safe-drawer"]') as HTMLElement | null;
  expect(backdrop).toBeTruthy();
  expect(panel).toBeTruthy();
  expect(backdrop!.className).toContain('top-[var(--nimi-titlebar-area-height,env(titlebar-area-height,0px))]');
  expect(backdrop!.className).not.toContain('inset-0');
  expect(panel!.className).toContain('top-[var(--nimi-titlebar-area-height,env(titlebar-area-height,0px))]');
  expect(panel!.className).toContain('h-[calc(100dvh-var(--nimi-titlebar-area-height,env(titlebar-area-height,0px)))]');

  await act(async () => {
    root?.render(
      <OverlayShell
        open
        kind="drawer"
        panelClassName="top-11 right-2.5 bottom-2.5 h-auto"
        data-testid="custom-inset-drawer"
      >
        Custom drawer
      </OverlayShell>,
    );
    await flush();
  });

  const customPanel = document.body.querySelector('[data-testid="custom-inset-drawer"]') as HTMLElement | null;
  expect(customPanel).toBeTruthy();
  expect(customPanel!.className).toContain('top-11');
  expect(customPanel!.className).toContain('h-auto');
  expect(customPanel!.className).not.toContain('top-[var(--nimi-titlebar-area-height,env(titlebar-area-height,0px))]');
});
