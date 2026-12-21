import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { writeOwnerPrivateAtomicJson } from './owner-private-atomic-json.js';

export const LOCAL_DEVELOPMENT_WEB_CONNECT_MAX_BYTES = 300 * 1024;
const MAX_WEB_OFFER_SDP_CHARS = 256 * 1024;
const MAX_WEB_DISCONNECT_IDS = 256;
const MAX_WEB_APPROVAL_ENTRIES = 256;

export class LocalDevelopmentWebError extends Error {
  readonly reasonCode: string;

  constructor(reasonCode: string, cause?: unknown, message = reasonCode) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'LocalDevelopmentWebError';
    this.reasonCode = reasonCode;
  }
}

export type WebDevAccountStatusInput = Readonly<{
  state: string;
  authorizationRevision: string;
  accountProjection?: Readonly<{
    accountId: string;
    displayName: string;
    realmEnvironmentId: string;
  }>;
}>;

export type WebDevAccountSummary = {
  readonly accountId: string;
  readonly displayName: string;
  readonly handle: string | null;
  readonly avatarUrl: string | null;
  readonly accountGeneration: string;
  readonly realmEnvironmentId: string;
};

export type PublicWebDevAccount = {
  readonly accountId: string;
  readonly displayName: string;
  readonly handle: string | null;
  readonly avatarUrl: string | null;
  readonly accountGeneration: string;
};

export type PublicWebDevAppSummary = {
  readonly appId: string;
  readonly displayName: string;
  readonly appAccess: readonly string[];
  readonly capabilityContractRefs: readonly string[];
};

export type PublicWebDevelopmentApproval = {
  readonly requestId: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly origin: string;
  readonly appAccess: readonly string[];
  readonly capabilityContractRefs: readonly string[];
  readonly accountDisplayName: string;
  readonly createdAtUnixMs: number;
};

export type PublicWebDevelopmentRun = {
  readonly runId: string;
  readonly selector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly origin: string;
  readonly shell: 'web';
  readonly state: 'running';
  readonly startedAtUnixMs: number;
};

export type PublicWebDevelopmentRegistration = {
  readonly sourceUnavailable?: true;
  readonly selector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly shell: 'web';
  readonly appAccess: readonly string[];
  readonly capabilityContractRefs: readonly string[];
  readonly sourceGeneration: number;
  readonly declarationGeneration: number;
  readonly registeredAtUnixMs: number;
  readonly updatedAtUnixMs: number;
};

export function extractActiveWebDevAccount(
  status: WebDevAccountStatusInput | null | undefined,
): WebDevAccountSummary | null {
  if (!status) return null;
  if (status.state !== 'authenticated' && status.state !== 'refresh-pending') return null;
  const accountGeneration = typeof status.authorizationRevision === 'string'
    ? status.authorizationRevision.trim()
    : '';
  const projection = status.accountProjection;
  if (!accountGeneration
    || !projection
    || typeof projection.accountId !== 'string'
    || !projection.accountId.trim()
    || typeof projection.realmEnvironmentId !== 'string'
    || !projection.realmEnvironmentId.trim()) {
    return null;
  }
  const accountId = projection.accountId.trim();
  const displayName = typeof projection.displayName === 'string' && projection.displayName.trim()
    ? projection.displayName.trim()
    : accountId;
  return {
    accountId,
    displayName,
    handle: null,
    avatarUrl: null,
    accountGeneration,
    realmEnvironmentId: projection.realmEnvironmentId.trim(),
  };
}

export function projectPublicWebDevAccount(account: WebDevAccountSummary | null): PublicWebDevAccount | null {
  if (!account) return null;
  return {
    accountId: account.accountId,
    displayName: account.displayName,
    handle: account.handle,
    avatarUrl: account.avatarUrl,
    accountGeneration: account.accountGeneration,
  };
}

export function parseWebDevOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 || value.trim() !== value || value.includes('\0')) {
    throw new LocalDevelopmentWebError('local-development-origin-invalid');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new LocalDevelopmentWebError('local-development-origin-invalid');
  }
  if (url.protocol !== 'http:'
    || url.origin !== value
    || !url.port
    || url.username
    || url.password
    || url.pathname !== '/'
    || url.search
    || url.hash
    || !isAllowedLoopbackHostname(url.hostname)) {
    throw new LocalDevelopmentWebError('local-development-origin-invalid');
  }
  const port = Number(url.port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new LocalDevelopmentWebError('local-development-origin-invalid');
  }
  return url.origin;
}

function isAllowedLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === '127.0.0.1' || lower === '[::1]' || lower === 'localhost') return true;
  if (!lower.endsWith('.localhost') || lower.length <= '.localhost'.length) return false;
  const labels = lower.slice(0, -'.localhost'.length).split('.');
  return labels.length > 0 && labels.every((label) => (
    label.length > 0
    && label.length <= 63
    && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label)
  ));
}

