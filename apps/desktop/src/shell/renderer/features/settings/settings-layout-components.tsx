import { type CSSProperties, type ReactNode } from 'react';
import {
  Button as KitButton,
  NimiText,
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
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <NimiText
            as={headingAs}
            role="page-title"
            tabIndex={-1}
            className="rounded-md font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
          >
            {title}
          </NimiText>
          {description ? (
            <NimiText role="helper" className="mt-1">
              {description}
            </NimiText>
          ) : null}
        </div>
        {status ? <div className="flex shrink-0 items-center pt-0.5">{status}</div> : null}
      </header>
      {children}
    </DesktopStageContent>
  );
}

/* ------------------------------------------------------------------ */
/*  Section — titled settings section (16px rhythm via PageShell gap) */
/* ------------------------------------------------------------------ */

export function Section({
  title,
  description,
  children,
  className,
}: {
  title?: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('flex flex-col gap-2', className)}>
      {title ? <KitSettingsSectionTitle description={description}>{title}</KitSettingsSectionTitle> : null}
      {children}
    </section>
  );
}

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

export function SettingRow({
  icon,
  title,
  description,
  control,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  control: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-3 py-3', className)}>
      {icon ? (
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--nimi-radius-md)] text-[var(--nimi-text-muted)]">
          {icon}
        </span>
      ) : null}
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-[length:var(--nimi-type-label-size)] font-medium text-[var(--nimi-text-primary)]">{title}</p>
        {description ? (
          <p className="mt-0.5 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">{description}</p>
        ) : null}
      </div>
      <div className="max-w-full shrink-0">{control}</div>
    </div>
  );
}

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
      control={<KitToggle checked={checked} onChange={onChange} disabled={disabled} ariaLabel={title} />}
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
