import { useState } from 'react';
import { Check, Code2, FileCode2, GitCompare, Monitor, Smartphone, Zap } from 'lucide-react';
import { Workspace, type PreviewProps } from './workspace.js';

function escapeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function Bolt({ zh }: PreviewProps) {
  const [view, setView] = useState(0);
  const [build, setBuild] = useState(true);
  const [applied, setApplied] = useState(false);
  const title = zh ? '岛屿周报' : 'Island Weekly';
  const copy = zh ? '每周日随潮汐寄出。' : 'Delivered with the tide every Sunday.';
  const tabs = zh ? ['代码', '差异', '预览'] : ['Code', 'Diff', 'Preview'];
  const tagline = `<p>${copy}</p>`;
  return (
    <Workspace kind="bolt-diy" name="bolt.diy" zh={zh} note={zh ? '只修改此示例' : 'Edits stay in this sample'}>
      <div className="cr-bolt-workbench">
        <aside>
          <div className="cr-row">
            <button type="button" aria-pressed={!build} onClick={() => setBuild(false)}>{zh ? '讨论' : 'Discuss'}</button>
            <button type="button" aria-pressed={build} onClick={() => setBuild(true)}><Zap size={14} />{zh ? '构建' : 'Build'}</button>
          </div>
          <p className="cr-mine">{build ? (zh ? '为周报加一行副标题。' : 'Add a subtitle to the newsletter.')
            : (zh ? '怎样加上副标题？' : 'Where does the subtitle go?')}</p>
          {build ? (
            <section>
              <b><FileCode2 size={15} /> index.html</b>
              <p>{applied ? (zh ? '已在示例中加入副标题。' : 'The sample now includes a subtitle.') : (zh ? '建议添加一行' : 'Proposed addition')}</p>
              <code>+ {tagline}</code>
              <button type="button" className="cr-primary" onClick={() => { setApplied(!applied); setView(2); }}>
                {applied ? (zh ? '撤销修改' : 'Undo change') : (zh ? '批准示例修改' : 'Approve sample edit')}
              </button>
            </section>
          ) : (
            <p>{zh ? '在 index.html 的标题下添加一个段落。切换到构建模式即可查看示例修改。'
              : 'Place a paragraph below the heading in index.html. Switch to Build to review the sample edit.'}</p>
          )}
        </aside>
        <section>
          <div className="cr-row">
            {tabs.map((label, i) => <button key={label} type="button" aria-pressed={view === i} onClick={() => setView(i)}>
              {i === 0 ? <Code2 size={15} /> : i === 1 ? <GitCompare size={15} /> : <Monitor size={15} />}{label}
            </button>)}
          </div>
          {view === 2 ? (
            <div className="cr-bolt-site">
              <small>01 / 52</small><h2>{title}</h2>
              {applied && <p>{copy}</p>}
            </div>
          ) : (
            <div className="cr-bolt-code">
              <b><FileCode2 size={14} /> index.html</b>
              {view === 0 ? <pre>{`<article>\n  <img src="island.webp" alt="">\n  <h1>${title}</h1>\n${applied ? '  ' + tagline + '\n' : ''}</article>`}</pre>
                : <><p>{applied ? (zh ? '示例变更' : 'Sample changes') : (zh ? '待批准' : 'Pending approval')}</p><code>+ {tagline}</code></>}
            </div>
          )}
        </section>
      </div>
    </Workspace>
  );
}

