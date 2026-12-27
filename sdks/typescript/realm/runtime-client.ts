import type { RealmExchangeRuntimeClientCodeOperationRequest, RealmTypedClient, RuntimeClientContextDto, RuntimeClientSourceDto, RuntimeClientTokenDto, RuntimeConnectionStateDto } from '../core-generated/realm-typed-client.js';
import { createNimiError, extractNimiErrorFields } from '../types/index.js';
import { sha256Hex } from '../types/sha256.js';

export interface RuntimeClientLoginOptions {
  readonly realmBaseUrl: string;
  readonly officialWebBaseUrl: string;
  readonly realmEnvironmentId: string;
  readonly appId: string;
  readonly clientId: string;
  readonly redirectUri: string;
  /** Hosted Web coordination retains the scoped credential in the App origin's HttpOnly cookie. */
  readonly credentialMode?: 'same-origin-cookie';
  /** Enables same-machine loopback http:// origins for local Web development. */
  readonly localDev?: boolean;
  /** Optional non-authorizing UI language forwarded to the official sign-in page. */
  readonly language?: 'zh' | 'en';
  /** An opaque generation from the application's authenticated user session.
   * A Nimi-only app uses a local sign-in-attempt generation; Nimi identity is
   * established only by the verified exchange. Never use an unverified user
   * field. Rotate on sign-out, user switch, canceled sign-in or unlink. */
  readonly currentUserContext: () => string | null;
  readonly fetch?: typeof fetch;
}

export interface RuntimeClientAppInlineOptions extends Omit<RuntimeClientLoginOptions, 'credentialMode' | 'language'> {
  /** The verified account currently signed in to the official Web surface. */
  readonly expectedAccountId: string;
  readonly credentialMode?: never;
}

export type RuntimeClientIdentity = Omit<RuntimeClientTokenDto, 'contextToken'>;

/** The official confirmation page submits a navigation form to this Realm endpoint. */
// @nimi-authority: rule.nimi.platform.product-lifecycle.remote-client-sign-in
export function runtimeClientConfirmationUrl(realmBaseUrl: string): string {
  return new URL('/api/auth/runtime-clients/authorize', trustedOrigin(realmBaseUrl)).href;
}

// @nimi-authority: rule.nimi.platform.remote-clients.android-development
/** URI syntax only. Realm still owns exact source admission and environment. */
export function isRuntimeClientRedirectUri(value: string, allowLocalDevLoopback = false): boolean {
  try {
    const url = new URL(value);
    if (url.href !== value || url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === 'https:') return true;
    if (allowLocalDevLoopback === true && isBrowserLocalDevLoopback() && isLocalDevLoopbackUrl(url)) return true;
    return /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+:$/.test(url.protocol)
      && !url.host && url.pathname.startsWith('/') && !url.pathname.startsWith('//')
      && url.href === url.protocol + url.pathname;
  } catch { return false; }
}

/** Match the registered destination before consuming a transaction. Private-use
 * URLs have the same opaque `origin`, so origin/path comparison is insufficient. */
export function matchesRuntimeClientCallback(value: string, redirectUri: string, allowLocalDevLoopback = false): boolean {
  if (!isRuntimeClientRedirectUri(redirectUri, allowLocalDevLoopback)) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return false;
    url.search = '';
    return url.href === redirectUri;
  } catch { return false; }
}

/** Store only in the initiating application's own session. It contains a PKCE
 * secret and is never a Nimi identity result or reusable Runtime permission. */
export interface RuntimeClientLoginTransaction {
  readonly applicationUserContext: string;
  readonly clientId: string;
  readonly appId: string;
  readonly redirectUri: string;
  readonly realmEnvironmentId: string;
  readonly realmBaseUrl: string;
  readonly state: string;
  readonly codeVerifier: string;
  readonly expectedAccountId?: string;
}

/** Read the admitted source before sign-in.
 * This returns public source facts, never a user identity or permission. */
// @nimi-authority: rule.nimi.sdks.realm-consumer.runtime-client-context
export async function readRuntimeClientSource(options: Pick<RuntimeClientLoginOptions,
  'realmBaseUrl' | 'appId' | 'clientId' | 'redirectUri' | 'fetch' | 'localDev'>): Promise<RuntimeClientSourceDto> {
  const { api } = await loadClient(options);
  const source = await api.getRuntimeClientSource({ path: { clientId: options.clientId } });
  if (source.appId !== options.appId || source.clientId !== options.clientId || source.redirectUri !== options.redirectUri) throw invalidLogin();
  return source;
}

