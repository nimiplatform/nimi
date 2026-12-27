import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Surface } from '@nimiplatform/kit/ui';
import { HomeSettingsHeading } from '@nimiplatform/home-shell-ui';

export function AccountEntryPanel({ title, children, role }: {
  title: string;
  children: ReactNode;
  role?: 'alert' | 'status';
}) {
  return (
    <main role={role} className="flex min-h-svh flex-col items-center justify-center gap-6 bg-[var(--nimi-surface-canvas)] px-4 py-8 text-[var(--nimi-text-primary)]">
      <Link reloadDocument to="/" className="flex items-center gap-2 text-lg font-semibold">
        <img src="/logo.svg" alt="" width={28} height={28} />
        Nimi Home
      </Link>
      <Surface as="section" tone="card" material="solid" padding="none"
        className="flex w-full max-w-md flex-col gap-5 rounded-[var(--nimi-radius-lg)] border border-[var(--nimi-border-subtle)] p-6 shadow-[var(--nimi-elevation-base)] sm:p-7">
        <HomeSettingsHeading title={title} />
        {children}
      </Surface>
    </main>
  );
}
