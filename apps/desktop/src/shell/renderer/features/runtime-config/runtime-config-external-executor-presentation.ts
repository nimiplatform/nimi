import type { TFunction } from 'i18next';
import {
  ExternalExecutorAdapterKind,
  ExternalExecutorAuthKind,
  ExternalExecutorLocality,
  ExternalExecutorStatus,
} from '@nimiplatform/sdk/runtime/wire-types';

export function externalAdapterLabel(kind: ExternalExecutorAdapterKind, t: TFunction): string {
  switch (kind) {
    case ExternalExecutorAdapterKind.COMFYUI_SERVER:
      return t('runtimeConfig.externalExecutors.adapter.comfyuiServer');
    case ExternalExecutorAdapterKind.COMFY_API_V2:
      return t('runtimeConfig.externalExecutors.adapter.comfyApiV2');
    case ExternalExecutorAdapterKind.OLLAMA:
      return t('runtimeConfig.externalExecutors.adapter.ollama');
    default:
      return t('runtimeConfig.externalExecutors.adapter.unspecified');
  }
}

export function externalLocalityLabel(locality: ExternalExecutorLocality, t: TFunction): string {
  switch (locality) {
    case ExternalExecutorLocality.SAME_HOST:
      return t('runtimeConfig.externalExecutors.locality.sameHost');
    case ExternalExecutorLocality.LAN:
      return t('runtimeConfig.externalExecutors.locality.lan');
    case ExternalExecutorLocality.CLOUD:
      return t('runtimeConfig.externalExecutors.locality.cloud');
    default:
      return t('runtimeConfig.externalExecutors.locality.unspecified');
  }
}

export function externalAuthKindLabel(authKind: ExternalExecutorAuthKind, t: TFunction): string {
  switch (authKind) {
    case ExternalExecutorAuthKind.BEARER_TOKEN:
      return t('runtimeConfig.externalExecutors.auth.bearerToken');
    case ExternalExecutorAuthKind.NONE:
      return t('runtimeConfig.externalExecutors.auth.none');
    default:
      return t('runtimeConfig.externalExecutors.auth.none');
  }
}

export function externalStatusLabel(status: ExternalExecutorStatus, t: TFunction): string {
  if (status === ExternalExecutorStatus.ACTIVE) {
    return t('runtimeConfig.externalExecutors.status.active');
  }
  if (status === ExternalExecutorStatus.DISABLED) {
    return t('runtimeConfig.externalExecutors.status.disabled');
  }
  return t('runtimeConfig.externalExecutors.status.unspecified');
}

export function formatShortSha256(value: string): string {
  const normalized = String(value || '').trim().replace(/^sha256:/i, '');
  if (!normalized) return '';
  return normalized.length > 12 ? normalized.slice(0, 12) : normalized;
}

export function formatProtoTimestamp(timestamp?: { readonly seconds?: string; readonly nanos?: number }): string {
  if (!timestamp?.seconds) return '';
  const seconds = Number(timestamp.seconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  try {
    return new Date(seconds * 1000).toLocaleString();
  } catch {
    return '';
  }
}
