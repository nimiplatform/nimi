#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readYamlWithFragments } from './lib/read-yaml-with-fragments.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const ALLOWED_DESKTOP_CSS_VAR_PREFIX = /^--nimi-(?:home|desktop|boot|ui-module-desktop)-/u;
const CONTROLLED_CSS_TOKEN_EXCEPTION_FILES = new Set([
  // D-SHELL-020: world.detail.exception art-directed book reader themes (paper / sepia).
  'apps/desktop/src/shell/renderer/features/world/world-detail.css',
]);

function rel(filePath, root = repoRoot) {
  return path.relative(root, filePath).replace(/\\/g, '/');
}

function collectFiles(dir, extensions) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath, extensions));
    } else if (entry.isFile() && extensions.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
  }
  return files;
}

function toLineNumber(source, index) {
  return source.slice(0, index).split('\n').length;
}

export function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//gu, (match) => match.replace(/[^\n]/gu, ' '));
}

export function stripPrefersContrastMoreBlocks(css) {
  // Quoted content and comments cannot open or close a CSS block. Keep
  // offsets in UTF-16 code units to match RegExp indices and slice().
  const source = css.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?\*\/|\\[\s\S]/g,
    literal => literal.replace(/[^\n]/g, ' '));
  const chars = source.split('');
  const mediaPattern = /@media\s*\(\s*prefers-contrast\s*:\s*more\s*\)\s*\{/giu;
  let match = mediaPattern.exec(source);
  while (match) {
    const openBrace = match.index + match[0].length - 1;
    let depth = 1;
    let cursor = openBrace + 1;
    while (cursor < chars.length && depth > 0) {
      if (chars[cursor] === '{') depth += 1;
      else if (chars[cursor] === '}') depth -= 1;
      if (depth > 0 && chars[cursor] !== '\n') {
        chars[cursor] = ' ';
      }
      cursor += 1;
    }
    mediaPattern.lastIndex = cursor;
    match = mediaPattern.exec(source);
  }
  return chars.join('');
}

export function usesSharedOverlayPrimitive(content) {
  if (/@nimiplatform\/kit\/ui/u.test(content)
    && /\b(?:OverlayShell|Dialog(?:Content)?|ConfirmDialog|Popover(?:Content)?|ActionMenu)\b/u.test(content)) {
    return true;
  }
  return false;
}

export function usesSharedSidebarPrimitive(content) {
  if (/desktop-module-sidebar(?:\.js)?/u.test(content) && /\bDesktopModuleSidebar\b/u.test(content)) {
    return true;
  }
  if (/@nimiplatform\/kit\/ui/u.test(content) && /\bSidebarShell\b/u.test(content)) {
    return true;
  }
  return false;
}

export function usesSharedSurfacePrimitive(content) {
  if (/@nimiplatform\/kit\/ui/u.test(content)
    && /\b(?:Surface|AppCardSurface|SettingsShell|PageDetailLayout)\b/u.test(content)) {
    return true;
  }
  if (/desktop-unified-stage-shell(?:\.js)?/u.test(content)
    && /\b(?:DesktopUnifiedStageCard|DesktopUnifiedStageLayout|DesktopStageContent|DesktopRecessedWell)\b/u.test(content)) {
    return true;
  }
  if (/desktop-module-sidebar(?:\.js)?/u.test(content) && /\bDesktopModuleSidebar\b/u.test(content)) {
    return true;
  }
  return false;
}

export function usesSharedActionPrimitive(content) {
  if (/@nimiplatform\/kit\/ui/u.test(content)
    && /\b(?:Button|IconButton|IconToggleAction|CompactAction|DashedAddButton)\b/u.test(content)) {
    return true;
  }
  return false;
}

