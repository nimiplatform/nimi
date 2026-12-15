import { useState } from 'react';
import { BookOpen, Check, ChevronRight, Layers, MessagesSquare, RotateCcw } from 'lucide-react';
import { Workspace, type PreviewProps } from './workspace.js';

const portraits = [
  '/demo/explore/meridian-archipelago-character-1.png',
  '/demo/explore/emberware-court-character-1.png',
  '/demo/explore/deepblue-observatories-character-1.png',
  '/demo/explore/prism-city-network-character-0.png',
];

function Reference({ part, index }: { part: number; index: number }) {
  if (part === 2) return <img src={portraits[index]} alt="" />;
  if (part === 1) {
    const colors = ['#395c75', '#af6153', '#597567', '#cf9f5b'];
    return (
      <svg viewBox="0 0 120 144" aria-hidden="true">
        <path d="M45 20L21 30L5 91L23 96L36 60L30 123H90L84 60L97 96L115 91L99 30L75 20Q60 40 45 20Z" fill={colors[index]} />
        <path d="M45 20L60 46L75 20M60 46V123M34 82H86M9 83L25 87M95 87L111 83" fill="none" stroke="#f6e6be" strokeWidth="4" />
      </svg>
    );
  }
  const arms = ['M20 33L31 57L60 43L84 55L92 22', 'M20 38L40 44L60 43L82 38L107 30', 'M23 73L30 44L60 43L84 31L96 5', 'M12 53L35 47L60 43L89 64L70 80'];
  const legs = ['M36 129L41 97L60 76L84 100L94 129', 'M55 129L54 101L60 76L88 81L110 92', 'M16 112L44 111L60 76L83 89L78 127', 'M31 127L39 94L60 76L66 102L73 131'];
  return (
    <svg viewBox="0 0 120 144" aria-hidden="true">
      <path d="M10 136H110" stroke="#bac8c3" />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={legs[index]} stroke="#5a7a76" strokeWidth="12" />
        <path d="M60 44V74" stroke="#425958" strokeWidth="27" />
        <path d={arms[index]} stroke="#84a39c" strokeWidth="10" />
      </g>
      <ellipse cx="60" cy="22" rx="11" ry="14" fill="#425958" />
    </svg>
  );
}

