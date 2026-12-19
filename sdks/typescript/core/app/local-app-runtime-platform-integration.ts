import { IntegrationConnectionSetupAction } from '../../core-generated/runtime-protobuf/runtime/v1/integration.js';
import type { ListIntegrationCatalogRequest, ListIntegrationCatalogResponse, ListIntegrationConnectionsRequest, ListIntegrationConnectionsResponse, InvokeIntegrationCallRequest, InvokeIntegrationCallResponse, GetIntegrationCallRequest, GetIntegrationCallResponse, ListIntegrationCallsRequest, ListIntegrationCallsResponse, CancelIntegrationCallRequest, CancelIntegrationCallResponse, RegisterIntegrationProviderRequest, RegisterIntegrationProviderResponse, UnregisterIntegrationProviderRequest, UnregisterIntegrationProviderResponse, PollIntegrationProviderRequest, PollIntegrationProviderResponse, CompleteIntegrationProviderRequest, CompleteIntegrationProviderResponse, GetIntegrationManagementRequest, GetIntegrationManagementResponse, PutIntegrationConnectionRequest, PutIntegrationConnectionResponse, RemoveIntegrationConnectionRequest, RemoveIntegrationConnectionResponse, SetIntegrationPermissionRequest, SetIntegrationPermissionResponse, IntegrationOperation, IntegrationTarget, IntegrationPermission, IntegrationConsumer, IntegrationCall, IntegrationProviderCall, IntegrationConnectionConfig, IntegrationConnectionSetup, StartIntegrationConnectionSetupRequest, GetIntegrationConnectionSetupRequest, SubmitIntegrationConnectionSetupRequest, CancelIntegrationConnectionSetupRequest } from '../../core-generated/runtime-protobuf/runtime/v1/integration.js';
import type { RuntimeTypedClient } from '../../core-generated/runtime-typed-client.js';
import { createNimiError } from '../../types';
import { asRecord, assertExactKeys, assertExactProjectionKeys, localAppError, localAppProjectionError } from './local-app-runtime-platform-validation.js';

export type NimiIntegrationOperation = Readonly<IntegrationOperation>;
export type NimiIntegrationProviderOperation = Readonly<Omit<IntegrationOperation, 'retryPolicy' | 'supportsCancel'>> & {
  readonly retryPolicy: 'none';
  readonly supportsCancel: false;
};
export type NimiIntegrationTarget = Readonly<Omit<IntegrationTarget, 'operations' | 'permittedOperations'>> & { readonly operations: readonly NimiIntegrationOperation[]; readonly permittedOperations: readonly string[] };
export type NimiIntegrationPermission = Readonly<Omit<IntegrationPermission, 'operations' | 'consumer'>> & { readonly operations: readonly string[]; readonly consumer: NimiIntegrationConsumer | null };
export type NimiIntegrationConsumer = Readonly<IntegrationConsumer>;
export type NimiIntegrationCall = Readonly<Omit<IntegrationCall, 'createdAt' | 'updatedAt' | 'status'>> & { readonly createdAt: string | null; readonly updatedAt: string | null; readonly status: 'accepted' | 'completed' | 'failed' | 'canceled' | 'unconfirmed' };
export type NimiIntegrationProviderCall = Readonly<IntegrationProviderCall>;
export type NimiIntegrationProviderPoll = { readonly calls: readonly NimiIntegrationProviderCall[]; readonly canceledCallIds: readonly string[] };
export type NimiIntegrationManagement = { readonly targets: readonly NimiIntegrationTarget[]; readonly permissions: readonly NimiIntegrationPermission[]; readonly consumers: readonly NimiIntegrationConsumer[]; readonly calls: readonly NimiIntegrationCall[];
  /** Optional Home management labels keyed by the registration's account-scoped consumer reference. */
  readonly developmentConsumerShells?: Readonly<Record<string, 'web' | 'electron'>>;
  /** Trusted Home display only. A reference remains the only permission selector. */
  readonly appRegistrations?: Readonly<Record<string, Readonly<{appId:string; sourceKind:string; registeredAt:string}>>>;
};
export type NimiIntegrationInvokeIntegrationCallInput = Readonly<InvokeIntegrationCallRequest>;
export type NimiIntegrationGetIntegrationCallInput = Readonly<GetIntegrationCallRequest>;
export type NimiIntegrationListIntegrationCallsInput = Readonly<ListIntegrationCallsRequest>;
export type NimiIntegrationCancelIntegrationCallInput = Readonly<CancelIntegrationCallRequest>;
export type NimiIntegrationRegisterIntegrationProviderInput = Readonly<Omit<RegisterIntegrationProviderRequest, 'operations'>> & {
  readonly operations: readonly NimiIntegrationProviderOperation[];
};
export type NimiIntegrationUnregisterIntegrationProviderInput = Readonly<UnregisterIntegrationProviderRequest>;
export type NimiIntegrationPollIntegrationProviderInput = Readonly<PollIntegrationProviderRequest>;
export type NimiIntegrationCompleteIntegrationProviderInput = Readonly<CompleteIntegrationProviderRequest>;
export type NimiIntegrationConnectionConfig =
  | { readonly mcp: { readonly endpoint: string } }
  | { readonly telegram: Readonly<Record<string, never>> }
  | { readonly weixin: Readonly<Record<string, never>> }
  | { readonly feishu: { readonly setupMode: 'manual'; readonly appId: string } | { readonly setupMode: 'create'; readonly appId?: never } }
  | { readonly qqOfficial: { readonly appId: string } }
  | { readonly onebotV11: { readonly listener: string; readonly selfId: string } };
