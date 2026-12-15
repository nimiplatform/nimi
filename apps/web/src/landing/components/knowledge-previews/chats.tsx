import { useState } from 'react';
import {
  ArrowLeft, ArrowUp, Bot, Check, ChevronRight, MessageCircle, MessagesSquare,
  Plus, Search, Theater, Zap,
} from 'lucide-react';
import { Brand, type PreviewProps } from './shared.js';

export function Chatbox({ t }: PreviewProps) {
  const [copilots, setCopilots] = useState([
    { name: t('Copy editor', '文字编辑'), prompt: t('Tighten the text and flag any changes in meaning.', '精简文字，标出含义发生变化的地方。') },
    { name: t('Travel planner', '旅行规划师'), prompt: t('Plan a walking route with a short break every hour.', '规划步行路线，每小时安排一次短暂休息。') },
    { name: t('Study coach', '学习教练'), prompt: t('Ask me one question at a time to check what I remember.', '一次问一个问题，帮助我复习学过的内容。') },
  ]);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<{ name: string; prompt: string } | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const search = t('Search copilots', '搜索助手');
  const matches = copilots.map((person, index) => ({ ...person, index }))
    .filter(person => `${person.name} ${person.prompt}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="kp-box kp-split">
      <aside className="kp-side">
        <Brand name="Chatbox" icon="chatbox" />
        <button type="button" className="kp-action" onClick={() => { setEditing(null); setDraft({ name: '', prompt: '' }); }}>
          <Plus /> {t('New Copilot', '新建助手')}
        </button>
        <button type="button" aria-pressed={!draft} onClick={() => { setDraft(null); setQuery(''); }}>
          <Bot /> {t('My Copilots', '我的助手')}
        </button>
      </aside>
      <section className="kp-box-list">
        {draft ? (
          <form onSubmit={event => {
            event.preventDefault();
            const item = { name: draft.name.trim(), prompt: draft.prompt.trim() };
            setCopilots(editing === null ? [item, ...copilots] : copilots.map((old, i) => i === editing ? item : old));
            setQuery('');
            setDraft(null);
          }}>
            <h3>{editing === null ? t('New Copilot', '新建助手') : t('Edit Copilot', '编辑助手')}</h3>
            <label>{t('Name', '名称')}
              <input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} maxLength={42} />
            </label>
            <label>{t('System prompt', '系统提示词')}
              <textarea rows={5} value={draft.prompt} onChange={e => setDraft({ ...draft, prompt: e.target.value })} />
            </label>
            <div className="kp-actions">
              <button type="button" onClick={() => setDraft(null)}>{t('Cancel', '取消')}</button>
              <button className="kp-action" type="submit" disabled={!draft.name.trim() || !draft.prompt.trim()}>
                <Check /> {t('Keep in preview', '保留在预览中')}
              </button>
            </div>
          </form>
        ) : (
          <>
            <h3>{t('My Copilots', '我的助手')}</h3>
            <label className="kp-search">
              <Search />
              <input type="search" value={query} aria-label={search} placeholder={search} onChange={e => setQuery(e.target.value)} />
            </label>
            <div className="kp-copilots">
              {matches.map(({ name, prompt, index }) => (
                <button type="button" key={index} onClick={() => { setEditing(index); setDraft({ name, prompt }); }}>
                  <strong><MessageCircle /> {name}</strong>
                  <p>{prompt}</p>
                  <span>{t('Edit', '编辑')} <ChevronRight /></span>
                </button>
              ))}
              {!matches.length && <p role="status">{t('No matching copilots', '没有匹配的助手')}</p>}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

export function NextChat({ t }: PreviewProps) {
  const masks = [
    {
      face: '😸', name: t('Copywriter', '文案写手'),
      role: t('I write short, memorable lines for a campaign.', '我可以为宣传活动写一句好记的文案。'),
      question: t('Give our night market a slogan.', '给夜市写一句口号。'),
      reply: t('Come for the lights. Stay for one more bite.', '循着灯火来，多尝一口再走。'),
    },
    {
      face: '🤖', name: t('Prompt Improvement', '提示词优化'),
      role: t('I turn a rough request into a precise prompt.', '我会帮你把模糊的要求改成具体的指令。'),
      question: t('Improve “write a reading list”.', '改写“列个书单”。'),
      reply: t('Recommend five short novels for a first book club. Include a discussion question for each.', '为第一次读书会推荐五本短篇小说，每本附一个可讨论的问题。'),
    },
    {
      face: '👩‍💼', name: t('Career adviser', '职业顾问'),
      role: t('I help you prepare for interviews.', '我会帮你准备面试。'),
      question: t('How should I introduce a project?', '如何介绍我做过的项目？'),
      reply: t('Start with the problem, explain one decision you made, then share a measurable result.', '先讲遇到的问题，再解释一个关键决策，最后分享可量化的结果。'),
    },
    {
      face: '👾', name: 'GitHub Copilot',
      role: t('I help with programming questions.', '我会回答编程问题。'),
      question: t('How can I sum an array of numbers?', '怎么给数字数组求和？'),
      reply: 'values.reduce((sum, value) => sum + value, 0)',
    },
    {
      face: '📚', name: t('Language detector', '语言检测器'),
      role: t('I identify the language of a sentence.', '我能识别句子的语言。'),
      question: 'Tout commence ici.',
      reply: t('This is French. It means “Everything starts here.”', '这是法语，意思是“一切从这里开始。”'),
    },
    {
      face: '🤖', name: t('New Chat', '新的聊天'),
      role: t('How can I help you?', '有什么可以帮你？'),
      question: t('Give me a five-minute writing exercise.', '给我一个五分钟的写作练习。'),
      reply: t('Describe a familiar room using only sounds and smells. Leave its name out.', '只用声音和气味描述一个熟悉的房间，别说出它的名字。'),
    },
  ];
  const [active, setActive] = useState<number | null>(null);
  const [answered, setAnswered] = useState<number[]>([]);
  const mask = active === null ? null : masks[active];
  const back = t('Pick a Mask', '挑选一个面具');
  return (
    <div className="kp-next kp-split">
      <aside className="kp-side">
        <Brand name="NextChat" icon="nextchat" />
        <button type="button" className="kp-card" onClick={() => setActive(null)}>
          <Theater /> {t('Masks', '面具')}
        </button>
        {answered.map(id => (
          <button type="button" key={id} aria-pressed={id === active} onClick={() => setActive(id)}>
            <MessagesSquare /> {masks[id]!.name}
          </button>
        ))}
      </aside>
      {mask && active !== null ? (
        <section className="kp-col">
          <div className="kp-bar">
            <strong>{mask.face} {mask.name}</strong>
            <button type="button" onClick={() => setActive(null)}><ArrowLeft /> {back}</button>
          </div>
          <div className="kp-thread">
            <div className="kp-next-reply">{mask.role}</div>
            {answered.includes(active) ? (
              <>
                <div className="kp-user">{mask.question}</div>
                <div role="status" className="kp-next-reply">{mask.reply}</div>
              </>
            ) : (
              <button type="button" className="kp-doc" onClick={() => setAnswered([active, ...answered])}>
                {mask.question} <ArrowUp />
              </button>
            )}
          </div>
        </section>
      ) : (
        <section className="kp-masks">
          <div aria-hidden="true" className="kp-faces"><span>😆</span><span>🤖</span><span>👹</span></div>
          <h3>{back}</h3>
          <p>{t('Chat with the Soul behind the Mask', '现在开始，与面具背后的灵魂思维碰撞')}</p>
          <button className="kp-action" type="button" onClick={() => setActive(masks.length - 1)}>
            <Zap /> {t('Just Start', '直接开始')}
          </button>
          <div className="kp-mask-grid">
            {masks.slice(0, -1).map((item, i) => (
              <button type="button" className="kp-card" key={item.name} onClick={() => setActive(i)}>
                <span aria-hidden="true">{item.face}</span>{item.name}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
