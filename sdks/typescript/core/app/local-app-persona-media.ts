import { assertExactKeys, assertExactProjectionKeys, localAppError, localAppProjectionError } from './local-app-runtime-platform-validation.js';
import type { RuntimeTypedClient } from '../../core-generated/runtime-typed-client.js';
import type { PersonaCharacterReadinessDto } from '../../core-generated/realm-typed-client.js';

export type NimiPersonaMediaRole = 'avatar' | 'profileCover' | 'portrait' | 'referenceImage' | 'voiceSample';
export type NimiPersonaMediaAccess = 'SIGNED' | 'PUBLIC';
export type NimiPersonaMediaTarget = Readonly<{
  personaCharacterId: string; baseContentHash: string; baseContentRevision: number;
  role: NimiPersonaMediaRole; resourceId: string;
}>;
export type NimiPersonaMediaInput = Readonly<Omit<NimiPersonaMediaTarget, 'resourceId'> & {
  relativePath: string; mediaType: string; sizeBytes: number; sha256: string; requestId: string;
} & ({ action: 'prepare'; resourceId?: never } | { action: 'upload' | 'finalize' | 'status' | 'cancel'; resourceId: string })>;
export type NimiPersonaMediaAccessInput = Readonly<NimiPersonaMediaTarget & {
  sha256: string; expectedAccess: NimiPersonaMediaAccess; deliveryAccess: NimiPersonaMediaAccess;
  expectedPublicationGeneration: number; confirmed: true;
}>;
const uploadStates = ['', 'PREPARED', 'QUEUED', 'FREEZING', 'PROCESSING', 'COMMITTED', 'FAILED', 'CANCELED'] as const;
const deliveryStates = ['PROCESSING', 'PUBLISHING', 'READY', 'REVOKING', 'REVOKED', 'FAILED', 'UNAVAILABLE'] as const;
export type NimiPersonaMediaReceipt = Readonly<{
  resourceId: string; publicationGeneration: number | null; ready: boolean; sha256: string; role: NimiPersonaMediaRole;
  deliveryAccess: NimiPersonaMediaAccess; deliveryState: typeof deliveryStates[number];
  uploadState: typeof uploadStates[number]; failureCode: string;
  expiresAt: string; revocationNotBefore: string; mediaType: string; sizeBytes: number; putConfirmed: boolean;
}>;
export type NimiPersonaReadiness = Readonly<{
  personaCharacterId: string; worldId: string; sourceHash: string; contentHash: string; contentRevision: number;
  validityStatus: 'valid' | 'invalid'; coverageStatus: 'ready' | 'blocked' | 'invalid';
  publicMediaIssues: PersonaCharacterReadinessDto['publicMediaIssues'];
  discoveryBlockers: PersonaCharacterReadinessDto['discoveryBlockers'];
  packetBlockers: PersonaCharacterReadinessDto['packetBlockers'];
}>;
export type NimiAppPersonaMediaShell = {
  storeMedia(input: NimiPersonaMediaInput): Promise<unknown>;
  inspectMedia(input: NimiPersonaMediaTarget): Promise<unknown>;
  setAccess(input: NimiPersonaMediaAccessInput): Promise<unknown>;
};
export type NimiAppPersonaMediaClient = {
  storeMedia(input: NimiPersonaMediaInput): Promise<NimiPersonaMediaReceipt>;
  inspectMedia(input: NimiPersonaMediaTarget): Promise<NimiPersonaMediaReceipt>;
  setAccess(input: NimiPersonaMediaAccessInput): Promise<NimiPersonaMediaReceipt>;
};
const identifier = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/u.test(v);
const text = (v: unknown, max = 512) => typeof v === 'string' && v.trim() === v && !!v && new TextEncoder().encode(v).length <= max && !/[\u0000-\u001f\u007f-\u009f]/u.test(v);
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const sha = (v: unknown) => typeof v === 'string' && /^sha256:[a-f0-9]{64}$/u.test(v);
const revision = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= 0xffffffff;
const generation = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2147483647;
const access = (v: unknown) => v === 'SIGNED' || v === 'PUBLIC';
const when = (v: unknown) => v === '' || typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v));
const localFileLimit = 32 * 1024 * 1024;
const realmAudioLimit = 128 * 1024 * 1024;
const size = (v: unknown, limit: number) => Number.isSafeInteger(v) && Number(v) >= 1 && Number(v) <= limit;
const targetKeys = ['personaCharacterId', 'baseContentHash', 'baseContentRevision', 'role', 'resourceId'];
const mime = (role: unknown, v: unknown, existing: boolean) => typeof v === 'string' && (role === 'voiceSample'
  ? /^audio\/(wav|mpeg|flac|ogg|mp4|webm)$/u.test(v)
  : /^image\/(png|jpeg|webp|gif)$/u.test(v) || existing && (v === 'image/avif' || v === 'image/svg+xml'));
