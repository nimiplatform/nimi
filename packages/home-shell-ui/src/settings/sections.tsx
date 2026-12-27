import type { ReactNode } from 'react';
import { SettingsSectionTitle, cn } from '@nimiplatform/kit/ui';

export function HomeSettingsSection({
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
      {title ? <SettingsSectionTitle description={description}>{title}</SettingsSectionTitle> : null}
      {children}
    </section>
  );
}

export function HomeSettingRow({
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