export function parseWebDevOfferSdp(value: unknown): string {
  if (typeof value !== 'string'
    || value.length === 0
    || value.length > MAX_WEB_OFFER_SDP_CHARS
    || value.trim().length === 0
    || value.includes('\0')) {
    throw new LocalDevelopmentWebError('local-development-sdp-invalid');
  }
  return value;
}

export function parseWebDevConnectionIds(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_WEB_DISCONNECT_IDS) {
    throw new LocalDevelopmentWebError('local-development-intent-invalid');
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string'
      || item.length === 0
      || item.length > 128
      || !/^[A-Za-z0-9_.:-]+$/u.test(item)) {
      throw new LocalDevelopmentWebError('local-development-intent-invalid');
    }
    if (!seen.has(item)) {
      seen.add(item);
      ids.push(item);
    }
  }
  return ids;
}

type StoredWebApprovalEntry = {
  readonly realmEnvironmentId: string;
  readonly accountId: string;
  readonly registrationHandle: string;
  readonly approvedAtUnixMs: number;
};

type StoredWebApprovalsDocument = {
  readonly schemaVersion: 1;
  readonly approvals: readonly StoredWebApprovalEntry[];
};

export class WebDevApprovalStore {
  private readonly filePath: string;
  private readonly approvals = new Map<string, StoredWebApprovalEntry>();
  private loaded = false;
  private loadPromise: Promise<void> | undefined;

  constructor(homeDirectory: string) {
    this.filePath = path.join(
      path.resolve(homeDirectory),
      '.nimi',
      'run',
      'desktop',
      'local-development',
      'web-approvals.v1.json',
    );
  }

  async has(realmEnvironmentId: string, accountId: string, registrationHandle: string): Promise<boolean> {
    await this.ensureLoaded();
    return this.approvals.has(approvalKey(realmEnvironmentId, accountId, registrationHandle));
  }

  async approve(realmEnvironmentId: string, accountId: string, registrationHandle: string): Promise<void> {
    await this.ensureLoaded();
    const key = approvalKey(realmEnvironmentId, accountId, registrationHandle);
    this.approvals.set(key, {
      realmEnvironmentId,
      accountId,
      registrationHandle,
      approvedAtUnixMs: Date.now(),
    });
    if (this.approvals.size > MAX_WEB_APPROVAL_ENTRIES) {
      const oldest = [...this.approvals.entries()]
        .sort((left, right) => left[1].approvedAtUnixMs - right[1].approvedAtUnixMs)
        .slice(0, this.approvals.size - MAX_WEB_APPROVAL_ENTRIES);
      for (const [staleKey] of oldest) this.approvals.delete(staleKey);
    }
    await this.persistBestEffort();
  }

  async revokeRegistration(registrationHandle: string): Promise<void> {
    await this.ensureLoaded();
    let changed = false;
    for (const [key, entry] of this.approvals) {
      if (entry.registrationHandle === registrationHandle) {
        this.approvals.delete(key);
        changed = true;
      }
    }
    if (changed) await this.persistBestEffort();
  }

  private ensureLoaded(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    this.loadPromise ??= this.loadFromDisk().finally(() => {
      this.loaded = true;
      this.loadPromise = undefined;
    });
    return this.loadPromise;
  }

  private async loadFromDisk(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      const doc = parsed as Partial<StoredWebApprovalsDocument>;
      if (doc.schemaVersion !== 1 || !Array.isArray(doc.approvals)) return;
      for (const entry of doc.approvals.slice(0, MAX_WEB_APPROVAL_ENTRIES)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const row = entry as Partial<StoredWebApprovalEntry>;
        if (typeof row.realmEnvironmentId !== 'string' || !row.realmEnvironmentId.trim()
          || typeof row.accountId !== 'string' || !row.accountId.trim()
          || typeof row.registrationHandle !== 'string' || !/^[0-9a-f]{64}$/u.test(row.registrationHandle)) {
          continue;
        }
        const key = approvalKey(row.realmEnvironmentId, row.accountId, row.registrationHandle);
        if (!this.approvals.has(key)) {
          this.approvals.set(key, {
            realmEnvironmentId: row.realmEnvironmentId,
            accountId: row.accountId,
            registrationHandle: row.registrationHandle,
            approvedAtUnixMs: typeof row.approvedAtUnixMs === 'number' && Number.isSafeInteger(row.approvedAtUnixMs)
              ? row.approvedAtUnixMs
              : 0,
          });
        }
      }
    } catch {
      // Missing or unreadable approval file starts empty (fail closed).
    }
  }

  private async persistBestEffort(): Promise<void> {
    const document: StoredWebApprovalsDocument = {
      schemaVersion: 1,
      approvals: [...this.approvals.values()],
    };
    try {
      await writeOwnerPrivateAtomicJson(this.filePath, document, 'local-development-web-approvals');
    } catch {
      // Keep in-memory approval if non-owner test directories reject atomic persistence.
    }
  }
}

function approvalKey(realmEnvironmentId: string, accountId: string, registrationHandle: string): string {
  return `${realmEnvironmentId}\0${accountId}\0${registrationHandle}`;
}
