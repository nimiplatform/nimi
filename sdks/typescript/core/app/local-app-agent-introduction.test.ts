import test from 'node:test';
import assert from 'node:assert/strict';
import { createNimiLocalAppAgentIntroductionClient, createNimiLocalAppAgentIntroductionRuntimeClient } from './local-app-agent-introduction.js';
import type { NimiLocalAppAgentHandle } from './local-app-agent-selector.js';

const agentHandle = `agent_ref_${'A'.repeat(43)}` as NimiLocalAppAgentHandle;
const value = { worldName: '清代', era: 'qing', role: '学者', greeting: '你好', referenceImageUrl: 'https://cdn.example.test/full.png', voiceSampleUrl: null, voicePreviewUrl: null, voiceSampleContentHash: null, voiceSampleMimeType: null, voiceSampleDurationSeconds: null, questionTopics: [{kind: 'work', text: '潜研堂集'}] };

test('Agent introduction uses the exact handle and preserves optional display facts', async () => {
 const client = createNimiLocalAppAgentIntroductionClient({ getIntroduction: async input => { assert.deepEqual(input, {agentHandle}); return value; } });
 assert.deepEqual(await client.getIntroduction({agentHandle}), value);
 await assert.rejects(() => client.getIntroduction({agentHandle, sourceRef:'private'} as never));
 await assert.rejects(() => client.getIntroduction({agentHandle:'raw-local-agent' as NimiLocalAppAgentHandle}));
});

test('Agent introduction rejects identity leakage, unsafe media and invalid topics or duration', async () => {
 for (const invalid of [ {...value, worldId:'private'}, {...value, referenceImageUrl:'https://cdn.example.test/full?token=secret'}, {...value, voiceSampleUrl:'file:///private/audio'}, {...value, voiceSampleDurationSeconds:3}, {...value, greeting:'x'.repeat(4097)}, {...value, questionTopics:[{kind:'prompt',text:'private'}]}, {...value, questionTopics:[{kind:'topic',text:'ok', sourceId:'private'}]} ]) {
  const client = createNimiLocalAppAgentIntroductionClient({getIntroduction: async () => invalid});
  await assert.rejects(() => client.getIntroduction({agentHandle}));
 }
});

test('Runtime introduction adapter maps only the closed display response', async () => {
 const client = createNimiLocalAppAgentIntroductionRuntimeClient({getLocalAppAgentIntroduction: async input => {
  assert.deepEqual(input,{agentHandle});
  return {introduction: {worldName:'World', questionTopics:[{kind:2,text:'Collected works'}]}};
 }});
 const result = await client.getIntroduction({agentHandle});
 assert.equal(result.greeting,null);
 assert.deepEqual(result.questionTopics,[{kind:'work',text:'Collected works'}]);
});

test('Introduction rejects coerced topic kinds and browser-normalized unsafe media', async () => {
 for (const kind of [['role'], {kind:'role'}, 1, true]) {
  const client=createNimiLocalAppAgentIntroductionClient({getIntroduction:async()=>({...value,questionTopics:[{kind,text:'Scholar'}]})});
  await assert.rejects(()=>client.getIntroduction({agentHandle}));
 }
 for (const url of ['https://localhost./image.png','https://private.internal./audio.mp3','https://127.1/image.png','https://2130706433/image.png','https://0x7f000001/image.png','https://127。0。0。1/image.png','https://cdn.example.test/im\nage.png','https://cdn.example.test/im\u0085age.png',`https://cdn.example.test/${'汉'.repeat(900)}`]) {
  for (const field of ['referenceImageUrl','voiceSampleUrl']) {
   const client=createNimiLocalAppAgentIntroductionClient({getIntroduction:async()=>({...value,[field]:url})});
   await assert.rejects(()=>client.getIntroduction({agentHandle}));
  }
 }
});

test('introduction keeps hash-bound original capabilities separate from playback previews', async () => {
 const hash = 'a'.repeat(64);
 const grant = `${Buffer.from('{}').toString('base64url')}.${'A'.repeat(43)}`;
 const original = (version: string) => `https://assets.example.test/m/voice-1/${hash}/${version}/original.bin?grant=${grant}`;
 const projection = { ...value, voiceSampleUrl: original('v2'), voicePreviewUrl: 'https://assets.example.test/preview.mp3', voiceSampleContentHash: hash, voiceSampleDurationSeconds: 8 };
 const read = (fields: Partial<typeof projection>) => createNimiLocalAppAgentIntroductionClient({
  getIntroduction: async () => ({ ...projection, ...fields }),
 }).getIntroduction({ agentHandle });
 for (const version of ['v2', 'v1', 'v10', 'v' + '9'.repeat(31)]) {
  const voiceSampleUrl = original(version);
  assert.deepEqual(await read({ voiceSampleUrl }), { ...projection, voiceSampleUrl });
 }
 for (const version of ['v', 'v0', 'v02', 'v-1', 'V2', 'v2x', 'v２', 'v' + '9'.repeat(32)]) {
  await assert.rejects(() => read({ voiceSampleUrl: original(version) }), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
 }
 for (const changed of [{ voiceSampleContentHash: 'b'.repeat(64) }, { voicePreviewUrl: original('v2') }, { voiceSampleUrl: original('v2') + '&extra=1' }]) {
  await assert.rejects(() => read(changed), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
 }
 for (const voiceSampleUrl of [
  original('v2').replace('/voice-1/', '//'), original('/v2'), original('v\n2'),
  original('v2').replace('/m/', '//m/'), original('v2').replace('original.bin?', 'original.bin/?'),
  original('v2').replace('assets.example.test', '[::1]'), original('v2').replace('voice-1', 'x'.repeat(129)),
 ]) {
  await assert.rejects(() => read({ voiceSampleUrl }), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
 }
});

test('local partner images and audition never grant original voice or active content', async () => {
  const image = 'data:image/webp;base64,UklGRg==';
  const preview = 'data:audio/mpeg;base64,SUQz';
  const read = (patch: object) => createNimiLocalAppAgentIntroductionClient({
    getIntroduction: async () => ({ ...value, referenceImageUrl: image, voicePreviewUrl: preview, ...patch }),
  }).getIntroduction({ agentHandle });
  const local = await read({});
  assert.equal(local.referenceImageUrl, image);
  assert.equal(local.voicePreviewUrl, preview);
  assert.equal(local.voiceSampleUrl, null);
  for (const patch of [{voiceSampleUrl: preview}, {voicePreviewUrl: image}, {referenceImageUrl: preview},
    {referenceImageUrl: 'data:image/svg+xml;base64,PHN2Zz4='}, {voicePreviewUrl: 'data:audio/wav;base64,QUJDRA=='}]) {
    await assert.rejects(read(patch));
  }
});
