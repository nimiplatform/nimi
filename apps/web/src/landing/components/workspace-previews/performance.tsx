import { useRef, useState } from 'react';
import { ArrowUp, MessageSquare, Pause, RotateCcw, Settings2, Volume2 } from 'lucide-react';

export function Stage({ zh }: { zh: boolean }) {
  const [production, setProduction] = useState(false);
  const [cast, setCast] = useState(0);
  const [live, setLive] = useState(false);
  const [direction, setDirection] = useState('');
  const [message, setMessage] = useState('');
  const [lines, setLines] = useState<string[]>([]);
  const [job, setJob] = useState(0);
  const [drafts, setDrafts] = useState<string[]>([]);
  const actors = zh ? ['禾罐', '佩榆'] : ['Heguan', 'Peiyu'];
  const modes = zh ? ['现场表演', '制作'] : ['Live performance', 'Production'];
  const jobs = zh ? ['角色肖像', '短视频', '配音', '音效'] : ['Character portrait', 'Short video', 'Voice-over', 'Sound effect'];
  return <div className="dw-stage">
    <header><b>Stage</b>{modes.map((name, i) =>
      <button key={name} aria-pressed={production === Boolean(i)} onClick={() => setProduction(Boolean(i))}>{name}</button>)}</header>
    <h1>{modes[Number(production)]}</h1>
    <div className="dw-columns">
      <div>
        <div className="dw-screen">
          <img src={`/demo/explore/emberware-court-character-${cast}.png`} alt={actors[cast]} />
          {live && !production && <span>{actors[cast]} · {zh ? '示例表演' : 'Rehearsal'}</span>}
        </div>
        {!production && <div className="dw-row">
          <button className="chosen" onClick={() => setLive(!live)}>{live ? (zh ? '结束排练' : 'End rehearsal') : (zh ? '开始排练' : 'Rehearse')}</button>
          <span>{zh ? '只播放示例语音，不开启直播。' : 'Sample audio only. No live session.'}</span>
        </div>}
        {live && !production && <audio controls src={`/demo/explore/${cast ? 'peiyu' : 'heguan'}-voice.mp3`} />}
      </div>
      <aside>
        {production ? <>
          <label>{zh ? '制作内容' : 'Make'}<select value={job} onChange={e => setJob(Number(e.target.value))}>
            {jobs.map((label, i) => <option key={label} value={i}>{label}</option>)}</select></label>
          <label>{zh ? '创作要求' : 'Direction'}<textarea value={direction} onChange={e => setDirection(e.target.value)} /></label>
          <button className="chosen" disabled={!direction.trim()} onClick={() => {
            setDrafts([...drafts, jobs[job] + ' · ' + direction]); setDirection('');
          }}>{zh ? '加入制作草稿' : 'Add production draft'}</button>
          {drafts.map((line, i) => <p className="dw-panel" key={i}>{line}</p>)}
        </> : <>
          <h2>{zh ? '演出阵容' : 'Cast'}</h2>
          <label>{zh ? '伙伴' : 'Partner'}<select value={cast} onChange={e => {
            setCast(Number(e.target.value)); setLines([]); setLive(false);
          }}>{actors.map((actor, i) => <option value={i} key={actor}>{actor}</option>)}</select></label>
          <h2>{zh ? '对话' : 'Conversation'}</h2>
          <div aria-live="polite">{lines.map((line, i) => <p key={i}>{line}</p>)}</div>
          <form onSubmit={e => { e.preventDefault(); setLines([...lines, message]); setMessage(''); }}>
            <label>{zh ? '你的台词' : 'Your line'}<textarea value={message} onChange={e => setMessage(e.target.value)} /></label>
            <button disabled={!message.trim()} className="chosen">{zh ? '加入排练' : 'Add to rehearsal'}</button>
          </form>
        </>}
      </aside>
    </div>
  </div>;
}

