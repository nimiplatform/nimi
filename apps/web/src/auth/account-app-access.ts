import type { CardStatusBadge } from '@nimiplatform/storefront-ui';
import type { StorefrontCard } from '@nimiplatform/storefront-ui/core';
import { readRuntimeClientSource } from '@nimiplatform/sdk/realm/runtime-client';
import { RemoteSourceAccessState, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import { isRecord, readProductSummary } from '../pages/hosted-directory-data.js';

export type AdmittedSource = Awaited<ReturnType<typeof readRuntimeClientSource>>;
export type AppAccessStatus =
  | 'no-web'
  | 'unbound'
  | 'offline'
  | 'unknown'
  | 'allowed'
  | 'new'
  | 'updated'
  | 'pending'
  | 'paused';

type PublishedApp = Pick<StorefrontCard, 'app_id' | 'web'>;

export type WorkspaceApp = Pick<
  StorefrontCard,
  | 'app_id'
  | 'slug'
  | 'web'
  | 'names'
  | 'display_name'
  | 'summaries'
  | 'taglines'
  | 'default_locale'
  | 'distribution_modes'
  | 'bundled_target'
  | 'pc_targets'
  | 'media'
> & { legacyIcon?: string };

export function readWorkspaceApp(value: unknown): WorkspaceApp | null {
  if (!isRecord(value)) return null;
  const summary = readProductSummary(value);
  if (!summary || summary.blocked) return null;
  if (summary.storefront) return summary.storefront;
  if (
    typeof value.app_id !== 'string'
    || !value.app_id.trim()
    || !Array.isArray(value.pc_targets)
    || !value.pc_targets.every((v) => typeof v === 'string')
  ) {
    return null;
  }
  return {
    app_id: value.app_id,
    slug: summary.slug,
    web: summary.web,
    display_name: summary.display_name,
    names: {},
    taglines: {},
    summaries: summary.summary,
    default_locale: null,
    media: null,
    legacyIcon: summary.icon_url ?? undefined,
    distribution_modes: value.pc_targets.length ? ['desktop'] : [],
    bundled_target: null,
    pc_targets: value.pc_targets,
  };
}

export function matchesPublishedSource(app: PublishedApp, source: AdmittedSource | undefined): boolean {
  const web = app.web;
  return Boolean(
    web?.client_id
    && source
    && source.clientId === web.client_id
    && source.appId === app.app_id
    && source.kind === 'web'
    && source.role === 'app'
    && source.origin === new URL(web.url).origin
    && source.redirectUri === web.url
    && Number.isSafeInteger(source.sourceRevision)
    && source.sourceRevision > 0,
  );
}

export function projectAppAccess(
  app: PublishedApp,
  bindingId: string | null | undefined,
  presence: string,
  access: GetRemoteAccessStateResponse | null,
  source: AdmittedSource | undefined,
  now: number,
): { status: AppAccessStatus; expiresAt?: number } {
  if (!app.web) return { status: 'no-web' };
  if (!app.web.client_id) return { status: 'unknown' };
  if (bindingId === null) return { status: 'unbound' };
  if (bindingId && presence === 'offline') return { status: 'offline' };
  if (!bindingId || !access || access.bindingId !== bindingId || !source || !matchesPublishedSource(app, source)) {
    return { status: 'unknown' };
  }
  const row = access.sources.find((item) => item.clientId === source.clientId);
  if (!row) return { status: 'new' };
  if (row.officialManager || row.appId !== app.app_id || row.origin !== source.origin) {
    return { status: 'unknown' };
  }
  if (row.sourceRevision !== String(source.sourceRevision) || row.state === RemoteSourceAccessState.CHANGED) {
    return { status: 'updated' };
  }
  if (row.state === RemoteSourceAccessState.PAUSED) return { status: 'paused' };
  if (row.state === RemoteSourceAccessState.ALLOWED) return { status: 'allowed' };
  if (row.state === RemoteSourceAccessState.PENDING) {
    const expiry = row.pendingExpiresAt;
    const expiresAt = expiry && Number(expiry.seconds) * 1000 + Math.floor(expiry.nanos / 1e6);
    if (row.pendingRequestId && expiresAt && Number.isSafeInteger(expiresAt) && expiresAt > now) {
      return { status: 'pending', expiresAt };
    }
    return { status: 'new' };
  }
  return { status: 'unknown' };
}

export function appAccessBadgeForCard(
  status: AppAccessStatus,
  locale: string,
): CardStatusBadge {
  const zh = locale.toLowerCase().startsWith('zh');
  switch (status) {
    case 'allowed':
      return { id: 'access-allowed', label: zh ? '已获准接入' : 'Access approved', tone: 'ready' };
    case 'new':
      return { id: 'access-new', label: zh ? '首次需确认' : 'Pair on PC', tone: 'web' };
    case 'updated':
      return { id: 'access-updated', label: zh ? '来源已更新' : 'Reconfirm on PC', tone: 'web' };
    case 'pending':
      return { id: 'access-pending', label: zh ? '请在电脑端确认' : 'Confirm in PC Home', tone: 'web' };
    case 'paused':
      return { id: 'access-paused', label: zh ? '已暂停接入' : 'Access paused', tone: 'muted' };
    case 'offline':
      return { id: 'access-offline', label: zh ? '主电脑离线' : 'PC offline', tone: 'muted' };
    case 'unbound':
      return { id: 'access-unbound', label: zh ? '需绑定主电脑' : 'Bind primary PC', tone: 'muted' };
    case 'unknown':
      return { id: 'access-unknown', label: zh ? '接入状态未知' : 'Access unknown', tone: 'muted' };
    case 'no-web':
    default:
      return { id: 'access-no-web', label: zh ? '仅桌面版' : 'Desktop only', tone: 'muted' };
  }
}
