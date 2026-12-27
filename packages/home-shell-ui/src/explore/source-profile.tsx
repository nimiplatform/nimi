import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { sourceCopy, sourceStyleLabel } from './source-copy.js';

// Collapse rules for CharacterProfileText:
// 1. Minimum overflow lines: the toggle button sits on its own row (~1 line high),
//    so collapsing only triggers when rendered content overflows by at least 2 lines
//    (totalLines >= lines + 2), ensuring real vertical space is saved instead of
//    hiding a 1-line orphan tail behind a same-height button.
// 2. Minimum hidden content: when DOM Range geometry is available, the hidden
//    remainder must carry at least 24 visual character units (12 CJK or 24 ASCII
//    non-whitespace chars), preventing sparse newline tails from collapsing.
// 3. No orphan clamp: -webkit-line-clamp is applied only when the text actually
//    qualifies to collapse and is not expanded.
export const PROFILE_TEXT_MIN_OVERFLOW_LINES = 2;
export const PROFILE_TEXT_MIN_HIDDEN_UNITS = 24;

export function textVisualUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    if (/\s/u.test(ch)) continue;
    const code = ch.codePointAt(0) ?? 0;
    const isWide = (code >= 0x1100 && code <= 0x11FF)
      || (code >= 0x2E80 && code <= 0xA4CF)
      || (code >= 0xAC00 && code <= 0xD7AF)
      || (code >= 0xF900 && code <= 0xFAFF)
      || (code >= 0xFE10 && code <= 0xFE6F)
      || (code >= 0xFF01 && code <= 0xFF60)
      || (code >= 0xFFE0 && code <= 0xFFE6)
      || code >= 0x1F000;
    units += isWide ? 2 : 1;
  }
  return units;
}

export function shouldCollapseProfileText(metrics: {
  previewLines: number;
  contentHeight: number;
  lineHeight: number;
  hiddenText?: string | null;
}): boolean {
  const { previewLines, contentHeight, lineHeight, hiddenText } = metrics;
  if (previewLines <= 0 || contentHeight <= 0 || lineHeight <= 0) {
    return false;
  }
  const totalLines = Math.round(contentHeight / lineHeight);
  if (totalLines < previewLines + PROFILE_TEXT_MIN_OVERFLOW_LINES) {
    return false;
  }
  if (hiddenText != null && textVisualUnits(hiddenText) < PROFILE_TEXT_MIN_HIDDEN_UNITS) {
    return false;
  }
  return true;
}

function resolveProfileTextLineHeight(
  element: HTMLElement,
  computed: CSSStyleDeclaration | undefined,
  lines: number,
  clamped: boolean,
  verticalPadding: number,
): number {
  if (computed) {
    const parsed = Number.parseFloat(computed.lineHeight);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    const fontSize = Number.parseFloat(computed.fontSize);
    if (Number.isFinite(fontSize) && fontSize > 0) return fontSize * 1.5;
  }
  if (clamped && lines > 0) {
    const visibleHeight = element.clientHeight - verticalPadding;
    if (visibleHeight > 0) return visibleHeight / lines;
  }
  return 0;
}

function measureHiddenProfileText(
  element: HTMLElement,
  lines: number,
  lineHeight: number,
  paddingTop: number,
  borderTop: number,
): string | null {
  const textNode = element.firstChild;
  const textNodeType = element.ownerDocument?.defaultView?.Node?.TEXT_NODE ?? 3;
  if (!textNode || textNode.nodeType !== textNodeType) return null;
  const text = textNode.textContent ?? '';
  if (!text) return '';
  const doc = element.ownerDocument;
  if (!doc || typeof doc.createRange !== 'function') return null;

  const elementRect = element.getBoundingClientRect();
  if (elementRect.height <= 0) return null;

  const range = doc.createRange();
  const charMidY = (index: number): number | null => {
    let start = index;
    const code = text.charCodeAt(start);
    if (code >= 0xDC00 && code <= 0xDFFF && start > 0) {
      start -= 1;
    }
    const startCode = text.charCodeAt(start);
    const end = startCode >= 0xD800 && startCode <= 0xDBFF && start + 1 < text.length
      ? start + 2
      : start + 1;
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
    const rect = range.getBoundingClientRect();
    if (rect.height <= 0 && rect.width <= 0) return null;
    return (rect.top + rect.bottom) / 2;
  };

  const lastY = charMidY(text.length - 1);
  if (lastY === null) return null;

  const cutoffY = elementRect.top + paddingTop + borderTop + lines * lineHeight;
  if (lastY < cutoffY) return '';

  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const midY = charMidY(mid);
    if (midY === null) return null;
    if (midY >= cutoffY) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return text.slice(low);
}

