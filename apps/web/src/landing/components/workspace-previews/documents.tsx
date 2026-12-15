import { useState } from 'react';
import { ArrowRight, Check, FileText, Languages, LayoutTemplate, SquarePen } from 'lucide-react';

export function Paper({ zh }: { zh: boolean }) {
  const [bilingual, setBilingual] = useState(true);
  const [page, setPage] = useState('1');
  const [opened, setOpened] = useState(false);
  const [target, setTarget] = useState(zh ? 'zh' : 'fr');
  const text = page === '1' ? {
    en: 'The distance around a circle increases in proportion to its radius.',
    zh: '圆的周长与其半径成正比。',
    fr: 'La circonférence d’un cercle est proportionnelle à son rayon.',
  } : {
    en: 'Doubling the radius multiplies the area of a circle by four.',
    zh: '半径增至两倍时，圆的面积增至四倍。',
    fr: 'Quand le rayon double, la surface du cercle quadruple.',
  };
  return <div className="dw-paper">
    <header><Languages size={22} /><b>PDFMathTranslate</b></header>
    <h1>{zh ? '翻译论文' : 'Translate a paper'}</h1>
    <div className="dw-columns">
      <section className="dw-panel">
        <strong><FileText size={16} /> Geometry.pdf · 2 {zh ? '页' : 'pages'}</strong>
        <label>{zh ? '翻译到' : 'Translate into'}<select value={target} onChange={e => setTarget(e.target.value)}>
          <option value="fr">{zh ? '法语' : 'French'}</option><option value="zh">{zh ? '中文' : 'Chinese'}</option>
        </select></label>
        <label>{zh ? '选择页码' : 'Select page'}<select value={page} onChange={e => setPage(e.target.value)}><option>1</option><option>2</option></select></label>
        <label className="dw-check"><input type="checkbox" checked={bilingual} onChange={e => setBilingual(e.target.checked)} />
          {zh ? '双语 PDF · 交替显示原文与译文' : 'Bilingual PDF · alternate source and translation'}</label>
        <button className="chosen" onClick={() => setOpened(!opened)}>{opened ? (zh ? '返回原文' : 'Back to source') : (zh ? '预览示例译文' : 'Preview sample translation')}</button>
      </section>
      <section>{(!opened || bilingual) && <article><small>Geometry · {page}</small><p>{text.en}</p><b>{page === '1' ? 'C = 2πr' : 'A = πr²'}</b></article>}
        {opened && <article><small>{target === 'zh' ? '几何' : 'Géométrie'} · {page}</small><p>{target === 'zh' ? text.zh : text.fr}</p>
          <b>{page === '1' ? 'C = 2πr' : 'A = πr²'}</b></article>}</section>
    </div>
  </div>;
}

export function ReactiveResume({ zh }: { zh: boolean }) {
  const [name, setName] = useState(zh ? '林遥' : 'Yao Lin');
  const [headline, setHeadline] = useState(zh ? '产品设计师' : 'Product designer');
  const [summary, setSummary] = useState(zh ? '专注阅读体验和公共空间的信息设计。' : 'I design reading experiences and wayfinding systems for public spaces.');
  const [experience, setExperience] = useState(zh ? '与六家图书馆合作，设计跨馆检索和借阅流程。' : 'Designed the search and lending experience for six libraries.');
  const [template, setTemplate] = useState(false);
  const [design, setDesign] = useState(false);
  const [color, setColor] = useState('#345469');
  return <div className="dw-resume">
    <header><img width="26" src="/demo/reactive-resume-icon.png" alt="" /><b>Reactive Resume</b> / {name}</header>
    <div className="dw-columns">
      <aside className="dw-panel">
        <div className="dw-row">
          <button aria-pressed={!design} onClick={() => setDesign(false)}><SquarePen size={16} />{zh ? '内容' : 'Content'}</button>
          <button aria-pressed={design} onClick={() => setDesign(true)}><LayoutTemplate size={16} />{zh ? '设计' : 'Design'}</button>
        </div>
        {design ? <>
          <label>{zh ? '模板' : 'Template'}<select value={Number(template)} onChange={e => setTemplate(e.target.value === '1')}>
            <option value={0}>{zh ? '经典' : 'Classic'}</option><option value={1}>{zh ? '居中' : 'Centered'}</option>
          </select></label>
          <label>{zh ? '主题色' : 'Accent'}<input type="color" value={color} onChange={e => setColor(e.target.value)} /></label>
        </> : <>
          <label>{zh ? '姓名' : 'Full name'}<input value={name} onChange={e => setName(e.target.value)} /></label>
          <label>{zh ? '职业标题' : 'Headline'}<input value={headline} onChange={e => setHeadline(e.target.value)} /></label>
          <label>{zh ? '简介' : 'Summary'}<textarea value={summary} onChange={e => setSummary(e.target.value)} /></label>
          <label>{zh ? '经历' : 'Experience'}<textarea rows={4} value={experience} onChange={e => setExperience(e.target.value)} /></label>
        </>}
      </aside>
      <article style={{ textAlign: template ? 'center' : 'left', borderTop: '7px solid ' + color }}>
        <h1 style={{ color }}>{name}</h1><b>{headline}</b><p>{summary}</p><hr />
        <h2 style={{ color }}>{zh ? '经历' : 'Experience'}</h2><b>North Studio · 2023 – 2026</b><p>{experience}</p>
        <h2 style={{ color }}>{zh ? '技能' : 'Skills'}</h2><p>Figma · Sketch · CSS · HTML</p>
      </article>
    </div>
  </div>;
}

