import { useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, Circle, FileText, Frame, LayoutTemplate, MonitorPlay, RotateCcw, Square, Type } from 'lucide-react';
import { Workspace, type PreviewProps } from './workspace.js';

export function OpenDesign({ zh }: PreviewProps) {
  const [kind, setKind] = useState(0);
  const [title, setTitle] = useState(zh ? '山海之间的周末' : 'A weekend by the sea');
  const [preview, setPreview] = useState(false);
  const [detail, setDetail] = useState(false);
  const formats = zh ? ['原型', '幻灯片', '文档'] : ['Prototype', 'Slide deck', 'Document'];
  const brief = zh ? '用港口和山间小径的照片，设计一份两日旅行指南。' : 'Create a two-day travel guide with photographs of the harbor and hill paths.';
  const itinerary = zh ? '第一天沿码头散步，第二天从花园出发，沿山脊走到观景台。'
    : 'Walk the pier on day one. On day two, follow the ridge from the garden to the lookout.';
  return (
    <Workspace kind="open-design" name="OpenDesign" zh={zh} note={zh ? '使用预设模板' : 'Uses a preset template'}>
      {preview ? (
        <div className="cr-design-files">
          <aside>
            <button type="button" onClick={() => setPreview(false)}><ArrowLeft size={14} />{zh ? '修改需求' : 'Edit brief'}</button>
            <p>{brief}</p>
            <h3>{zh ? '设计文件' : 'Design files'}</h3>
            <span><FileText size={14} /> {['index.html', 'slides.html', 'guide.html'][kind]}</span>
          </aside>
          <section>
            <article data-format={kind}>
              <img src={detail ? '/demo/storybook/garden.jpg' : '/demo/storybook/harbor.jpg'} alt="" />
              <div>
                <small>{kind === 1 ? (detail ? '02 / 02' : '01 / 02') : (zh ? '旅行手记 · 01' : 'FIELD NOTES · 01')}</small>
                <h2>{kind === 1 && detail ? (zh ? '两日行程' : 'Two days away') : title}</h2>
                {(detail || kind === 2) && <p>{itinerary}</p>}
                {kind !== 2 && <button type="button" onClick={() => setDetail(!detail)}>
                  {kind === 0 ? (detail ? (zh ? '收起行程' : 'Hide route') : (zh ? '查看行程' : 'See route'))
                    : (detail ? (zh ? '上一页' : 'Previous slide') : (zh ? '下一页' : 'Next slide'))}
                  {detail ? <ArrowLeft size={15} /> : <ArrowRight size={15} />}
                </button>}
              </div>
            </article>
          </section>
        </div>
      ) : (
        <div className="cr-design-home">
          <h2>{zh ? '你想创作什么？' : 'What would you like to create?'}</h2>
          <section>
            <p>{brief}</p>
            <label>{zh ? '标题' : 'Title'}
              <input type="text" maxLength={50} value={title} onChange={e => setTitle(e.target.value)} />
            </label>
            <div className="cr-row">
              <b>{formats[kind]}</b>
              <button type="button" className="cr-primary" disabled={!title.trim()} onClick={() => {setPreview(true); setDetail(false);}}>
                {zh ? '运行示例' : 'Run sample'}<ArrowRight size={15} />
              </button>
            </div>
          </section>
          <div className="cr-formats">
            {[LayoutTemplate, MonitorPlay, FileText].map((Icon, i) =>
              <button type="button" key={i} aria-pressed={kind === i} onClick={() => setKind(i)}>
                <Icon size={25} />{formats[i]}
              </button>
            )}
          </div>
        </div>
      )}
    </Workspace>
  );
}

const initialLayers = [
  { fill: '#183a48', size: 84, y: 17, radius: 14 },
  { fill: '#ffbe70', size: 30, y: 28, radius: 50 },
  { fill: '#ffffff', size: 8, y: 66, radius: 0 },
];

export function OpenPencil({ zh }: PreviewProps) {
  const [selected, setSelected] = useState(1);
  const [layers, setLayers] = useState(initialLayers);
  const layer = layers[selected]!;
  const names = zh ? ['底板', '日轮', '标题'] : ['Panel', 'Sun', 'Title'];
  const title = zh ? '日落' : 'DUSK';
  function edit(patch: Partial<typeof layer>) {
    setLayers(layers.map((v, i) => i === selected ? {...v, ...patch} : v));
  }
  return (
    <Workspace kind="open-pencil" name="OpenPencil" zh={zh}>
      <div className="cr-pencil">
        <aside>
          <h3><Frame size={14} /> {zh ? '画板 1' : 'Frame 1'}</h3>
          <h3>{zh ? '图层' : 'Layers'}</h3>
          {[Square, Circle, Type].map((Icon, i) =>
            <button type="button" key={i} aria-pressed={selected === i} onClick={() => setSelected(i)}>
              <Icon size={14} />{names[i]}
            </button>
          )}
        </aside>
        <section>
          <div className="cr-artboard">
            {layers.map((item, i) =>
              <button type="button" key={i} aria-label={names[i]} data-selected={i === selected}
                onClick={() => setSelected(i)} style={{
                  top: item.y + '%',
                  ...(i === 2 ? {color: item.fill, fontSize: item.size + 'cqi'} :
                    {background: item.fill, width: item.size + '%', height: (i === 0 ? 68 : item.size) + '%', borderRadius: item.radius + '%'}),
                }}>
                {i === 2 && title}
              </button>
            )}
          </div>
        </section>
        <aside>
          <h3>{zh ? '设计' : 'Design'}<ChevronRight size={13} />{names[selected]}</h3>
          <label>{zh ? '填充' : 'Fill'}
            <span className="cr-row"><input type="color" value={layer.fill} onChange={e => edit({fill: e.target.value})} />{layer.fill}</span>
          </label>
          <label>
            {selected === 2 ? (zh ? '字号' : 'Font size') : (zh ? '宽度' : 'Width')} · {layer.size}%
            <input type="range" min={[52, 12, 4][selected]} max={[100, 54, 16][selected]}
              value={layer.size} onChange={e => edit({size: Number(e.target.value)})} />
          </label>
          <label>Y · {layer.y}%
            <input type="range" min={0} max={[32, 46, 79][selected]} value={layer.y} onChange={e => edit({y: Number(e.target.value)})} />
          </label>
          {selected !== 2 && <label>{zh ? '圆角' : 'Radius'} · {layer.radius}%
            <input type="range" min={0} max={50} value={layer.radius} onChange={e => edit({radius: Number(e.target.value)})} />
          </label>}
          <button type="button" onClick={() => edit(initialLayers[selected]!)}>
            <RotateCcw size={14} />{zh ? '重置图层' : 'Reset layer'}
          </button>
        </aside>
      </div>
    </Workspace>
  );
}
