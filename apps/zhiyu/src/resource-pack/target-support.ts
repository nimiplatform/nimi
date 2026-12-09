export const ZHIYU_RESOURCE_PACK_SCHEMA_VERSION = 1 as const;
export const ZHIYU_RESOURCE_PACK_TARGET_ID = 'zhiyu-experience-surface' as const;
export const ZHIYU_RESOURCE_PACK_TARGET_VERSION = 1 as const;
export const ZHIYU_RESOURCE_PACK_MANIFEST_PATH = 'manifest.json' as const;

export const ZHIYU_RESOURCE_PACK_ZONES = [
  'surface',
] as const;

export const ZHIYU_RESOURCE_PACK_LIMITS = Object.freeze({
  archiveBytes: 2 * 1024 * 1024,
  expandedBytes: 8 * 1024 * 1024,
  entryCount: 32,
  manifestBytes: 32 * 1024,
  styleBytes: 128 * 1024,
  resourceCount: 24,
  resourceBytes: 4 * 1024 * 1024,
});

export const layoutProperties: readonly string[] = [
  'align-content',
  'align-items',
  'align-self',
  'column-gap',
  'display',
  'flex-direction',
  'flex-wrap',
  'gap',
  'grid-auto-flow',
  'grid-template-columns',
  'grid-template-rows',
  'justify-content',
  'justify-items',
  'justify-self',
  'max-width',
  'min-width',
  'padding',
  'padding-block',
  'padding-bottom',
  'padding-inline',
  'padding-left',
  'padding-right',
  'padding-top',
  'row-gap',
  'width',
];
export const visualProperties: readonly string[] = [
  'background-color',
  'background-image',
  'background-position',
  'background-repeat',
  'background-size',
  'border',
  'border-bottom',
  'border-color',
  'border-left',
  'border-radius',
  'border-right',
  'border-style',
  'border-top',
  'border-width',
  'box-shadow',
  'color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'letter-spacing',
  'line-height',
  'text-align',
];
export const alignmentValues: readonly string[] = [
  'baseline',
  'center',
  'end',
  'flex-end',
  'flex-start',
  'space-around',
  'space-between',
  'space-evenly',
  'start',
  'stretch',
];
export const forbiddenValueFragments = [
  'attr(',
  'behavior:',
  'expression(',
  'javascript:',
  'var(',
  'vh',
  'vmax',
  'vmin',
  'vw',
];
