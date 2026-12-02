import {
  DocumentLayoutResult, DocumentOcrResult, DocumentRegionRole,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai.js';
import { assertExactProjectionKeys, localAppProjectionError } from './local-app-runtime-platform-validation.js';

type Page = Readonly<{ imageArtifactId: string; width: number; height: number }>;
type DocumentBox = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;
type Region = Readonly<{ role: string; box: DocumentBox; confidence: number }>;
type Point = Readonly<{ x: number; y: number }>;
type WordQuad = Readonly<{ topLeft: Point; topRight: Point; bottomRight: Point; bottomLeft: Point }>;
type Word = Readonly<{ text: string; box: DocumentBox; blockIndex: number; lineIndex: number; quad?: WordQuad; confidence?: number }>;
const utf8 = new TextEncoder();
export type NimiDocumentLayout = Page & { readonly regions: readonly Region[] };
export type NimiDocumentOcr = Page & { readonly words: readonly Word[] };

function uint(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffffffff) localAppProjectionError(label);
  return value;
}
function unit(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) localAppProjectionError('document coordinate or confidence');
  return value;
}
function box(value: unknown): DocumentBox {
  assertExactProjectionKeys(value, ['x1','y1','x2','y2'], 'document box');
  const x1 = unit(value.x1), y1 = unit(value.y1), x2 = unit(value.x2), y2 = unit(value.y2);
  if (x1 >= x2 || y1 >= y2) localAppProjectionError('empty document box');
  return Object.freeze({ x1, y1, x2, y2 });
}
function page(value: Record<string, unknown>): Page {
  if (typeof value.imageArtifactId !== 'string' || !value.imageArtifactId.trim() || value.imageArtifactId.trim() !== value.imageArtifactId || utf8.encode(value.imageArtifactId).length > 128) localAppProjectionError('document image identity');
  const width = uint(value.width, 'document width'), height = uint(value.height, 'document height');
  if (!width || !height) localAppProjectionError('document image dimensions');
  return { imageArtifactId: value.imageArtifactId, width, height };
}

export function parseNimiDocumentLayout(value: unknown): NimiDocumentLayout {
  assertExactProjectionKeys(value, ['imageArtifactId','width','height','regions'], 'document layout');
  if (!Array.isArray(value.regions) || value.regions.length > 8192) localAppProjectionError('document regions');
  const regions = value.regions.map((r: unknown) => {
    assertExactProjectionKeys(r, ['role','box','confidence'], 'document region');
    if (typeof r.role !== 'string' || !r.role.startsWith('DOCUMENT_REGION_ROLE_')) localAppProjectionError('document role');
    const id = DocumentRegionRole[r.role.slice('DOCUMENT_REGION_ROLE_'.length) as keyof typeof DocumentRegionRole];
    if (typeof id !== 'number' || id === DocumentRegionRole.UNSPECIFIED) localAppProjectionError('document role');
    return Object.freeze({ role: r.role, box: box(r.box), confidence: unit(r.confidence) });
  });
  return Object.freeze({ ...page(value), regions: Object.freeze(regions) });
}

function wordQuad(value: unknown): WordQuad {
  assertExactProjectionKeys(value, ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'], 'OCR quad');
  const points = [value.topLeft, value.topRight, value.bottomRight, value.bottomLeft].map(raw => {
    assertExactProjectionKeys(raw, ['x', 'y'], 'OCR quad point');
    return Object.freeze({ x: unit(raw.x), y: unit(raw.y) });
  });
  for (let i = 0; i < 4; i++) {
    const a = points[i]!, b = points[(i + 1) % 4]!, c = points[(i + 2) % 4]!;
    if ((b.x - a.x) * (c.y - b.y) <= (b.y - a.y) * (c.x - b.x)) localAppProjectionError('OCR quad winding');
  }
  return Object.freeze({ topLeft: points[0]!, topRight: points[1]!, bottomRight: points[2]!, bottomLeft: points[3]! });
}

export function parseNimiDocumentOcr(value: unknown): NimiDocumentOcr {
  assertExactProjectionKeys(value, ['imageArtifactId','width','height','words'], 'document OCR');
  if (!Array.isArray(value.words) || value.words.length > 32768) localAppProjectionError('document OCR words');
  const words = value.words.map((w: unknown) => {
    const fields = ['text', 'box', 'blockIndex', 'lineIndex'];
    if (w && typeof w === 'object') {
      if ('quad' in w) fields.push('quad');
      if ('confidence' in w) fields.push('confidence');
    }
    assertExactProjectionKeys(w, fields, 'document OCR word');
    if (typeof w.text !== 'string' || !w.text.trim() || utf8.encode(w.text).length > 8192) localAppProjectionError('document OCR text');
    return Object.freeze({ text: w.text, box: box(w.box), blockIndex: uint(w.blockIndex,'document block'), lineIndex: uint(w.lineIndex,'document line'),
      ...(w.quad === undefined ? {} : { quad: wordQuad(w.quad) }),
      ...(w.confidence === undefined ? {} : { confidence: unit(w.confidence) }),
    });
  });
  return Object.freeze({ ...page(value), words: Object.freeze(words) });
}

export function fromRuntimeLayout(value: DocumentLayoutResult) {
  return parseNimiDocumentLayout({ ...value, regions: value.regions.map(r => ({
    role: 'DOCUMENT_REGION_ROLE_' + DocumentRegionRole[r.role], box: r.box, confidence: r.confidence,
  })) });
}

export function toRuntimeLayout(value: NimiDocumentLayout): DocumentLayoutResult {
  return { ...value, regions: value.regions.map(r => ({ ...r, role: DocumentRegionRole[r.role.slice('DOCUMENT_REGION_ROLE_'.length) as keyof typeof DocumentRegionRole] })) };
}

export function toRuntimeOcr(value: NimiDocumentOcr): DocumentOcrResult {
  return { ...value, words: value.words.map(w => ({ ...w })) };
}
