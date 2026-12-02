import assert from 'node:assert/strict';
import test from 'node:test';
import { DocumentRegionRole } from '../../core-generated/runtime-protobuf/runtime/v1/ai.js';
import { fromRuntimeLayout, parseNimiDocumentLayout, parseNimiDocumentOcr, toRuntimeLayout, toRuntimeOcr } from './local-app-document-pages.js';

test('classified formulas round-trip with confidence and frame geometry', () => {
  const box = { x1: 0.1, y1: 0.2, x2: 0.6, y2: 0.4 };
  const wire = { imageArtifactId: 'p2', width: 800, height: 600,
    regions:[{role:DocumentRegionRole.ISOLATED_FORMULA,box,confidence:0.9}] };
  const publicPage=fromRuntimeLayout(wire);
  assert.equal(publicPage.regions[0]?.role,'DOCUMENT_REGION_ROLE_ISOLATED_FORMULA');
  assert.deepEqual(toRuntimeLayout(publicPage),wire);
  assert.throws(()=>parseNimiDocumentLayout({...publicPage,regions:[{...publicPage.regions[0],confidence:NaN}]}));
  assert.throws(()=>parseNimiDocumentLayout({...publicPage,regions:[{...publicPage.regions[0],role:'DOCUMENT_REGION_ROLE_UNKNOWN'}]}));
});

test('OCR retains Unicode, reading order and word grouping',()=>{
  const page={imageArtifactId:'p1',width:600,height:800,words:[
    {text:'测量',blockIndex:0,lineIndex:0,box:{x1:0.1,y1:0.1,x2:0.3,y2:0.2}},
    {text:'42',blockIndex:0,lineIndex:1,box:{x1:0.1,y1:0.3,x2:0.2,y2:0.4}}]};
  assert.deepEqual(toRuntimeOcr(parseNimiDocumentOcr(page)),page);
  assert.throws(()=>parseNimiDocumentOcr({...page,words:[{...page.words[0],text:' '}]}));
  assert.throws(()=>parseNimiDocumentOcr({...page,words:[{...page.words[0],box:{x1:0,y1:0,x2:2,y2:1}}]}));
})

test('OCR preserves rotated corners, orientation and measured confidence', () => {
  const quad = { topLeft: { x: .1, y: .2 }, topRight: { x: .5, y: .1 },
    bottomRight: { x: .53, y: .22 }, bottomLeft: { x: .13, y: .32 } };
  const word = { text: '发票', blockIndex: 1, lineIndex: 2, confidence: 0,
    box: { x1: .1, y1: .1, x2: .53, y2: .32 }, quad };
  const page = { imageArtifactId: 'page', width: 900, height: 480, words: [word] };
  assert.deepEqual(toRuntimeOcr(parseNimiDocumentOcr(page)), page);
  assert.throws(() => parseNimiDocumentOcr({ ...page, words: [{ ...word, text: '字'.repeat(2731) }] }));
  assert.throws(() => parseNimiDocumentOcr({ ...page, words: [{ ...word, quad: { ...quad, topRight: quad.bottomLeft } }] }));
  assert.throws(() => parseNimiDocumentOcr({ ...page, words: [{ ...word, confidence: -0.1 }] }));
});