export function Atlas({ zh }: PreviewProps) {
  const [part, setPart] = useState(0);
  const [choice, setChoice] = useState([0, 1, 2]);
  const [sheet, setSheet] = useState(false);
  const [prompt, setPrompt] = useState(zh ? '黄昏的海港，柔和的侧光' : 'A harbor at dusk, soft side light');
  const parts = zh ? ['姿势', '服装', '人像'] : ['Pose', 'Costume', 'Portrait'];
  const options = zh
    ? [['挥手', '平衡', '奔跑', '指路'], ['靛蓝', '砖红', '松绿', '琥珀'], ['罗弥', '佩榆', '蓝厄', '棱七']]
    : [['Wave', 'Balance', 'Run', 'Point'], ['Indigo', 'Brick', 'Pine', 'Amber'], ['Luomi', 'Peiyu', 'Lan E', 'Lengqi']];
  return (
    <Workspace kind="ai-pose-gallery-zh" name={zh ? '角色参考工作台' : 'Pose & Character Atlas'} zh={zh}
      note={zh ? '仅拼合参考图' : 'Reference sheet only'}>
      <div className="cr-atlas">
        <section>
          <h2>{sheet ? (zh ? '参考图对照' : 'Reference sheet') : (zh ? '参考图库' : 'Reference library')}</h2>
          {sheet ? (
            <div className="cr-sheet">
              {choice.map((index, i) => (
                <figure key={i}>
                  <Reference part={i} index={index} />
                  <figcaption>{parts[i]} · {options[i]![index]}</figcaption>
                </figure>
              ))}
              <p>{prompt}</p>
            </div>
          ) : (
            <>
              <div className="cr-row">{parts.map((label, i) =>
                <button key={label} type="button" aria-pressed={i === part} onClick={() => setPart(i)}>{label}</button>
              )}</div>
              <div className="cr-atlas-grid">
                {options[part]!.map((name, index) => (
                  <button type="button" key={name} aria-pressed={index === choice[part]}
                    onClick={() => setChoice(choice.map((v, i) => part === i ? index : v))}>
                    <Reference part={part} index={index} />
                    <span>{name}{index === choice[part] && <Check size={15} />}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </section>
        <aside>
          <h2><Layers size={16} />{zh ? '角色合成台' : 'Character studio'}</h2>
          {parts.map((label, i) => (
            <button type="button" className="cr-slot" key={label} onClick={() => {setPart(i); setSheet(false);}}>
              <Reference part={i} index={choice[i]!} />
              <span>{label}</span><b>{options[i]![choice[i]!]}</b><ChevronRight size={14} />
            </button>
          ))}
          <label>{zh ? '生成提示词' : 'Image prompt'}
            <textarea rows={3} value={prompt} onChange={e => setPrompt(e.target.value)} />
          </label>
          <button type="button" className="cr-primary" onClick={() => setSheet(!sheet)}>
            {sheet ? (zh ? '返回图库' : 'Back to library') : (zh ? '预览参考图' : 'Preview sheet')}
          </button>
        </aside>
      </div>
    </Workspace>
  );
}

export function Airi({ zh }: PreviewProps) {
  const [selected, setSelected] = useState(0);
  const [history, setHistory] = useState<number[][]>([[], []]);
  const partners = [
    {name: zh ? '罗弥' : 'Luomi', world: 'meridian-archipelago',
      hello: zh ? '你来得正好，船快靠岸了。' : 'Just in time. The boat is almost here.',
      replies: zh ? ['桅杆边那面蓝旗，看见了吗？那是我家的船。', '来码头帮我系缆绳吧，等潮退了再去逛集市。']
        : ['See the blue pennant on that mast? That’s my family’s boat.', 'Help me tie up the boat. We can see the market at low tide.']},
    {name: zh ? '佩榆' : 'Peiyu', world: 'emberware-court',
      hello: zh ? '坐吧，我刚翻到一页旧账。' : 'Have a seat. I just found a page from an old ledger.',
      replies: zh ? ['是第一窑青瓷的记录，旁边还画着一只小猫。', '来帮我把这页摹下来吧，纸已经很脆了。']
        : ['It’s a record of our first celadon firing, with a tiny cat sketched in the margin.', 'Help me trace this page. The paper has grown brittle.']},
  ];
  const partner = partners[selected]!;
  const prompts = zh ? ['给我讲讲吧', '我能帮忙吗？'] : ['Tell me more', 'Can I help?'];
  const messages = history[selected]!;
  function update(next: number[]) {
    setHistory(history.map((turns, i) => i === selected ? next : turns));
  }
  return (
    <Workspace kind="airi" name="AIRI" zh={zh} note={zh ? '静态肖像与预设对话' : 'Still portraits and scripted replies'}>
      <div className="cr-airi-stage">
        <aside>{partners.map((p, i) =>
          <button type="button" key={p.name} onClick={() => setSelected(i)} aria-pressed={selected === i}>
            <img src={portraits[i]} alt={p.name} />
          </button>
        )}</aside>
        <section className="cr-chat">
          <h2><MessagesSquare size={16} />{partner.name}</h2>
          <div aria-live="polite">
            <p>{partner.hello}</p>
            {messages.map(i => <div key={i}><p className="cr-mine">{prompts[i]}</p><p>{partner.replies[i]}</p></div>)}
          </div>
          <div className="cr-row">
            {prompts.map((q, i) => !messages.includes(i) &&
              <button type="button" key={q} onClick={() => update([...messages, i])}>{q}</button>
            )}
            {messages.length > 0 && <button type="button" onClick={() => update([])} aria-label={zh ? '重新对话' : 'Restart conversation'}><RotateCcw size={15} /></button>}
          </div>
        </section>
        <figure style={{backgroundImage: `url(/demo/explore/${partner.world}-cover.${selected ? 'png' : 'webp'})`}}>
          <img src={portraits[selected]} alt={partner.name} />
          <figcaption>{partner.name}</figcaption>
        </figure>
      </div>
    </Workspace>
  );
}

export function Shinsekai({ zh }: PreviewProps) {
  const [step, setStep] = useState(0);
  const [chapter, setChapter] = useState(0);
  const [cast, setCast] = useState(true);
  const [stage, setStage] = useState(false);
  const steps = zh ? ['选择文档', '角色绑定', '剧场设置'] : ['Select document', 'Cast & bindings', 'Theater settings'];
  const chapters = zh ? ['渡口的来信', '花园里的约定'] : ['A letter at the pier', 'The garden promise'];
  const lines = zh ? ['我在潮水退去前收到了你的信。', '明年这个时候，我们再来这里吧。']
    : ['Your letter reached me before the tide went out.', 'Let’s come back here this time next year.'];
  const title = zh ? '潮汐信笺' : 'Letters at low tide';
  const role = zh ? '摆渡人' : 'Ferryman';
  return (
    <Workspace kind="shinsekai" name="Shinsekai" zh={zh} note={zh ? '仅预览章节' : 'Chapter preview only'}>
      <div className="cr-novel">
        <h2><BookOpen size={19} />{zh ? '小说剧场' : 'Novel Theater'}</h2>
        <div className="cr-row">
          {steps.map((label, i) => <button type="button" key={label} aria-pressed={step === i}
            onClick={() => {setStep(i); setStage(false);}}>{i + 1}. {label}</button>)}
        </div>
        {stage ? (
          <section className="cr-stage" style={{backgroundImage: `url(/demo/storybook/${chapter ? 'garden' : 'harbor'}.jpg)`}}>
            <p>{cast && <img src={portraits[0]} alt={zh ? '罗弥' : 'Luomi'} />}<span><b>{role}</b><br />{lines[chapter]}</span></p>
          </section>
        ) : (
          <section>
            <h3>{title}</h3>
            {step === 0 && <>
              <p>{zh ? '已导入文档 · 2 章' : 'Imported document · 2 chapters'}</p>
              {chapters.map((label, i) => <button key={label} type="button" aria-pressed={chapter === i}
                onClick={() => setChapter(i)}>{i + 1}. {label}</button>)}
              <p>“{lines[chapter]}”</p>
            </>}
            {step === 1 && <>
              <p>{zh ? '为小说人物绑定角色，或用纯文本显示对白。' : 'Bind a character to this role or use plain text dialogue.'}</p>
              <label className="cr-row"><img src={portraits[0]} alt="" />{role}
                <select value={cast ? 'portrait' : 'text'} onChange={e => setCast(e.target.value === 'portrait')}>
                  <option value="portrait">{zh ? '罗弥' : 'Luomi'}</option>
                  <option value="text">{zh ? '纯文本' : 'Text only'}</option>
                </select>
              </label>
            </>}
            {step === 2 && <>
              <label>{zh ? '起始章节' : 'Starting chapter'}
                <select value={chapter} onChange={e => setChapter(Number(e.target.value))}>
                  {chapters.map((name, i) => <option value={i} key={name}>{name}</option>)}
                </select>
              </label>
              <p>{role} · {cast ? (zh ? '罗弥' : 'Luomi') : (zh ? '纯文本' : 'Text only')}</p>
            </>}
          </section>
        )}
        <button type="button" className="cr-primary" onClick={() => step < 2 ? setStep(step + 1) : setStage(!stage)}>
          {stage ? (zh ? '返回设置' : 'Back to settings') : step < 2 ? (zh ? '下一步' : 'Next') : (zh ? '预览舞台' : 'Preview stage')}
          <ChevronRight size={15} />
        </button>
      </div>
    </Workspace>
  );
}
