import { useState } from 'react';
import { Bookmark, BookOpen, CalendarPlus, Highlighter, NotebookPen, ShoppingBasket } from 'lucide-react';

export function Mealie({ zh }: { zh: boolean }) {
  const recipes = [
    { name: zh ? '香草番茄面' : 'Tomato & basil pasta',
      ingredients: zh ? ['意面 180 g', '番茄 3 个', '罗勒 1 把'] : ['180 g spaghetti', '3 ripe tomatoes', '1 handful basil'],
      method: zh ? '将番茄炖软，加入煮好的意面拌匀，起锅前撒上罗勒。' : 'Simmer the tomatoes until soft. Toss with cooked pasta and finish with fresh basil.' },
    { name: zh ? '柠檬燕麦饼' : 'Lemon oat cakes',
      ingredients: zh ? ['燕麦 100 g', '鸡蛋 2 个', '柠檬 1 个'] : ['100 g rolled oats', '2 eggs', '1 lemon'],
      method: zh ? '将柠檬皮屑、燕麦和鸡蛋混合。分成小饼，两面煎至金黄。' : 'Mix the lemon zest, oats and eggs. Shape into small cakes and toast both sides until golden.' },
  ];
  const [recipe, setRecipe] = useState(0);
  const [day, setDay] = useState('');
  const [meals, setMeals] = useState<Record<string, number>>({});
  const [list, setList] = useState<string[]>([]);
  const active = recipes[recipe]!;
  return <div className="dw-mealie">
    <header><img src="/demo/mealie-icon.png" width="32" alt="" /><b>Mealie</b> / {zh ? '我的厨房' : 'My kitchen'}</header>
    <h1>{zh ? '我的厨房' : 'My kitchen'}</h1>
    <div className="dw-recipe-grid">
      <aside className="dw-panel"><h2>{zh ? '食谱集' : 'Recipe box'}</h2>
        {recipes.map((r, i) => <button key={r.name} aria-pressed={recipe === i} onClick={() => setRecipe(i)}>{r.name}</button>)}
      </aside>
      <section className="dw-panel">
        <h2>{active.name}</h2><b>{zh ? '食材' : 'Ingredients'}</b>
        <ul>{active.ingredients.map(item => <li key={item}>{item}</li>)}</ul>
        <b>{zh ? '做法' : 'Method'}</b><p>{active.method}</p>
        <label>{zh ? '用餐日期' : 'Meal date'}<input type="date" value={day} onChange={e => setDay(e.target.value)} /></label>
        <button className="chosen" disabled={!day} onClick={() => setMeals({ ...meals, [day]: recipe })}>
          <CalendarPlus size={16} />{zh ? '加入饮食计划' : 'Add to meal plan'}
        </button>
      </section>
      <aside>
        <section className="dw-panel"><h2>{zh ? '饮食计划' : 'Meal plan'}</h2>
          {Object.keys(meals).length === 0 && <p>{zh ? '选择食谱和日期来安排一餐。' : 'Pick a recipe and a date to plan a meal.'}</p>}
          {Object.entries(meals).sort().map(([date, i]) => <p key={date}>{date} · {recipes[i]!.name}</p>)}
        </section>
        <section className="dw-panel">
          <h2>{zh ? '购物清单' : 'Shopping list'}</h2>
          {list.map(item => <label className="dw-check" key={item}><input type="checkbox" /><span>{item}</span></label>)}
          <button disabled={active.ingredients.every(i => list.includes(i))}
            onClick={() => setList([...new Set([...list, ...active.ingredients])])}>
            <ShoppingBasket size={16} />{zh ? '添加所选食谱的食材' : 'Add recipe ingredients'}
          </button>
        </section>
      </aside>
    </div>
  </div>;
}

