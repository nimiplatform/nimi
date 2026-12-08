#!/usr/bin/env node
// check:ui-contrast-matrix
//
// CI gate for the spec-owned Nimi UI token and theme matrix.
//
// Computes WCAG 2.1 AA contrast ratios for every admitted material tier ×
// surface tone × theme combination declared in
// config/platform-nimi-ui-{tokens,themes}.yaml.
//
// For glass materials (semitransparent fills), the "effective background"
// is the material bg alpha-composited over the surface tone. Contrast is
// computed against text.primary (body text target ≥ 4.5:1) and text.muted
// (UI chrome / large-text target ≥ 3:1).
//
// Forward-compat: the tier list is derived from the yaml at runtime. No
// hardcoded tier names. Works with either admitted 3-tier or 5-tier taxonomy.
//
// Spec: P-DESIGN-022 (material layering) + canonical platform ui-design-system authority
// nimi-ui-material-contract.md §3 (4.5:1 threshold).
//
// Exit 0 on green. Exit 1 on any (tier, tone, theme) combination failing
// its target ratio, unless the combination is listed in
// nimi-ui-material-contract.md §4 Admitted Exceptions (currently empty).

import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

const repoRoot = process.cwd();
const TARGET_BODY = 4.5;
const TARGET_LARGE = 3.0;
const TARGET_ACTION_TEXT = 4.5;
// WCAG 1.4.11: a focus indicator is a non-text UI component (3:1); soft
// status badges carry caption text (4.5:1).
const TARGET_FOCUS_RING = 3.0;
const TARGET_BADGE_TEXT = 4.5;
const STATUSES = ['neutral', 'success', 'warning', 'danger', 'info'];

function readYaml(rel) {
  return YAML.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
}

// ---------- Color parsing ----------

function parseColor(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const v = raw.trim();
  let m;
  m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) {
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff, a: 1 };
  }
  m = v.match(/^#([0-9a-f]{3})$/i);
  if (m) {
    const [r, g, b] = m[1].split('').map((c) => parseInt(c + c, 16));
    return { r, g, b, a: 1 };
  }
  m = v.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (m) {
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] !== undefined ? Number(m[4]) : 1,
    };
  }
  // gradients or unsupported → null (skip)
  return null;
}

function composite(fg, bg) {
  // fg over bg alpha composition, assuming bg is opaque
  const a = fg.a;
  return {
    r: Math.round(a * fg.r + (1 - a) * bg.r),
    g: Math.round(a * fg.g + (1 - a) * bg.g),
    b: Math.round(a * fg.b + (1 - a) * bg.b),
    a: 1,
  };
}