function prepareLoginTransaction(options: RuntimeClientLoginOptions, expectedAccountId?: string) {
  const owner = options.currentUserContext();
  if (!owner) throw contextChanged();
  const allowLocalDev = allowLocalDevLoopback(options);
  const realmBaseUrl = trustedOrigin(options.realmBaseUrl, allowLocalDev);
  const officialWebBaseUrl = trustedOrigin(options.officialWebBaseUrl, allowLocalDev);
  if (!isRuntimeClientRedirectUri(options.redirectUri, allowLocalDev)) throw invalidLogin();
  if (!options.appId || !options.clientId || !options.realmEnvironmentId || expectedAccountId === '') throw invalidLogin();
  const verifier = randomSecret();
  const state = randomSecret();
  // Reuse the SDK's platform-independent SHA-256. Native shells need their
  // platform CSPRNG, but no browser-only SubtleCrypto or base64 globals.
  const digest = sha256Hex(new TextEncoder().encode(verifier));
  const challenge = base64url(Uint8Array.from(digest.match(/../g)!, byte => Number.parseInt(byte, 16)));
  if (options.currentUserContext() !== owner) throw contextChanged();
  const transaction: RuntimeClientLoginTransaction = {
    applicationUserContext: owner, clientId: options.clientId, appId: options.appId, redirectUri: options.redirectUri,
    realmEnvironmentId: options.realmEnvironmentId, realmBaseUrl, state, codeVerifier: verifier,
    ...(expectedAccountId ? { expectedAccountId } : {}),
  };
  return { transaction, challenge, officialWebBaseUrl };
}

// @nimi-authority: rule.nimi.sdks.realm-consumer.runtime-client-context
export async function prepareRuntimeClientLogin(options: RuntimeClientLoginOptions, expectedAccountId?: string,
  revisit?: { readonly accountId: string; readonly sourceRevision: number }): Promise<{
  authorizationUrl: string;
  transaction: RuntimeClientLoginTransaction;
}> {
  if (options.language !== undefined && options.language !== 'zh' && options.language !== 'en') throw invalidLogin();
  if (revisit && (options.credentialMode !== 'same-origin-cookie' || !/^[A-Za-z0-9_-]{1,120}$/.test(revisit.accountId)
    || !Number.isSafeInteger(revisit.sourceRevision) || revisit.sourceRevision <= 0 || revisit.sourceRevision > 2147483647
    || (expectedAccountId !== undefined && expectedAccountId !== revisit.accountId))) throw invalidLogin();
  const { transaction, challenge, officialWebBaseUrl } = prepareLoginTransaction(options, expectedAccountId);
  const url = new URL('/account/connect', officialWebBaseUrl);
  url.search = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: transaction.state,
    ...(options.language ? { lang: options.language } : {}),
    ...(revisit ? { prompt: 'none', expected_account_id: revisit.accountId, source_revision: String(revisit.sourceRevision) } : {}),
  }).toString();
  return { authorizationUrl: url.href, transaction };
}

/** Use the signed-in browser session only for Realm's first-party Web App
 * confirmation. The exchanged Runtime credential stays in memory. */
export async function authorizeRuntimeClientAppInline(options: RuntimeClientAppInlineOptions): Promise<RuntimeClientSession> {
  const { expectedAccountId } = options;
  if (options.credentialMode !== undefined || typeof expectedAccountId !== 'string'
    || !/^[A-Za-z0-9_-]{1,120}$/.test(expectedAccountId)) throw invalidLogin();
  const { transaction, challenge, officialWebBaseUrl } = prepareLoginTransaction(options, expectedAccountId);
  if (globalThis.location?.origin !== officialWebBaseUrl || new URL(transaction.redirectUri).origin !== officialWebBaseUrl) throw invalidLogin();
  const source = await readRuntimeClientSource(options);
  if (!isWebAppSource(source, officialWebBaseUrl) || source.sourceRevision > 2147483647 || !hasPersonalAccess(source)) throw invalidLogin();
  const { api } = await loadClient(options, { mode: 'app-authorization' });
  if (options.currentUserContext() !== transaction.applicationUserContext) throw contextChanged();
  const result = await api.authorizeRuntimeClientApp({ path: {}, body: {
    expectedAccountId, clientId: transaction.clientId, redirectUri: transaction.redirectUri,
    codeChallenge: challenge, codeChallengeMethod: 'S256', state: transaction.state, expectedSourceRevision: source.sourceRevision,
  } });
  if (options.currentUserContext() !== transaction.applicationUserContext) throw contextChanged();
  if (result.state !== transaction.state || !(Date.parse(result.expiresAt) > Date.now())) throw invalidLogin();
  return exchangeRuntimeClientCode(options, transaction, result.code, source.sourceRevision);
}