export function Dyad({ zh }: PreviewProps) {
  const [name, setName] = useState(zh ? '周末清单' : 'Weekend list');
  const [primary, setPrimary] = useState('#7452c4');
  const [approved, setApproved] = useState(false);
  const [code, setCode] = useState(false);
  const [done, setDone] = useState<number[]>([0]);
  const tasks = zh ? ['取相机', '走一趟海岸步道', '寄明信片'] : ['Pick up the camera', 'Walk the coast path', 'Mail a postcard'];
  return (
    <Workspace kind="dyad" name="Dyad" zh={zh} note={zh ? '预设方案，不创建项目' : 'Preset plan, no project created'}>
      <div className="cr-dyad-plan">
        <div>
          <p className="cr-mine">{zh ? '帮我做一个周末待办应用。' : 'Build a checklist app for my weekend.'}</p>
          <section>
            <h2>{zh ? '应用方案' : 'App blueprint'}</h2>
            <label>{zh ? '应用名称' : 'App name'}
              <input type="text" value={name} maxLength={38} readOnly={approved} onChange={e => setName(e.target.value)} />
            </label>
            <label>{zh ? '主色' : 'Primary color'}
              <span className="cr-row">
                <input type="color" value={primary} disabled={approved} onChange={e => setPrimary(e.target.value)} /> {primary}
              </span>
            </label>
            <p>{zh ? '勾选事项，查看完成进度。' : 'Check off tasks and track progress.'}</p>
            <button type="button" disabled={!name.trim()} className="cr-primary" onClick={() => {setApproved(!approved); setCode(false);}}>
              {approved ? (zh ? '修改方案' : 'Revise plan') : (zh ? '批准方案' : 'Approve plan')}
            </button>
          </section>
        </div>
        <section>
          <div className="cr-row">
            <button type="button" aria-pressed={!code} onClick={() => setCode(false)}>{zh ? '预览' : 'Preview'}</button>
            <button type="button" aria-pressed={code} disabled={!approved} onClick={() => setCode(true)}>{zh ? '代码' : 'Code'}</button>
          </div>
          {code ? <pre>{`// App.tsx\nconst title = ${JSON.stringify(name)};\nconst accent = "${primary}";\nconst tasks = ${JSON.stringify(tasks, null, 2)};`}</pre> : (
            <div className="cr-checklist" style={{borderTopColor: primary}}>
              <h2>{name}</h2>
              <progress value={done.length} max={tasks.length} style={{accentColor: primary}} />
              <p>{done.length} / {tasks.length} {zh ? '已完成' : 'complete'}</p>
              {tasks.map((task, i) => <label key={task}>
                <input type="checkbox" style={{accentColor: primary}} checked={done.includes(i)} disabled={!approved}
                  onChange={e => setDone(e.target.checked ? [...done, i] : done.filter(v => v !== i))} />
                {done.includes(i) ? <s>{task}</s> : task}
              </label>)}
              {!approved && <small>{zh ? '批准方案后可试用清单。' : 'Approve the plan to try the checklist.'}</small>}
            </div>
          )}
        </section>
      </div>
    </Workspace>
  );
}

export function ScreenshotToCode({ zh }: PreviewProps) {
  const [mode, setMode] = useState(0);
  const [versions, setVersions] = useState([zh ? '云端花园' : 'Cloud Garden']);
  const [version, setVersion] = useState(0);
  const [draft, setDraft] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [editing, setEditing] = useState(false);
  const heading = versions[version]!;
  const source = '/demo/storybook/garden.jpg';
  const caption = zh ? '开放日 · 10:00 – 16:00' : 'Open studio · 10:00 – 16:00';
  function resetSelection() {
    setSelecting(false);
    setEditing(false);
  }
  return (
    <Workspace kind="screenshot-to-code" name="Screenshot to Code" zh={zh} note={zh ? '预置页面与代码' : 'Preset page and code'}>
      <div className="cr-screenshot">
        <aside>
          <h3>{zh ? '参考截图' : 'Reference'}</h3>
          <figure><img src={source} alt="" /><figcaption>{versions[0]}</figcaption><small>{caption}</small></figure>
          <h3>{zh ? '版本' : 'Versions'}</h3>
          <div className="cr-row">{versions.map((v, i) =>
            <button key={i} type="button" aria-pressed={version === i} onClick={() => {setVersion(i); resetSelection();}}>
              v{i + 1} · {v}
            </button>
          )}</div>
        </aside>
        <section>
          <div className="cr-row">
            {[Monitor, Smartphone, Code2].map((Icon, i) =>
              <button key={i} type="button" aria-label={(zh ? ['桌面', '手机', '代码'] : ['Desktop', 'Mobile', 'Code'])[i]}
                aria-pressed={mode === i} onClick={() => {setMode(i); resetSelection();}}><Icon size={17} /></button>
            )}
            {mode !== 2 && <button type="button" aria-pressed={selecting} onClick={() => selecting ? resetSelection() : setSelecting(true)}>
              {zh ? '选择并编辑' : 'Select & edit'}
            </button>}
          </div>
          {mode === 2 ? <pre>{`<article>\n  <img src="${source}" alt="">\n  <h1>${escapeText(heading)}</h1>\n  <p>${caption}</p>\n</article>`}</pre> : (
            <>
              {selecting && !editing && <p role="status">{zh ? '点选下方标题以修改文字。' : 'Select the heading below to edit its text.'}</p>}
              {editing && (
                <div className="cr-row">
                  <input type="text" aria-label={zh ? '新标题' : 'New heading'} value={draft}
                    maxLength={34} onChange={e => setDraft(e.target.value)} />
                  <button type="button" className="cr-primary" disabled={!draft.trim() || draft.trim() === heading}
                    onClick={() => {setVersions([...versions, draft.trim()]); setVersion(versions.length); resetSelection();}}>
                    <Check size={14} />{zh ? '应用' : 'Apply'}
                  </button>
                </div>
              )}
              <article className={mode === 1 ? 'cr-phone' : ''}>
                <img src={source} alt="" />
                {selecting ? <button type="button" onClick={() => {setDraft(heading); setEditing(true);}}>{heading}</button>
                  : <h2>{heading}</h2>}
                <p>{caption}</p>
              </article>
            </>
          )}
        </section>
      </div>
    </Workspace>
  );
}
