import { useState } from 'react';
import {
  BookOpen, ChevronRight, Database, FileSpreadsheet, FileText, FolderOpen,
  Library, MessagesSquare, Network, Quote, ScanText, TextSearch, X,
} from 'lucide-react';
import { Brand, type PreviewProps } from './shared.js';

export function AnythingLLM({ t }: PreviewProps) {
  const workspaces = [
    {
      title: t('Field research', '实地调研'),
      file: 'field-notes.pdf',
      topic: t('Saturday attendance', '周六到访人数'),
      question: t('When is the reading room busiest?', '阅览室什么时候最忙？'),
      answer: t('Saturday mornings draw the largest crowd. By 10 am, only four seats are usually free.', '周六早上人最多。到上午十点，通常只剩四个空位。'),
      excerpt: t('Across four Saturdays we counted an average of 36 readers in the 40-seat room at 10 am. The weekday peak was 23.', '阅览室共有 40 个座位。连续四个周六上午十点，平均有 36 位读者在座，工作日最高为 23 位。'),
      page: 8,
    },
    {
      title: t('Design studio', '设计工作室'),
      file: 'signage.md',
      topic: t('Sign materials', '导视牌材质'),
      question: t('What finish did we choose for the signs?', '导视牌最终选了哪种表面处理？'),
      answer: t('Matte enamel was chosen for the courtyard. It stays readable in direct sunlight.', '庭院标识选用哑光搪瓷，在阳光直射下也能读清文字。'),
      excerpt: t('After the noon glare test, the team chose matte enamel over polished steel for all six courtyard signs.', '正午眩光测试结束后，团队决定六块庭院标识都采用哑光搪瓷，放弃抛光钢。'),
      page: 2,
    },
  ];
  const [index, setIndex] = useState(0);
  const [sources, setSources] = useState(false);
  const workspace = workspaces[index]!;
  return (
    <div className="kp-any kp-split">
      <aside className="kp-side">
        <Brand name="AnythingLLM" icon="anything-llm" />
        <div className="kp-any-workspaces">
          <small>{t('Workspaces', '工作区')}</small>
          {workspaces.map((item, i) => (
            <button type="button" key={item.file} aria-pressed={index === i}
              onClick={() => { setIndex(i); setSources(false); }}>
              <FolderOpen /> {item.title}
            </button>
          ))}
          <span><MessagesSquare /> {workspace.topic}</span>
        </div>
      </aside>
      <section className="kp-col">
        <div className="kp-bar"><strong>{workspace.topic}</strong><span className="kp-muted"><Database /> {workspace.file}</span></div>
        <div className="kp-reader">
          <div className="kp-thread">
            <div className="kp-user">{workspace.question}</div>
            <Brand name="AnythingLLM" icon="anything-llm" />
            <p>{workspace.answer}</p>
            <button type="button" className="kp-source" aria-expanded={sources} onClick={() => setSources(!sources)}>
              <Quote /> {t('Sources', '来源')} · 1 <ChevronRight />
            </button>
          </div>
          {sources && (
            <aside className="kp-drawer">
              <div className="kp-bar"><strong>{t('Sources', '来源')}</strong>
                <button type="button" aria-label={t('Close sources', '关闭来源')} onClick={() => setSources(false)}><X /></button>
              </div>
              <h4><FileText /> {workspace.file}</h4>
              <small>{t('Page', '页码')} {workspace.page}</small>
              <blockquote>{workspace.excerpt}</blockquote>
            </aside>
          )}
        </div>
      </section>
    </div>
  );
}

