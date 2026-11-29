import { useMemo } from 'react';
import type { RuntimeTypedCallOptions } from '@nimiplatform/sdk/runtime/generated';
import {
  ExternalExecutorAdapterKind,
  ExternalExecutorAuthKind,
  ExternalExecutorLocality,
  ExternalExecutorStatus,
  type CreateExternalExecutorRequest,
  type DiscoverExternalTargetsResponse,
  type ExternalExecutor,
  type ExternalTarget,
  type SaveExternalTargetRequest,
  type TestExternalExecutorResponse,
  type UpdateExternalExecutorRequest,
} from '@nimiplatform/sdk/runtime/wire-types';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import type { DesktopRendererSdkPort } from '../../renderer/sdk-port.js';

const CRUD_CALL_OPTIONS: RuntimeTypedCallOptions = {
  timeoutMs: 10_000,
  metadata: {
    surfaceId: 'runtime.config',
  },
};

const OUTBOUND_INSPECT_CALL_OPTIONS: RuntimeTypedCallOptions = {
  timeoutMs: 35_000,
  metadata: {
    surfaceId: 'runtime.config',
  },
};

export type ExternalExecutorRpcClient = ReturnType<DesktopRendererSdkPort['accountProduct']>['externalExecutors'];

export type ExternalExecutorFormValues = {
  readonly displayName: string;
  readonly adapterKind: ExternalExecutorAdapterKind;
  readonly locality: ExternalExecutorLocality;
  readonly baseUrl: string;
  readonly authKind: ExternalExecutorAuthKind;
  /** Write-only bearer token draft; never populated from stored credentials. */
  readonly bearerToken: string;
  /** Explicit user request to clear an existing stored credential. */
  readonly clearCredential: boolean;
  readonly status: ExternalExecutorStatus;
};

export type ExternalExecutorFormErrorCode =
  | 'display_name_required'
  | 'adapter_kind_required'
  | 'locality_required'
  | 'base_url_required'
  | 'base_url_invalid'
  | 'cloud_requires_https'
  | 'bearer_token_required';

export type ExternalExecutorFormValidationError = {
  readonly field: 'displayName' | 'adapterKind' | 'locality' | 'baseUrl' | 'bearerToken';
  readonly code: ExternalExecutorFormErrorCode;
};

export function isComfyExternalAdapter(kind: ExternalExecutorAdapterKind): boolean {
  return (
    kind === ExternalExecutorAdapterKind.COMFYUI_SERVER
    || kind === ExternalExecutorAdapterKind.COMFY_API_V2
  );
}

export function isOllamaExternalAdapter(kind: ExternalExecutorAdapterKind): boolean {
  return kind === ExternalExecutorAdapterKind.OLLAMA;
}

export function defaultBaseUrlForExternalAdapter(
  kind: ExternalExecutorAdapterKind,
  locality: ExternalExecutorLocality,
): string {
  if (kind === ExternalExecutorAdapterKind.COMFY_API_V2) {
    return locality === ExternalExecutorLocality.CLOUD
      ? 'https://cloud.comfy.org'
      : 'http://127.0.0.1:8188';
  }
  if (kind === ExternalExecutorAdapterKind.OLLAMA) {
    return 'http://127.0.0.1:11434';
  }
  return 'http://127.0.0.1:8188';
}

export function defaultLocalityForExternalAdapter(
  kind: ExternalExecutorAdapterKind,
): ExternalExecutorLocality {
  return kind === ExternalExecutorAdapterKind.COMFY_API_V2
    ? ExternalExecutorLocality.CLOUD
    : ExternalExecutorLocality.SAME_HOST;
}

export function defaultAuthKindForExternalAdapter(
  kind: ExternalExecutorAdapterKind,
): ExternalExecutorAuthKind {
  return kind === ExternalExecutorAdapterKind.COMFY_API_V2
    ? ExternalExecutorAuthKind.BEARER_TOKEN
    : ExternalExecutorAuthKind.NONE;
}

export function extractExternalDestinationDisplay(baseUrl: string): string {
  const trimmed = String(baseUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.origin;
  } catch {
    return trimmed;
  }
}