export type NimiIntegrationConnectionSetup = Readonly<Omit<IntegrationConnectionSetup, 'expiresAt' | 'status'>> & { readonly expiresAt: string; readonly status: 'awaiting-input' | 'awaiting-confirmation' | 'awaiting-new-target' | 'verifying' | 'completed' | 'already-bound' | 'failed' | 'canceled' | 'expired' };
// Weixin may omit the local display name; Runtime names the verified account.
// Other adapters still require their existing nonempty display name.
export type NimiIntegrationPutIntegrationConnectionInput = Readonly<Omit<PutIntegrationConnectionRequest, 'config' | 'displayName'>> & { readonly displayName?: string; readonly config: NimiIntegrationConnectionConfig };
export type NimiIntegrationStartConnectionSetupInput = Readonly<Omit<StartIntegrationConnectionSetupRequest, 'config' | 'displayName'>> & { readonly displayName?: string; readonly config: NimiIntegrationConnectionConfig };
export type NimiIntegrationGetConnectionSetupInput = Readonly<GetIntegrationConnectionSetupRequest>;
export type NimiIntegrationSubmitConnectionSetupInput = Readonly<Omit<SubmitIntegrationConnectionSetupRequest, 'action'>> & { readonly action?: 'create-new-target' };
export type NimiIntegrationCancelConnectionSetupInput = Readonly<CancelIntegrationConnectionSetupRequest>;
export type NimiIntegrationRemoveIntegrationConnectionInput = Readonly<RemoveIntegrationConnectionRequest>;
export type NimiIntegrationSetIntegrationPermissionInput = Readonly<SetIntegrationPermissionRequest>;
export type NimiLocalAppIntegrationShell = {
  readonly startConnectionSetup: (input: NimiIntegrationStartConnectionSetupInput) => Promise<unknown>;
  readonly getConnectionSetup: (input: NimiIntegrationGetConnectionSetupInput) => Promise<unknown>;
  readonly submitConnectionSetup: (input: NimiIntegrationSubmitConnectionSetupInput) => Promise<unknown>;
  readonly cancelConnectionSetup: (input: NimiIntegrationCancelConnectionSetupInput) => Promise<unknown>;
  readonly listCatalog: () => Promise<unknown>;
  readonly listConnections: () => Promise<unknown>;
  readonly invoke: (input: NimiIntegrationInvokeIntegrationCallInput) => Promise<unknown>;
  readonly getCall: (input: NimiIntegrationGetIntegrationCallInput) => Promise<unknown>;
  readonly listCalls: (input: NimiIntegrationListIntegrationCallsInput) => Promise<unknown>;
  readonly cancelCall: (input: NimiIntegrationCancelIntegrationCallInput) => Promise<unknown>;
  readonly registerProvider: (input: NimiIntegrationRegisterIntegrationProviderInput) => Promise<unknown>;
  readonly unregisterProvider: (input: NimiIntegrationUnregisterIntegrationProviderInput) => Promise<unknown>;
  readonly pollProvider: (input: NimiIntegrationPollIntegrationProviderInput) => Promise<unknown>;
  readonly completeProvider: (input: NimiIntegrationCompleteIntegrationProviderInput) => Promise<unknown>;
  readonly getManagement: () => Promise<unknown>;
  readonly putConnection: (input: NimiIntegrationPutIntegrationConnectionInput) => Promise<unknown>;
  readonly removeConnection: (input: NimiIntegrationRemoveIntegrationConnectionInput) => Promise<unknown>;
  readonly setPermission: (input: NimiIntegrationSetIntegrationPermissionInput) => Promise<unknown>;
};
export type NimiLocalAppIntegrationClient = {
  readonly startConnectionSetup: (input: NimiIntegrationStartConnectionSetupInput) => Promise<NimiIntegrationConnectionSetup>;
  readonly getConnectionSetup: (input: NimiIntegrationGetConnectionSetupInput) => Promise<NimiIntegrationConnectionSetup>;
  readonly submitConnectionSetup: (input: NimiIntegrationSubmitConnectionSetupInput) => Promise<NimiIntegrationConnectionSetup>;
  readonly cancelConnectionSetup: (input: NimiIntegrationCancelConnectionSetupInput) => Promise<NimiIntegrationConnectionSetup>;
  readonly listCatalog: () => Promise<readonly NimiIntegrationTarget[]>;
  readonly listConnections: () => Promise<readonly NimiIntegrationTarget[]>;
  readonly invoke: (input: NimiIntegrationInvokeIntegrationCallInput) => Promise<NimiIntegrationCall>;
  readonly getCall: (input: NimiIntegrationGetIntegrationCallInput) => Promise<NimiIntegrationCall>;
  readonly listCalls: (input: NimiIntegrationListIntegrationCallsInput) => Promise<readonly NimiIntegrationCall[]>;
  readonly cancelCall: (input: NimiIntegrationCancelIntegrationCallInput) => Promise<NimiIntegrationCall>;
  readonly registerProvider: (input: NimiIntegrationRegisterIntegrationProviderInput) => Promise<NimiIntegrationTarget>;
  readonly unregisterProvider: (input: NimiIntegrationUnregisterIntegrationProviderInput) => Promise<Readonly<UnregisterIntegrationProviderResponse>>;
  readonly pollProvider: (input: NimiIntegrationPollIntegrationProviderInput) => Promise<NimiIntegrationProviderPoll>;
  readonly completeProvider: (input: NimiIntegrationCompleteIntegrationProviderInput) => Promise<Readonly<CompleteIntegrationProviderResponse>>;
  readonly getManagement: () => Promise<NimiIntegrationManagement>;
  readonly putConnection: (input: NimiIntegrationPutIntegrationConnectionInput) => Promise<NimiIntegrationTarget>;
  readonly removeConnection: (input: NimiIntegrationRemoveIntegrationConnectionInput) => Promise<Readonly<RemoveIntegrationConnectionResponse>>;
  readonly setPermission: (input: NimiIntegrationSetIntegrationPermissionInput) => Promise<NimiIntegrationPermission>;
};
export type NimiLocalAppIntegrationMethod = keyof NimiLocalAppIntegrationShell;
const INPUT_KEYS: Record<NimiLocalAppIntegrationMethod, readonly string[]> = {"listCatalog": [], "listConnections": [], "invoke": ["targetRef", "operation", "inputJson"], "getCall": ["callId"], "listCalls": ["limit"], "cancelCall": ["callId"], "registerProvider": ["integrationId", "displayName", "operations", "skill"], "unregisterProvider": ["targetRef"], "pollProvider": ["waitMs"], "completeProvider": ["callId", "resultJson", "errorCode"], "getManagement": [], "putConnection": ["targetRef", "adapter", "displayName", "accountLabel", "secret", "config"], "startConnectionSetup": ["targetRef", "adapter", "displayName", "accountLabel", "config"], "getConnectionSetup": ["setupId"], "submitConnectionSetup": ["setupId", "secret", "verificationCode", "action"], "cancelConnectionSetup": ["setupId"], "removeConnection": ["targetRef"], "setPermission": ["consumerRef", "targetRef", "operations"]};
export function validateNimiLocalAppIntegrationInput(method: NimiLocalAppIntegrationMethod, value: unknown): Record<string, unknown> {
  const record = asRecord(value);
  const input = record ? { ...record } : undefined;
  const connectionInput = method === 'putConnection' || method === 'startConnectionSetup';
  if (connectionInput && input?.adapter === 'weixin' && input.displayName === undefined) input.displayName = '';
  if (method === 'submitConnectionSetup' && input && input.action === undefined) input.action = '';
  const optional = method === 'invoke' ? ['files'] : method === 'completeProvider' ? ['receiveInputs', 'output'] : [];
  assertExactKeys(input, [...INPUT_KEYS[method], ...optional.filter(key => input?.[key] !== undefined)], 'Integration input');
  if (input.files !== undefined) {
    const files = asRecord(input.files);
    assertExactKeys(files, ['inputs', 'outputPath'], 'Integration files');
    if (!Array.isArray(files.inputs) || files.inputs.length > 8) return invalid();
    const inputs = files.inputs.map(sourceEndpoint);
    const outputPath = text(files.outputPath, 4096, true);
    if ((!inputs.length && !outputPath) || inputs.reduce((n, e) => n + e.source.sizeBytes, 0) > 64*1024*1024) return invalid();
    input.files = { inputs, outputPath };
  }
  if (input.receiveInputs !== undefined) {
    if (input.output !== undefined || input.resultJson !== '' || input.errorCode !== '') return invalid();
    const receipt = asRecord(input.receiveInputs);
    assertExactKeys(receipt, ['destinations'], 'Integration input receipt');
    if (!Array.isArray(receipt.destinations) || !receipt.destinations.length || receipt.destinations.length > 8) return invalid();
    const destinations = receipt.destinations.map(path => text(path, 4096));
    if (new Set(destinations).size !== destinations.length) return invalid();
    input.receiveInputs = { destinations };
  }
  if (input.output !== undefined) {
    if (input.errorCode !== '' || !input.resultJson) return invalid();
    input.output = sourceEndpoint(input.output);
  }
  if (new TextEncoder().encode(JSON.stringify(input)).byteLength > 33 * 1024 * 1024) return invalid();
  for (const key of INPUT_KEYS[method]) {
    if (key === 'action') { if (input.action !== '' && input.action !== 'create-new-target') return invalid(); }
    else if (key === 'config') { input.config = validateConnectionConfig(String(input.adapter), input.config); }
    else if (key === 'limit' || key === 'waitMs') { const max = key === 'limit' ? 100 : 25000; if (!Number.isSafeInteger(input[key]) || Number(input[key]) < 0 || Number(input[key]) > max) return invalid(); }
    else if (key === 'operations') {
      if (!Array.isArray(input[key]) || input[key].length > 128) return invalid();
      if (method === 'registerProvider') input[key] = input[key].map(v => operation(v, false));
      else { const names = input[key].map(v => text(v, 256, false)); if (new Set(names).size !== names.length) return invalid(); }
    } else { const bound = key === 'resultJson' ? 1024 * 1024 : key === 'inputJson' ? 256 * 1024 : key === 'skill' ? 32768 : key === 'secret' ? 16384 : key === 'endpoint' ? 4096 : connectionInput && key === 'displayName' ? 256 : 512; text(input[key], bound, ['skill','resultJson','errorCode','secret','endpoint','accountLabel','verificationCode'].includes(key) || (connectionInput && (key === 'targetRef' || (key === 'displayName' && input.adapter === 'weixin')))); }
  }
  for (const key of ['inputJson', 'resultJson']) if (input[key]) { try { JSON.parse(String(input[key])); } catch { return invalid(); } }
  if (['putConnection','startConnectionSetup'].includes(method) && !['mcp','telegram','weixin','feishu','qq-official','onebot-v11'].includes(String(input.adapter))) return invalid();
  if (method === 'submitConnectionSetup' && input.action === 'create-new-target' && (input.secret !== '' || input.verificationCode !== '')) return invalid();
  return input;
}
function invalid(): never { return localAppError('Integration input is invalid.', 'SDK_LOCAL_APP_INPUT_INVALID', 'provide_valid_integration_input'); }
function validateConnectionConfig(adapter: string, value: unknown): NimiIntegrationConnectionConfig {
  const row = asRecord(value);
  const key = ({ mcp: 'mcp', telegram: 'telegram', weixin: 'weixin', feishu: 'feishu', 'qq-official': 'qqOfficial', 'onebot-v11': 'onebotV11' } as Record<string,string>)[adapter];
  if (!key) return invalid();
  assertExactKeys(row,[key],'Integration configuration');
  const detail = asRecord(row[key]);
  if (!detail) return invalid();
  const keys = key === 'mcp' ? ['endpoint'] : key === 'feishu' ? detail.setupMode === 'create' ? ['setupMode'] : ['setupMode','appId'] : key === 'qqOfficial' ? ['appId'] : key === 'onebotV11' ? ['listener','selfId'] : [];
  assertExactKeys(detail,keys,'Integration adapter configuration');
  for (const field of keys) text(detail[field],field === 'endpoint' ? 4096 : 256);
  if (key === 'feishu' && !['manual','create'].includes(String(detail.setupMode))) return invalid();
  return Object.freeze({ [key]: Object.freeze({ ...detail }) }) as NimiIntegrationConnectionConfig;
}
function wireConnectionConfig(config: NimiIntegrationConnectionConfig): IntegrationConnectionConfig {
  if ('feishu' in config) return { feishu: { setupMode: config.feishu.setupMode, appId: config.feishu.appId ?? '' } };
  return config;
}
function setup(value: unknown): NimiIntegrationConnectionSetup {
  const row = asRecord(value);
  assertExactProjectionKeys(row,['setupId','adapter','targetRef','status','expiresAt','qrCodeUrl','verificationUrl','accountLabel','errorCode'],'Integration setup');
  for (const key of ['setupId','adapter','targetRef','qrCodeUrl','verificationUrl','accountLabel','errorCode']) text(row[key],key.endsWith('Url') ? 4096 : 512,!['setupId','adapter'].includes(key),true);
  if (!['mcp','telegram','weixin','feishu','qq-official','onebot-v11'].includes(String(row.adapter)) || !['awaiting-input','awaiting-confirmation','awaiting-new-target','verifying','completed','already-bound','failed','canceled','expired'].includes(String(row.status)) || typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt))) return localAppProjectionError('Integration setup');
  if (['already-bound','awaiting-new-target'].includes(String(row.status)) && (row.adapter !== 'weixin' || !row.targetRef || !row.accountLabel || row.errorCode || row.qrCodeUrl || row.verificationUrl)) return localAppProjectionError('Integration setup');
  return Object.freeze({ ...row }) as NimiIntegrationConnectionSetup;
}
function text(value: unknown, bound: number, empty = false, projection = false): string {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.includes('\0') || new TextEncoder().encode(value).byteLength > bound) return projection ? localAppProjectionError('Integration text') : invalid();
  return value;
}
function list(value: unknown, max = 1000): unknown[] { if (!Array.isArray(value) || value.length > max) return localAppProjectionError('Integration list'); return value; }
// @nimi-authority: rule.nimi.runtime.integration.app-provider-asset-transfer
function assetInfo(value: unknown, projection: boolean) {
  const info = asRecord(value);
  const keys = ['sha256', 'mediaType', 'sizeBytes'];
  if (projection) assertExactProjectionKeys(info, keys, 'Integration asset metadata'); else assertExactKeys(info, keys, 'Integration asset metadata');
  const sha256 = text(info.sha256, 71, false, projection);
  const mediaType = text(info.mediaType, 255, false, projection);
  const sizeBytes = info.sizeBytes;
  if (!/^sha256:[0-9a-f]{64}$/.test(sha256) || !Number.isSafeInteger(sizeBytes) || Number(sizeBytes) < 1 || Number(sizeBytes) > 32*1024*1024) {
    return projection ? localAppProjectionError('Integration asset metadata') : invalid();
  }
  return Object.freeze({ sha256, mediaType, sizeBytes: Number(sizeBytes) });
}
function sourceEndpoint(value: unknown) {
  const endpoint = asRecord(value);
  assertExactKeys(endpoint, ['relativePath','source'], 'Integration file source');
  return { relativePath: text(endpoint.relativePath,4096), source: assetInfo(endpoint.source,false) };
}
// @nimi-authority: rule.nimi.runtime.integration.description
function operation(value: unknown, projection = true): NimiIntegrationOperation {
  const row = asRecord(value); const keys = ['name','description','inputSchemaJson','outputSchemaJson','effect','supportsCancel','retryPolicy'];
  if (row && Object.hasOwn(row, 'displayName')) keys.push('displayName');
  if (row && Object.hasOwn(row, 'files')) keys.push('files');
  if (row && Object.hasOwn(row, 'snapshotRead')) keys.push('snapshotRead');
  if (projection) assertExactProjectionKeys(row, keys, 'Integration operation'); else assertExactKeys(row, keys, 'Integration operation');
  if (row.snapshotRead !== undefined && (row.snapshotRead !== true || row.effect !== 'read' || row.files !== undefined)) {
    return projection ? localAppProjectionError('Integration snapshot read') : invalid();
  }
  if (row.files !== undefined) {
    const files = asRecord(row.files);
    const fields = ['minInputs','maxInputs','inputMediaType','outputMediaType'];
    if (projection) assertExactProjectionKeys(files, fields, 'Integration file contract');
    else assertExactKeys(files, fields, 'Integration file contract');
    const { minInputs: min, maxInputs: max } = files;
    const input = text(files.inputMediaType, 255, true, projection);
    const output = text(files.outputMediaType, 255, true, projection);
    if (row.effect !== 'write' || !Number.isInteger(min) || !Number.isInteger(max) ||
        Number(min) < 0 || Number(max) < Number(min) || Number(max) > 8 ||
        Boolean(max) !== Boolean(input) || (!input && !output)) {
      return projection ? localAppProjectionError('Integration file contract') : invalid();
    }
  }
  if (row.displayName !== undefined) {
    const displayName = text(row.displayName, 512, false, projection);
    if (displayName.trim() !== displayName) return projection ? localAppProjectionError('Integration display name') : invalid();
  }
  for (const key of ['name','description','inputSchemaJson','outputSchemaJson']) text(row[key], key.endsWith('Json') ? 65536 : key === 'name' ? 128 : 4096, key === 'description', projection);
  if (!['read','write'].includes(String(row.effect)) || !['none','safe'].includes(String(row.retryPolicy)) || typeof row.supportsCancel !== 'boolean') return projection ? localAppProjectionError('Integration operation') : invalid();
  if (!projection && (row.retryPolicy !== 'none' || row.supportsCancel !== false)) {
    return localAppError(
      'App integration providers only support retryPolicy "none" and supportsCancel false.',
      'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED',
      'set_provider_retry_policy_none_and_supports_cancel_false',
    );
  }
  for (const key of ['inputSchemaJson','outputSchemaJson']) { try { const schema = JSON.parse(String(row[key])); if (typeof schema !== 'boolean' && !asRecord(schema)) throw new Error(); } catch { return projection ? localAppProjectionError('Integration schema') : invalid(); } }
  return Object.freeze({ ...row, ...(row.files ? { files: Object.freeze({ ...asRecord(row.files) }) } : {}) }) as NimiIntegrationOperation;
}
function target(value: unknown): NimiIntegrationTarget {
  const row = asRecord(value); assertExactProjectionKeys(row, ['targetRef','integrationId','displayName','accountLabel','kind','available','operations','skill','permittedOperations'], 'Integration target');
  for (const key of ['targetRef','integrationId','displayName','accountLabel','skill']) text(row[key], key === 'skill' ? 32768 : 512, ['skill','accountLabel'].includes(key), true);
  if (!['mcp','telegram','app','weixin','feishu','qq-official','onebot-v11'].includes(String(row.kind)) || typeof row.available !== 'boolean') return localAppProjectionError('Integration target');
  return Object.freeze({ ...row, operations: Object.freeze(list(row.operations,128).map(v => operation(v))), permittedOperations: Object.freeze(list(row.permittedOperations,128).map(v => text(v,256,false,true))) }) as NimiIntegrationTarget;
}
function call(value: unknown): NimiIntegrationCall {
  const row = asRecord(value); assertExactProjectionKeys(row, ['callId','targetRef','operation','status','resultJson','errorCode','consumerDisplayName','createdAt','updatedAt','targetDisplayName','accountLabel', ...(row?.receivedInputs !== undefined ? ['receivedInputs'] : [])], 'Integration call');
  if (row.receivedInputs !== undefined && (!Number.isInteger(row.receivedInputs) || Number(row.receivedInputs) < 0 || Number(row.receivedInputs) > 8)) return localAppProjectionError('Integration input count');
  for (const key of ['callId','targetRef','operation','resultJson','errorCode','consumerDisplayName','targetDisplayName','accountLabel']) text(row[key], key === 'resultJson' ? 1024 * 1024 : 512, ['resultJson','errorCode','consumerDisplayName','targetDisplayName','accountLabel'].includes(key), true);
  if (!['accepted','completed','failed','canceled','unconfirmed'].includes(String(row.status))) return localAppProjectionError('Integration call');
  if (row.resultJson) { try { JSON.parse(String(row.resultJson)); } catch { return localAppProjectionError('Integration result'); } }
  for (const key of ['createdAt','updatedAt']) if (row[key] !== null && (typeof row[key] !== 'string' || !Number.isFinite(Date.parse(String(row[key]))))) return localAppProjectionError('Integration timestamp');
  return Object.freeze({ ...row }) as NimiIntegrationCall;
}
function permission(value: unknown): NimiIntegrationPermission {
  const row = asRecord(value); assertExactProjectionKeys(row, ['consumerRef','targetRef','operations','consumer'], 'Integration permission');
  const description = row.consumer == null ? undefined : consumer(row.consumer);
  if (description && description.consumerRef !== row.consumerRef) return localAppProjectionError('Integration permission consumer');
  return Object.freeze({ consumerRef: text(row.consumerRef,512,false,true), targetRef: text(row.targetRef,512,false,true), operations: Object.freeze(list(row.operations,128).map(v => text(v,256,false,true))), consumer: description ?? null });
}
function consumer(value: unknown): NimiIntegrationConsumer {
  const row = asRecord(value);
  assertExactProjectionKeys(row, ['consumerRef','appId','displayName','sourceKind'], 'Integration consumer');
  if (!['development','installed','platform','remote','unknown'].includes(String(row.sourceKind))) return localAppProjectionError('Integration consumer source');
  return Object.freeze({
    consumerRef: text(row.consumerRef,512,false,true),
    appId: text(row.appId,512,false,true),
    displayName: text(row.displayName,512,true,true),
    sourceKind: String(row.sourceKind),
  });
}
function project(method: NimiLocalAppIntegrationMethod, value: unknown): unknown {
  const row = asRecord(value);
  if (method.endsWith('ConnectionSetup')) { assertExactProjectionKeys(row,['setup'],'Integration setup response'); return setup(row.setup); }
  if (['listCatalog','listConnections'].includes(method)) { const key = method === 'listCatalog' ? 'targets' : 'connections'; assertExactProjectionKeys(row,[key],'Integration listing'); return Object.freeze(list(row[key]).map(target)); }
  if (['invoke','getCall','cancelCall'].includes(method)) { assertExactProjectionKeys(row,['call'],'Integration call response'); return call(row.call); }
  if (method === 'listCalls') { assertExactProjectionKeys(row,['calls'],'Integration history'); return Object.freeze(list(row.calls,100).map(call)); }
  if (['registerProvider','putConnection'].includes(method)) { const key = method === 'registerProvider' ? 'target' : 'connection'; assertExactProjectionKeys(row,[key],'Integration target response'); return target(row[key]); }
  if (['unregisterProvider','removeConnection','completeProvider'].includes(method)) { const key = method === 'completeProvider' ? 'accepted' : 'removed'; assertExactProjectionKeys(row,[key],'Integration acknowledgement'); if (typeof row[key] !== 'boolean') return localAppProjectionError('Integration acknowledgement'); return Object.freeze({[key]:row[key]}); }
  if (method === 'setPermission') { assertExactProjectionKeys(row,['permission'],'Integration permission response'); return permission(row.permission); }
  if (method === 'pollProvider') {
    assertExactProjectionKeys(row,['calls','canceledCallIds'],'Integration provider poll');
    const calls = list(row.calls, 64).map(value => {
      const item = asRecord(value);
      const keys = ['callId', 'targetRef', 'operation', 'inputJson', 'consumerDisplayName', 'consumerRef'];
      const optional: string[] = [];
      optional.push('inputAssets');
      if (item?.afterSnapshot !== undefined) {
        if (typeof item.afterSnapshot !== 'string' || !/^(?:[0-9a-f]{64})?$/.test(item.afterSnapshot)) return localAppProjectionError('Integration snapshot cursor');
        optional.push('afterSnapshot');
      }
      assertExactProjectionKeys(item, [...keys, ...optional], 'Integration provider call');
      for (const key of keys) text(item[key], key === 'inputJson' ? 256*1024 : 512, key === 'consumerDisplayName', true);
      try { JSON.parse(String(item.inputJson)); } catch { return localAppProjectionError('Integration provider input'); }
      return Object.freeze({ ...item, inputAssets: Object.freeze(list(item.inputAssets, 8).map(info => assetInfo(info, true))) });
    });
    return Object.freeze({ calls: Object.freeze(calls), canceledCallIds: Object.freeze(list(row.canceledCallIds,1024).map(v => text(v,512,false,true))) });
  }
  const hasShells = row && Object.hasOwn(row, 'developmentConsumerShells');
  const hasOrigins = row && Object.hasOwn(row, 'appRegistrations');
  assertExactProjectionKeys(row,['targets','permissions','consumers','calls', ...(hasShells ? ['developmentConsumerShells'] : []),
    ...(hasOrigins ? ['appRegistrations'] : [])],'Integration management');
  const permissions = Object.freeze(list(row.permissions,4096).map(permission));
  const consumers = Object.freeze(list(row.consumers).map(consumer));
  const targets = Object.freeze(list(row.targets).map(target));
  const sources = [...consumers, ...permissions.map((item) => item.consumer)];
  const origins: Record<string,{appId:string;sourceKind:string;registeredAt:string}> = Object.create(null);
  if (hasOrigins) {
    const registrations = asRecord(row.appRegistrations);
    if (!registrations) return localAppProjectionError('Integration registration metadata');
    const eligible = new Map(sources.filter((c): c is NimiIntegrationConsumer => !!c).map(c => [c.consumerRef,c]));
    const providers = new Set(targets.filter(t => t.kind === 'app').map(t => t.targetRef));
    for (const [id,value] of Object.entries(registrations)) {
      const subject = eligible.get(id);
      if (!subject && !providers.has(id)) continue;
      const origin = asRecord(value);
      assertExactProjectionKeys(origin,['appId','sourceKind','registeredAt'],'Integration registration');
      const appId = text(origin.appId,512,false,true);
      const sourceKind = text(origin.sourceKind,32,false,true);
      const registeredAt = text(origin.registeredAt,64,false,true);
      if ((subject && (subject.appId !== appId || subject.sourceKind !== sourceKind))
        || !['development','installed','platform','remote','unknown'].includes(sourceKind)
        || !Number.isFinite(Date.parse(registeredAt))) return localAppProjectionError('Integration registration');
      origins[id] = Object.freeze({appId,sourceKind,registeredAt});
    }
  }
  const management = { targets, permissions, consumers, calls: Object.freeze(list(row.calls,100).map(call)),
    ...(hasOrigins && {appRegistrations:Object.freeze(origins)}) };
  if (!hasShells) return Object.freeze(management);
  const shells = asRecord(row.developmentConsumerShells);
  if (!shells) return localAppProjectionError('Integration development shells');
  const developmentConsumerShells: Record<string, 'web' | 'electron'> = Object.create(null);
  for (const source of sources) {
    if (source?.sourceKind !== 'development') continue;
    const shell = shells[source.consumerRef];
    if (shell === 'web' || shell === 'electron') developmentConsumerShells[source.consumerRef] = shell;
  }
  return Object.freeze({ ...management, developmentConsumerShells: Object.freeze(developmentConsumerShells) });
}
function normalizeIntegrationProviderBehaviorError(error: unknown): unknown {
  if (!error || typeof error !== 'object') return error;
  const record = error as {
    readonly reasonCode?: unknown;
    readonly message?: unknown;
    readonly details?: Record<string, unknown>;
    readonly envelope?: { readonly reasonCode?: unknown; readonly details?: Record<string, unknown> };
  };
  const reasonCode = typeof record.reasonCode === 'string'
    ? record.reasonCode
    : typeof record.envelope?.reasonCode === 'string'
      ? record.envelope.reasonCode
      : '';
  const details = record.details ?? record.envelope?.details;
  const reasonMetadata = details && typeof details.reasonMetadata === 'object' && details.reasonMetadata !== null
    ? details.reasonMetadata as Record<string, unknown>
    : undefined;
  if (
    reasonMetadata?.integration_reason === 'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED'
    && ['LOCAL_APP_OPERATION_UNAVAILABLE', 'local-app-operation-unavailable'].includes(reasonCode)
  ) {
    return createNimiError({
      message: typeof record.message === 'string' && record.message.trim()
        ? record.message
        : 'App integration provider operation behavior is unsupported.',
      reasonCode: 'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED',
      actionHint: 'set_provider_retry_policy_none_and_supports_cancel_false',
      source: 'runtime',
      details: {
        ...(details ?? {}),
        reasonMetadata: {
          ...reasonMetadata,
          integration_reason: 'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED',
        },
      },
    });
  }
  return error;
}
// @nimi-authority: rule.nimi.sdks.feature-clients.integrations
export function createNimiLocalAppIntegrationClient(shell: NimiLocalAppIntegrationShell): NimiLocalAppIntegrationClient {
  const methods = Object.keys(INPUT_KEYS) as NimiLocalAppIntegrationMethod[];
  return Object.freeze(Object.fromEntries(methods.map(method => [method, async (input: unknown = {}) => {
    const valid = validateNimiLocalAppIntegrationInput(method,input);
    try {
      const result = await (shell[method] as (value: unknown) => Promise<unknown>)(valid);
      return project(method,result);
    } catch (error) {
      throw method === 'registerProvider' ? normalizeIntegrationProviderBehaviorError(error) : error;
    }
  }]))) as NimiLocalAppIntegrationClient;
}
export type NimiLocalAppIntegrationRuntime = Pick<RuntimeTypedClient, 'listIntegrationCatalog' | 'listIntegrationConnections' | 'invokeIntegrationCall' | 'getIntegrationCall' | 'listIntegrationCalls' | 'cancelIntegrationCall' | 'registerIntegrationProvider' | 'unregisterIntegrationProvider' | 'pollIntegrationProvider' | 'completeIntegrationProvider' | 'getIntegrationManagement' | 'putIntegrationConnection' | 'removeIntegrationConnection' | 'setIntegrationPermission' | 'startIntegrationConnectionSetup' | 'getIntegrationConnectionSetup' | 'submitIntegrationConnectionSetup' | 'cancelIntegrationConnectionSetup'>;
export function createNimiLocalAppIntegrationRuntimeClient(runtime: NimiLocalAppIntegrationRuntime): NimiLocalAppIntegrationClient {
  return createNimiLocalAppIntegrationClient(createNimiLocalAppIntegrationRuntimeShell(runtime));
}