export function WeKnora({ t }: PreviewProps) {
  const citations = [
    {
      title: t('Library handbook', '图书馆手册'),
      answer: t('Reserve a space at the service desk at least one day ahead.', '至少提前一天，在服务台预约场地。'),
      heading: t('Room reservations', '场地预约'),
      passage: t('Requests for group rooms must be made in person at the desk, at least 24 hours in advance.', '小组活动室须由本人到服务台登记，且至少提前 24 小时。'),
      context: t('Reservations open seven days before the visit.', '预约窗口在到访前七天开放。'),
    },
    {
      title: t('Visitor guidelines', '访客指南'),
      answer: t('Bring your library card and check in ten minutes before the start.', '携带借阅证，提前十分钟签到。'),
      heading: t('On arrival', '到馆签到'),
      passage: t('Show a valid library card ten minutes before your booking at the east entrance.', '请在预约时间前十分钟到东门出示有效的借阅证。'),
      context: t('Late arrivals may lose their reservation.', '迟到可能导致预约取消。'),
    },
  ];
  const [reading, setReading] = useState<number | null>(0);
  const source = reading === null ? null : citations[reading];
  return (
    <div className="kp-we kp-col">
      <div className="kp-bar">
        <Brand name="WeKnora" icon="weknora" />
        <span className="kp-muted"><Library /> {t('City library', '城市图书馆')}</span>
      </div>
      <div className="kp-reader">
        <section className="kp-thread">
          <div className="kp-user">{t('How can I book a room for a reading group?', '读书小组如何预约活动室？')}</div>
          <h4><Network /> {t('Quick Answer', '快速问答')}</h4>
          <p>
            {citations.map((item, i) => (
              <span key={item.title}>{item.answer}
                <button type="button" aria-label={`${t('Citation', '引用')} ${i + 1} · ${item.title}`}
                  className="kp-cite" aria-pressed={reading === i} onClick={() => setReading(i)}>{i + 1}</button>{' '}
              </span>
            ))}
          </p>
          <h5>{t('References', '参考来源')} · 2</h5>
          {citations.map((item, i) => (
            <button type="button" className="kp-doc" key={item.title} aria-pressed={reading === i} onClick={() => setReading(i)}>
              <FileText /> {item.title}.pdf <ChevronRight />
            </button>
          ))}
        </section>
        {source && (
          <aside className="kp-drawer" aria-live="polite">
            <div className="kp-bar">
              <strong><BookOpen /> {source.title}</strong>
              <button type="button" aria-label={t('Close reference', '关闭引用')} onClick={() => setReading(null)}><X /></button>
            </div>
            <article>
              <h3>{source.heading}</h3>
              <p><mark>{source.passage}</mark></p>
              <p>{source.context}</p>
            </article>
          </aside>
        )}
      </div>
    </div>
  );
}

export function DeerFlow({ t }: PreviewProps) {
  const [file, setFile] = useState<'brief' | 'counts' | null>('brief');
  const [raw, setRaw] = useState(false);
  const title = t('Where the birds gather', '群鸟栖息处');
  const intro = t('The reed beds attracted half of the birds we counted. Start the next walk there before touring the open water.', '芦苇滩的鸟类数量占本次记录的一半。下次观察可从那里出发，再前往开阔水域。');
  const rows = [
    [t('Site', '观察点'), t('Birds', '鸟类数量')],
    [t('Reed beds', '芦苇滩'), 24],
    [t('Open water', '开阔水域'), 15],
    [t('Willows', '柳树林'), 9],
  ];
  const files = { brief: 'field-brief.md', counts: 'counts.csv' };
  return (
    <div className="kp-deer kp-col">
      <div className="kp-bar">
        <Brand name="DeerFlow" icon="deer-flow" />
        <span className="kp-muted"><FolderOpen /> {t('Wetland survey', '湿地调查')}</span>
      </div>
      <div className="kp-reader">
        <section className="kp-thread">
          <div className="kp-user">
            <span><FileText /> survey.txt</span>
            {t('Summarize the bird count and make a table for our field team.', '帮观察小队汇总鸟类数量，整理成表格。')}
          </div>
          <details>
            <summary>{t('2 tool calls', '2 次工具调用')}</summary>
            <p><ScanText /> {t('Read field notes', '读取观察记录')} · survey.txt</p>
            <p><TextSearch /> {t('Group by site', '按观察点分组')} · 48</p>
          </details>
          <p>{t('The survey covers three sites and 48 birds. Here are the brief and the counts by site.', '本次记录涵盖三个观察点，共 48 只鸟。以下是调查简报和各点位明细。')}</p>
          {(['brief', 'counts'] as const).map((id) => (
            <button type="button" className="kp-doc" key={id} aria-pressed={file === id}
              onClick={() => { setFile(id); setRaw(false); }}>
              {id === 'brief' ? <FileText /> : <FileSpreadsheet />} {files[id]} <ChevronRight />
            </button>
          ))}
        </section>
        {file && (
          <aside className="kp-drawer">
            <div className="kp-bar">
              <strong>{files[file]}</strong>
              <button type="button" onClick={() => setRaw(!raw)}>{raw ? t('Preview', '预览') : t('Source', '源码')}</button>
              <button type="button" aria-label={t('Close file preview', '关闭文件预览')} onClick={() => setFile(null)}><X /></button>
            </div>
            <article>
              {raw ? (
                <pre>{file === 'brief' ? `# ${title}\n\n${intro}` : rows.map(row => row.join(',')).join('\n')}</pre>
              ) : file === 'brief' ? (
                <><h3>{title}</h3><p>{intro}</p></>
              ) : (
                <table><tbody>{rows.map(row => <tr key={row[0]}>{row.map(cell => <td key={cell}>{cell}</td>)}</tr>)}</tbody></table>
              )}
            </article>
          </aside>
        )}
      </div>
    </div>
  );
}