function invalid(): never {
  return localAppError('Invalid Persona media request.', 'SDK_LOCAL_APP_INPUT_INVALID', 'check_persona_media');
}
function target(input: Record<string, unknown>, needsResource: boolean) {
  if (!text(input.personaCharacterId) || !hash(input.baseContentHash) || !revision(input.baseContentRevision)
    || !('action' in input) && Number(input.baseContentRevision) > 2147483647
    || (needsResource ? !identifier(input.resourceId) : input.resourceId !== undefined)
    || !['avatar','portrait','profileCover','referenceImage','voiceSample'].includes(input.role as string)) invalid();
}

export function validatePersonaMedia(input: unknown): asserts input is NimiPersonaMediaInput {
  assertExactKeys(input, [...targetKeys, 'relativePath', 'mediaType', 'sizeBytes', 'sha256', 'requestId', 'action'], 'Persona media');
  target(input, input.action !== 'prepare');
  if (!['prepare','upload','finalize','status','cancel'].includes(input.action as string) || !identifier(input.requestId)
    || !text(input.relativePath, 1024) || typeof input.relativePath !== 'string' || input.relativePath.includes('\\')
    || input.relativePath.split('/').some(part => !part || part === '..' || part === '.')
    || !mime(input.role, input.mediaType, false) || !size(input.sizeBytes, localFileLimit) || !sha(input.sha256)) invalid();
}
export function validatePersonaMediaTarget(input: unknown): asserts input is NimiPersonaMediaTarget {
  assertExactKeys(input, targetKeys, 'Persona media target');
  target(input, true);
}
export function validatePersonaAccess(input: unknown): asserts input is NimiPersonaMediaAccessInput {
  assertExactKeys(input, [...targetKeys,'sha256','expectedAccess','deliveryAccess','expectedPublicationGeneration','confirmed'], 'Persona media access');
  target(input, true);
  if (!sha(input.sha256) || input.confirmed !== true || !access(input.expectedAccess)
    || !access(input.deliveryAccess) || !generation(input.expectedPublicationGeneration)) invalid();
}
export function validatePersonaReadiness(input: unknown): asserts input is {personaCharacterId: string} {
  assertExactKeys(input, ['personaCharacterId'], 'Persona readiness');
  if (!text(input.personaCharacterId)) invalid();
}

function receipt(value: unknown, input: NimiPersonaMediaInput | NimiPersonaMediaTarget | NimiPersonaMediaAccessInput) {
  assertExactProjectionKeys(value, ['resourceId','publicationGeneration','ready','sha256','role','deliveryAccess','deliveryState','uploadState','failureCode',
    'expiresAt','revocationNotBefore','mediaType','sizeBytes','putConfirmed'], 'Persona receipt');
  if (value.role !== input.role || !identifier(value.resourceId) || (input.resourceId && input.resourceId !== value.resourceId)
    || !sha(value.sha256) || 'sha256' in input && input.sha256 !== value.sha256 || !access(value.deliveryAccess)
    || 'deliveryAccess' in input && value.deliveryAccess !== input.deliveryAccess
    || !mime(input.role, value.mediaType, !('action' in input)) || !size(value.sizeBytes, input.role === 'voiceSample' ? realmAudioLimit : localFileLimit)
    || 'action' in input && (value.mediaType !== input.mediaType || value.sizeBytes !== input.sizeBytes || !value.uploadState)
    || 'action' in input && input.action === 'cancel' && value.uploadState !== 'CANCELED'
    || 'action' in input && input.action === 'finalize' && value.uploadState === 'PREPARED'
    || typeof value.ready !== 'boolean' || typeof value.putConfirmed !== 'boolean'
    || (value.ready ? !generation(value.publicationGeneration) : value.publicationGeneration !== null)
    || (value.putConfirmed && (!('action' in input) || input.action !== 'upload' || value.uploadState !== 'PREPARED'))
    || !deliveryStates.includes(value.deliveryState as never) || !uploadStates.includes(value.uploadState as never)
    || value.uploadState && value.uploadState !== 'COMMITTED' && value.uploadState !== 'CANCELED' && value.deliveryAccess !== 'SIGNED'
    || value.ready && (value.deliveryState !== 'READY' || value.uploadState && value.uploadState !== 'COMMITTED')
    || value.failureCode !== '' && !identifier(value.failureCode) || !when(value.expiresAt) || !when(value.revocationNotBefore)
    || value.uploadState === 'PREPARED' && !value.expiresAt) localAppProjectionError('Persona receipt');
  if ('expectedPublicationGeneration' in input) {
    if (value.uploadState && value.uploadState !== 'COMMITTED') localAppProjectionError('Persona access receipt');
    const changed = input.expectedAccess !== input.deliveryAccess;
    if (value.ready
      ? value.publicationGeneration !== input.expectedPublicationGeneration + (changed ? 1 : 0)
      : !changed || !['PUBLISHING', 'REVOKING'].includes(value.deliveryState as string)) localAppProjectionError('Persona access receipt');
  }
  return Object.freeze({ ...value }) as NimiPersonaMediaReceipt;
}

