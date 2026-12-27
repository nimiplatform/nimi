import type { MouseEventHandler, ReactNode } from 'react';

export function RecentApps({ title, controls, hint, children }: {
  title: string;
  controls?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="sf-recent" data-testid="apps-home-recent" aria-label={title}>
      <div className="sf-recent-heading">
        <h2>{title}</h2>
        {controls}
      </div>
      {hint}
      {children && <div className="grid sf-recent-items">{children}</div>}
    </section>
  );
}

type ShortcutAction =
  | { href: string; onClick: MouseEventHandler<HTMLAnchorElement>; external: boolean }
  | { onClick: () => void; disabled?: boolean; busy?: boolean };

export function RecentAppShortcut({ id, title, name, icon, status, indicator, menu, action, testId, actionId }: {
  id: string;
  title: string;
  name: string;
  icon: ReactNode;
  status?: ReactNode;
  indicator?: ReactNode;
  menu?: ReactNode;
  action: ShortcutAction;
  testId?: string;
  actionId?: string;
}) {
  const content = (
    <>
      {icon}
      <span className="sf-recent-copy">
        <span>{name}</span>
        {status && <small>{status}</small>}
      </span>
      {indicator}
    </>
  );
  const props = {
    'data-testid': actionId,
    'data-view-key': 'recent-' + id,
    'aria-label': title,
    title,
    className: 'sf-recent-action',
  };
  return (
    <div className="sf-recent-item" data-testid={testId}>
      {'href' in action ? (
        <a {...props} href={action.href} onClick={action.onClick}
          target={action.external ? '_blank' : undefined} rel={action.external ? 'noreferrer' : undefined}
          onAuxClick={event => { if (action.external && event.button === 1) action.onClick(event); }}>
          {content}
        </a>
      ) : (
        <button {...props} type="button" aria-busy={action.busy} disabled={action.disabled} onClick={action.onClick}>
          {content}
        </button>
      )}
      {menu && <div className="sf-recent-menu">{menu}</div>}
    </div>
  );
}