// @nimi-authority: rule.nimi.sdks.realm-consumer.runtime-client-context
export async function completeRuntimeClientLogin(options: RuntimeClientLoginOptions, transaction: RuntimeClientLoginTransaction,
  callbackUrl: string): Promise<RuntimeClientSession> {
  const current = options.currentUserContext();
  if (!current || transaction.applicationUserContext !== current) throw contextChanged();
  const allowLocalDev = allowLocalDevLoopback(options);
  if (transaction.clientId !== options.clientId || transaction.appId !== options.appId
    || transaction.redirectUri !== options.redirectUri || transaction.realmBaseUrl !== trustedOrigin(options.realmBaseUrl, allowLocalDev)
    || transaction.realmEnvironmentId !== options.realmEnvironmentId
    || !/^[A-Za-z0-9_-]{43}$/.test(transaction.codeVerifier) || !/^[A-Za-z0-9_-]{43}$/.test(transaction.state)) throw invalidLogin();
  if (!matchesRuntimeClientCallback(callbackUrl, transaction.redirectUri, allowLocalDev)) throw invalidLogin();
  const callback = new URL(callbackUrl);
  if (callback.searchParams.get('state') !== transaction.state) throw invalidLogin();
  const callbackError = callback.searchParams.get('error');
  if (callbackError !== null) {
    if ([...callback.searchParams].length !== 2) throw invalidLogin();
    if (callbackError === 'access_denied') {
      throw createNimiError({ message: 'Nimi sign-in was canceled.', reasonCode: 'RUNTIME_CLIENT_LOGIN_CANCELLED', source: 'sdk' });
    }
    if (callbackError === 'login_required') {
      throw createNimiError({ message: 'Sign in with Nimi to continue.', reasonCode: 'RUNTIME_CLIENT_LOGIN_REQUIRED', source: 'sdk' });
    }
    if (callbackError === 'consent_required') {
      throw createNimiError({ message: 'Confirm Nimi sign-in to continue.', reasonCode: 'RUNTIME_CLIENT_CONSENT_REQUIRED', source: 'sdk' });
    }
    throw invalidLogin();
  }
  if ([...callback.searchParams].length !== 2) throw invalidLogin();
  return exchangeRuntimeClientCode(options, transaction, callback.searchParams.get('code') || '');
}

async function exchangeRuntimeClientCode(options: RuntimeClientLoginOptions, transaction: RuntimeClientLoginTransaction,
  code: string, inlineSourceRevision?: number): Promise<RuntimeClientSession> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw invalidLogin();
  const current = transaction.applicationUserContext;
  const cookie = options.credentialMode === 'same-origin-cookie';
  if (options.credentialMode !== undefined && !cookie) throw invalidLogin();
  const exchangeApi = await loadClient(options, cookie ? { mode: 'cookie' } : undefined);
  if (options.currentUserContext() !== current) throw contextChanged();
  const request: RealmExchangeRuntimeClientCodeOperationRequest = { path: {}, body: {
    clientId: transaction.clientId, redirectUri: transaction.redirectUri, authorizationCode: code, codeVerifier: transaction.codeVerifier,
  } };
  let identity: RuntimeClientIdentity;
  let initialContext: RuntimeClientContextDto | undefined;
  let credential: Credential;
  if (cookie) {
    // Same-origin browser coordination returns the verified context payload directly without exposing contextToken.
    const value = await exchangeApi.transport.unary<unknown>({ methodId: 'exchangeRuntimeClientCode', body: request });
    if (!isHostedIdentity(value)) throw invalidLogin();
    identity = value;
    credential = { mode: 'cookie', expectedContextId: value.contextId };
    if (hasHostedContextShape(value)) {
      if (!matchesWebSource(options, value)) {
        const { api } = await loadClient(options, credential);
        await new CurrentRuntimeClientSession(options, current, identity, api).end().catch(() => undefined);
        throw contextChanged();
      }
      initialContext = value;
    }
  } else {
    const token = await exchangeApi.api.exchangeRuntimeClientCode(request);
    if (!token.contextId || !/^[A-Za-z0-9_-]{43}$/.test(token.contextToken)) throw invalidLogin();
    identity = token;
    credential = { mode: 'bearer', token: token.contextToken };
  }
  const { api } = await loadClient(options, credential);
  const session = new CurrentRuntimeClientSession(options, current, identity, api, initialContext, inlineSourceRevision);
  if (options.currentUserContext() !== current || !matchesIdentity(options, identity, transaction.expectedAccountId)) {
    await session.end().catch(() => undefined);
    throw contextChanged();
  }
  if (inlineSourceRevision !== undefined) {
    try {
      session.initialContext = Object.freeze(await session.read());
    } catch (error) {
      // Until this first read succeeds nobody else can revoke the exchanged context.
      if (!session.closed || options.currentUserContext() !== current) await session.end().catch(() => undefined);
      throw error;
    }
  }
  return session;
}