export function projectPersonaReadiness(value: unknown, id: string): NimiPersonaReadiness {
  assertExactProjectionKeys(value, ['personaCharacterId','worldId','sourceHash','contentHash','contentRevision','validityStatus',
    'coverageStatus','publicMediaIssues','discoveryBlockers','packetBlockers'], 'Persona readiness');
  const values = (v: unknown, allowed: string[]) => Array.isArray(v) && v.length <= 32 && v.every(item => allowed.includes(item));
  if (value.personaCharacterId !== id || !text(value.worldId) || !hash(value.contentHash) || !hash(value.sourceHash)
    || !revision(value.contentRevision) || !['valid','invalid'].includes(value.validityStatus as string)
    || !['ready','blocked','invalid'].includes(value.coverageStatus as string)
    || !values(value.discoveryBlockers,['source_not_public','world_not_public','source_withdrawn'])
    || !values(value.packetBlockers,['source_withdrawn','world_access_denied','source_invalid','profile_incomplete','source_not_ready',
      'character_declaration_missing','world_declaration_missing','media_unavailable','dependency_invalid'])
    || !Array.isArray(value.publicMediaIssues) || value.publicMediaIssues.length > 4096) localAppProjectionError('Persona readiness');
  for (const issue of value.publicMediaIssues) {
    assertExactProjectionKeys(issue, ['path','refId','code'], 'Persona media issue');
    if (!text(issue.path) || !text(issue.refId) || !['resource_unavailable','resource_not_ready','resource_type_mismatch','resource_purpose_invalid',
      'resource_environment_mismatch','resource_not_public','resource_not_published','resource_rendition_unavailable'].includes(issue.code as string)) {
      localAppProjectionError('Persona media issue');
    }
    Object.freeze(issue);
  }
  Object.freeze(value.publicMediaIssues);
  Object.freeze(value.discoveryBlockers);
  Object.freeze(value.packetBlockers);
  return Object.freeze(value as NimiPersonaReadiness);
}

// @nimi-authority: rule.nimi.sdks.feature-clients.persona-media
export function createNimiAppPersonaMediaClient(shell: NimiAppPersonaMediaShell): NimiAppPersonaMediaClient {
  const client: NimiAppPersonaMediaClient = {
    async storeMedia(input) {
      validatePersonaMedia(input);
      const sent = Object.freeze({ ...input });
      return receipt(await shell.storeMedia(sent), sent);
    },
    async inspectMedia(input) {
      validatePersonaMediaTarget(input);
      const sent = Object.freeze({ ...input });
      return receipt(await shell.inspectMedia(sent), sent);
    },
    async setAccess(input) {
      validatePersonaAccess(input);
      const sent = Object.freeze({ ...input });
      return receipt(await shell.setAccess(sent), sent);
    },
  };
  return Object.freeze(client);
}

export function createNimiAppPersonaMediaRuntimeClient(runtime: Pick<RuntimeTypedClient, 'storeLocalAppPersonaMedia'
  | 'inspectLocalAppPersonaMedia' | 'setLocalAppPersonaMediaAccess' | 'getLocalAppPersonaReadiness'>) {
  type WireReply = Awaited<ReturnType<typeof runtime.inspectLocalAppPersonaMedia>>;
  const project = ({ receipt }: WireReply) => {
    if (!receipt) localAppProjectionError('Persona receipt');
    return { ...receipt, publicationGeneration: receipt.publicationGeneration ?? null };
  };
  const media = createNimiAppPersonaMediaClient({
    storeMedia: async input => project(await runtime.storeLocalAppPersonaMedia({ ...input, resourceId: input.resourceId ?? '' }, { timeoutMs: 120000 })),
    inspectMedia: async input => project(await runtime.inspectLocalAppPersonaMedia(input, { timeoutMs: 60000 })),
    setAccess: async input => project(await runtime.setLocalAppPersonaMediaAccess(input, { timeoutMs: 90000 })),
  });
  return Object.freeze({ ...media, async getReadiness(input: {personaCharacterId: string}) {
    validatePersonaReadiness(input);
    const id = input.personaCharacterId;
    return projectPersonaReadiness(await runtime.getLocalAppPersonaReadiness({ personaCharacterId: id }), id);
  } });
}