function relLuminance({ r, g, b }) {
  const toLin = (c) => {
    const n = c / 255;
    return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function contrast(a, b) {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  const [bright, dark] = la > lb ? [la, lb] : [lb, la];
  return (bright + 0.05) / (dark + 0.05);
}

// ---------- Spec loading ----------

const tokensDoc = readYaml('config/platform-nimi-ui-tokens.yaml');
const themesDoc = readYaml('config/platform-nimi-ui-themes.yaml');

const tokens = Array.isArray(tokensDoc?.tokens) ? tokensDoc.tokens : [];
const packs = Array.isArray(themesDoc?.packs) ? themesDoc.packs : [];

// Derive admitted glass tiers from token ids of shape `material.glass_<tier>.bg`
const tierPattern = /^material\.glass_([a-z]+)\.bg$/;
const tiers = tokens
  .map((t) => String(t?.id || '').match(tierPattern))
  .filter(Boolean)
  .map((m) => m[1]);

const TONES = ['canvas', 'panel', 'card', 'overlay']; // hero is gradient → skip
const THEMES = ['nimi-light', 'nimi-dark'];

function packValues(themeId) {
  const pack = packs.find((p) => String(p?.theme_id) === themeId);
  return pack?.values || {};
}

function resolveToneBg(themeId, tone) {
  const v = packValues(themeId);
  const raw = v[`surface.${tone}`] ?? v['surface.canvas'];
  return parseColor(raw);
}

function resolveText(themeId, role) {
  const v = packValues(themeId);
  return parseColor(v[`text.${role}`]);
}

function resolveGlassBg(themeId, tier) {
  const v = packValues(themeId);
  return parseColor(v[`material.glass_${tier}.bg`]);
}

function resolvePackToken(themeId, tokenId) {
  return parseColor(packValues(themeId)[tokenId]);
}

// ---------- Compute matrix ----------

const failures = [];
const rows = [];
const actionFailures = [];
const actionRows = [];
const fieldRows = [];
const fieldFailures = [];
const sidebarRows = [];
const sidebarFailures = [];
// Empty enabled fields still communicate the next action. The existing
// surface/action matrix did not cover their placeholder text.
for (const themeId of THEMES) {
  const foreground = resolvePackToken(themeId, 'field.placeholder');
  const background = resolvePackToken(themeId, 'field.bg');
  const ratio = foreground && background ? contrast(foreground, background) : 0;
  fieldRows.push({ themeId, ratio });
  if (ratio < TARGET_BODY) fieldFailures.push({ themeId, ratio });

  const sectionLabel = resolvePackToken(themeId, 'sidebar.section_label');
  const sidebarCanvas = resolvePackToken(themeId, 'sidebar.canvas');
  const canvasFallback = resolveToneBg(themeId, 'canvas');
  const effectiveSidebarBg = sidebarCanvas && canvasFallback
    ? (sidebarCanvas.a < 1 ? composite(sidebarCanvas, canvasFallback) : sidebarCanvas)
    : sidebarCanvas;
  const sidebarRatio = sectionLabel && effectiveSidebarBg ? contrast(sectionLabel, effectiveSidebarBg) : 0;
  sidebarRows.push({ themeId, ratio: sidebarRatio });
  if (sidebarRatio < TARGET_BODY) sidebarFailures.push({ themeId, ratio: sidebarRatio });
}

for (const themeId of THEMES) {
  for (const tone of TONES) {
    const toneBg = resolveToneBg(themeId, tone);
    const textPrimary = resolveText(themeId, 'primary');
    const textMuted = resolveText(themeId, 'muted');
    if (!toneBg || !textPrimary || !textMuted) continue;

    // solid tier baseline
    {
      const effective = toneBg;
      const rPrimary = contrast(textPrimary, effective);
      const rMuted = contrast(textMuted, effective);
      rows.push({ themeId, tone, tier: 'solid', rPrimary, rMuted });
      if (rPrimary < TARGET_BODY) {
        failures.push({ themeId, tone, tier: 'solid', kind: 'body', ratio: rPrimary, target: TARGET_BODY });
      }
      if (rMuted < TARGET_LARGE) {
        failures.push({ themeId, tone, tier: 'solid', kind: 'large', ratio: rMuted, target: TARGET_LARGE });
      }
    }

    // glass tiers — effective bg = material bg composited over tone bg
    for (const tier of tiers) {
      const glassBg = resolveGlassBg(themeId, tier);
      if (!glassBg) continue;
      const effective = composite(glassBg, toneBg);
      const rPrimary = contrast(textPrimary, effective);
      const rMuted = contrast(textMuted, effective);
      rows.push({ themeId, tone, tier: `glass-${tier}`, rPrimary, rMuted });
      if (rPrimary < TARGET_BODY) {
        failures.push({ themeId, tone, tier: `glass-${tier}`, kind: 'body', ratio: rPrimary, target: TARGET_BODY });
      }
      if (rMuted < TARGET_LARGE) {
        failures.push({ themeId, tone, tier: `glass-${tier}`, kind: 'large', ratio: rMuted, target: TARGET_LARGE });
      }
    }
  }
}

for (const themeId of THEMES) {
  const primaryActionText = resolvePackToken(themeId, 'action.primary_text');
  const primaryActionStates = [
    ['default', resolvePackToken(themeId, 'action.primary_bg')],
    ['hover', resolvePackToken(themeId, 'action.primary_bg_hover')],
  ];

  for (const [state, background] of primaryActionStates) {
    if (!primaryActionText || !background) {
      actionFailures.push({
        themeId,
        token: 'action.primary',
        state,
        ratio: 0,
        target: TARGET_ACTION_TEXT,
        note: 'missing primary action token',
      });
      continue;
    }
    const ratio = contrast(primaryActionText, background);
    actionRows.push({ themeId, token: 'action.primary', state, ratio });
    if (ratio < TARGET_ACTION_TEXT) {
      actionFailures.push({ themeId, token: 'action.primary', state, ratio, target: TARGET_ACTION_TEXT });
    }
  }
}

// Focus ring: each foundation theme's focus.ring_color over every opaque surface of that theme.
const focusFailures = [];
const focusRows = [];
for (const themeId of THEMES) {
  const focusRing = resolvePackToken(themeId, 'focus.ring_color');
  if (!focusRing || focusRing.a !== 1) {
    focusFailures.push({ themeId, tone: 'focus.ring_color', ratio: 0, target: TARGET_FOCUS_RING, note: 'must be an opaque color' });
    continue;
  }
  for (const tone of TONES) {
    const toneBg = resolveToneBg(themeId, tone);
    if (!toneBg || toneBg.a !== 1) continue;
    const ratio = contrast(focusRing, toneBg);
    focusRows.push({ themeId, tone, ratio });
    if (ratio < TARGET_FOCUS_RING) focusFailures.push({ themeId, tone, ratio, target: TARGET_FOCUS_RING });
  }
}

// Soft badges: soft_text over the status color mixed at its soft_bg share
// into the card surface. A soft_text that stays a var() reference resolves
// to the status color itself.
const badgeFailures = [];
const badgeRows = [];
for (const themeId of THEMES) {
  const values = packValues(themeId);
  const card = resolveToneBg(themeId, 'card');
  for (const status of STATUSES) {
    const base = parseColor(values[`status.${status}`]);
    const share = Number(String(values[`status.${status}.soft_bg`] ?? '').match(/(\d+(?:\.\d+)?)%/)?.[1]) / 100;
    const rawText = String(values[`status.${status}.soft_text`] ?? '');
    const text = rawText === `var(--nimi-status-${status})` ? base : parseColor(rawText);
    if (!base || !card || !text || !Number.isFinite(share)) {
      badgeFailures.push({ themeId, status, ratio: 0, target: TARGET_BADGE_TEXT, note: 'unresolvable soft badge tokens' });
      continue;
    }
    const ratio = contrast(text, composite({ ...base, a: share }, card));
    badgeRows.push({ themeId, status, ratio });
    if (ratio < TARGET_BADGE_TEXT) badgeFailures.push({ themeId, status, ratio, target: TARGET_BADGE_TEXT });
  }
}

// ---------- Output ----------

function fmt(n) {
  return n.toFixed(2);
}

console.log(`check:ui-contrast-matrix — ${tiers.length} glass tiers + solid × ${TONES.length} tones × ${THEMES.length} themes`);
console.log(`Targets: body text (text.primary) ≥ ${TARGET_BODY}:1; large/UI (text.muted) ≥ ${TARGET_LARGE}:1`);
console.log('');
console.log('theme'.padEnd(12) + 'tone'.padEnd(10) + 'tier'.padEnd(16) + 'primary'.padEnd(12) + 'muted');
for (const row of rows) {
  const primaryMark = row.rPrimary >= TARGET_BODY ? ' ' : '!';
  const mutedMark = row.rMuted >= TARGET_LARGE ? ' ' : '!';
  console.log(
    row.themeId.padEnd(12) +
      row.tone.padEnd(10) +
      row.tier.padEnd(16) +
      `${fmt(row.rPrimary)}:1${primaryMark}`.padEnd(12) +
      `${fmt(row.rMuted)}:1${mutedMark}`,
  );
}
console.log('');
console.log(`Action text targets: primary action text >= ${TARGET_ACTION_TEXT}:1`);
console.log('theme'.padEnd(12) + 'token'.padEnd(18) + 'state'.padEnd(10) + 'ratio');
for (const row of actionRows) {
  const mark = row.ratio >= TARGET_ACTION_TEXT ? ' ' : '!';
  console.log(row.themeId.padEnd(12) + row.token.padEnd(18) + row.state.padEnd(10) + `${fmt(row.ratio)}:1${mark}`);
}
console.log('');

console.log(`Focus ring targets: focus.ring_color >= ${TARGET_FOCUS_RING}:1 on every surface`);
for (const row of focusRows) {
  console.log(row.themeId.padEnd(12) + row.tone.padEnd(10) + `${fmt(row.ratio)}:1${row.ratio >= TARGET_FOCUS_RING ? ' ' : '!'}`);
}
console.log('');
console.log(`Soft badge targets: status soft_text >= ${TARGET_BADGE_TEXT}:1 on its soft_bg`);
for (const row of badgeRows) {
  console.log(row.themeId.padEnd(12) + row.status.padEnd(10) + `${fmt(row.ratio)}:1${row.ratio >= TARGET_BADGE_TEXT ? ' ' : '!'}`);
}
console.log('');

for (const row of fieldRows) console.log(`${row.themeId} field.placeholder: ${fmt(row.ratio)}:1 (target ≥ ${TARGET_BODY}:1)`);
for (const row of sidebarRows) console.log(`${row.themeId} sidebar.section_label: ${fmt(row.ratio)}:1 (target ≥ ${TARGET_BODY}:1)`);
if (failures.length === 0 && actionFailures.length === 0 && focusFailures.length === 0 && badgeFailures.length === 0 && fieldFailures.length === 0 && sidebarFailures.length === 0) {
  console.log(`ui-contrast-matrix: OK (${rows.length} surface/glass, ${actionRows.length} action, ${focusRows.length} focus, ${badgeRows.length} badge, ${fieldRows.length} field and ${sidebarRows.length} sidebar combinations all ≥ target)`);
  process.exit(0);
}

console.error('');
console.error(`FAIL: ${failures.length + actionFailures.length + focusFailures.length + badgeFailures.length + fieldFailures.length + sidebarFailures.length} combination(s) below target:`);
for (const row of fieldFailures) console.error(`  ${row.themeId} × field.placeholder: ${fmt(row.ratio)}:1 (target ≥ ${TARGET_BODY}:1)`);
for (const row of sidebarFailures) console.error(`  ${row.themeId} × sidebar.section_label: ${fmt(row.ratio)}:1 (target ≥ ${TARGET_BODY}:1)`);
for (const f of failures) {
  console.error(
    `  ${f.themeId} × tone=${f.tone} × tier=${f.tier} × ${f.kind}: ${fmt(f.ratio)}:1 (target ≥ ${f.target}:1)`,
  );
}
for (const f of actionFailures) {
  console.error(
    `  ${f.themeId} × ${f.token} × state=${f.state} × text: ${fmt(f.ratio)}:1 (target ≥ ${f.target}:1)${f.note ? ` — ${f.note}` : ''}`,
  );
}
for (const f of focusFailures) {
  console.error(`  ${f.themeId} × focus.ring_color × ${f.tone}: ${fmt(f.ratio)}:1 (target ≥ ${f.target}:1)${f.note ? ` — ${f.note}` : ''}`);
}
for (const f of badgeFailures) {
  console.error(`  ${f.themeId} × status.${f.status}.soft_text: ${fmt(f.ratio)}:1 (target ≥ ${f.target}:1)${f.note ? ` — ${f.note}` : ''}`);
}
console.error('');
console.error('Per nimi-ui-material-contract.md §stop_line: if < 2 combinations fail, each must be filed as an admitted exception in §4. If ≥ 2 fail, escalate to Phase 2 for tier-value revision.');
process.exit(1);
