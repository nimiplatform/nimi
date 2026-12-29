import { isRuntimeClientRedirectUri } from '@nimiplatform/sdk/realm/runtime-client';

export type RuntimeConnectRequest = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  state: string;
} & (
  | { prompt?: undefined; expectedAccountId?: never; sourceRevision?: never }
  | { prompt: 'none'; expectedAccountId: string; sourceRevision: number }
);

export function readRuntimeConnectRequest(search: string): RuntimeConnectRequest | null {
  const params = new URLSearchParams(search);
  const clientId = params.get('client_id') || '';
  const redirectUri = params.get('redirect_uri') || '';
  const codeChallenge = params.get('code_challenge') || '';
  const state = params.get('state') || '';
  if (
    !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+$/.test(clientId)
    || clientId.length > 120
    || params.get('code_challenge_method') !== 'S256'
    || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)
    || !/^[A-Za-z0-9_-]{32,128}$/.test(state)
    || redirectUri.length > 2048
  ) {
    return null;
  }
  if (!isRuntimeClientRedirectUri(redirectUri)) return null;
  const common = {
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod: 'S256' as const,
    state,
  };
  if (!params.has('prompt')) {
    return params.has('expected_account_id') || params.has('source_revision') ? null : common;
  }
  const expectedAccountId = params.get('expected_account_id') || '';
  const revision = params.get('source_revision') || '';
  if (
    params.getAll('prompt').length !== 1
    || params.get('prompt') !== 'none'
    || params.getAll('expected_account_id').length !== 1
    || !/^[A-Za-z0-9_-]{1,120}$/.test(expectedAccountId)
    || params.getAll('source_revision').length !== 1
    || !/^[1-9]\d{0,9}$/.test(revision)
    || Number(revision) > 2147483647
  ) {
    return null;
  }
  return {
    ...common,
    prompt: 'none',
    expectedAccountId,
    sourceRevision: Number(revision),
  };
}

export function runtimeConnectSearch(request: RuntimeConnectRequest): string {
  return new URLSearchParams({
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    code_challenge: request.codeChallenge,
    code_challenge_method: request.codeChallengeMethod,
    state: request.state,
    ...(request.prompt === 'none'
      ? {
          prompt: 'none',
          expected_account_id: request.expectedAccountId,
          source_revision: String(request.sourceRevision),
        }
      : {}),
  }).toString();
}

type ExternalSource = {
  clientId: string;
  redirectUri: string;
  role: string;
  kind: string;
  sourceRevision: number;
  appAccess: readonly string[];
};

export function matchesExternalConnect(request: RuntimeConnectRequest, source: ExternalSource): boolean {
  return source.role === 'app' && !source.appAccess.includes('agent.personal')
    && source.clientId === request.clientId && source.redirectUri === request.redirectUri;
}

export type UnauthenticatedSilentConnectResult =
  | { readonly ok: true; readonly redirectUrl: string }
  | { readonly ok: false; readonly reason: 'invalid' | 'unavailable' };

/**
 * Verifies the registered client source before any unauthenticated `prompt=none`
 * callback redirect so an attacker cannot abuse `/account/connect` as an Open Redirect.
 */
export async function resolveUnauthenticatedSilentConnectRedirect(input: {
  readonly request: RuntimeConnectRequest & { readonly prompt: 'none' };
  readonly fetchSource: (clientId: string) => Promise<ExternalSource>;
}): Promise<UnauthenticatedSilentConnectResult> {
  try {
    const source = await input.fetchSource(input.request.clientId);
    if (!matchesExternalConnect(input.request, source) || source.kind !== 'web'
      || source.sourceRevision !== input.request.sourceRevision) {
      return { ok: false, reason: 'invalid' };
    }
    const callback = new URL(source.redirectUri);
    callback.searchParams.set('error', 'login_required');
    callback.searchParams.set('state', input.request.state);
    return { ok: true, redirectUrl: callback.href };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}
