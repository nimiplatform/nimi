import { useState } from 'react';
import {
  ChartNoAxesColumn, Check, FileCode2, Files, GitBranch, Hash, MessagesSquare,
  RotateCcw, Table2, X,
} from 'lucide-react';
import { Brand, type PreviewProps } from './shared.js';

// Means from the built-in df_movies table for rows with positive gross, budget and rating.
// Monetary fields are in millions of US dollars.
export function DataFormulator({ t }: PreviewProps) {
  const movies = [
    { genre: t('Drama', '剧情'), count: 733, rating: 6.78, gross: 50.82, budget: 22.82 },
    { genre: t('Action', '动作'), count: 392, rating: 6.11, gross: 148.17, budget: 55.46 },
    { genre: t('Comedy', '喜剧'), count: 630, rating: 5.86, gross: 77.20, budget: 29.33 },
    { genre: t('Adventure', '冒险'), count: 250, rating: 6.35, gross: 237.68, budget: 70.28 },
    { genre: t('Thriller', '惊悚'), count: 231, rating: 6.36, gross: 82.10, budget: 33.19 },
    { genre: t('Horror', '恐怖'), count: 207, rating: 5.68, gross: 62.58, budget: 18.92 },
  ];
  const fields = {
    gross: t('Worldwide Gross', '全球票房'),
    budget: t('Production Budget', '制作预算'),
    rating: t('IMDB Rating', 'IMDb 评分'),
  };
  type Field = keyof typeof fields;
  const [field, setField] = useState<Field>('gross');
  const [history, setHistory] = useState<Field[]>(['gross']);
  const [table, setTable] = useState(false);
  const genre = t('Major Genre', '电影类型');
  const peak = Math.max(...movies.map(movie => movie[field]));
  const unit = field === 'rating' ? ' / 10' : t(' (USD millions)', '（百万美元）');
  function compare(key: Field) {
    setField(key);
    if (!history.includes(key)) setHistory([...history, key]);
    setTable(false);
  }
  return (
    <div className="kp-data kp-col">
      <div className="kp-bar">
        <Brand icon="data-formulator" name="Data Formulator" />
        <button type="button" aria-pressed={table} onClick={() => setTable(!table)}>
          {table ? <><ChartNoAxesColumn /> {t('Chart', '图表')}</> : <><Table2 /> {t('Table', '表格')}</>}
        </button>
      </div>
      <div className="kp-split">
        <aside className="kp-side">
          <strong><Table2 /> movies</strong>
          <small>{t('Fields', '字段')}</small>
          {(Object.keys(fields) as Field[]).map(key => (
            <button type="button" key={key} aria-pressed={!table && key === field} onClick={() => compare(key)}>
              <Hash /> {fields[key]}
            </button>
          ))}
          <small><GitBranch /> {t('Data Thread', '数据分析线程')}</small>
          {history.map((key, i) => (
            <button type="button" className="kp-branch" key={key} aria-current={key === field ? 'step' : undefined} onClick={() => compare(key)}>
              <span>{i + 1}</span> {fields[key]}
            </button>
          ))}
        </aside>
        <section className="kp-chart">
          <h3>{t('Average by genre', '按电影类型比较平均值')}</h3>
          <div className="kp-encoding"><span>X &nbsp; {genre}</span><span>Y &nbsp; {fields[field]}{unit}</span></div>
          {table ? (
            <table>
              <thead><tr><th>{genre}</th><th>{t('Films', '部数')}</th><th>{fields[field]}</th></tr></thead>
              <tbody>{movies.map(movie => (
                <tr key={movie.genre}><td>{movie.genre}</td><td>{movie.count}</td><td>{movie[field].toFixed(2)}</td></tr>
              ))}</tbody>
            </table>
          ) : (
            <div className="kp-bars" aria-live="polite">
              {movies.map(movie => (
                <div key={movie.genre}>
                  <b>{movie[field].toFixed(2)}</b>
                  <i style={{ height: `${movie[field] / peak * 76}%` }} />
                  <span>{movie.genre}</span>
                </div>
              ))}
            </div>
          )}
          <small>{t('Movies sample · Six genres with gross, budget and rating available.', '电影示例数据 · 六类电影，仅统计票房、预算和评分齐全的记录。')}</small>
        </section>
      </div>
    </div>
  );
}

export function Dsh({ t }: PreviewProps) {
  const [decision, setDecision] = useState<'approve' | 'deny' | null>(null);
  const [note, setNote] = useState('');
  const [files, setFiles] = useState(false);
  const original = 'const label = "Save";';
  const updated = 'const label = "Save draft";';
  const title = t('Clarify the save action', '明确保存按钮的用途');
  return (
    <div className="kp-dsh kp-col">
      <div className="kp-bar">
        <Brand icon="dsh" name="Nimi DSH" />
        <button type="button" aria-expanded={files} onClick={() => setFiles(!files)}>
          <Files /> {t('Workspace files', '工作区文件')}
        </button>
      </div>
      <div className="kp-split">
        <aside className="kp-side">
          <strong>{t('Sessions', '会话列表')}</strong>
          <span><MessagesSquare /> {title}</span>
          <small>draft-editor</small>
        </aside>
        <section className="kp-thread">
          <div className="kp-user">{t('Make it clear that Save only keeps a draft.', '请把 Save 改成更明确的文案，说明只保存草稿。')}</div>
          <p>{t('I suggest renaming the button in the editor toolbar.', '建议更改编辑器工具栏中的按钮名称。')}</p>
          <div className="kp-review">
            <div className="kp-bar">
              <strong>{decision ? t('Decision preview', '审批结果预览') : t('Approval required', '需要审批确认')}</strong>
              <code>edit</code>
            </div>
            <h5><FileCode2 /> src/toolbar.ts</h5>
            {decision ? (
              <div role="status">
                <p>{decision === 'approve' ? t('If approved, the button would read', '如果允许，按钮文案将变为') : t('If denied, the button would keep its label', '如果拒绝，按钮文案将保留原样')}</p>
                <pre>{decision === 'approve' ? updated : original}</pre>
                {note.trim() && <blockquote>{note}</blockquote>}
                <button type="button" onClick={() => setDecision(null)}><RotateCcw /> {t('Review again', '重新审批')}</button>
              </div>
            ) : (
              <>
                <pre className="kp-minus">− {original}</pre>
                <pre className="kp-plus">+ {updated}</pre>
                <label>{t('Decision note (optional)', '审批说明（可选）')}
                  <input value={note} onChange={e => setNote(e.target.value)} />
                </label>
                <div className="kp-actions">
                  <button type="button" onClick={() => setDecision('deny')}><X /> {t('Deny', '拒绝')}</button>
                  <button type="button" className="kp-action" onClick={() => setDecision('approve')}><Check /> {t('Approve', '允许执行')}</button>
                </div>
              </>
            )}
          </div>
        </section>
        {files && (
          <aside className="kp-side kp-files">
            <strong>draft-editor / src</strong>
            <span><FileCode2 /> toolbar.ts</span>
            <span><FileCode2 /> editor.ts</span>
            <span><FileCode2 /> index.ts</span>
          </aside>
        )}
      </div>
    </div>
  );
}
