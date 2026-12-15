import { useState } from 'react';
import {
  ArrowRight, BookOpen, Check, FileSearch, FileText, FolderOpen,
  History, NotebookPen, PenLine, Plus, RotateCcw, Sparkles, Star, X,
} from 'lucide-react';
import { Brand, type PreviewProps } from './shared.js';

export function NoteGen({ t }: PreviewProps) {
  const title = t('Garden journal', '花园观察日记');
  const initial = [
    `# ${title}`,
    t('Basil sprouted on the east windowsill after six days. The first leaves are a pale green.', '东窗台的罗勒在第六天发芽了。最初的两片叶子是浅绿色。'),
    t('Move the seedlings into larger pots next week. Keep them away from the midday sun.', '下周给幼苗换大盆。注意避开正午的阳光。'),
  ].join('\n\n');
  const [text, setText] = useState(initial);
  const [preview, setPreview] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const command = /(?:^|\n)\/$/.test(text);
  const content = command ? text.slice(0, -1).trimEnd() : text.trimEnd();
  const summary = content.split('\n')
    .filter(line => line.trim() && !line.startsWith('#'))
    .map(line => line.split(/(?<=[。！？])|(?<=[.!?])\s+/u)[0]).slice(0, 2).join(' ');
  function summarize() {
    setText(content);
    setSuggestion(summary);
  }
  return (
    <div className="kp-note kp-split">
      <aside className="kp-side">
        <Brand icon="note-gen" name="NoteGen" />
        <span><FolderOpen /> {t('Notes', '笔记')}</span>
        <strong><FileText /> {title}.md</strong>
      </aside>
      <section className="kp-note-page">
        <div className="kp-bar">
          <span><NotebookPen /> {title}</span>
          <button type="button" onClick={() => setPreview(!preview)}>
            {preview ? <><PenLine /> {t('Edit', '编辑')}</> : <><BookOpen /> {t('Preview', '预览')}</>}
          </button>
        </div>
        <article>
          {preview ? (
            <div className="kp-prose">
              {content.split('\n').map((line, i) => {
                if (line.startsWith('# ')) return <h3 key={i}>{line.slice(2)}</h3>;
                if (line.startsWith('## ')) return <h4 key={i}>{line.slice(3)}</h4>;
                return line && <p key={i}>{line}</p>;
              })}
            </div>
          ) : (
            <textarea aria-label={t('Markdown note', 'Markdown 笔记')} spellCheck={false} rows={10}
              value={text} onChange={e => { setText(e.target.value); setSuggestion(null); }} />
          )}
          {!suggestion ? (
            <div className={command ? 'kp-command kp-command-open' : 'kp-command'}>
              <button type="button" disabled={!summary} onClick={summarize}><Sparkles /> {t('Summarize', '总结')}</button>
              <small>{command
                ? t('Extract opening sentences', '提取段落首句')
                : t('Try / on a new line or extract the first sentences here.', '在新行输入 /，或点击总结提取段落首句。')}</small>
            </div>
          ) : (
            <div className="kp-suggestion" role="status">
              <h4><Sparkles /> {t('Suggested summary', '摘要建议')}</h4>
              <p>{suggestion}</p>
              <div className="kp-actions">
                <button type="button" onClick={() => setSuggestion(null)}>{t('Dismiss', '忽略')}</button>
                <button type="button" className="kp-action" onClick={() => {
                  setText(`${content}\n\n## ${t('Summary', '摘要')}\n\n${suggestion}`);
                  setSuggestion(null);
                  setPreview(true);
                }}><Check /> {t('Accept', '接受')}</button>
              </div>
            </div>
          )}
        </article>
        <div className="kp-bar">
          <small>Markdown · {text.length} {t('characters', '字符')}</small>
          <button type="button" disabled={text === initial && !suggestion} onClick={() => {
            setText(initial); setSuggestion(null); setPreview(false);
          }}><RotateCcw /> {t('Reset note', '重置笔记')}</button>
        </div>
      </section>
    </div>
  );
}

