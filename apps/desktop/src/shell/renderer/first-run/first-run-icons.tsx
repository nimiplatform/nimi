// First-Run Wizard Icons — small inline SVG glyphs for the onboarding UI.
//
// These are local presentation glyphs for the first-run takeover only. They
// are deliberately minimal stroke icons that match the kit visual language
// (currentColor stroke, 1.5 width, rounded caps) without pulling an icon
// dependency into the bootstrap-critical first-run path.

import type { ReactElement, SVGProps } from 'react';

type GlyphProps = SVGProps<SVGSVGElement>;

function Svg({ children, ...props }: GlyphProps & { children: React.ReactNode }): ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      {children}
    </svg>
  );
}

export function FolderIcon(props: GlyphProps): ReactElement {
  return (
    <Svg {...props}>
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.5h7A1.5 1.5 0 0 1 19 10v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 3 17z" />
    </Svg>
  );
}

/** A solid filled check-circle, used for completed/selected affordances. */
export function CheckCircleFilledIcon(props: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden {...props}>
      <circle cx="12" cy="12" r="10" fill="currentColor" />
      <path
        d="m8 12.2 2.6 2.6 5.4-6"
        stroke="var(--nimi-surface-card, #fff)"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function WrenchIcon(props: GlyphProps): ReactElement {
  return (
    <Svg {...props}>
      <path d="M15.5 6.5a4 4 0 0 0-5.2 5.2L4 18l2 2 6.3-6.3a4 4 0 0 0 5.2-5.2l-2.6 2.6-2.5-.7-.7-2.5z" />
    </Svg>
  );
}

export function AlertIcon(props: GlyphProps): ReactElement {
  return (
    <Svg {...props}>
      <path d="M12 4 2.5 20h19z" />
      <path d="M12 10v4M12 17.2v.1" />
    </Svg>
  );
}