// @nimi-authority: rule.nimi.sdks.feature-clients.integrations
export type NimiIntegrationConsumerClient = Pick<NimiLocalAppIntegrationClient, 'listCatalog' | 'listConnections' | 'invoke' | 'getCall' | 'listCalls' | 'cancelCall'> & {
  subscribeSnapshots(query: { targetRef: string; operation: string; inputJson: string }, options: { signal: AbortSignal }): AsyncIterable<{cursor: string; resultJson: string}>;
};
export function createNimiIntegrationConsumerRuntimeClient(runtime: NimiLocalAppIntegrationRuntime & Pick<RuntimeTypedClient,'subscribeIntegrationSnapshots'>): NimiIntegrationConsumerClient {
  const { listCatalog, listConnections, invoke, getCall, listCalls, cancelCall } = createNimiLocalAppIntegrationRuntimeClient(runtime);
  const subscribeSnapshots: NimiIntegrationConsumerClient['subscribeSnapshots'] = (query, { signal }) => {
    validateNimiLocalAppIntegrationInput('invoke', query);
    return runtime.subscribeIntegrationSnapshots(query, { signal, timeoutMs: 0 });
  };
  return Object.freeze({ listCatalog, listConnections, invoke, getCall, listCalls, cancelCall, subscribeSnapshots });
}
export function createNimiLocalAppIntegrationRuntimeShell(runtime: NimiLocalAppIntegrationRuntime): NimiLocalAppIntegrationShell {
  // Protobuf decoding supplies message prototypes. Project typed owner values
  // into the same plain DTOs as the native shell, including nested messages.
  // The unknown-shell validator intentionally remains strict.
  const wireTarget = (value: IntegrationTarget | undefined) => { if (!value) throw new Error('Runtime Integration target is missing'); return { ...value,
    operations: value.operations.map(operation => ({ ...operation, ...(operation.files ? { files: { ...operation.files } } : {}) })), permittedOperations: [...value.permittedOperations] }; };
  const wirePermission = (value: IntegrationPermission | undefined) => { if (!value) throw new Error('Runtime Integration permission is missing'); return { ...value, consumer: value.consumer ? { ...value.consumer } : null }; };
  const timestamp = (value: { seconds: string; nanos: number } | undefined) => value ? new Date(Number(value.seconds) * 1000 + value.nanos / 1000000).toISOString() : null;
  const wireCall = (value: IntegrationCall | undefined) => { if (!value) throw new Error('Runtime Integration call is missing'); return { ...value, createdAt: timestamp(value.createdAt), updatedAt: timestamp(value.updatedAt) }; };
  return {
    listCatalog: async () => { const value = await runtime.listIntegrationCatalog({}); return { targets: value.targets.map(wireTarget) }; },
    listConnections: async () => { const value = await runtime.listIntegrationConnections({}); return { connections: value.connections.map(wireTarget) }; },
    invoke: async (input) => { const value = await runtime.invokeIntegrationCall(input); return { call: wireCall(value.call) }; },
    getCall: async (input) => { const value = await runtime.getIntegrationCall(input); return { call: wireCall(value.call) }; },
    listCalls: async (input) => { const value = await runtime.listIntegrationCalls(input); return { calls: value.calls.map(wireCall) }; },
    cancelCall: async (input) => { const value = await runtime.cancelIntegrationCall(input); return { call: wireCall(value.call) }; },
    registerProvider: async (input) => { const value = await runtime.registerIntegrationProvider({ ...input, operations: input.operations.map(op => ({ ...op })) }); return { target: wireTarget(value.target) }; },
    unregisterProvider: async (input) => { const value = await runtime.unregisterIntegrationProvider(input); return { removed: value.removed }; },
    pollProvider: async (input) => {
      const value = await runtime.pollIntegrationProvider(input);
      return {
        calls: value.calls.map(call => ({
          ...call,
          inputAssets: call.inputAssets.map(info => ({ ...info })),
        })),
        canceledCallIds: [...value.canceledCallIds],
      };
    },
    completeProvider: async (input) => { const value = await runtime.completeIntegrationProvider(input); return { accepted: value.accepted }; },
    getManagement: async () => { const value = await runtime.getIntegrationManagement({}); return {
      targets: value.targets.map(wireTarget), consumers: value.consumers.map(consumer => ({ ...consumer })),
      permissions: value.permissions.map(wirePermission), calls: value.calls.map(wireCall),
      ...(Object.keys(value.appRegistrations ?? {}).length ? {appRegistrations:Object.fromEntries(
        Object.entries(value.appRegistrations).map(([ref, row]) => [ref,{...row,registeredAt:timestamp(row.registeredAt)}])
      )} : {}),
      ...(Object.keys(value.developmentConsumerShells ?? {}).length ? { developmentConsumerShells: { ...value.developmentConsumerShells } } : {}),
    }; },
    putConnection: async (input) => { const value = await runtime.putIntegrationConnection({ ...input, displayName: input.displayName ?? '', config: wireConnectionConfig(input.config) }); return { connection: wireTarget(value.connection) }; },
    removeConnection: async (input) => { const value = await runtime.removeIntegrationConnection(input); return { removed: value.removed }; },
    setPermission: async (input) => { const value = await runtime.setIntegrationPermission(input); return { permission: wirePermission(value.permission) }; },
    startConnectionSetup: async input => { const value = await runtime.startIntegrationConnectionSetup({ ...input, displayName: input.displayName ?? '', config: wireConnectionConfig(input.config) }); if (!value.setup) return localAppProjectionError('Integration setup'); return { setup: { ...value.setup, expiresAt: timestamp(value.setup.expiresAt) } }; },
    getConnectionSetup: async input => { const value = await runtime.getIntegrationConnectionSetup(input); if (!value.setup) return localAppProjectionError('Integration setup'); return { setup: { ...value.setup, expiresAt: timestamp(value.setup.expiresAt) } }; },
    submitConnectionSetup: async input => { const value = await runtime.submitIntegrationConnectionSetup({ ...input, action: input.action === 'create-new-target' ? IntegrationConnectionSetupAction.CREATE_NEW_TARGET : IntegrationConnectionSetupAction.UNSPECIFIED }); if (!value.setup) return localAppProjectionError('Integration setup'); return { setup: { ...value.setup, expiresAt: timestamp(value.setup.expiresAt) } }; },
    cancelConnectionSetup: async input => { const value = await runtime.cancelIntegrationConnectionSetup(input); if (!value.setup) return localAppProjectionError('Integration setup'); return { setup: { ...value.setup, expiresAt: timestamp(value.setup.expiresAt) } }; },
  };
}