/** Recover the registered Web App's current cookie-backed context. Only Realm-confirmed absence is signed out. */
export async function restoreRuntimeClientSession(options: RuntimeClientLoginOptions, expectedAccountId?: string): Promise<RuntimeClientSession | null> {
  if (options.credentialMode !== 'same-origin-cookie') throw invalidLogin();
  const owner = options.currentUserContext();
  if (!owner) throw contextChanged();
  const { api: discovery } = await loadClient(options, { mode: 'cookie', discovery: true });
  let context: RuntimeClientContextDto;
  try { context = await discovery.getRuntimeClientContext({ path: {} }); }
  catch (error) {
    if (options.currentUserContext() !== owner) throw contextChanged();
    if (extractNimiErrorFields(error).reasonCode === 'RUNTIME_CLIENT_CONTEXT_INVALID') return null;
    throw error;
  }
  if (options.currentUserContext() !== owner || !context || !validContextId(context.contextId)
    || !matchesIdentity(options, context, expectedAccountId) || !matchesWebSource(options, context)) throw contextChanged();
  const { api } = await loadClient(options, { mode: 'cookie', expectedContextId: context.contextId });
  if (options.currentUserContext() !== owner) throw contextChanged();
  return new CurrentRuntimeClientSession(options, owner, context, api, context);
}

function validContextId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && /^[A-Za-z0-9_-]+$/.test(value);
}

function isHostedIdentity(value: unknown): value is RuntimeClientIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value) || 'contextToken' in value) return false;
  const fields = value as Record<string, unknown>;
  return validContextId(fields.contextId) && ['realmEnvironmentId', 'accountId', 'displayName', 'appId', 'clientId', 'expiresAt']
    .every(key => typeof fields[key] === 'string');
}

function hasHostedContextShape(value: RuntimeClientIdentity): value is RuntimeClientContextDto {
  const fields = value as Record<string, unknown>;
  return Boolean(fields.source && typeof fields.source === 'object' && Array.isArray(fields.stunUrls));
}

function matchesIdentity(options: RuntimeClientLoginOptions, identity: RuntimeClientIdentity, expectedAccountId?: string): boolean {
  return identity.realmEnvironmentId === options.realmEnvironmentId && identity.clientId === options.clientId && identity.appId === options.appId
    && typeof identity.accountId === 'string' && identity.accountId.length > 0 && typeof identity.displayName === 'string'
    && typeof identity.expiresAt === 'string' && Date.parse(identity.expiresAt) > Date.now()
    && (expectedAccountId === undefined || identity.accountId === expectedAccountId);
}

function isWebAppSource(source: RuntimeClientSourceDto, origin: string): boolean {
  return source?.kind === 'web' && source.role === 'app' && source.origin === origin
    && Number.isSafeInteger(source.sourceRevision) && source.sourceRevision > 0;
}

function hasPersonalAccess(source: RuntimeClientSourceDto): boolean {
  return Array.isArray(source.appAccess) && source.appAccess.includes('agent.local') && source.appAccess.includes('agent.personal');
}