export function collectValidNimiCssVars(root = repoRoot) {
  const valid = new Set();
  const varDeclRe = /(--nimi-[a-z0-9-]+)\s*:/gu;
  const setPropRe = /setProperty\(\s*['"](--nimi-[a-z0-9-]+)['"]/gu;

  const tokensDoc = readYamlWithFragments(path.join(root, 'config/platform-nimi-ui-tokens.yaml')) || {};
  for (const row of Array.isArray(tokensDoc?.tokens) ? tokensDoc.tokens : []) {
    const cssVar = String(row?.css_var || '').trim();
    if (cssVar.startsWith('--nimi-')) {
      valid.add(cssVar);
    }
  }

  const kitFiles = [
    ...collectFiles(path.join(root, 'kit/ui/src'), new Set(['.css', '.ts', '.tsx'])),
    ...collectFiles(path.join(root, 'kit/auth/src'), new Set(['.css', '.ts', '.tsx'])),
  ];
  const tailwindTheme = path.join(root, 'kit/tailwind-theme.css');
  if (fs.existsSync(tailwindTheme)) {
    kitFiles.push(tailwindTheme);
  }
  for (const filePath of kitFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    for (const match of text.matchAll(varDeclRe)) valid.add(match[1]);
    for (const match of text.matchAll(setPropRe)) valid.add(match[1]);
  }

  const desktopFiles = collectFiles(
    path.join(root, 'apps/desktop/src/shell/renderer'),
    new Set(['.css', '.ts', '.tsx']),
  );
  for (const filePath of desktopFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    for (const match of text.matchAll(varDeclRe)) {
      if (ALLOWED_DESKTOP_CSS_VAR_PREFIX.test(match[1])) valid.add(match[1]);
    }
    for (const match of text.matchAll(setPropRe)) {
      if (ALLOWED_DESKTOP_CSS_VAR_PREFIX.test(match[1])) valid.add(match[1]);
    }
  }

  return valid;
}

export function findSharedNimiTokenRedefinitions(css, fileRel) {
  if (CONTROLLED_CSS_TOKEN_EXCEPTION_FILES.has(fileRel)) {
    return [];
  }
  const scrubbed = stripPrefersContrastMoreBlocks(css);
  const failures = [];
  for (const match of scrubbed.matchAll(/(--nimi-[a-z0-9-]+)\s*:/gu)) {
    const name = match[1];
    if (!ALLOWED_DESKTOP_CSS_VAR_PREFIX.test(name)) {
      const line = toLineNumber(scrubbed, match.index ?? 0);
      failures.push(`${fileRel}:${line}: Desktop CSS must not redefine shared semantic token ${name} (P-DESIGN-007)`);
    }
  }
  return failures;
}

export function findUndefinedNimiCssVars(source, validVars, fileRel) {
  const scrubbed = fileRel.endsWith('.css') ? stripCssComments(source) : source;
  const failures = [];
  for (const match of scrubbed.matchAll(/var\(\s*(--nimi-[a-z0-9-]+)\b/gu)) {
    const name = match[1];
    if (!validVars.has(name)) {
      const line = toLineNumber(scrubbed, match.index ?? 0);
      failures.push(`${fileRel}:${line}: undefined CSS variable reference var(${name})`);
    }
  }
  return failures;
}

export function findThemeAsymmetricImportantOverrides(css, fileRel) {
  const scrubbed = stripCssComments(css);
  const failures = [];
  const rulePattern = /([^{}@;][^{}]*?)\{([^{}]*)\}/gu;
  for (const match of scrubbed.matchAll(rulePattern)) {
    const selector = match[1];
    const body = match[2];
    if (!/(?:\[data-nimi-scheme=|\.dark\b)/u.test(selector)) {
      continue;
    }
    const importantPattern = /(?:^|;)\s*(background(?:-color)?|border(?:-color)?)\s*:[^;{}]*!important/giu;
    for (const declMatch of body.matchAll(importantPattern)) {
      const declOffset = (match.index ?? 0) + selector.length + 1 + (declMatch.index ?? 0);
      const line = toLineNumber(scrubbed, declOffset);
      failures.push(`${fileRel}:${line}: theme-asymmetric !important ${declMatch[1].toLowerCase()} override is forbidden in Desktop CSS`);
    }
  }
  return failures;
}

export function findProhibitedRadiusAndHoverMotion(source, fileRel) {
  const scrubbed = fileRel.endsWith('.css') ? stripCssComments(source) : source;
  const failures = [];
  for (const match of scrubbed.matchAll(/\brounded-3xl\b/gu)) {
    const line = toLineNumber(scrubbed, match.index ?? 0);
    failures.push(`${fileRel}:${line}: rounded-3xl is forbidden in Desktop renderer (use Kit radius tokens)`);
  }
  for (const match of scrubbed.matchAll(/rounded-\[2rem\]/gu)) {
    const line = toLineNumber(scrubbed, match.index ?? 0);
    failures.push(`${fileRel}:${line}: rounded-[2rem] is forbidden in Desktop renderer (use Kit radius tokens)`);
  }
  for (const match of scrubbed.matchAll(/\bwhileHover\s*[:=]\s*\{\{?[^}]*\by\s*:/gu)) {
    const line = toLineNumber(scrubbed, match.index ?? 0);
    failures.push(`${fileRel}:${line}: whileHover vertical y-lift is forbidden in Desktop renderer (P-DESIGN-012)`);
  }
  return failures;
}

function collectMatches(content, regex) {
  return [...content.matchAll(regex)].map((match) => match[0]);
}

function countLocalButtonFamilies(content) {
  const patterns = [
    /\bexport\s+function\s+\w*(?:IconButton|Button)\s*\(/gu,
    /\bfunction\s+\w*(?:IconButton|Button)\s*\(/gu,
    /\bconst\s+\w*(?:IconButton|Button)\s*=\s*(?:async\s*)?\(/gu,
    /\bconst\s+\w*(?:IconButton|Button)\s*=\s*(?:async\s*)?function\b/gu,
  ];
  return patterns.reduce((total, pattern) => total + collectMatches(content, pattern).length, 0);
}

function hasStableTestabilityMarkup(content) {
  return /data-testid=/u.test(content) || /E2E_IDS\./u.test(content);
}

export function runDesktopDesignContractCheck(root = repoRoot) {
  const localRendererRoot = path.join(root, 'apps/desktop/src/shell/renderer');
  const surfacesDoc = readYamlWithFragments(path.join(root, 'config/desktop-shell-ui-renderer-design-surfaces.yaml')) || {};
  const sidebarsDoc = readYamlWithFragments(path.join(root, 'config/desktop-shell-ui-renderer-design-sidebars.yaml')) || {};
  const overlaysDoc = readYamlWithFragments(path.join(root, 'config/desktop-shell-ui-renderer-design-overlays.yaml')) || {};
  const allowlistsDoc = readYamlWithFragments(path.join(root, 'config/desktop-shell-ui-renderer-design-allowlists.yaml')) || {};
  const surfaces = Array.isArray(surfacesDoc?.surfaces) ? surfacesDoc.surfaces : [];
  const sidebars = Array.isArray(sidebarsDoc?.sidebars) ? sidebarsDoc.sidebars : [];
  const overlays = Array.isArray(overlaysDoc?.overlays) ? overlaysDoc.overlays : [];
  const allowlists = Array.isArray(allowlistsDoc?.patterns) ? allowlistsDoc.patterns : [];

  const hardFailures = [];
  const baselineFiles = new Set();
  const secondaryFiles = new Set();
  const governedSurfaceRules = new Map();
  for (const item of surfaces) {
    const surfaceProfile = String(item?.surface_profile || '').trim();
    if (surfaceProfile !== 'baseline' && surfaceProfile !== 'secondary') {
      continue;
    }
    const moduleRel = String(item?.module || '').trim();
    if (!moduleRel) {
      continue;
    }
    const filePath = path.join(localRendererRoot, moduleRel);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      hardFailures.push(`${moduleRel}: configured governed surface module does not exist`);
      continue;
    }
    governedSurfaceRules.set(filePath, {
      profile: surfaceProfile,
      testidRequired: item?.testid_required === true,
    });
    if (surfaceProfile === 'baseline') {
      baselineFiles.add(filePath);
    } else {
      secondaryFiles.add(filePath);
    }
  }

  const governedOverlayRules = new Map();
  for (const item of overlays) {
    const moduleRel = String(item?.module || '').trim();
    if (!moduleRel) {
      continue;
    }
    const filePath = path.join(localRendererRoot, moduleRel);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      hardFailures.push(`${moduleRel}: configured governed overlay module does not exist`);
      continue;
    }
    const current = governedOverlayRules.get(filePath) || { testidRequired: false };
    if (item?.testid_required === true) {
      current.testidRequired = true;
    }
    governedOverlayRules.set(filePath, current);
  }

  const governedSidebarRules = new Map();
  for (const item of sidebars) {
    const moduleRel = String(item?.module || '').trim();
    if (!moduleRel) {
      continue;
    }
    const filePath = path.join(localRendererRoot, moduleRel);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      hardFailures.push(`${moduleRel}: configured governed sidebar module does not exist`);
      continue;
    }
    governedSidebarRules.set(filePath, {
      hasSearch: item?.has_search === true,
      hasPrimaryAction: item?.has_primary_action === true,
      hasSections: item?.has_sections === true,
      hasResizeHandle: item?.has_resize_handle === true,
      itemKinds: Array.isArray(item?.item_kinds) ? item.item_kinds.map((value) => String(value).trim()) : [],
      testidRequired: item?.testid_required === true,
    });
  }

  function getAllowlistEntries(filePath, patternType) {
    const fileRel = rel(filePath, root);
    return allowlists.filter((entry) => String(entry?.pattern_type || '').trim() === patternType
      && String(entry?.scope || '').trim() === fileRel);
  }

  function hasAllowlistEntries(filePath, patternType) {
    return getAllowlistEntries(filePath, patternType).length > 0;
  }

  function isAllowlisted(filePath, patternType, sourceText) {
    const entries = getAllowlistEntries(filePath, patternType);
    return entries.some((entry) => {
      const pattern = String(entry?.pattern || '').trim();
      if (!pattern) {
        return false;
      }
      return new RegExp(pattern, 'u').test(sourceText);
    });
  }

  for (const filePath of baselineFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const fileRel = rel(filePath, root);

    const rawBrandMatches = collectMatches(content, /#1476D4|#45B8D6|#4ECCA3/giu);
    if (rawBrandMatches.length > 0 && !isAllowlisted(filePath, 'raw_color', content)) {
      hardFailures.push(`${fileRel}: raw brand color (#1476D4 current / #45B8D6, #4ECCA3 legacy) is forbidden on baseline/shared surfaces`);
    }

    const emeraldMatches = collectMatches(content, /\bemerald-[A-Za-z0-9/-]+\b/gu);
    if (emeraldMatches.length > 0 && !isAllowlisted(filePath, 'token_bypass', content)) {
      hardFailures.push(`${fileRel}: emerald-* token bypass is forbidden on baseline/shared surfaces`);
    }

    const roundedMatches = collectMatches(content, /rounded-\[(?!var\(--nimi-radius-[a-z0-9-]+\))[^\]]+\]/gu);
    if (roundedMatches.length > 0 && !hasAllowlistEntries(filePath, 'class_pattern')) {
      hardFailures.push(`${fileRel}: non-token rounded-[...] (${roundedMatches[0]}) requires renderer-design allowlist coverage`);
    }

    const zMatches = collectMatches(content, /z-\[(?!var\(--nimi-z-[a-z0-9-]+\))[^\]]+\]/gu);
    if (zMatches.length > 0 && !hasAllowlistEntries(filePath, 'class_pattern')) {
      hardFailures.push(`${fileRel}: non-token z-[...] (${zMatches[0]}) requires renderer-design allowlist coverage`);
    }

    if (content.includes('style={{') && !isAllowlisted(filePath, 'inline_style', content)) {
      hardFailures.push(`${fileRel}: inline style requires renderer-design allowlist coverage`);
    }
  }

  for (const [filePath, rule] of governedSurfaceRules.entries()) {
    const content = fs.readFileSync(filePath, 'utf8');
    const fileRel = rel(filePath, root);
    if (rule.testidRequired && !hasStableTestabilityMarkup(content)) {
      hardFailures.push(`${fileRel}: governed surface is missing stable testability markup`);
    }
  }

  for (const [filePath, rule] of governedOverlayRules.entries()) {
    const content = fs.readFileSync(filePath, 'utf8');
    const fileRel = rel(filePath, root);
    if (!usesSharedOverlayPrimitive(content)) {
      hardFailures.push(`${fileRel}: governed overlay module must consume a shared Kit overlay primitive (OverlayShell, Dialog, ConfirmDialog, Popover, or ActionMenu)`);
    }
    if (rule.testidRequired && !hasStableTestabilityMarkup(content)) {
      hardFailures.push(`${fileRel}: governed overlay is missing stable testability markup`);
    }
  }

  for (const [filePath, rule] of governedSidebarRules.entries()) {
    const content = fs.readFileSync(filePath, 'utf8');
    const fileRel = rel(filePath, root);
    if (!usesSharedSidebarPrimitive(content)) {
      hardFailures.push(`${fileRel}: governed sidebar module must use DesktopModuleSidebar or Kit SidebarShell`);
    }
    if (rule.testidRequired && !hasStableTestabilityMarkup(content)) {
      hardFailures.push(`${fileRel}: governed sidebar is missing stable testability markup`);
    }
    if (/#F8F9FB|bg-\[#F8F9FB\]/u.test(content)) {
      hardFailures.push(`${fileRel}: governed sidebar must not define a local raw sidebar background`);
    }
    if (/rounded-\[10px\]/u.test(content)) {
      hardFailures.push(`${fileRel}: governed sidebar must not define local rounded-[10px] sidebar rows`);
    }
    if (content.includes('style={{')) {
      hardFailures.push(`${fileRel}: governed sidebar must not define inline style visual contract`);
    }
    if (rule.hasSearch !== /\b(?:SidebarSearch|SearchField)\b|desktop-sidebar__search|\bsearch=/u.test(content)) {
      hardFailures.push(`${fileRel}: governed sidebar search slot must match renderer-design-sidebars.yaml`);
    }
    if (rule.hasPrimaryAction !== /\bprimaryAction=/u.test(content)) {
      hardFailures.push(`${fileRel}: governed sidebar primaryAction slot must match renderer-design-sidebars.yaml`);
    }
    if (rule.hasSections !== /\bSidebarSection\b|desktop-sidebar__section-label/u.test(content)) {
      hardFailures.push(`${fileRel}: governed sidebar sections usage must match renderer-design-sidebars.yaml`);
    }
    if (rule.hasResizeHandle !== /\bSidebarResizeHandle\b|\bresizable\b/u.test(content)) {
      hardFailures.push(`${fileRel}: governed sidebar resize handle usage must match renderer-design-sidebars.yaml`);
    }
    for (const itemKind of rule.itemKinds) {
      const itemKindPattern = new RegExp(`["']${itemKind}["']`, 'u');
      if (!itemKindPattern.test(content)) {
        hardFailures.push(`${fileRel}: governed sidebar must declare SidebarItem kind "${itemKind}"`);
      }
    }
    if (/\b(?:SidebarNav|RuntimeSidebar)\b/u.test(content)) {
      hardFailures.push(`${fileRel}: governed sidebar must not depend on legacy local sidebar family helpers`);
    }
  }

  // Whole-renderer Desktop token, undefined CSS var, symmetry, and radius/motion anti-drift checks.
  const validNimiVars = collectValidNimiCssVars(root);
  const allRendererFiles = collectFiles(localRendererRoot, new Set(['.ts', '.tsx', '.css']));
  for (const filePath of allRendererFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const fileRel = rel(filePath, root);
    if (filePath.endsWith('.css')) {
      hardFailures.push(...findSharedNimiTokenRedefinitions(content, fileRel));
      hardFailures.push(...findThemeAsymmetricImportantOverrides(content, fileRel));
    }
    hardFailures.push(...findUndefinedNimiCssVars(content, validNimiVars, fileRel));
    hardFailures.push(...findProhibitedRadiusAndHoverMotion(content, fileRel));
  }

  const advisoryFiles = [...new Set([...baselineFiles, ...secondaryFiles])];
  const advisory = {
    localButtonDefinitions: 0,
    filesWithoutSharedSurface: 0,
    filesWithRawButtonsAndNoSharedAction: 0,
    overlayFilesWithoutSharedOverlay: 0,
    secondaryFilesWithoutSharedSurface: 0,
    secondaryFilesWithRawButtonsAndNoSharedAction: 0,
    secondaryOverlayFilesWithoutSharedOverlay: 0,
  };

  for (const filePath of advisoryFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const fileRel = rel(filePath, root);
    const isBaseline = baselineFiles.has(filePath);
    const isRootLikeSurface = /(view|list|panel)\.tsx$/u.test(fileRel);
    const containsRawButton = /<button\b/iu.test(content);
    const isOverlayFile = /(modal|dialog|tooltip|popover)/iu.test(path.basename(fileRel));

    advisory.localButtonDefinitions += countLocalButtonFamilies(content);

    if (isBaseline) {
      if (isRootLikeSurface && !usesSharedSurfacePrimitive(content)) {
        advisory.filesWithoutSharedSurface += 1;
      }
      if (containsRawButton && !usesSharedActionPrimitive(content)) {
        advisory.filesWithRawButtonsAndNoSharedAction += 1;
      }
      if (isOverlayFile && !usesSharedOverlayPrimitive(content)) {
        advisory.overlayFilesWithoutSharedOverlay += 1;
      }
      continue;
    }

    if (isRootLikeSurface && !usesSharedSurfacePrimitive(content)) {
      advisory.secondaryFilesWithoutSharedSurface += 1;
    }
    if (containsRawButton && !usesSharedActionPrimitive(content)) {
      advisory.secondaryFilesWithRawButtonsAndNoSharedAction += 1;
    }
    if (isOverlayFile && !usesSharedOverlayPrimitive(content)) {
      advisory.secondaryOverlayFilesWithoutSharedOverlay += 1;
    }
  }

  return { hardFailures, advisory, scannedFiles: allRendererFiles.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { hardFailures, advisory, scannedFiles } = runDesktopDesignContractCheck(repoRoot);
  if (hardFailures.length > 0) {
    process.stderr.write('desktop design contract violations detected:\n');
    for (const failure of hardFailures) {
      process.stderr.write(`  - ${failure}\n`);
    }
    process.stderr.write('\n');
  }

  process.stdout.write(`desktop-design-contract scanned: ${scannedFiles} renderer files\n`);
  process.stdout.write(`desktop-design-contract advisory: local button families=${advisory.localButtonDefinitions}\n`);
  process.stdout.write(`desktop-design-contract advisory: baseline root/list files without shared surface=${advisory.filesWithoutSharedSurface}\n`);
  process.stdout.write(`desktop-design-contract advisory: baseline files with raw buttons and no shared action=${advisory.filesWithRawButtonsAndNoSharedAction}\n`);
  process.stdout.write(`desktop-design-contract advisory: baseline overlay files without shared overlay=${advisory.overlayFilesWithoutSharedOverlay}\n`);
  process.stdout.write(`desktop-design-contract advisory: secondary root/list files without shared surface=${advisory.secondaryFilesWithoutSharedSurface}\n`);
  process.stdout.write(`desktop-design-contract advisory: secondary files with raw buttons and no shared action=${advisory.secondaryFilesWithRawButtonsAndNoSharedAction}\n`);
  process.stdout.write(`desktop-design-contract advisory: secondary overlay files without shared overlay=${advisory.secondaryOverlayFilesWithoutSharedOverlay}\n`);

  if (hardFailures.length > 0) {
    process.exit(1);
  }
}