function shouldCollapseProfileTextElement(
  element: HTMLElement,
  lines: number,
  clamped: boolean,
): boolean {
  const computed = element.ownerDocument?.defaultView?.getComputedStyle(element);
  const paddingTop = computed ? (Number.parseFloat(computed.paddingTop) || 0) : 0;
  const paddingBottom = computed ? (Number.parseFloat(computed.paddingBottom) || 0) : 0;
  const borderTop = computed ? (Number.parseFloat(computed.borderTopWidth) || 0) : 0;
  const verticalPadding = paddingTop + paddingBottom;
  const lineHeight = resolveProfileTextLineHeight(element, computed, lines, clamped, verticalPadding);
  const contentHeight = Math.max(0, element.scrollHeight - verticalPadding);
  if (!shouldCollapseProfileText({ previewLines: lines, contentHeight, lineHeight })) {
    return false;
  }
  const hiddenText = measureHiddenProfileText(element, lines, lineHeight, paddingTop, borderTop);
  return shouldCollapseProfileText({ previewLines: lines, contentHeight, lineHeight, hiddenText });
}

// Shared right-column (dossier) typographic scale:
// - Section headings: 14px / semibold / primary (step down from left column's 18px / 16px)
// - Sub-labels & inline disclosure triggers: 12px / medium / muted
// - Body copy: 13px / 1.7 / secondary
// Note: text-[14px] is asserted by source-detail-world-character-profile-contract.test.ts.
export const DOSSIER_SECTION_HEADING_CLASS = 'text-[14px] font-semibold tracking-[0.01em] text-[var(--nimi-text-primary)]';
export const DOSSIER_FIELD_LABEL_CLASS = 'text-xs font-medium text-[var(--nimi-text-muted)]';
export const DOSSIER_BODY_TEXT_CLASS = 'text-[0.8125rem] leading-[1.7] text-[var(--nimi-text-secondary)]';

