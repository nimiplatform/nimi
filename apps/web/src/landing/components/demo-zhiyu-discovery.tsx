import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button, SearchField } from '@nimiplatform/kit/ui';
import { getExploreCharacters, getExploreWorlds, type ExploreCharacter } from '../content/explore-demo-data.js';
import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useHeroDemoSession } from './hero-demo-context.js';

export function ZhiyuDiscovery({ onBack, onChat }: { onBack: () => void; onChat: (id: string) => void }) {
  const { previewLocale } = useAppPreviewLocale();
  const { demo, addExplorePartner } = useHeroDemoSession();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ExploreCharacter>();
  const zh = previewLocale === 'zh';
  const existing = (id: string) => demo.chat.agents.some(agent => agent.id === id);
  const world = getExploreWorlds(previewLocale).find(item => item.id === selected?.worldId);
  const results = getExploreCharacters(previewLocale).filter(person =>
    [person.name, person.worldName].some(name => name.toLowerCase().includes(query.trim().toLowerCase())));
  return <section className="demo-zhiyu-discovery" aria-label={zh ? '发现角色' : 'Discover characters'}>
    <header>
      <Button tone="ghost" size="sm" onClick={selected ? () => setSelected(undefined) : onBack}>
        <ArrowLeft size={15} />{selected ? (zh ? '返回角色列表' : 'Back to characters') : (zh ? '返回对话' : 'Back to chat')}
      </Button>
      <h2>{selected?.name ?? (zh ? '发现角色' : 'Discover characters')}</h2>
    </header>
    {selected && world ? <article>
      <img src={selected.image} alt="" />
      <div>
        <h3>{selected.name} · {world.name}</h3>
        <p>{selected.bio}</p>
        <details><summary>{zh ? '了解这个世界' : 'Explore this world'}</summary><p>{world.summary}</p></details>
        <Button onClick={() => { addExplorePartner(selected); onChat(selected.id); }}>
          {existing(selected.id) ? (zh ? '继续聊天' : 'Continue chat') : (zh ? '成为伙伴并聊天' : 'Become companions and chat')}
        </Button>
      </div>
    </article> : <>
      <SearchField aria-label={zh ? '搜索角色' : 'Search characters'} placeholder={zh ? '搜索角色或世界' : 'Search characters or worlds'}
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="demo-zhiyu-characters">
        {results.map(person => <button key={person.id} onClick={() => setSelected(person)}>
          <img src={person.image} alt="" />
          <span><strong>{person.name}</strong><small>{person.worldName}{existing(person.id) && (zh ? ' · 已是伙伴' : ' · Companion')}</small>{person.bio}</span>
        </button>)}
        {!results.length && <p role="status">{zh ? '没有匹配的角色' : 'No characters found'}</p>}
      </div>
    </>}
  </section>;
}
