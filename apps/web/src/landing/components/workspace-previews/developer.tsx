import { useState } from 'react';
import { ChevronRight, FileText, FolderOpen, History, PanelRight, Undo2 } from 'lucide-react';
import { createHomeDemoContent } from '../../content/home-demo-content.js';

export function Harness({ zh }: { zh: boolean }) {
  const [session, setSession] = useState(0);
  const [inspector, setInspector] = useState(true);
  const [decisions, setDecisions] = useState<Record<number, 'apply' | 'deny'>>({});
  const tasks = zh ? ['整理项目介绍', '更新发布清单'] : ['Clarify project intro', 'Update release checklist'];
  const file = session ? 'CHECKLIST.md' : 'README.md';
  const original = (zh ? ['陶艺工作室', '检查网站'] : ['Ceramics Studio', 'Check site'])[session];
  const changed = (zh ? ['陶艺工作室 · 器物与窑火的记录', '核对中英文网页和移动端排版'] :
    ['Ceramics Studio · Field notes on clay and kilns', 'Review both languages and mobile layouts'])[session];
  const decision = decisions[session];
  return <div className="dw-harness">
    <aside>
      <strong><History size={16} />{zh ? '会话' : 'Conversations'}</strong>
      {tasks.map((name, i) => <button key={name} aria-pressed={i === session} onClick={() => setSession(i)}>{name}</button>)}
    </aside>
    <section>
      <header><b>{tasks[session]}</b>
        <span><FolderOpen size={15} /> studio</span>
        <button aria-label={zh ? '检查文件' : 'Inspect files'} aria-pressed={inspector} onClick={() => setInspector(!inspector)}><PanelRight size={16} /></button>
      </header>
      <div className="dw-thread">
        <p>{zh ? '请把这段话写得更具体一点。' : 'Make this line more specific.'}</p>
        <strong><img src="/demo/explore/emberware-court-character-0.png" alt="" />{zh ? '禾罐' : 'Heguan'}</strong>
        <p>{zh ? '保留原来的意思，加上这次要做的事。' : 'I kept the meaning and added the specific work involved.'}</p>
        <div className="dw-panel">
          <b>{zh ? '审阅修改' : 'Review change'} · {file}</b>
          <pre className="dw-minus">− {original}</pre><pre className="dw-plus">+ {changed}</pre>
          {!decision ? <div className="dw-row">
            <button onClick={() => setDecisions({ ...decisions, [session]: 'deny' })}>{zh ? '拒绝' : 'Deny'}</button>
            <button className="chosen" onClick={() => setDecisions({ ...decisions, [session]: 'apply' })}>{zh ? '仅允许这一次' : 'Allow once'}</button>
          </div> : <div className="dw-row" role="status">
            {decision === 'apply' ? (zh ? '已修改示例副本' : 'Sample copy updated') : (zh ? '保留原文' : 'Original kept')}
            <button onClick={() => { const next = { ...decisions }; delete next[session]; setDecisions(next); }}>
              <Undo2 size={14} />{decision === 'apply' ? (zh ? '还原快照' : 'Restore snapshot') : (zh ? '重新审阅' : 'Review again')}
            </button>
          </div>}
        </div>
      </div>
    </section>
    {inspector && <aside>
      <strong>{zh ? '工作区文件' : 'Workspace files'}</strong>
      <p><FileText size={15} /> {file}</p>
      <pre>{decision === 'apply' ? changed : original}</pre>
    </aside>}
  </div>;
}

export function Lab({ zh }: { zh: boolean }) {
  const { capabilities } = createHomeDemoContent(zh ? 'zh' : 'en');
  const examples = [
    { id: 'text.generate', input: zh ? '请给陶艺展取一个名字。' : 'Name an exhibition of ceramics.',
      output: zh ? '泥与火之间' : 'Between Clay and Fire' },
    { id: 'image.generate', input: zh ? '清晨的陶艺小院' : 'A pottery courtyard in morning light',
      media: <img src="/demo/explore/emberware-court-cover.png" alt={zh ? '庭院' : 'Courtyard'} /> },
    { id: 'audio.synthesize', input: zh ? '禾罐的问候' : 'A greeting from Heguan',
      media: <audio controls src="/demo/explore/heguan-voice.mp3" preload="none" /> },
  ];
  const [index, setIndex] = useState(0);
  const [runs, setRuns] = useState<number[]>([]);
  const [showOutput, setShowOutput] = useState(false);
  const example = examples[index]!;
  const label = (id: string) => capabilities.find(c => c.id === id)!.label;
  return <div className="dw-lab">
    <aside>
      <h2>Nimi Lab</h2>
      <small>{zh ? '能力工作台' : 'Capabilities'}</small>
      {examples.map(({ id }, i) => <button key={id} aria-pressed={index === i} onClick={() => { setIndex(i); setShowOutput(false); }}>
        {label(id)}<ChevronRight size={14} />
      </button>)}
      <small>{zh ? '运行记录' : 'Run history'} · {runs.length}</small>
      {runs.map((run, i) => <button key={i} onClick={() => { setIndex(run); setShowOutput(true); }}>#{runs.length - i} · {label(examples[run]!.id)}</button>)}
    </aside>
    <section>
      <small>{zh ? '开发者预览' : 'Developer preview'} / {example.id}</small>
      <h1>{label(example.id)}</h1>
      <div className="dw-columns">
        <div className="dw-panel">
          <h2>{zh ? '示例输入' : 'Sample input'}</h2>
          <pre>{example.input}</pre>
          <button className="chosen" onClick={() => { setRuns([index, ...runs]); setShowOutput(true); }}>
            {zh ? '回放示例' : 'Replay example'}
          </button>
        </div>
        <div className="dw-panel" aria-live="polite">
          <h2>{zh ? '输出' : 'Output'}</h2>
          {showOutput ? example.media ?? <p>{example.output}</p> :
            <p>{zh ? '回放后可以在这里查看预先录制的结果。' : 'Replay the sample to inspect its recorded output.'}</p>}
        </div>
      </div>
    </section>
  </div>;
}