export function Meetily({ zh }: { zh: boolean }) {
  const tabs = zh ? ['转录', '摘要', '笔记'] : ['Transcript', 'Summary', 'Notes'];
  const captions = zh ? ['周六开门前要摆好第一批陶器。', '我负责入口的展架，周五下午会送到。', '那我们周五四点一起核对说明牌吧。'] :
    ['The first ceramics need to be in place before we open on Saturday.', 'I have the stand for the entrance. It arrives Friday afternoon.', 'Let’s check the labels together at four on Friday.'];
  const [time, setTime] = useState(0);
  const [tab, setTab] = useState(0);
  const [summary, setSummary] = useState(zh ? '布展安排\n周五下午接收展架，16:00 核对说明牌。周六开门前完成摆放。' : 'Exhibition setup\nReceive the stand on Friday afternoon. Check labels at 4 pm. Finish setup before opening on Saturday.');
  const [notes, setNotes] = useState('');
  const [name, setName] = useState(zh ? '周末陶艺展 · 布展会' : 'Weekend ceramics · Setup');
  return <div className="dw-meetily">
    <aside><strong><img width="26" src="/demo/meetily-icon.png" alt="" /> Meetily</strong>
      <small>{zh ? '会议' : 'Meetings'}</small><p>{name}</p>
    </aside>
    <section>
      <input className="dw-title" value={name} aria-label={zh ? '会议标题' : 'Meeting title'} onChange={e => setName(e.target.value)} />
      <div className="dw-row">{tabs.map((item, i) => <button key={item} aria-pressed={tab === i} onClick={() => setTab(i)}>{item}</button>)}</div>
      {tab === 0 ? <>
        <p>{zh ? '选择时间点定位原话' : 'Choose a timestamp to locate the passage'}</p>
        <div className="dw-tape"><i style={{ width: (time + 1) / 3 * 100 + '%' }} /></div>
        {captions.map((text, i) => <button key={text} className="dw-cue" aria-pressed={time === i} onClick={() => setTime(i)}>
          <time>00:{['04', '12', '21'][i]}</time><b>{i === 1 ? 'Sam' : 'Liv'}</b>{text}
        </button>)}
      </> : <label>{tabs[tab]}<textarea rows={10} value={tab === 1 ? summary : notes}
        onChange={e => tab === 1 ? setSummary(e.target.value) : setNotes(e.target.value)} /></label>}
    </section>
  </div>;
}

export function Readest({ zh }: { zh: boolean }) {
  const book = zh ? '风向的笔记' : 'A Notebook of Winds';
  const pages = zh ? [
    ['沿着海岸', '潮水退去以后，海滩留下了无数细长的折线。沿着其中一条走，便能找到一枚透亮的小贝壳。', '她开始在纸上记下风的方向。第一天，风从海上来，掀起了渡口遮雨篷的一角。'],
    ['灯塔', '傍晚的灯塔还没有亮，窗台上放着半杯茶。', '守塔人说，雾天要靠声音认路。她闭上眼睛，听见了海浪后面那一声很远的钟。'],
  ] : [
    ['Along the shore', 'The retreating tide left a thousand thin zigzags in the sand. At the end of one, she found a small translucent shell.', 'She began to mark the direction of the wind on paper. On the first day it came from the sea, catching the edge of the awning at the ferry stop.'],
    ['The lighthouse', 'The lighthouse was still dark at dusk. Half a cup of tea stood on the sill.', 'In fog, said the keeper, you navigate by sound. She closed her eyes and heard the faraway bell behind the waves.'],
  ];
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(20);
  const [warm, setWarm] = useState(true);
  const [marks, setMarks] = useState<number[]>([]);
  const [highlights, setHighlights] = useState<number[]>([]);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [notebook, setNotebook] = useState(false);
  const toggle = (items: number[]) => items.includes(page) ? items.filter(i => i !== page) : [...items, page];
  return <div className="dw-reader" data-warm={warm}>
    <header><BookOpen size={17} /><b>{book}</b>
      <button onClick={() => setSize(size - 2)} disabled={size <= 16}>A−</button>
      <button onClick={() => setSize(size + 2)} disabled={size >= 30}>A+</button>
      <button aria-pressed={warm} onClick={() => setWarm(!warm)}>{zh ? '暖色' : 'Sepia'}</button>
      <button aria-label={zh ? '书签' : 'Bookmark'} aria-pressed={marks.includes(page)} onClick={() => setMarks(toggle(marks))}><Bookmark size={16} /></button>
      <button aria-label={zh ? '笔记本' : 'Notebook'} aria-pressed={notebook} onClick={() => setNotebook(!notebook)}><NotebookPen size={16} /></button>
    </header>
    <article style={{ fontSize: size }}>
      <small>{page + 1} / {pages.length}</small>
      <h1>{pages[page]![0]}</h1><p>{pages[page]![1]}</p>
      <p>{highlights.includes(page) ? <mark>{pages[page]![2]}</mark> : pages[page]![2]}</p>
      <div className="dw-row">
        <button onClick={() => setPage(0)} disabled={!page}>{zh ? '上一页' : 'Previous'}</button>
        <button aria-pressed={highlights.includes(page)} onClick={() => { setHighlights(toggle(highlights)); setNotebook(true); }}>
          <Highlighter size={15} />{zh ? '高亮末段' : 'Highlight last passage'}
        </button>
        <button onClick={() => setPage(1)} disabled={!!page}>{zh ? '下一页' : 'Next'}</button>
      </div>
      {notebook && <div className="dw-panel">
        <label>{zh ? '本页笔记' : 'Notes on this page'}<textarea value={notes[page] ?? ''} onChange={e => setNotes({ ...notes, [page]: e.target.value })} /></label>
        {pages.map(([name], i) => (marks.includes(i) || notes[i] || highlights.includes(i)) &&
          <button key={name} onClick={() => setPage(i)}>{name} · {notes[i] || (zh ? '回到原文' : 'Go to passage')}</button>)}
      </div>}
    </article>
  </div>;
}