export function Paperless({ t }: PreviewProps) {
  const supplier = t('Evergreen Stationery', '常青文具');
  const suggested = t('Evergreen Stationery — June supplies', '常青文具 · 六月办公用品');
  const [title, setTitle] = useState('scan-0068.pdf');
  const [date, setDate] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [review, setReview] = useState(false);
  const choices = [t('Invoice', '发票'), t('Office', '办公'), t('Supplies', '耗材')];
  function reset() {
    setTitle('scan-0068.pdf');
    setDate('');
    setTags([]);
    setReview(false);
  }
  return (
    <div className="kp-paper kp-col">
      <div className="kp-bar">
        <Brand icon="paperless-ai" name="Paperless-AI" />
        <strong><FileSearch /> {t('Manual review', '人工审核')}</strong>
      </div>
      <div className="kp-paper-grid">
        <section className="kp-paper-doc">
          <small><FileText /> scan-0068.pdf</small>
          <article>
            <h5>{supplier}</h5>
            <h3>{t('Invoice', '发票')} #068</h3>
            <time>2026-06-16</time>
            <p>{t('Notebooks × 12', '笔记本 × 12')} <b>$36</b></p>
            <p>{t('Ink × 2', '墨水 × 2')} <b>$14</b></p>
            <strong>{t('Total', '合计')} <b>$50</b></strong>
          </article>
        </section>
        <section className="kp-metadata">
          {review ? (
            <div role="status">
              <h4>{t('Archive preview', '归档预览')}</h4>
              <h3>{title}</h3>
              <p>{supplier} · {date || t('Undated', '未注明日期')}</p>
              <p>{tags.length ? tags.join(' · ') : t('No tags', '无标签')}</p>
              <button type="button" className="kp-action" onClick={() => setReview(false)}><PenLine /> {t('Edit', '编辑')}</button>
            </div>
          ) : (
            <>
              <h4>{t('Document details', '文档详情')}</h4>
              <button type="button" className="kp-source" onClick={() => {
                setTitle(suggested); setDate('2026-06-16'); setTags(choices);
              }}><Sparkles /> {t('Use suggested details', '采用建议的文档信息')}</button>
              <label>{t('Title', '标题')}<input value={title} onChange={e => setTitle(e.target.value)} maxLength={128} /></label>
              <label>{t('Document date', '文档日期')}<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
              <h5>{t('Tags', '标签')}</h5>
              <div className="kp-tags">
                {choices.map(tag => (
                  <button type="button" key={tag} aria-pressed={tags.includes(tag)} onClick={() => {
                    setTags(tags.includes(tag) ? tags.filter(item => item !== tag) : [...tags, tag]);
                  }}>{tags.includes(tag) ? <X /> : <Plus />} {tag}</button>
                ))}
              </div>
            </>
          )}
          <div className="kp-actions">
            <button type="button" onClick={reset}><RotateCcw /> {t('Reset', '重置')}</button>
            {!review && <button type="button" className="kp-action" disabled={!title.trim()} onClick={() => setReview(true)}>
              {t('Preview archive entry', '预览归档条目')} <ArrowRight />
            </button>}
          </div>
        </section>
      </div>
    </div>
  );
}