function matchesWebSource(options: RuntimeClientLoginOptions, context: RuntimeClientContextDto, inlineSourceRevision?: number): boolean {
  const source = context.source;
  return !('contextToken' in context) && isWebAppSource(source, new URL(options.redirectUri).origin)
    && source.appId === options.appId && source.clientId === options.clientId && source.redirectUri === options.redirectUri
    && (inlineSourceRevision === undefined || (source.sourceRevision === inlineSourceRevision
      && hasPersonalAccess(source) && Date.parse(context.expiresAt) > Date.now()));
}

/** Current identity and primary discovery only. This does not report a peer
 * connection or AI readiness, and provides no generic Realm account client. */
export interface RuntimeClientSession {
  readonly identity: Readonly<RuntimeClientIdentity>;
  /** Verified context already obtained during Web sign-in or restoration. */
  readonly initialContext?: Readonly<RuntimeClientContextDto>;
  readonly closed: boolean;
  readonly active: boolean;
  readonly signal: AbortSignal;
  read(): Promise<RuntimeClientContextDto>;
  createConnection(offerSdp: string, expectedBindingId: string): Promise<RuntimeConnectionStateDto>;
  readConnection(connectionId: string, expectedBindingId: string, signal?: AbortSignal): Promise<RuntimeConnectionStateDto>;
  /** Close this page's operations without revoking the shared App session. */
  detach(): void;
  end(): Promise<void>;
}

class CurrentRuntimeClientSession implements RuntimeClientSession {
  readonly identity: Readonly<RuntimeClientIdentity>;
  initialContext?: Readonly<RuntimeClientContextDto>;
  readonly #options: RuntimeClientLoginOptions;
  readonly #owner: string;
  readonly #api: RealmTypedClient;
  readonly #inlineSourceRevision?: number;
  readonly #abort = new AbortController();
  #closed = false;
  #revoked = false;
  #ending?: Promise<void>;
  #watchingLocalContext = false;
  #localContextChannel?: BroadcastChannel;

  constructor(options: RuntimeClientLoginOptions, owner: string, token: RuntimeClientIdentity, api: RealmTypedClient,
    initialContext?: RuntimeClientContextDto, inlineSourceRevision?: number) {
    this.#options = options; this.#owner = owner;
    this.identity = Object.freeze({ realmEnvironmentId: token.realmEnvironmentId, accountId: token.accountId,
      displayName: token.displayName, appId: token.appId, clientId: token.clientId, contextId: token.contextId, expiresAt: token.expiresAt });
    if (initialContext) this.initialContext = Object.freeze({ ...initialContext });
    this.#api = api;
    this.#inlineSourceRevision = inlineSourceRevision;
    if (initialContext) this.#watchLocalContext();
  }

