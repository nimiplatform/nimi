import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { NimiLocalAppAgentIntroduction } from '@nimiplatform/kit/core/sdk-contract';
import { AgentIntroduction } from '../src/components/agent-introduction.js';
import { agentIntroductionQuestions, agentIntroductionSubtitle } from '../src/agent-introduction.js';
import { useAgentIntroduction } from '../src/runtime/agent-introduction.js';
import { CanonicalTranscriptView } from '../src/components/canonical-transcript-view.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const intro: NimiLocalAppAgentIntroduction = { worldName: '清代', era: 'qing-dynasty', role: '学者', greeting: '與你談談讀書。', referenceImageUrl: 'https://cdn.example.test/full.png', voiceSampleUrl: null, voicePreviewUrl: null, voiceSampleContentHash: null, voiceSampleMimeType: null, voiceSampleDurationSeconds: null, questionTopics: [{kind:'role',text:'学者'},{kind:'work',text:'潛研堂集'}] };

describe('shared Agent introduction', () => {
 it('keeps the empty introduction at the top when a footer arrives', async () => {
  const container = document.createElement('div'); const root = createRoot(container);
  const render = (footer?: React.ReactNode) => <CanonicalTranscriptView messages={[]} activeConversationId="empty" emptyStateContent={<div>Character introduction</div>} footerContent={footer} />;
  try {
   await act(async () => root.render(render()));
   const viewport = container.querySelector<HTMLElement>('[data-canonical-transcript-root]')!;
   Object.defineProperties(viewport,{clientHeight:{value:500,configurable:true},scrollHeight:{value:800,configurable:true}});
   await act(async () => root.render(render(<p>Optional application references</p>)));
   expect(viewport.scrollTop).toBe(0);
  } finally { await act(async () => root.unmount()); }
 });
 it('keeps authored introduction visible while input is unavailable', () => {
  const html = renderToStaticMarkup(<AgentIntroduction introduction={intro} displayName="钱大昕" locale="zh-CN" questionsEnabled={false} onPrefill={() => undefined} />);
  expect(html).toContain('清代 · 学者');
  expect(html).toContain('与你谈谈读书。');
  expect(html).toContain('https://cdn.example.test/full.png');
  expect(html).not.toContain('data-agent-empty-suggestions');
  expect(html).not.toContain('秦代');
 });
 it('does not fabricate missing material and localizes up to two questions', () => {
  const html = renderToStaticMarkup(<AgentIntroduction introduction={null} displayName="Partner" locale="en" questionsEnabled onPrefill={() => undefined} />);
  expect(html).toContain('Start a conversation');
  expect(html).not.toContain('data-agent-empty-character-image');
  expect(agentIntroductionQuestions(intro,'zh-CN')).toHaveLength(2);
  expect(agentIntroductionQuestions(intro,'en')).toEqual(['Introduce yourself', 'Chat with me for a while', 'Tell me an interesting story']);
  expect(agentIntroductionQuestions({...intro, questionTopics:[{kind:'topic',text:'很长的角色性格描述，包含多个分句和背景细节，不应直接拼成一条破冰提问。'}]},'zh')).toEqual(['介绍一下你自己','陪我随便聊聊','给我讲个有趣的故事']);
  expect(agentIntroductionSubtitle({...intro, era:'beijing', worldName:null, role:null},'zh-CN')).toBe('beijing');
  expect(agentIntroductionQuestions({...intro, questionTopics:[{kind:'work',text:'著述线索'},{kind:'topic',text:'association：数据库线索'},{kind:'topic',text:'scene-grounded-greeting'}]},'zh')).toEqual(['介绍一下你自己','陪我随便聊聊','给我讲个有趣的故事']);
  expect(agentIntroductionQuestions({...intro, questionTopics:[{kind:'topic',text:'poetry'}]},'en')).toEqual(['How would you explain poetry?']);
 });
 it('uses a readable setting and never frames style labels as authored titles or questions', () => {
  const card: NimiLocalAppAgentIntroduction = {
    ...intro, worldName: '木桥镇', era: '春天（雨刚停）', role: 'MYSTERIOUS',
    questionTopics: [{ kind: 'role', text: 'MYSTERIOUS' }, { kind: 'topic', text: 'GENTLE' }],
  };
  expect(agentIntroductionSubtitle(card, 'zh')).toBe('木桥镇');
  expect(agentIntroductionQuestions(card, 'zh')).toEqual(['能多讲讲你刚才说的事吗？', '你平时在这里怎么过一天？']);
  expect(agentIntroductionQuestions(card, 'en').join(' ')).not.toMatch(/Gentle|Mysterious/);
  expect(agentIntroductionQuestions({ ...card, questionTopics: [...card.questionTopics, {kind:'work',text:'大桥'}] }, 'zh')).toEqual(['你的《大桥》为什么重要？']);
  expect(agentIntroductionQuestions({ ...card, questionTopics: [{kind:'work',text:'GENTLE'}] }, 'en')).toHaveLength(1);
 });
 it('keeps a missing detail image as a small avatar instead of enlarging the thumbnail', () => {
  const avatarUrl = 'https://cdn.example.test/avatar.png';
  const render = (introduction: NimiLocalAppAgentIntroduction) => renderToStaticMarkup(<AgentIntroduction introduction={introduction} displayName="Partner" avatarUrl={avatarUrl} locale="en" questionsEnabled={false} />);
  const html = render({...intro, referenceImageUrl:null, voicePreviewUrl:'https://cdn.example.test/voice.mp3'});
  expect(html).not.toContain('data-agent-empty-character-image');
  expect(html).toContain('h-14 w-14');
  expect(html.match(/<audio /g)).toHaveLength(1);
  expect(render(intro)).toContain(`src="${intro.referenceImageUrl}"`);
  expect(render(intro)).not.toContain(`src="${avatarUrl}"`);
  const unavailable = renderToStaticMarkup(<AgentIntroduction introduction={null} displayName="Partner" avatarUrl={avatarUrl} locale="en" questionsEnabled={false} unavailable />);
  expect(unavailable).not.toContain('data-agent-empty-character-image');
  expect(unavailable).toContain('h-14 w-14');
 });
 it('falls back to the world name when the era carries a machine identifier', () => {
  const leaked = {...intro, era:'cbdb-yuan-literati-academy-world', worldName:'元代文人书院世界', role:'书画鉴赏家'};
  const html = renderToStaticMarkup(<AgentIntroduction introduction={leaked} displayName="柯九思" locale="zh-CN" questionsEnabled={false} />);
  expect(html).toContain('元代文人书院世界 · 书画鉴赏家');
  expect(html).not.toContain('cbdb-yuan-literati-academy-world');
  expect(agentIntroductionSubtitle(leaked,'en')).toBe('元代文人书院世界 · 书画鉴赏家');
  expect(agentIntroductionSubtitle({...leaked, worldName:'cbdb-yuan-literati-academy-world'},'zh-CN')).toBe('书画鉴赏家');
  expect(agentIntroductionSubtitle({...intro, era:'yuan-dynasty', worldName:null, role:null},'zh-CN')).toBe('元代');
 });
 it('question clicks only prefill the controlled draft', async () => {
  const onPrefill = vi.fn(); const container = document.createElement('div'); const root = createRoot(container);
  try {
   await act(async () => root.render(<AgentIntroduction introduction={intro} displayName="钱大昕" locale="zh" questionsEnabled onPrefill={onPrefill} />));
   await act(async () => container.querySelector<HTMLButtonElement>('[data-agent-empty-suggestions] button')!.click());
   expect(onPrefill).toHaveBeenCalledExactlyOnceWith('你为什么被称为学者？');
  } finally { await act(async () => root.unmount()); }
 });
 it('distinguishes a failed read from absent material without disabling conversation suggestions', () => {
  const html = renderToStaticMarkup(<AgentIntroduction introduction={null} displayName="Partner" locale="zh" questionsEnabled onPrefill={() => undefined} unavailable onRetry={() => undefined} />);
  expect(html).toContain('人物介绍暂时无法加载。');
  expect(html).toContain('重试');
  expect(html).toContain('介绍一下你自己');
 });
 it('ignores late results after switching partners and exposes read failure separately', async () => {
  let resolveFirst!: (value: NimiLocalAppAgentIntroduction) => void;
  const getIntroduction = vi.fn(async ({agentHandle}: {agentHandle:string}) => agentHandle === 'A' ? new Promise<NimiLocalAppAgentIntroduction>(resolve => { resolveFirst = resolve; }) : {...intro, greeting:'B'});
  function Consumer({handle}: {handle:string}) { const value = useAgentIntroduction({agentHandle:handle,getIntroduction}); return <span>{value.introduction?.greeting ?? 'loading'}</span>; }
  const container = document.createElement('div'); const root = createRoot(container);
  try {
   await act(async () => root.render(<Consumer handle="A" />));
   await act(async () => root.render(<Consumer handle="B" />));
   await act(async () => resolveFirst(intro));
   expect(container.textContent).toBe('B');
  } finally { await act(async () => root.unmount()); }
 });
 it('waits for explicit play, supports stop with rewind, and releases audio on unmount', async () => {
  let paused = true;
  const play = vi.spyOn(HTMLMediaElement.prototype,'play').mockImplementation(function(this:HTMLMediaElement) { paused=false; this.dispatchEvent(new Event('play')); return Promise.resolve(); });
  const pause = vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(function(this:HTMLMediaElement) { paused=true; this.dispatchEvent(new Event('pause')); });
  const pausedGetter = vi.spyOn(HTMLMediaElement.prototype,'paused','get').mockImplementation(() => paused);
  const container = document.createElement('div'); const root = createRoot(container);
  try {
   await act(async () => root.render(<AgentIntroduction introduction={{...intro,voicePreviewUrl:'https://cdn.example.test/voice.mp3'}} displayName="钱大昕" locale="zh" questionsEnabled={false} />));
   expect(play).not.toHaveBeenCalled();
   await act(async () => container.querySelector<HTMLButtonElement>('[data-agent-empty-character-voice]')!.click());
   expect(play).toHaveBeenCalledOnce();
   const audio = container.querySelector('audio')!; audio.currentTime=3;
   await act(async () => container.querySelector<HTMLButtonElement>('[data-agent-empty-character-voice]')!.click());
   expect(audio.currentTime).toBe(0); expect(pause).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); play.mockRestore();pause.mockRestore();pausedGetter.mockRestore(); }
 });
});