// A zero line limit shows the complete text without a preview toggle.
export function CharacterProfileText({
  locale,
  text,
  lines = 4,
  testId,
  className = '',
  textClassName = 'text-[0.9375rem] leading-[1.82] text-[var(--nimi-text-secondary)]',
}: {
  locale: 'zh' | 'en';
  text: string;
  lines?: number;
  testId?: string;
  className?: string;
  textClassName?: string;
}) {
  const copy = sourceCopy(locale);
  const id = useId();
  const ref = useRef<HTMLParagraphElement>(null);
  const displayText = text.trim();
  const [expanded, setExpanded] = useState(false);
  const [collapsible, setCollapsible] = useState(false);
  const clamped = collapsible && !expanded;
  const clampedRef = useRef(clamped);
  clampedRef.current = clamped;

  useLayoutEffect(() => {
    setExpanded(false);
    setCollapsible(false);
    const element = ref.current;
    if (!element || lines <= 0) return;
    let cancelled = false;
    const measure = () => {
      if (cancelled) return;
      if (element.clientWidth <= 0 || element.scrollHeight <= 0) return;
      const nextCollapsible = shouldCollapseProfileTextElement(element, lines, clampedRef.current);
      setCollapsible(nextCollapsible);
      if (!nextCollapsible) {
        setExpanded(false);
      }
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    const fonts = element.ownerDocument?.fonts;
    if (fonts?.ready) {
      void fonts.ready.then(measure);
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [displayText, lines]);

  return <div className="min-w-0">
    <p ref={ref} id={id} data-testid={testId}
      className={`whitespace-pre-wrap break-words ${textClassName} ${className}`.trim()}
      style={clamped ? { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: lines, overflow: 'hidden' } : undefined}>
      {displayText}
    </p>
    {collapsible ? <button type="button" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(value => !value)}
      className="mt-1.5 rounded text-xs font-medium tracking-[0.02em] text-[var(--nimi-status-info-soft-text)] hover:underline focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]">
      {expanded ? copy.readLess : copy.readMore}
    </button> : null}
  </div>;
}

export function characterHero(locale: 'zh' | 'en', name: string, profile: {
  role?: string | null;
  profileLine?: string | null;
  traits: readonly string[];
}) {
  const heroRole = profile.role?.trim() ? sourceStyleLabel(profile.role, locale) : profile.profileLine?.trim() || null;
  const traits = profile.traits.map(value => sourceStyleLabel(value, locale));
  const heroTraits = [...new Set(traits)]
    .filter(trait => trait && trait.length <= 16 && trait !== heroRole && trait !== name.trim())
    .slice(0, 4);
  return { heroRole, heroTraits };
}

export function characterAbout(options: {
  narrative?: string | null; entitySummary?: string | null; summary?: string | null;
  role?: string | null; profileLine?: string | null; disposition?: string | null;
}) {
  const intro = options.narrative?.trim() || options.entitySummary?.trim() || options.summary?.trim();
  const headerLine = options.role?.trim() || options.profileLine?.trim();
  const disposition = options.disposition?.trim();
  return {
    introduction: intro === headerLine ? null : intro,
    disposition: disposition === intro ? null : disposition,
  };
}

export function characterProfileSpecs(profile: {
  ageDescription?: string | null;
  speciesDescription?: string | null;
  bodyDescription?: string | null;
  lifeStageDescription?: string | null;
  interaction?: { tone?: string | null; cadence?: string | null } | null;
}) {
  const age = profile.ageDescription?.trim();
  const species = profile.speciesDescription?.trim();
  const identitySpecs: Array<{ key: 'age' | 'species'; text: string }> = [];
  if (age) identitySpecs.push({ key: 'age', text: age });
  if (species && species !== age) identitySpecs.push({ key: 'species', text: species });
  const appearanceDetails = [...new Set([
    profile.bodyDescription,
    profile.lifeStageDescription !== profile.ageDescription ? profile.lifeStageDescription : null,
    profile.interaction?.tone,
    profile.interaction?.cadence,
  ].map(value => value?.trim()).filter((value): value is string => Boolean(value)))];
  return identitySpecs.length || appearanceDetails.length ? { identitySpecs, appearanceDetails } : null;
}

export function CharacterProfileSpecsCard({ locale, specs, inlineAppearance = false }: {
  locale: 'zh' | 'en';
  specs: NonNullable<ReturnType<typeof characterProfileSpecs>>;
  inlineAppearance?: boolean;
}) {
  const copy = sourceCopy(locale);
  const { identitySpecs, appearanceDetails } = specs;
  return (
    <section
      data-testid="world-character-profile-specs"
      className="char-folio-section min-w-0"
    >
      <h2 className={DOSSIER_SECTION_HEADING_CLASS}>
        {copy.profileDetailsTitle}
      </h2>

      {identitySpecs.length ? (
        <dl className="mt-3 grid gap-3.5">
          {identitySpecs.map((item) => (
            <div key={item.key} className="min-w-0">
              <dt className={DOSSIER_FIELD_LABEL_CLASS}>
                {item.key === 'age'
                  ? copy.profileIdentityField
                  : copy.profileSpeciesField}
              </dt>
              <dd className="mt-1">
                <CharacterProfileText locale={locale} text={item.text} lines={3} textClassName={DOSSIER_BODY_TEXT_CLASS} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {appearanceDetails.length ? (
        <div className={identitySpecs.length ? 'mt-4 border-t border-[color-mix(in_srgb,var(--nimi-border-subtle)_70%,transparent)] pt-3.5' : 'mt-3'}>
          <CharacterAppearance locale={locale} details={appearanceDetails} inline={inlineAppearance} />
        </div>
      ) : null}
    </section>
  );
}

function CharacterAppearance({ locale, details, inline }: { locale: 'zh' | 'en'; details: string[]; inline: boolean }) {
  const title = sourceCopy(locale).appearanceVoiceTitle;
  const content = <div className="mt-2 grid gap-2">
    {details.map(text => <CharacterProfileText locale={locale} key={text} text={text} lines={inline ? 0 : 4} textClassName={DOSSIER_BODY_TEXT_CLASS} />)}
  </div>;
  if (inline) {
    return <section>
      <h3 className={DOSSIER_FIELD_LABEL_CLASS}>{title}</h3>
      {content}
    </section>;
  }
  return <details data-testid="world-character-appearance-disclosure" className="group text-[var(--nimi-text-secondary)]">
    <summary className={`flex w-full cursor-pointer list-none items-center justify-between gap-2 rounded-md py-0.5 ${DOSSIER_FIELD_LABEL_CLASS} transition-colors hover:text-[var(--nimi-text-primary)] group-open:text-[var(--nimi-text-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)] [&::-webkit-details-marker]:hidden`}>
      <span>{title}</span>
      <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--nimi-text-muted)] transition-transform group-open:rotate-180 motion-reduce:transition-none" />
    </summary>
    {content}
  </details>;
}
