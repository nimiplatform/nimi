import { Fragment, useLayoutEffect, useRef } from 'react';
import { ScrollArea } from '@nimiplatform/kit/ui';
import type { useHomeInbox } from './use-home-inbox.js';

export function HomeInboxTranscript({ answer, stopped }: {
  answer: NonNullable<ReturnType<typeof useHomeInbox>['answer']>;
  stopped: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [answer.turnRef]);
  return <ScrollArea viewportRef={viewport} className="max-h-56 min-w-0" contentClassName="flex flex-col gap-2 pr-1">
    {[...answer.previous, answer].map(turn => (
      <Fragment key={turn.turnRef}>
        <div data-testid="home-omni-light-qa-msg:user" className="self-end whitespace-pre-wrap break-words rounded-2xl bg-[var(--nimi-home-soft-well)] px-3 py-1.5 text-xs text-[var(--nimi-text-primary)]">
          {turn.question}
        </div>
        <div data-testid="home-omni-light-qa-msg:assistant" className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--nimi-text-primary)]">
          {turn.text || (turn.status === 'streaming' ? '…' : '')}
        </div>
        {turn.status === 'stopped' && <span role="status" className="text-xs text-[var(--nimi-text-muted)]">{stopped}</span>}
      </Fragment>
    ))}
  </ScrollArea>;
}