export function PromptOptimizer({ t }: PreviewProps) {
  const templates = [
    {
      label: t('Add detail', '补充细节'),
      lead: t('Write a friendly neighborhood message.', '写一条亲切的邻里群消息。'),
      details: t('Include Saturday at 3 pm, the courtyard, and a request to reply by Friday. Keep it under 60 words.', '写清周六下午三点、社区庭院，提醒周五前回复，控制在 60 字以内。'),
      output: t('Hi neighbors! Join our book club this Saturday at 3 pm in the courtyard. Bring a favorite book and reply by Friday so we can set out enough chairs.', '邻居们好！周六下午三点来社区庭院参加读书会吧。带一本喜欢的书，请周五前回复，方便备座。'),
    },
    {
      label: t('Make concise', '简洁表达'),
      lead: t('Write one sentence for a group chat.', '用一句话写一条群聊邀请。'),
      details: t('Keep only the time, place and RSVP. Use a maximum of 20 words.', '只保留时间、地点和回复要求，控制在 30 字以内。'),
      output: t('Book club this Saturday, 3 pm in the courtyard. Reply by Friday to join!', '周六三点庭院读书会，参加请周五前回复！'),
    },
  ];
  const [template, setTemplate] = useState(0);
  const [optimized, setOptimized] = useState(false);
  const [tested, setTested] = useState(false);
  const [favorite, setFavorite] = useState<number | null>(null);
  const copy = templates[template]!;
  const prompt = t('Write a text inviting my neighbors to a book club this weekend.', '写一条短信，邀请邻居们周末一起参加读书会。');
  const result = [copy.lead, prompt, copy.details].join(t(' ', ''));
  function select(value: number) {
    setTemplate(value); setOptimized(false); setTested(false);
  }
  return (
    <div className="kp-opt kp-col">
      <div className="kp-bar">
        <Brand icon="prompt-optimizer" name="Prompt Optimizer" />
        {favorite !== null && <button type="button" onClick={() => { select(favorite); setOptimized(true); }}>
          <Star fill="currentColor" /> {templates[favorite]!.label}
        </button>}
      </div>
      <div className="kp-opt-grid">
        <section>
          <article>
            <h4><PenLine /> {t('User prompt', '用户提示词')}</h4>
            <p>{prompt}</p>
            <label>{t('Optimization template', '优化模板')}
              <select value={template} onChange={e => select(Number(e.target.value))}>
                {templates.map((option, i) => <option key={option.label} value={i}>{option.label}</option>)}
              </select>
            </label>
            <button type="button" className="kp-action" onClick={() => setOptimized(true)} disabled={optimized}>
              <Sparkles /> {t('Optimize', '优化')}
            </button>
          </article>
          <article>
            <h4><History /> {t('Optimized prompt', '优化后的提示词')}</h4>
            {optimized ? (
              <>
                <p>{result}</p>
                <button type="button" aria-pressed={favorite === template} onClick={() => setFavorite(favorite === template ? null : template)}>
                  <Star fill={favorite === template ? 'currentColor' : 'none'} />
                  {favorite === template ? t('Remove favorite', '取消收藏') : t('Favorite in preview', '在预览中收藏')}
                </button>
              </>
            ) : <small>{t('Choose a template and optimize the invitation.', '选择模板并优化邀请。')}</small>}
          </article>
        </section>
        <article>
          <div className="kp-bar">
            <h4>{t('Compare', '对比测试')}</h4>
            <button type="button" className="kp-action" disabled={!optimized || tested} onClick={() => setTested(true)}>
              {t('Test examples', '测试示例')}
            </button>
          </div>
          <div className="kp-variant">
            <strong>A · {t('Original', '原始版本')}</strong>
            <p>{tested ? t('Hello neighbors! Let’s start a book club this weekend. Who wants to join?', '邻居们好！周末一起办个读书会吧，谁想参加？') : prompt}</p>
          </div>
          <div className="kp-variant">
            <strong>B · {t('Optimized', '优化版本')}</strong>
            <p aria-live="polite">{tested ? copy.output : optimized ? result : t('Waiting for a rewrite', '等待优化结果')}</p>
          </div>
          <small>{tested
            ? t('Sample replies · Compare the time, meeting point and RSVP.', '示例回复 · 比较两版的时间、集合地点和回复方式。')
            : t('Compare both prompts, then test to see sample replies.', '对比两版提示词，点击测试查看示例回复。')}</small>
        </article>
      </div>
    </div>
  );
}
