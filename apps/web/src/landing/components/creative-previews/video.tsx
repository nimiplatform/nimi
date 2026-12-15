import { useEffect, useState } from 'react';
import { Folder, Image, Link2, Pause, Play, Plus, Scissors, Trash2, Type, Unlink } from 'lucide-react';
import { Workspace, type PreviewProps } from './workspace.js';

const images = ['/demo/storybook/train.jpg', '/demo/storybook/harbor.jpg', '/demo/storybook/garden.jpg'];

export function OpenCut({ zh }: PreviewProps) {
  const [clips, setClips] = useState([{ media: 0, seconds: 4 }, { media: 1, seconds: 4 }]);
  const [time, setTime] = useState(2);
  const [playing, setPlaying] = useState(false);
  const [text, setText] = useState(false);
  const [title, setTitle] = useState(zh ? '去看海' : 'To the coast');
  const names = zh ? ['列车', '港湾', '花园'] : ['Train', 'Harbor', 'Garden'];
  let total = 0;
  const timeline = clips.map(clip => {
    const start = total;
    total += clip.seconds;
    return { ...clip, start };
  });
  const active = time === total ? timeline.length - 1 : timeline.findIndex(clip => time < clip.start + clip.seconds);
  const current = timeline[active]!;
  const offset = time - current.start;

  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => {
      if (time + 1 >= total) setPlaying(false);
      setTime(time + 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [playing, time, total]);

  function seek(second: number) {
    setPlaying(false);
    setTime(second);
  }

  function split() {
    const { media, seconds } = current;
    const next = [...clips];
    next.splice(active, 1, { media, seconds: offset }, { media, seconds: seconds - offset });
    setClips(next);
    seek(time);
  }

  return (
    <Workspace kind="opencut" name="OpenCut" zh={zh} note={zh ? '静帧剪辑' : 'Still-image timeline'}>
      <div className="cr-cut">
        <aside>
          <div className="cr-row">
            <button type="button" aria-pressed={!text} onClick={() => setText(false)}><Folder size={15} />{zh ? '媒体' : 'Media'}</button>
            <button type="button" aria-pressed={text} onClick={() => setText(true)}><Type size={15} />{zh ? '文本' : 'Text'}</button>
          </div>
          {text ? <label>{zh ? '影片标题' : 'Video title'}
            <input type="text" value={title} maxLength={44} onChange={e => setTitle(e.target.value)} />
          </label> : (
            <div className="cr-assets">
              {images.map((src, i) => (
                <button type="button" key={src} onClick={() => {
                  setClips([...clips, { media: i, seconds: 4 }]);
                  seek(total);
                }}>
                  <img src={src} alt="" /><span><Plus size={13} /> {names[i]}</span>
                </button>
              ))}
            </div>
          )}
        </aside>
        <section className="cr-monitor">
          <figure>
            <img src={images[current.media]} alt={names[current.media]} />
            <figcaption>{title}</figcaption>
          </figure>
          <div className="cr-row">
            <button type="button" aria-label={playing ? (zh ? '暂停' : 'Pause') : (zh ? '播放' : 'Play')}
              onClick={() => {if (time === total) setTime(0); setPlaying(!playing);}}>
              {playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <output>{time}s / {total}s</output>
          </div>
        </section>
        <section className="cr-timeline">
          <div className="cr-row">
            <button type="button" disabled={!offset || time === total} onClick={split}>
              <Scissors size={15} />{zh ? '分割' : 'Split'}
            </button>
            <button type="button" disabled={clips.length === 1} onClick={() => {
              const next = timeline[active + 1] ? current.start : timeline[active - 1]!.start;
              setClips(clips.filter((_, i) => i !== active));
              seek(next);
            }}>
              <Trash2 size={15} />{zh ? '删除片段' : 'Delete clip'}
            </button>
            <small>{zh ? `${clips.length} 个片段` : `${clips.length} clips`}</small>
          </div>
          <div className="cr-track-scroll">
            <div style={{ minWidth: total * 28 }}>
              <input type="range" aria-label={zh ? '播放位置' : 'Playhead'} min={0} max={total}
                value={time} onChange={e => seek(Number(e.target.value))} />
              <div className="cr-track">
                {timeline.map(({ media, seconds, start }, i) => (
                  <button type="button" key={start} aria-pressed={i === active} onClick={() => seek(start)}
                    aria-label={`${names[media]} · ${start}–${start + seconds}s`}
                    style={{flex: seconds, backgroundImage: `url(${images[media]})`}}>
                    <span>{seconds}s</span>
                  </button>
                ))}
                <i style={{left: (100 * time / total) + '%'}} />
              </div>
            </div>
          </div>
        </section>
      </div>
    </Workspace>
  );
}

export function Toonflow({ zh }: PreviewProps) {
  const [shots, setShots] = useState([
    { text: zh ? '远景。列车穿过山谷，云层慢慢散开。' : 'Wide shot. A train enters the valley as the clouds part.', image: 0 },
  ]);
  const [active, setActive] = useState(0);
  const shot = shots[active]!;
  const names = zh ? ['列车', '港湾', '花园'] : ['Train', 'Harbor', 'Garden'];
  function edit(patch: Partial<typeof shot>) {
    setShots(shots.map((item, i) => i === active ? { ...item, ...patch } : item));
  }
  return (
    <Workspace kind="toonflow-app" name="Toonflow" zh={zh} note={zh ? '编辑分镜与参考图' : 'Storyboard and references'}>
      <div className="cr-toon">
        <div className="cr-row">
          {shots.map((item, i) => <button type="button" key={i} aria-pressed={active === i}
            onClick={() => setActive(i)}>{zh ? '镜头' : 'Shot'} {i + 1}</button>)}
          <button type="button" className="cr-primary" onClick={() => {
            setShots([...shots, {text: '', image: -1}]);
            setActive(shots.length);
          }}>
            <Plus size={14} />{zh ? '添加文本节点' : 'Add text node'}
          </button>
        </div>
        <div className="cr-nodes">
          <section>
            <h3><Type size={15} />{zh ? '文本' : 'Text'} · {active + 1}</h3>
            <textarea rows={5} aria-label={zh ? '镜头描述' : 'Shot description'} value={shot.text}
              placeholder={zh ? '描述这一镜的景别和动作…' : 'Describe the framing and action…'}
              onChange={e => edit({ text: e.target.value })} />
          </section>
          {shot.image === -1 ? (
            <button type="button" onClick={() => edit({image: active % images.length})}>
              <Plus size={15} />{zh ? '关联图像节点' : 'Link image node'}
            </button>
          ) : (
            <>
              <span className="cr-link"><Link2 size={16} /></span>
              <section>
                <h3><Image size={15} />{zh ? '图像' : 'Image'}
                  <button type="button" aria-label={zh ? '取消关联' : 'Unlink image'} onClick={() => edit({image: -1})}>
                    <Unlink size={14} />
                  </button>
                </h3>
                <img src={images[shot.image]} alt={names[shot.image]} />
                <select value={shot.image} aria-label={zh ? '选择参考图' : 'Choose reference'}
                  onChange={e => edit({image: Number(e.target.value)})}>
                  {names.map((label, i) => <option value={i} key={label}>{label}</option>)}
                </select>
              </section>
            </>
          )}
        </div>
      </div>
    </Workspace>
  );
}