export function Avatar({ zh }: { zh: boolean }) {
  const [settings, setSettings] = useState(false);
  const [composer, setComposer] = useState(false);
  const [scale, setScale] = useState(85);
  const [draft, setDraft] = useState('');
  const [line, setLine] = useState('');
  const [playing, setPlaying] = useState(false);
  const clip = useRef<HTMLAudioElement>(null);
  return <div className="dw-avatar">
    <img className="dw-figure" src="/story/heguan-cutout-v2.webp" alt={zh ? '禾罐' : 'Heguan'} style={{ height: scale + '%' }} />
    {line && <p className="dw-bubble">{line}</p>}
    <div className="dw-dock">
      {settings && <label>{zh ? '形象大小' : 'Avatar size'} · {scale}%
        <input type="range" min={30} max={100} value={scale} onChange={e => setScale(Number(e.target.value))} /></label>}
      {composer && <form className="dw-row" onSubmit={e => { e.preventDefault(); setLine(draft); setDraft(''); }}>
        <input aria-label={zh ? '对话' : 'Message'} placeholder={zh ? '给禾罐留言…' : 'A note for Heguan…'} value={draft} onChange={e => setDraft(e.target.value)} />
        <button aria-label={zh ? '发送' : 'Send'} disabled={!draft.trim()}><ArrowUp size={17} /></button>
      </form>}
      <div className="dw-row">
        <strong>{zh ? '禾罐 · 形象示例' : 'Heguan · Portrait study'}</strong>
        <audio ref={clip} src="/demo/explore/heguan-voice.mp3" preload="none" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
        <button onClick={() => { if (playing) clip.current?.pause(); else void clip.current?.play(); }}
          aria-label={zh ? '试听声音' : 'Voice sample'}>{playing ? <Pause size={17} /> : <Volume2 size={17} />}</button>
        <button aria-label={zh ? '文字对话' : 'Text chat'} aria-pressed={composer} onClick={() => setComposer(!composer)}><MessageSquare size={17} /></button>
        <button aria-label={zh ? '形象设置' : 'Avatar settings'} aria-pressed={settings} onClick={() => setSettings(!settings)}><Settings2 size={17} /></button>
      </div>
    </div>
  </div>;
}

export function LangCore({ zh }: { zh: boolean }) {
  const [zoom, setZoom] = useState(78);
  const [angle, setAngle] = useState(0);
  const [scene, setScene] = useState(0);
  const [pose, setPose] = useState(0);
  const backgrounds = ['none', 'url(/demo/explore/emberware-court-cover.png)', 'url(/demo/explore/thinink-plains-cover.webp)'];
  return <div className="dw-langcore">
    <header><img width="32" src="/demo/langcore-live2d-studio-icon.png" alt="" />
      <b>{zh ? '语核酱 Studio' : 'LangCore Live2D Studio'}</b><span>{zh ? '独立项目 · 静态角色示例' : 'Independent project · Still portrait'}</span></header>
    <div className="dw-canvas" style={{ backgroundImage: backgrounds[scene] }}>
      <img src="/story/heguan-cutout-v2.webp" alt={zh ? '示例角色' : 'Sample character'}
        style={{ height: zoom + '%', transform: `rotate(${angle}deg) scaleX(${pose ? -1 : 1})` }} />
    </div>
    <aside>
      <h2>{zh ? '舞台设置' : 'Stage controls'}</h2>
      <label>{zh ? '背景' : 'Background'}
        <select value={scene} onChange={e => setScene(Number(e.target.value))}>
          {(zh ? ['纯色', '瓷炭院', '薄墨平原'] : ['Solid', 'Emberware Court', 'Thin Ink Plains']).map((s, i) => <option key={s} value={i}>{s}</option>)}
        </select>
      </label>
      <label>{zh ? '缩放' : 'Zoom'} · {zoom}%<input type="range" min={35} max={150} value={zoom} onChange={e => setZoom(Number(e.target.value))} /></label>
      <label>{zh ? '旋转' : 'Rotation'} · {angle}°<input type="range" min={-30} max={30} value={angle} onChange={e => setAngle(Number(e.target.value))} /></label>
      <button aria-pressed={!!pose} onClick={() => setPose(1 - pose)}>{zh ? '水平镜像' : 'Mirror horizontally'}</button>
      <button onClick={() => { setZoom(78); setAngle(0); setScene(0); setPose(0); }}><RotateCcw size={15} />{zh ? '重置视图' : 'Reset view'}</button>
    </aside>
  </div>;
}
