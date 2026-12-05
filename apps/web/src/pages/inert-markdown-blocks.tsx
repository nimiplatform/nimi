import type { ReactElement } from 'react';

function renderInertInline(text: string): Array<string | ReactElement> {
  const nodes: Array<string | ReactElement> = [];
  const tokenPattern = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\))/gu;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenPattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    if (match[2] !== undefined) {
      nodes.push(<strong key={key++} className="font-semibold">{match[2]}</strong>);
    } else if (match[3] !== undefined) {
      nodes.push(<code key={key++} className="public-inline-code rounded px-1.5 py-0.5 text-[0.9em]">{match[3]}</code>);
    } else if (match[4] !== undefined && match[5] !== undefined) {
      nodes.push(
        <a key={key++} href={match[5]} target="_blank" rel="noreferrer" className="underline underline-offset-2">
          {match[4]}
        </a>,
      );
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

export function InertMarkdownBlocks({ content }: { content: string }) {
  if (!content.trim()) return null;
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: Array<{ kind: 'h2' | 'h3' | 'li' | 'p'; text: string }> = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === '---') continue;
    if (line.startsWith('### ')) blocks.push({ kind: 'h3', text: line.slice(4) });
    else if (line.startsWith('## ')) blocks.push({ kind: 'h2', text: line.slice(3) });
    else if (line.startsWith('# ')) blocks.push({ kind: 'h2', text: line.slice(2) });
    else if (/^[-*]\s+/u.test(line)) blocks.push({ kind: 'li', text: line.replace(/^[-*]\s+/u, '') });
    else blocks.push({ kind: 'p', text: line });
  }
  return (
    <div className="space-y-3 text-sm leading-7">
      {blocks.map((b, idx) => {
        if (b.kind === 'h2') return <h2 key={idx} className="mt-5 text-lg font-semibold">{renderInertInline(b.text)}</h2>;
        if (b.kind === 'h3') return <h3 key={idx} className="mt-4 text-base font-semibold">{renderInertInline(b.text)}</h3>;
        if (b.kind === 'li') return <p key={idx} className="pl-4">• {renderInertInline(b.text)}</p>;
        return <p key={idx}>{renderInertInline(b.text)}</p>;
      })}
    </div>
  );
}