export function validateExternalExecutorForm(
  values: ExternalExecutorFormValues,
  options: { readonly mode: 'create' | 'edit'; readonly existingHasCredential?: boolean },
): readonly ExternalExecutorFormValidationError[] {
  const errors: ExternalExecutorFormValidationError[] = [];

  if (!values.displayName.trim()) {
    errors.push({ field: 'displayName', code: 'display_name_required' });
  }
  if (values.adapterKind === ExternalExecutorAdapterKind.UNSPECIFIED) {
    errors.push({ field: 'adapterKind', code: 'adapter_kind_required' });
  }
  if (values.locality === ExternalExecutorLocality.UNSPECIFIED) {
    errors.push({ field: 'locality', code: 'locality_required' });
  }

  const trimmedUrl = values.baseUrl.trim();
  if (!trimmedUrl) {
    errors.push({ field: 'baseUrl', code: 'base_url_required' });
  } else {
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push({ field: 'baseUrl', code: 'base_url_invalid' });
      } else if (
        values.locality === ExternalExecutorLocality.CLOUD
        && parsed.protocol !== 'https:'
      ) {
        errors.push({ field: 'baseUrl', code: 'cloud_requires_https' });
      }
    } catch {
      errors.push({ field: 'baseUrl', code: 'base_url_invalid' });
    }
  }

  if (values.authKind === ExternalExecutorAuthKind.BEARER_TOKEN) {
    const token = values.bearerToken.trim();
    const hasExisting = options.mode === 'edit' && Boolean(options.existingHasCredential) && !values.clearCredential;
    const clearingExisting = options.mode === 'edit' && Boolean(options.existingHasCredential) && values.clearCredential;
    if (!token && !hasExisting && !clearingExisting) {
      errors.push({ field: 'bearerToken', code: 'bearer_token_required' });
    }
  }

  return errors;
}

export function buildCreateExternalExecutorRequest(
  values: ExternalExecutorFormValues,
): CreateExternalExecutorRequest {
  const authKind = values.authKind === ExternalExecutorAuthKind.BEARER_TOKEN
    ? ExternalExecutorAuthKind.BEARER_TOKEN
    : ExternalExecutorAuthKind.NONE;
  return {
    displayName: values.displayName.trim(),
    adapterKind: values.adapterKind,
    locality: values.locality,
    baseUrl: values.baseUrl.trim(),
    authKind,
    bearerToken: authKind === ExternalExecutorAuthKind.BEARER_TOKEN ? values.bearerToken.trim() : '',
  };
}

export function buildUpdateExternalExecutorRequest(
  existing: ExternalExecutor,
  values: ExternalExecutorFormValues,
): UpdateExternalExecutorRequest {
  const paths: string[] = [];
  const nextDisplayName = values.displayName.trim();
  const nextBaseUrl = values.baseUrl.trim();
  const nextAuthKind = values.authKind === ExternalExecutorAuthKind.BEARER_TOKEN
    ? ExternalExecutorAuthKind.BEARER_TOKEN
    : ExternalExecutorAuthKind.NONE;
  const nextToken = values.bearerToken.trim();
  const request: UpdateExternalExecutorRequest = {
    executorId: existing.executorId,
    clearCredential: false,
    status: existing.status,
  };

  if (nextDisplayName !== existing.displayName) {
    request.displayName = nextDisplayName;
    paths.push('display_name');
  }
  if (values.locality !== existing.locality) {
    request.locality = values.locality;
    paths.push('locality');
  }
  if (nextBaseUrl !== existing.baseUrl) {
    request.baseUrl = nextBaseUrl;
    paths.push('base_url');
  }
  if (nextAuthKind !== existing.authKind) {
    request.authKind = nextAuthKind;
    paths.push('auth_kind');
  }
  if (values.status !== existing.status && values.status !== ExternalExecutorStatus.UNSPECIFIED) {
    request.status = values.status;
    paths.push('status');
  }

  if (nextAuthKind === ExternalExecutorAuthKind.NONE) {
    if (existing.hasCredential || values.clearCredential) {
      request.clearCredential = true;
      paths.push('clear_credential');
    }
  } else if (nextToken) {
    request.bearerToken = nextToken;
    request.clearCredential = false;
    paths.push('bearer_token');
  } else if (values.clearCredential && existing.hasCredential) {
    request.clearCredential = true;
    paths.push('clear_credential');
  }

  if (paths.length === 0) {
    request.displayName = nextDisplayName;
    paths.push('display_name');
  }

  request.updateMask = { paths };
  return request;
}

