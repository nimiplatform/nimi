import { HomeSettingsHeading, HomeSettingsSection as Section, HomeSettingRow as SettingRow } from '@nimiplatform/home-shell-ui';
import { type CSSProperties, type ReactNode } from 'react';
import {
  Button as KitButton,
  SettingsSectionTitle as KitSettingsSectionTitle,
  StatusBadge as KitStatusBadge,
  Toggle as KitToggle,
  cn,
} from '@nimiplatform/kit/ui';
import { DesktopRecessedWell, DesktopStageContent } from '../../components/desktop-unified-stage-shell.js';
import { InlineFeedback, type InlineFeedbackState } from '../../ui/feedback/inline-feedback';

type CardStyle = CSSProperties;

/* ------------------------------------------------------------------ */
/*  PageShell — settings page chrome inside unified 1040px stage      */
/* ------------------------------------------------------------------ */

export function PageShell({
  title,
  description,
  status,
  children,
  footer,
  contentClassName,
  headingAs = 'h2',
}: {
  title: string;
  description?: string;
  status?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  contentClassName?: string;
  headingAs?: 'h1' | 'h2';
}) {
  return (
    <DesktopStageContent
      footer={footer}
      contentClassName={cn('flex flex-col gap-4', contentClassName, 'max-w-[var(--nimi-home-content-max-w)]')}
    >
      <HomeSettingsHeading title={title} description={description} action={status} headingAs={headingAs} />
      {children}
    </DesktopStageContent>
  );
}

/* ------------------------------------------------------------------ */
/*  Section — titled settings section (16px rhythm via PageShell gap) */
/* ------------------------------------------------------------------ */

export { Section, SettingRow };

export function SectionTitle({ children, description }: { children: ReactNode; description?: string }) {
  return <KitSettingsSectionTitle description={description}>{children}</KitSettingsSectionTitle>;
}

/* ------------------------------------------------------------------ */
/*  Card — recessed group well inside solid DesktopUnifiedStageCard   */
/* ------------------------------------------------------------------ */

export function Card({
  children,
  className = '',
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: CardStyle;
}) {
  return (
    <DesktopRecessedWell padding="md" className={className} style={style}>
      {children}
    </DesktopRecessedWell>
  );
}

/* ------------------------------------------------------------------ */
/*  SettingRow / ToggleRow — canonical row composition                */
/* ------------------------------------------------------------------ */

export function ToggleRow({
  icon,
  title,
  description,
  checked,
  onChange,
  disabled,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <SettingRow
      icon={icon}
      title={title}
      description={description}
      className={className}
      control={<KitToggle checked={checked} onValueChange={onChange} disabled={disabled} ariaLabel={title} />}
    />
  );
}

/* ------------------------------------------------------------------ */
/*  InfoRow — label/value row                                         */
/* ------------------------------------------------------------------ */

export function InfoRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between py-2">
      <span className="text-[length:var(--nimi-type-body-size)] text-[var(--nimi-text-secondary)]">{label}</span>
      <span
        className={cn(
          'text-[length:var(--nimi-type-body-size)] font-medium',
          highlight ? 'text-[var(--nimi-action-primary-bg)]' : 'text-[var(--nimi-text-primary)]',
        )}
      >
        {value}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Button — delegates to kit Button, mapping variant→tone            */
/* ------------------------------------------------------------------ */

export function Button({
  children,
  onClick,
  variant = 'primary',
  size = 'md',
  icon,
  disabled,
  className = '',
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  icon?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <KitButton
      tone={variant}
      size={size}
      leadingIcon={icon}
      onClick={onClick}
      disabled={disabled}
      className={className}
    >
      {children}
    </KitButton>
  );
}

/* ------------------------------------------------------------------ */
/*  StatusBadge — delegates to kit StatusBadge, mapping status→tone   */
/* ------------------------------------------------------------------ */

const STATUS_TO_TONE = {
  success: 'success',
  warning: 'warning',
  error: 'danger',
  info: 'info',
} as const;

export function StatusBadge({
  status,
  text,
}: {
  status: 'success' | 'warning' | 'error' | 'info';
  text: string;
}) {
  return (
    <KitStatusBadge tone={STATUS_TO_TONE[status]}>
      {text}
    </KitStatusBadge>
  );
}

/* ------------------------------------------------------------------ */
/*  FormFeedback — real inline feedback (no toast-only dead props)    */
/* ------------------------------------------------------------------ */

export function FormFeedback(props: {
  feedback: InlineFeedbackState | null;
  title?: string;
  onDismiss?: () => void;
  className?: string;
}) {
  return (
    <InlineFeedback
      feedback={props.feedback}
      title={props.title}
      onDismiss={props.onDismiss}
      className={props.className}
    />
  );
}
