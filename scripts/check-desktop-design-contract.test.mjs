import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectValidNimiCssVars,
  findProhibitedRadiusAndHoverMotion,
  findSharedNimiTokenRedefinitions,
  findThemeAsymmetricImportantOverrides,
  findUndefinedNimiCssVars,
  usesSharedActionPrimitive,
  usesSharedOverlayPrimitive,
  usesSharedSidebarPrimitive,
  usesSharedSurfacePrimitive,
} from './check-desktop-design-contract.mjs';
import { findDesktopScrollShellViolations } from './check-desktop-scroll-shell.mjs';

test('overlay primitive check rejects Tooltip-only files and accepts real overlay primitives', () => {
  const tooltipOnly = `import { Tooltip } from '@nimiplatform/kit/ui'; export const X = () => <Tooltip content="hi"><span /></Tooltip>;`;
  assert.equal(usesSharedOverlayPrimitive(tooltipOnly), false);

  const realOverlay = `import { OverlayShell } from '@nimiplatform/kit/ui'; export const X = () => <OverlayShell open />;`;
  assert.equal(usesSharedOverlayPrimitive(realOverlay), true);

  const popoverOverlay = `import { Popover, PopoverContent } from '@nimiplatform/kit/ui';`;
  assert.equal(usesSharedOverlayPrimitive(popoverOverlay), true);
});

test('sidebar, surface, and action primitive checks recognize DesktopModuleSidebar, unified stage shell, and Kit primitives', () => {
  assert.equal(
    usesSharedSidebarPrimitive(`import { DesktopModuleSidebar } from '../../components/desktop-module-sidebar.js'; <DesktopModuleSidebar />`),
    true,
  );
  assert.equal(
    usesSharedSidebarPrimitive(`import { SidebarShell } from '@nimiplatform/kit/ui'; <SidebarShell />`),
    true,
  );
  assert.equal(
    usesSharedSidebarPrimitive(`import { SidebarItem } from '@nimiplatform/kit/ui';`),
    false,
  );
  assert.equal(
    usesSharedSurfacePrimitive(`import { DesktopStageContent } from '../../components/desktop-unified-stage-shell.js'; <DesktopStageContent />`),
    true,
  );
  assert.equal(
    usesSharedActionPrimitive(`import { Button } from '@nimiplatform/kit/ui'; <Button />`),
    true,
  );
});

test('CSS token redefinition check blocks shared --nimi-* forks while permitting Desktop-local vars and prefers-contrast: more', () => {
  const forbidden = `
:root[data-nimi-scheme="light"] {
  --nimi-surface-canvas: #f5f7fa;
  --nimi-home-well-bg: #f6f9fc;
}
`;
  const failures = findSharedNimiTokenRedefinitions(forbidden, 'apps/desktop/src/shell/renderer/foundation.css');
  assert.equal(failures.length, 1);
  assert.match(failures[0], /--nimi-surface-canvas/);

  const highContrastOnly = `
@media (prefers-contrast: more) {
  :root[data-nimi-scheme="light"] {
    --nimi-border-subtle: rgba(15, 23, 42, 0.34);
  }
}
`;
  assert.deepEqual(
    findSharedNimiTokenRedefinitions(highContrastOnly, 'apps/desktop/src/shell/renderer/foundation.css'),
    [],
  );
  const ordinaryOverride = `.icon::before { content: "🌙"; }
@media (prefers-contrast: more) { .icon::after { content: "{"; } }
.panel { --nimi-surface-card: white; }`;
  assert.match(findSharedNimiTokenRedefinitions(ordinaryOverride, 'styles.css')[0], /styles\.css:3:.*--nimi-surface-card/);
});

test('undefined CSS var check catches ghost --nimi-* tokens and accepts canonical Kit tokens', () => {
  const validVars = collectValidNimiCssVars();
  assert.equal(validVars.has('--nimi-surface-card'), true);
  assert.equal(validVars.has('--nimi-action-ghost-hover'), true);
  assert.equal(validVars.has('--nimi-surface-subtle'), false);

  const violations = findUndefinedNimiCssVars(
    `<div className="bg-[var(--nimi-surface-card)] hover:bg-[var(--nimi-surface-hover)] text-[var(--nimi-surface-subtle)]" />`,
    validVars,
    'apps/desktop/src/shell/renderer/features/sample.tsx',
  );
  assert.equal(violations.length, 2);
  assert.match(violations[0], /--nimi-surface-hover/);
  assert.match(violations[1], /--nimi-surface-subtle/);
});

test('theme-asymmetric !important check catches Light/Dark boxing overrides and ignores reduced-motion rules', () => {
  const badCss = `
[data-nimi-scheme="light"] .panel {
  background: transparent !important;
  border-color: transparent !important;
}
`;
  const violations = findThemeAsymmetricImportantOverrides(badCss, 'apps/desktop/src/shell/renderer/foundation.css');
  assert.equal(violations.length, 2);

  const reducedMotionCss = `
[data-nimi-reduced-motion="true"] * {
  transition-duration: 0.01ms !important;
  animation: none !important;
}
`;
  assert.deepEqual(
    findThemeAsymmetricImportantOverrides(reducedMotionCss, 'apps/desktop/src/shell/renderer/styles.css'),
    [],
  );
});

test('prohibited radius and hover motion check blocks rounded-3xl, rounded-[2rem], and whileHover vertical y-lifts', () => {
  const sample = `
<motion.div className="rounded-3xl rounded-[2rem]" whileHover={{ y: -2 }} />
`;
  const violations = findProhibitedRadiusAndHoverMotion(sample, 'apps/desktop/src/shell/renderer/features/sample.tsx');
  assert.equal(violations.length, 3);

  const ok = `<motion.div className="rounded-[var(--nimi-radius-md)]" whileHover={{ scale: 1.01 }} />`;
  assert.deepEqual(findProhibitedRadiusAndHoverMotion(ok, 'apps/desktop/src/shell/renderer/features/sample.tsx'), []);
});

test('scroll shell check flags inline overflowY auto and CSS overflow-y/overflow auto except system-entry.css', () => {
  const tsxViolations = findDesktopScrollShellViolations(
    `<div style={{ overflowY: 'auto' }} /><div style={{ overflow: "auto" }} />`,
    'apps/desktop/src/shell/renderer/features/demo.tsx',
  );
  assert.equal(tsxViolations.length, 2);

  const cssViolations = findDesktopScrollShellViolations(
    `.box { overflow-y: auto; } .other { overflow: auto; } /* overflow-y: auto comment */`,
    'apps/desktop/src/shell/renderer/styles.css',
  );
  assert.equal(cssViolations.length, 2);

  const allowlisted = findDesktopScrollShellViolations(
    `.se-body { overflow: auto; overflow-y: auto; }`,
    'apps/desktop/src/shell/renderer/system-entry/system-entry.css',
  );
  assert.deepEqual(allowlisted, []);
});