export type ExternalExecutorSdkService = Readonly<{
  listExecutors(): Promise<ExternalExecutor[]>;
  createExecutor(values: ExternalExecutorFormValues): Promise<ExternalExecutor>;
  updateExecutor(existing: ExternalExecutor, values: ExternalExecutorFormValues): Promise<ExternalExecutor>;
  setExecutorStatus(executorId: string, status: ExternalExecutorStatus): Promise<ExternalExecutor>;
  deleteExecutor(executorId: string): Promise<void>;
  testExecutor(executorId: string): Promise<TestExternalExecutorResponse>;
  discoverTargets(
    executorId: string,
    options?: { readonly capabilityContract?: string; readonly forceRefresh?: boolean },
  ): Promise<DiscoverExternalTargetsResponse>;
  listTargets(executorId: string): Promise<ExternalTarget[]>;
  saveTarget(request: SaveExternalTargetRequest): Promise<ExternalTarget>;
  deleteTarget(executorId: string, targetId: string): Promise<void>;
}>;

export function createExternalExecutorSdkService(
  getClient: () => ExternalExecutorRpcClient,
): ExternalExecutorSdkService {
  return Object.freeze({
    async listExecutors() {
      const all: ExternalExecutor[] = [];
      let pageToken = '';
      for (let page = 0; page < 20; page += 1) {
        const response = await getClient().listExternalExecutors({
          pageSize: 100,
          pageToken,
          adapterKindFilter: ExternalExecutorAdapterKind.UNSPECIFIED,
          localityFilter: ExternalExecutorLocality.UNSPECIFIED,
          statusFilter: ExternalExecutorStatus.UNSPECIFIED,
        }, CRUD_CALL_OPTIONS);
        if (Array.isArray(response.executors)) {
          all.push(...response.executors);
        }
        const nextToken = String(response.nextPageToken || '').trim();
        if (!nextToken || nextToken === pageToken) break;
        pageToken = nextToken;
      }
      return all;
    },

    async createExecutor(values) {
      const response = await getClient().createExternalExecutor(
        buildCreateExternalExecutorRequest(values),
        CRUD_CALL_OPTIONS,
      );
      if (!response.executor) {
        throw new Error('EXTERNAL_EXECUTOR_CREATE_EMPTY_RESPONSE');
      }
      return response.executor;
    },

    async updateExecutor(existing, values) {
      const response = await getClient().updateExternalExecutor(
        buildUpdateExternalExecutorRequest(existing, values),
        CRUD_CALL_OPTIONS,
      );
      if (!response.executor) {
        throw new Error('EXTERNAL_EXECUTOR_UPDATE_EMPTY_RESPONSE');
      }
      return response.executor;
    },

    async setExecutorStatus(executorId, status) {
      const response = await getClient().updateExternalExecutor({
        executorId,
        clearCredential: false,
        status,
        updateMask: { paths: ['status'] },
      }, CRUD_CALL_OPTIONS);
      if (!response.executor) {
        throw new Error('EXTERNAL_EXECUTOR_STATUS_EMPTY_RESPONSE');
      }
      return response.executor;
    },

    async deleteExecutor(executorId) {
      await getClient().deleteExternalExecutor({ executorId }, CRUD_CALL_OPTIONS);
    },

    async testExecutor(executorId) {
      return getClient().testExternalExecutor({ executorId }, OUTBOUND_INSPECT_CALL_OPTIONS);
    },

    async discoverTargets(executorId, options = {}) {
      return getClient().discoverExternalTargets({
        executorId,
        capabilityContract: options.capabilityContract ?? '',
        forceRefresh: Boolean(options.forceRefresh),
      }, OUTBOUND_INSPECT_CALL_OPTIONS);
    },

    async listTargets(executorId) {
      const all: ExternalTarget[] = [];
      let pageToken = '';
      for (let page = 0; page < 20; page += 1) {
        const response = await getClient().listExternalTargets({
          executorId,
          capabilityContract: '',
          pageSize: 100,
          pageToken,
        }, CRUD_CALL_OPTIONS);
        if (Array.isArray(response.targets)) {
          all.push(...response.targets);
        }
        const nextToken = String(response.nextPageToken || '').trim();
        if (!nextToken || nextToken === pageToken) break;
        pageToken = nextToken;
      }
      return all;
    },

    async saveTarget(request) {
      const response = await getClient().saveExternalTarget(request, CRUD_CALL_OPTIONS);
      if (!response.target) {
        throw new Error('EXTERNAL_TARGET_SAVE_EMPTY_RESPONSE');
      }
      return response.target;
    },

    async deleteTarget(executorId, targetId) {
      await getClient().deleteExternalTarget({ executorId, targetId }, CRUD_CALL_OPTIONS);
    },
  });
}

export function useExternalExecutorSdkService(): ExternalExecutorSdkService {
  const sdk = useDesktopRendererSdk();
  return useMemo(
    () => createExternalExecutorSdkService(() => sdk.accountProduct().externalExecutors),
    [sdk],
  );
}