  #watchLocalContext(): void {
    if (!this.active || this.#watchingLocalContext || this.#options.credentialMode !== 'same-origin-cookie'
      || !allowLocalDevLoopback(this.#options) || !isLocalDevLoopbackUrl(new URL(this.#options.realmBaseUrl))) return;
    this.#watchingLocalContext = true;
    // Share one pending HTTP/1 request per context across tabs. Per-tab long
    // polls can otherwise exhaust the browser's connections to the dev origin.
    const key = `nimi.local-dev.context-end.${this.identity.contextId}`;
    const locks = typeof window !== 'undefined' && typeof BroadcastChannel === 'function' ? navigator.locks : undefined;
    if (locks && !this.#localContextChannel) {
      const channel = new BroadcastChannel(key);
      this.#localContextChannel = channel;
      channel.onmessage = event => { if (event.data === this.identity.contextId) this.detach(); };
      window.addEventListener('pagehide', () => {
        channel.close();
        this.#localContextChannel = undefined;
      }, { once: true, signal: this.#abort.signal });
    }
    const page = new AbortController();
    const hide = () => page.abort();
    if (typeof window !== 'undefined') window.addEventListener('pagehide', hide, { once: true });
    const signal = AbortSignal.any([this.#abort.signal, page.signal]);
    const watch = async () => {
      try {
        await this.#request(() => this.#api.getRuntimeClientContext({ path: {} }, {
          metadata: { 'X-Nimi-Local-Dev-Watch': 'context-end' }, signal,
        }));
      } catch {
        // Network loss leaves the context active. A verified read rearms it.
      }
    };
    void (locks ? locks.request(key, { signal }, watch) : watch()).catch(() => {}).finally(() => {
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', hide);
      this.#watchingLocalContext = false;
    });
  }

  get closed(): boolean { return this.#closed; }
  get active(): boolean {
    return !this.#closed && this.#options.currentUserContext() === this.#owner && Date.parse(this.identity.expiresAt) > Date.now();
  }
  get signal(): AbortSignal { return this.#abort.signal; }

  async createConnection(offerSdp: string, expectedBindingId: string): Promise<RuntimeConnectionStateDto> {
    this.#assertCurrent();
    const result = await this.#request(() => this.#api.createRuntimeConnection({ path: {}, body: { offerSdp, bindingId: expectedBindingId } }, { signal: this.#abort.signal }));
    this.#assertCurrent();
    const status = result.status as string;
    if (result.bindingId !== expectedBindingId || (status !== 'pending' && status !== 'awaiting_pc_approval')) throw invalidLogin();
    return result;
  }

  async readConnection(connectionId: string, expectedBindingId: string, signal?: AbortSignal): Promise<RuntimeConnectionStateDto> {
    this.#assertCurrent();
    const readSignal = signal ? AbortSignal.any([signal, this.#abort.signal]) : this.#abort.signal;
    const result = await this.#request(() => this.#api.getRuntimeConnection({ path: { connectionId } }, { signal: readSignal }));
    this.#assertCurrent();
    if (result.bindingId !== expectedBindingId || result.connectionId !== connectionId) throw invalidLogin();
    return result;
  }

  async read(): Promise<RuntimeClientContextDto> {
    this.#assertCurrent();
    const result = await this.#request(() => this.#api.getRuntimeClientContext({ path: {} }, { signal: this.#abort.signal }));
    this.#assertCurrent();
    if (!result || result.contextId !== this.identity.contextId || result.accountId !== this.identity.accountId
      || result.appId !== this.identity.appId || result.clientId !== this.identity.clientId
      || result.realmEnvironmentId !== this.identity.realmEnvironmentId
      || ((this.#options.credentialMode === 'same-origin-cookie' || this.#inlineSourceRevision !== undefined)
        && !matchesWebSource(this.#options, result, this.#inlineSourceRevision))) {
      await this.end().catch(() => undefined); throw contextChanged();
    }
    this.#watchLocalContext();
    return result;
  }

  /** Call immediately on local sign-out, account switch or unlink. Local use
   * ends before the request. Realm-confirmed absence is terminal; an uncertain
   * revocation still fails and can be explicitly retried. */
  async end(): Promise<void> {
    this.detach();
    if (this.#revoked) return;
    if (!this.#ending) {
      this.#ending = this.#api.endRuntimeClientContext({ path: {} }, { signal: AbortSignal.timeout(5000) })
        .catch((error: unknown) => {
          if (extractNimiErrorFields(error).reasonCode !== 'RUNTIME_CLIENT_CONTEXT_INVALID') throw error;
        })
        .then(() => { this.#revoked = true; }).finally(() => { this.#ending = undefined; });
    }
    await this.#ending;
  }

  detach(): void {
    this.#closed = true;
    this.#localContextChannel?.close();
    this.#localContextChannel = undefined;
    this.#abort.abort();
  }

  #assertCurrent(): void {
    if (!this.active) {
      this.detach();
      throw contextChanged();
    }
  }

  async #request<T>(execute: () => Promise<T>): Promise<T> {
    try { return await execute(); }
    catch (error) {
      const reason = extractNimiErrorFields(error).reasonCode;
      if (reason === 'RUNTIME_CLIENT_CONTEXT_INVALID' || reason === 'RUNTIME_CLIENT_CONTEXT_MISMATCH') {
        if (reason === 'RUNTIME_CLIENT_CONTEXT_INVALID') this.#revoked = true;
        this.#localContextChannel?.postMessage(this.identity.contextId);
        this.detach();
      }
      throw error;
    }
  }
}

type Credential = { mode: 'cookie'; expectedContextId?: string; discovery?: true } | { mode: 'bearer'; token: string }
  | { mode: 'app-authorization' };
async function loadClient(options: Pick<RuntimeClientLoginOptions, 'realmBaseUrl' | 'redirectUri' | 'fetch' | 'localDev'>, credential?: Credential) {
  const allowLocalDev = allowLocalDevLoopback(options);
  const baseUrl = trustedOrigin(options.realmBaseUrl, allowLocalDev);
  const cookie = credential?.mode === 'cookie';
  const allowedCookieScheme = baseUrl.startsWith('https://')
    || (allowLocalDev && isLocalDevLoopbackUrl(new URL(baseUrl)));
  if (cookie && (!allowedCookieScheme || !isRuntimeClientRedirectUri(options.redirectUri, allowLocalDev)
    || new URL(options.redirectUri).origin !== baseUrl || (globalThis.location && globalThis.location.origin !== baseUrl))) throw invalidLogin();
  const [{ CoreClient }, { RealmTypedClient }, { createRealmFetchTransport }] = await Promise.all([
    import('../core-client/index.js'),
    import('../core-generated/realm-typed-client.js'),
    import('./fetch-transport.js'),
  ]);
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const optionalLocalContext = cookie && credential.discovery && allowLocalDev && isLocalDevLoopbackUrl(new URL(baseUrl));
  const transport = createRealmFetchTransport({ baseUrl,
    fetch: async (input, init) => {
      if (!cookie) return fetchImpl(input, { ...init, redirect: 'error',
        credentials: credential?.mode === 'app-authorization' ? 'include' : 'omit' });
      const url = new URL(String(input));
      const prefix = '/api/runtime-access/';
      if (url.origin !== baseUrl || !url.pathname.startsWith(prefix)) throw invalidLogin();
      url.pathname = prefix + 'browser/v1/' + url.pathname.slice(prefix.length);
      const response = await fetchImpl(url, { ...init, mode: 'same-origin', redirect: 'error', credentials: 'same-origin', cache: 'no-store' });
      // Local discovery alone can confirm absence before a DTO exists. All present
      // contexts still pass the same Realm decoder and identity/source checks.
      if (optionalLocalContext && response.status === 204) {
        throw createNimiError({ message: 'No local Web session cookie was supplied.', reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID', source: 'sdk' });
      }
      return response;
    },
    ...(credential?.mode === 'bearer' ? { headers: { authorization: `Bearer ${credential.token}` } }
      : cookie && credential.expectedContextId ? { headers: { 'X-Nimi-Expected-Context-Id': credential.expectedContextId } }
      : optionalLocalContext ? { headers: { 'X-Nimi-Optional-Context': '1' } } : {}),
  });
  return { transport, api: new RealmTypedClient(new CoreClient({ transport })) };
}
const LOCAL_DEV_SUBDOMAIN_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.localhost$/;
function isLocalDevLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === '[::1]' || hostname === 'localhost' || LOCAL_DEV_SUBDOMAIN_HOST.test(hostname);
}
function isLocalDevLoopbackUrl(url: URL): boolean {
  return url.protocol === 'http:' && isLocalDevLoopbackHost(url.hostname);
}
function isBrowserLocalDevLoopback(): boolean {
  if (!globalThis.location) return true;
  try {
    return isLocalDevLoopbackUrl(new URL(globalThis.location.origin));
  } catch { return false; }
}
function allowLocalDevLoopback(options: Pick<RuntimeClientLoginOptions, 'localDev'>): boolean {
  return options.localDev === true && isBrowserLocalDevLoopback();
}
function trustedOrigin(value: string, allowLocalDevLoopback = false): string {
  let url: URL;
  try { url = new URL(value); } catch { throw invalidLogin(); }
  const allowedHttp = url.protocol === 'http:' && (
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || (allowLocalDevLoopback === true && isBrowserLocalDevLoopback() && isLocalDevLoopbackHost(url.hostname))
  );
  if ((url.protocol !== 'https:' && !allowedHttp)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw invalidLogin();
  return url.origin;
}
function randomSecret(): string {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') throw createNimiError({ message: 'A platform cryptographic random source is required.',
    reasonCode: 'SDK_RUNTIME_REMOTE_CRYPTO_REQUIRED', source: 'sdk' });
  return base64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}
function base64url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; // pragma: allowlist secret -- standard base64url alphabet, not a credential
  let result = '', value = 0, bits = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 6) { bits -= 6; result += alphabet[(value >>> bits) & 63]; }
  }
  if (bits) result += alphabet[(value << (6 - bits)) & 63];
  return result;
}
function invalidLogin() { return createNimiError({ message: 'Runtime client sign-in request is invalid.', reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', source: 'sdk' }); }
function contextChanged() { return createNimiError({ message: 'The application user context changed or expired. Start a new Nimi connection.', reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID', source: 'sdk' }); }