export function ResumeMatcher({ zh }: { zh: boolean }) {
  const [job, setJob] = useState(0);
  const [accepted, setAccepted] = useState(false);
  const [board, setBoard] = useState(false);
  const [status, setStatus] = useState(['0', '0']);
  const jobs = zh ? ['产品设计师', '用户研究员'] : ['Product designer', 'UX researcher'];
  const phases = zh ? ['待投递', '已投递', '面试'] : ['Saved', 'Applied', 'Interview'];
  const original = zh ? '参与了图书馆网站的设计和读者访谈。' : 'Worked on the library website design and interviewed readers.';
  const suggestions = zh ? ['结合读者访谈反馈，参与图书馆网站设计。', '访谈图书馆读者，向网站设计团队反馈使用体验。'] :
    ['Contributed to the library website design using feedback from reader interviews.', 'Interviewed library readers and shared usage insights with the website design team.'];
  return <div className="dw-matcher">
    <header><b>RESUME MATCHER</b>
      <button aria-pressed={!board} onClick={() => setBoard(false)}>{zh ? '匹配简历' : 'Tailor resume'}</button>
      <button aria-pressed={board} onClick={() => setBoard(true)}>{zh ? '投递看板' : 'Job tracker'}</button>
    </header>
    <h1>{board ? (zh ? '投递看板' : 'Job tracker') : (zh ? '审阅修改' : 'Review changes')}</h1>
    {board ? <div className="dw-board">{phases.map((phase, i) =>
      <section key={phase}><h2>{phase}</h2>{jobs.map((name, j) => status[j] === String(i) &&
        <div key={name} className="dw-panel"><b>{name}</b><select aria-label={name} value={status[j]}
          onChange={e => setStatus(status.map((s, k) => j === k ? e.target.value : s))}>
          {phases.map((p, k) => <option key={p} value={k}>{p}</option>)}</select></div>)}</section>)}</div> :
      <div className="dw-columns">
        <div className="dw-panel"><h2>01 / {zh ? '目标职位' : 'Target role'}</h2>
          <select aria-label={zh ? '目标职位' : 'Target role'} value={job} onChange={e => { setJob(Number(e.target.value)); setAccepted(false); }}>
            {jobs.map((name, i) => <option key={name} value={i}>{name}</option>)}
          </select>
          <h2>02 / {zh ? '原始简历' : 'Master resume'}</h2><p>{original}</p></div>
        <div className="dw-panel"><h2>03 / {accepted ? (zh ? '定制副本' : 'Tailored copy') : (zh ? '修改建议' : 'Suggested edit')}</h2>
          <p className="dw-plus">{suggestions[job]}</p>
          <button className="chosen" onClick={() => setAccepted(!accepted)}><Check size={15} />{accepted ? (zh ? '撤销修改' : 'Undo change') : (zh ? '采纳到副本' : 'Apply to copy')}</button>
          <button onClick={() => setBoard(true)}>{zh ? '跟踪职位' : 'Track job'}<ArrowRight size={15} /></button>
        </div>
      </div>}
  </div>;
}
