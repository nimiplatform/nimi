import type { ReactNode } from 'react';

export type PreviewProps = { zh: boolean };

export function Workspace({ kind, name, children, zh, note }: PreviewProps & {
  kind: string;
  name: string;
  children: ReactNode;
  note?: string;
}) {
  return (
    <section className={`cr-preview cr-${kind}`} aria-label={name}>
      <header className="cr-brand">
        <img src={`/demo/${kind}-icon.png`} alt="" width={21} height={21} />
        <strong>{name}</strong>
        <small>{zh ? '本地示例' : 'Local example'}{note && <> · {note}</>}</small>
      </header>
      <div className="cr-content">{children}</div>
    </section>
  );
}
