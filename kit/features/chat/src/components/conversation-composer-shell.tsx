import React, { type CSSProperties, type ReactNode } from 'react';
import { Surface, cn } from '@nimiplatform/kit/ui';
import { COMPOSER_FOCUS_WITHIN_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';

export type ConversationComposerShellProps = {
  children: ReactNode;
  height?: number | string;
  className?: string;
};

/**
 * Visual container for the conversation composer.
 * Provides the frosted-glass card styling used by canonical chat surfaces.
 * Does NOT include send button — that belongs to the inner ChatComposer.
 */
export function ConversationComposerShell({
  children,
  height,
  className,
}: ConversationComposerShellProps) {
  const style: CSSProperties | undefined = height == null
    ? undefined
    : { height: typeof height === 'number' ? `${height}px` : height };

  return (
    <Surface
      material="glass-chrome"
      tone="card"
      // Base elevation: the composer sits ~20px above the clipped pane edge, so
      // the raised shadow (12px offset / 28px blur) was cut off into a hard band.
      elevation="base"
      padding="none"
      className={cn(
        'shrink-0 rounded-[var(--nimi-radius-xl)]',
        'px-2.5 py-1.5',
        COMPOSER_FOCUS_WITHIN_CLASS_NAME,
        className,
      )}
      style={style}
    >
      {children}
    </Surface>
  );
}
